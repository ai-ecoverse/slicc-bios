import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { actPackage, boot, ready } from './bios.mjs';
import { chrome, config, packages, registry, sh } from './fnox-fixture.mjs';
import { policySeeded } from './policy-seeded.mjs';

const FNOX = '@ai-ecoverse/wasi-fnox';

const text = (file) => readFileSync(new URL(file, packages), 'utf8');

const json = (file) => JSON.parse(text(file));

function beforeTheMove() {
  const base = json('package.json');
  const version = base.dependencies[FNOX];
  delete base.dependencies[FNOX];
  const lock = json('package-lock.json');
  delete lock.packages[`node_modules/${FNOX}`];
  delete lock.packages[''].dependencies[FNOX];
  const pnpm = text('pnpm-lock.yaml')
    .replace(
      new RegExp(`\n      '${FNOX}':\n        specifier: [^\n]+\n        version: [^\n]+`),
      ''
    )
    .replace(new RegExp(`\n  '${FNOX}@${version}':\n(    [^\n]+\n)+`), '\n')
    .replace(new RegExp(`\n  '${FNOX}@${version}': \\{\\}\n`), '\n');
  registry.latest.set(FNOX, version);
  const retired = json('optional/retired.json');
  const { [FNOX]: row, ...kept } = retired;
  const catalog = {
    ...json('optional/catalog.json'),
    [FNOX]: { id: row.id, label: row.label },
  };
  return {
    'package.json': JSON.stringify(base),
    'package-lock.json': JSON.stringify(lock),
    'pnpm-lock.yaml': pnpm,
    'optional/catalog.json': JSON.stringify(catalog),
    'optional/retired.json': JSON.stringify(kept),
  };
}

async function install(page) {
  await page
    .within(300000, () =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === 'fnox' && item.state === 'available')
    )
    .catch(async (error) => {
      const rows = await page.evaluate(() =>
        document
          .querySelector('slicc-app')
          .model.updates.packages()
          .map((item) => `${item.id}:${item.state}`)
      );
      throw new Error(
        `${error.message}\nrows: ${rows.join(' ')}\n${page.console.join('\n').slice(-1500)}`
      );
    });
  const result = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.actPackage('fnox', 'install')
      .then(
        () => 'ok',
        (error) => error.message
      )
  );
  assert.equal(result, 'ok');
}

const modes = (page, label) =>
  sh(
    page,
    'stat -c "%u %g %a %F" /etc/fnox /etc/fnox/config.toml; grep -c "^DOCK_NOTE = " /etc/fnox/config.toml',
    label
  );

test('policy seeding preserves root contents and existing metadata across reloads, including tampering until root repairs it', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  await policySeeded(page);
  const initial = await config(page);
  assert.equal(initial.code, '0', initial.out);
  assert.match(initial.out, /default_provider = "seven"/);
  assert.match(initial.out, /\n0 644$/);
  const appended = await sh(page, "printf 'DOCK_NOTE = 1\\n' >> /etc/fnox/config.toml", 'append');
  assert.equal(appended.code, '0', appended.out);
  const seeded = (folder) => ({ code: '0', out: `${folder} directory\n0 0 644 regular file\n1` });
  assert.deepEqual(await modes(page, 'appended'), seeded('0 0 755'));
  const expected = seeded('0 899 705');
  await page.reload();
  await ready(page);
  assert.deepEqual(await modes(page, 'kept'), expected);
  for (const [label, broken] of [
    ['chmod', 'chmod 0600 /etc/fnox/config.toml'],
    ['chown', 'chown 1000:1000 /etc/fnox/config.toml'],
    ['dir', 'chmod 0775 /etc/fnox'],
  ]) {
    const broke = await sh(page, broken, `${label}-break`);
    assert.equal(broke.code, '0', broke.out);
    const tampered = await modes(page, `${label}-before`);
    assert.notDeepEqual(tampered, expected);
    await page.reload();
    await ready(page);
    assert.deepEqual(await modes(page, `${label}-preserved`), tampered);
    assert.match((await config(page)).out, /DOCK_NOTE = 1/);
    const repair = await sh(
      page,
      'chown 0:0 /etc/fnox /etc/fnox/config.toml; chmod 0755 /etc/fnox; chmod 0644 /etc/fnox/config.toml',
      `${label}-repair`
    );
    assert.equal(repair.code, '0', repair.out);
    await page.reload();
    await ready(page);
    await policySeeded(page);
    assert.deepEqual(await modes(page, `${label}-repaired`), expected);
  }
  assert.deepEqual(page.errors, []);
});

test('a profile that installed fnox from the catalog keeps a working fnox once fnox moves into the base set, its catalog row is retired, not installed again, and removing it leaves the base set’s fnox', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  const old = beforeTheMove();
  for (const [file, body] of Object.entries(old)) chrome.overrides.set(`/packages/${file}`, body);
  t.after(() => {
    for (const file of Object.keys(old)) chrome.overrides.delete(`/packages/${file}`);
  });
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  await install(page);
  const before = await sh(page, 'cd /tmp && fnox --version', 'before');
  assert.equal(before.code, '0', before.out);

  for (const file of Object.keys(old)) chrome.overrides.delete(`/packages/${file}`);
  await page.reload();
  await ready(page);
  await page
    .within(600000, () => {
      const { updates } = document.querySelector('slicc-app').model;
      const fnox = updates.packages().find((item) => item.id === 'fnox');
      return (
        updates.ready() &&
        fnox?.state === 'installed' &&
        fnox.offered === null &&
        updates
          .list()
          .every((row) => !/queued|starting|checking|downloading|linking/.test(row.state))
      );
    })
    .catch(async (error) => {
      const seen = await page.evaluate(() => {
        const { updates } = document.querySelector('slicc-app').model;
        const fnox = updates.packages().find((item) => item.id === 'fnox');
        return {
          ready: updates.ready(),
          fnox: fnox && { state: fnox.state, offered: fnox.offered },
          rows: updates.list().map((row) => `${row.id}:${row.state}`),
        };
      });
      throw new Error(`${error.message}\n${JSON.stringify(seen)}`);
    });
  const row = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .find((item) => item.id === 'fnox')
  );
  assert.deepEqual([row.state, row.actions], ['installed', ['remove']]);
  const after = await sh(
    page,
    'cd /tmp && fnox --version && sudo -u cone fnox env --json --describe > /dev/null',
    'after'
  );
  assert.equal(after.code, '0', after.out);
  assert.equal(await actPackage(page, 'fnox', 'remove'), 'ok');
  assert.equal(
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === 'fnox')
    ),
    false
  );
  const removed = await sh(
    page,
    'cd /tmp && fnox --version && sudo -u cone fnox env --json --describe > /dev/null && test ! -e /usr/local/share/pnpm/bin/fnox && command -v fnox',
    'removed'
  );
  assert.equal(removed.code, '0', removed.out);
  assert.match(removed.out, /\n\/usr\/bin\/fnox$/, removed.out);
  assert.deepEqual(page.errors, []);
});
