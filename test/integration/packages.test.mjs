import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { compare } from '../../src/seed/packages.js';
import { boot, run, shows } from './bios.mjs';
import {
  act,
  chrome,
  deprecateOlder,
  doc,
  items,
  LATEST,
  offer,
  packageItems,
  REGISTRY,
  RSYNC,
  read,
  registry,
  settled,
  state,
  XXD,
} from './packages-fixture.mjs';

const attested = async (version) => {
  const url = version?.dist?.attestations?.url;
  if (!url) return null;
  return download(url).then(
    (body) => [url, body.toString()],
    () => undefined
  );
};

async function pinCatalog() {
  const catalog = JSON.parse(
    await readFile(new URL('../../src/packages/optional/catalog.json', import.meta.url), 'utf8')
  );
  for (const [name, entry] of Object.entries(catalog)) {
    if (entry.kind === 'project') continue;
    const all = JSON.parse(await download(`${REGISTRY}${name}`).catch(() => 'null'));
    if (!all) continue;
    const versions = Object.keys(all.versions ?? {}).sort(compare);
    const latest = all['dist-tags']?.latest;
    const cut = versions.indexOf(latest);
    for (const version of versions.slice(0, cut + 1).reverse()) {
      const pinned = all.versions[version];
      const attestation = await attested(pinned);
      if (attestation === undefined) continue;
      for (const later of versions.slice(versions.indexOf(version) + 1)) delete all.versions[later];
      all['dist-tags'] = { latest: version };
      const body = JSON.stringify(pinned);
      registry.docs.set(`${REGISTRY}${name}`, JSON.stringify(all));
      registry.docs.set(`${REGISTRY}${name}/latest`, body);
      registry.docs.set(`${REGISTRY}${name}/${encodeURIComponent(version)}`, body);
      if (attestation) registry.docs.set(...attestation);
      break;
    }
  }
}

const start = (page, id, action) =>
  page.evaluate(
    ([id, action]) => {
      window.acted = document
        .querySelector('slicc-app')
        .model.updates.actPackage(id, action)
        .then(
          () => 'ok',
          (error) => error.message
        );
    },
    [id, action]
  );

function asked(page) {
  return page.until(() => {
    const dialog = document
      .querySelector('slicc-app')
      ?.shadowRoot?.querySelector('slicc-confirm')
      ?.renderRoot?.querySelector('dialog[open]');
    if (!dialog) return null;
    return {
      title: dialog.querySelector('#title').textContent,
      body: dialog.querySelector('#body').textContent,
      action: dialog.querySelector('[data-action]').textContent.trim(),
    };
  });
}

const answer = (page, button) =>
  page.evaluate((button) => {
    document
      .querySelector('slicc-app')
      .shadowRoot.querySelector('slicc-confirm')
      .renderRoot.querySelector(`[data-${button}]`)
      .click();
  }, button);

const POPPLER = '@ai-ecoverse/wasm-poppler';

const OLD_XXD = '9.2.1167-1';

const SYSTEM_GLOBAL = 'usr/local/share/pnpm/global/v11';

const UPDATE_FAILED =
  "Couldn't update xxd: pnpm stopped with an error, shown in the install log. Retry.";

const onDisk = async (page, name) =>
  (
    await page.evaluate(
      async ([global, name]) => {
        const into = async (dir, path) => {
          for (const part of path.split('/')) dir = await dir.getDirectoryHandle(part);
          return dir;
        };
        const groups = await into(await navigator.storage.getDirectory(), global).catch(() => null);
        const found = [];
        if (!groups) return found;
        for await (const group of groups.values()) {
          if (group.kind !== 'directory') continue;
          const manifest = await into(group, `node_modules/${name}`)
            .then(async (dir) => (await (await dir.getFileHandle('package.json')).getFile()).text())
            .catch(() => null);
          if (manifest !== null) found.push(JSON.parse(manifest).version);
        }
        return found;
      },
      [SYSTEM_GLOBAL, name]
    )
  ).sort(compare);

test('the optional packages take npm’s latest, install, update and remove with pnpm add -g, and a hand install shows', async (t) => {
  const page = await chrome.page(t);
  offer(LATEST);
  const [xxd, rsync] = await Promise.all([doc(XXD, LATEST[XXD]), doc(RSYNC, LATEST[RSYNC])]);
  await boot(page);
  await state(page, 'rsync', 'available');
  assert.deepEqual(await items(page), [
    {
      id: 'xxd',
      state: 'available',
      version: null,
      offered: '9.2.1172-1',
      actions: ['install'],
      error: null,
    },
    {
      id: 'rsync',
      state: 'available',
      version: null,
      offered: '3.5.1-4',
      actions: ['install'],
      error: null,
    },
  ]);
  const [row] = await packageItems(page);
  assert.deepEqual(
    [row.description, row.commands, row.size, row.unpacked, row.notes, row.registry],
    [xxd.description, ['xxd'], xxd.dist.unpackedSize, true, ['Hex dumps of any file.'], undefined]
  );
  const listing = await settled(page, 'etc/slicc/optional.json', ([one]) => one.version);
  assert.deepEqual(listing, [
    {
      id: 'xxd',
      package: XXD,
      version: '9.2.1172-1',
      label: 'xxd',
      description: xxd.description,
      commands: ['xxd'],
      requires: [],
    },
    {
      id: 'rsync',
      package: RSYNC,
      version: '3.5.1-4',
      label: 'rsync',
      description: rsync.description,
      commands: ['rsync'],
      requires: ['xxd'],
    },
  ]);

  await run(page, `pnpm add -g ${XXD}@9.2.1167-1 >/dev/null 2>&1; echo "by hand $((40+$?))"`);
  await shows(page, 'by hand 40', 300000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await state(page, 'xxd', 'outdated');
  assert.deepEqual((await items(page))[0], {
    id: 'xxd',
    state: 'outdated',
    version: '9.2.1167-1',
    offered: '9.2.1172-1',
    actions: ['update', 'remove'],
    error: null,
  });

  assert.equal(await act(page, 'rsync', 'install'), 'ok');
  assert.deepEqual(
    (await items(page)).map(({ id, state, version }) => [id, state, version]),
    [
      ['xxd', 'outdated', '9.2.1167-1'],
      ['rsync', 'installed', '3.5.1-4'],
    ]
  );
  await run(page, 'rsync --version | head -1 | grep -c "version 3.5.1" | sed "s/^/rsync ran /"');
  await shows(page, 'rsync ran 1');

  assert.equal(await act(page, 'xxd', 'update'), 'ok');
  assert.deepEqual((await items(page))[0].version, '9.2.1172-1');
  assert.equal((await items(page))[0].state, 'installed');
  await run(page, 'echo hi | xxd');
  await shows(page, '00000000: 6869 0a');

  await start(page, 'xxd', 'remove');
  assert.deepEqual(await asked(page), {
    title: 'Remove xxd?',
    body: 'rsync needs it and stops working until xxd is back.',
    action: 'Remove',
  });
  await answer(page, 'cancel');
  assert.equal(await page.evaluate(() => window.acted), 'ok');
  assert.equal((await items(page))[0].state, 'installed');

  await start(page, 'xxd', 'remove');
  await asked(page);
  await answer(page, 'action');
  assert.equal(await page.evaluate(() => window.acted), 'ok');
  assert.equal((await items(page))[0].state, 'available');
  await run(page, 'xxd -v >/dev/null 2>&1; echo "xxd gone $((1000+$?))"');
  await shows(page, 'xxd gone 1127');

  assert.equal(await act(page, 'rsync', 'remove'), 'ok');
  assert.equal((await items(page))[1].state, 'available');
  assert.deepEqual(page.errors, []);
});

test('a failed download shows Retry, and Retry installs it', async (t) => {
  const page = await chrome.page(t);
  offer({ [XXD]: LATEST[XXD] });
  await boot(page);
  await state(page, 'xxd', 'available');

  registry.tarballs = 404;
  const failed = await act(page, 'xxd', 'install');
  registry.tarballs = 0;
  assert.equal(
    failed,
    "Couldn't install xxd: pnpm stopped with an error, shown in the install log. Retry."
  );
  const [xxd] = await items(page);
  assert.equal(xxd.state, 'failed');
  assert.deepEqual(xxd.actions, ['retry']);
  assert.match(
    await page.evaluate(
      () =>
        document
          .querySelector('slicc-app')
          .model.updates.packages()
          .filter((item) => !item.preinstalled)[0].log
    ),
    /^@ai-ecoverse\/wasm-xxd@9\.2\.1172-1\n/
  );

  assert.equal(await act(page, 'xxd', 'retry'), 'ok');
  assert.equal((await items(page))[0].state, 'installed');
  assert.deepEqual(page.errors, []);
});

test('an Update whose offered tarball answers 404 fails before pnpm extracts anything: the row and the disk keep the version it had, which still runs, a file in /home stays, and Retry installs the offered version', async (t) => {
  const page = await chrome.page(t);
  const offered = LATEST[XXD];
  offer({ [XXD]: offered });
  await boot(page);
  await state(page, 'xxd', 'available');
  await run(
    page,
    `printf 'draft 1\\n' > /home/notes.txt; pnpm add -g ${XXD}@${OLD_XXD} >/dev/null 2>&1; echo "by hand $((40+$?))"`
  );
  await shows(page, 'by hand 40', 300000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await state(page, 'xxd', 'outdated');
  assert.deepEqual(await onDisk(page, XXD), [OLD_XXD]);
  assert.equal(await read(page, 'home/notes.txt'), 'draft 1\n');

  const tarball = new RegExp(`/-/wasm-xxd-${offered.replaceAll('.', '\\.')}\\.tgz$`);
  const before = registry.asked.length;
  registry.only = tarball;
  registry.tarballs = 404;
  let failed;
  try {
    failed = await act(page, 'xxd', 'update');
  } finally {
    registry.tarballs = 0;
    registry.only = null;
  }
  const asked404 = registry.asked
    .slice(before)
    .filter((url) => tarball.test(new URL(url).pathname)).length;
  const [row] = await items(page);
  const [{ log }] = await packageItems(page);
  const disk = await onDisk(page, XXD);
  console.log(JSON.stringify({ afterFailure: { failed, asked404, row, disk } }));
  assert.equal(failed, UPDATE_FAILED);
  assert.ok(asked404 > 0, `pnpm never asked for ${tarball}`);
  assert.equal(
    row.version,
    disk.at(-1) ?? null,
    `the row reads ${row.version}, the disk has ${disk.join(', ') || 'no xxd'}`
  );
  assert.deepEqual(disk, [OLD_XXD], 'a 404 before extraction leaves the version it had');
  assert.deepEqual(row, {
    id: 'xxd',
    state: 'failed',
    version: OLD_XXD,
    offered,
    actions: ['retry', 'remove'],
    error: UPDATE_FAILED,
  });
  assert.ok(log.startsWith(`${XXD}@${offered}\n`), log);
  assert.match(log, /\b404\b/);
  await run(page, 'echo hi | xxd | sed "s/^/kept /"');
  await shows(page, 'kept 00000000: 6869 0a');
  assert.equal(await read(page, 'home/notes.txt'), 'draft 1\n');

  assert.equal(await act(page, 'xxd', 'retry'), 'ok');
  const [retried] = await items(page);
  const updated = await onDisk(page, XXD);
  console.log(JSON.stringify({ afterRetry: { row: retried, disk: updated } }));
  assert.deepEqual(updated, [offered]);
  assert.deepEqual(retried, {
    id: 'xxd',
    state: 'installed',
    version: offered,
    offered,
    actions: ['remove'],
    error: null,
  });
  await run(page, 'echo hi | xxd | sed "s/^/updated /"');
  await shows(page, 'updated 00000000: 6869 0a');
  assert.equal(await read(page, 'home/notes.txt'), 'draft 1\n');
  assert.deepEqual(page.errors, []);
});

test('the Install / Update panel offers the catalog, in every state', async (t) => {
  const page = await chrome.page(t);
  registry.reset();
  chrome.overrides.delete('/packages/optional/catalog.json');
  await pinCatalog();
  const { older, latest } = deprecateOlder(POPPLER);
  await boot(page);
  await state(page, 'git', 'available');
  const color = (value) =>
    page.evaluate((value) => {
      const app = document.querySelector('slicc-app');
      if (app.color !== value) app.toggleColor();
    }, value);
  const show = async () => {
    await page.evaluate(() => document.querySelector('slicc-app').show('updates'));
    await page.until(
      () =>
        !!document
          .querySelector('slicc-app')
          .dock.content('updates')
          ?.shadowRoot?.querySelector('section[data-section="packages"] li')
    );
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .dock.content('updates')
        .shadowRoot.querySelector('section[data-section="packages"]')
        .scrollIntoView({ block: 'start' })
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
  };
  const shots = async (name) => {
    await color('light');
    await show();
    await page.screenshot(new URL(`${name}-light.png`, page.dir));
    await color('dark');
    await page.screenshot(new URL(`${name}-dark.png`, page.dir));
    await color('light');
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 420,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.until(() => document.querySelector('slicc-app').screen === 'phone');
    await show();
    await page.screenshot(new URL(`${name}-420.png`, page.dir));
    await page.send('Emulation.clearDeviceMetricsOverride');
    await page.until(() => document.querySelector('slicc-app').screen === 'desktop');
  };

  await run(
    page,
    `clear; pnpm add -g ${POPPLER}@${older} >/tmp/added 2>&1; echo "by hand $((40+$?))"; grep -o 'deprecated:.*' /tmp/added`
  );
  await shows(page, 'by hand 40', 300000);
  await shows(page, `deprecated: ${POPPLER}@${older}`);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await state(page, 'pdf', 'outdated');
  const pdf = (await items(page)).find(({ id }) => id === 'pdf');
  assert.deepEqual(
    [pdf.version, pdf.offered, pdf.actions, pdf.error],
    [older, latest, ['update', 'remove'], null]
  );
  assert.equal(await act(page, 'rsync', 'install'), 'ok');
  registry.tarballs = 404;
  assert.match(await act(page, 'bind', 'install'), /^Couldn't install BIND tools/);
  registry.tarballs = 0;

  await start(page, 'jsh-browser', 'install');
  await state(page, 'node', 'installing');
  assert.equal(
    await page.evaluate(
      () =>
        document
          .querySelector('slicc-app')
          .model.updates.packages()
          .filter((item) => !item.preinstalled)
          .find((item) => item.id === 'jsh-browser').state
    ),
    'queued'
  );
  await shots('packages');
  assert.equal(await page.within(600000, () => window.acted), 'ok');
  const owners = new Map();
  for (const { id, commands } of await packageItems(page))
    for (const command of commands) {
      assert.equal(owners.get(command), undefined, `${command}: ${owners.get(command)} and ${id}`);
      owners.set(command, id);
    }
  assert.equal(owners.get('magick'), 'imagemagick');
  assert.equal(owners.get('git-upload-pack'), undefined, 'a helper isn’t listed');
  assert.deepEqual(
    (await items(page)).map(({ id, state }) => `${id} ${state}`),
    [
      'git available',
      'gh available',
      'ssh available',
      'slicc available',
      'python available',
      'pydata available',
      'uv available',
      'node installed',
      'jsh-browser installed',
      'ruby available',
      'perl available',
      'biome available',
      'pdf outdated',
      'qpdf available',
      'heif available',
      'rsync installed',
      'sqlite3 available',
      'screen available',
      'bind failed',
      'websocat available',
      'ntfy available',
      'gpg available',
      'mcpcat available',
      'imagemagick available',
      'zip available',
      'xxd available',
      'serve available',
      ...['linux', 'alpine', 'debian', 'box64', 'windows', 'wine64', 'macos'].map(
        (id) => `${id} available`
      ),
    ]
  );

  await color('light');
  await show();
  await page.screenshot(new URL('packages-installed-light.png', page.dir));
  await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .dock.content('updates')
      .shadowRoot.querySelector('li[data-id="bind"]')
      .scrollIntoView({ block: 'start' })
  );
  await page.screenshot(new URL('packages-failed-outdated-light.png', page.dir));
  await color('dark');
  await page.screenshot(new URL('packages-failed-outdated-dark.png', page.dir));
  await color('light');

  await start(page, 'node', 'remove');
  assert.deepEqual(await asked(page), {
    title: 'Remove Node.js (jsh)?',
    body: 'Browser for jsh scripts needs it and stops working until Node.js (jsh) is back.',
    action: 'Remove',
  });
  await shots('requires-confirm');
  await answer(page, 'cancel');
  assert.equal(await page.evaluate(() => window.acted), 'ok');
  assert.deepEqual(page.errors, []);
});
