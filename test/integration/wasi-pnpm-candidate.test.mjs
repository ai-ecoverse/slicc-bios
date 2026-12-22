import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { deployed, SHIPPED_PNPM } from './older-packages.mjs';
import { act, chrome, items, offer, read, settled, state, XXD } from './packages-fixture.mjs';

const PNPM = 'node_modules/@ai-ecoverse/wasi-pnpm';
const DIG = '@ai-ecoverse/wasi-dig';
const PUBLISHED = '12.9.1-22';
const PUBLISHED_INTEGRITY =
  'sha512-aG0cn7ewP11Lw4W6VH12WiTOpWj/iUSfXuNYGxLuhLd3w8H9HGkhgwPlXxlhn+6A2uuOAKUCkF4kuuW+/ttBkQ==';
const { integrity } = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
).packages[PNPM];
const PINS = {
  [SHIPPED_PNPM]: [],
  [PUBLISHED]: [
    [SHIPPED_PNPM, PUBLISHED],
    [integrity, PUBLISHED_INTEGRITY],
  ],
};
const HEX = '9.2.1192-1';
const PROMPTS = ['slicc:/home# ', 'slicc:/home$ '];

async function sh(page, line, user = 'root', cwd = user === 'root' ? '/home' : `/home/${user}`) {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  const { status, out } = await page.evaluate(
    async ([line, user, cwd]) => {
      globalThis.candidateClient ??= await globalThis.sliccKernelClient();
      const { status, stdout, stderr } = await globalThis.candidateClient.run(
        ['bash', '-c', line],
        { cwd, ...(user === 'root' ? {} : { user }) }
      );
      return { status, out: `${stdout}${stderr}`.trim() };
    },
    [line, user, cwd]
  );
  assert.equal(status, 0, `${user} in ${cwd}: ${line}\n${out}`);
  return out;
}

const bios = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.list()
      .find((item) => item.id === 'bios')
  );

const checked = (page) =>
  page
    .within(5 * 60 * 1000, () =>
      ['current', 'ready', 'failed'].includes(
        document
          .querySelector('slicc-app')
          .model.updates.list()
          .find((item) => item.id === 'bios')?.state
      )
    )
    .then(async () =>
      assert.equal((await bios(page)).state, 'current', JSON.stringify(await bios(page)))
    );

const version = async (page) => JSON.parse(await read(page, `${PNPM}/package.json`)).version;

const DEBUG = '() => { globalThis.sliccKernelDebug = true; }';

const steady = (text) =>
  text
    .replace(/^\S*\/v11\/\S+ +\| /gm, '')
    .replace(/\/v11\/\S+?-[0-9a-f]+-\d+/g, '/v11/<install>')
    .replace(/Done in .+? using/g, 'Done in <time> using')
    .replace(/^Done in .+$/gm, 'Done')
    .replace(/ \((?:verified|\d+ entr)[^)]*\)/g, '')
    .replace(/^Progress: .*(?<!, done)(?:\n|$)/gm, '')
    .replace(/^Downloading .*(?:\n|$)/gm, '');

async function facts(page) {
  const both = {};
  for (const user of ['root', 'cone'])
    both[user] = steady(
      await sh(
        page,
        'pnpm --version; pnpm store path; pnpm root -g; pnpm bin -g; pnpm ls -g --depth 0',
        user
      )
    );
  const user = await sh(page, 'cat /opt/user/package.json; ls /opt/user/node_modules');
  const files = await sh(
    page,
    `cd /${PNPM} && find . -type f -exec stat -c '%a %U %n' {} + | sort -k3`
  );
  const runs = await sh(page, 'xxd -v 2>&1 | head -c 4; dig -v >/dev/null 2>&1; echo " dig $?"');
  return { ...both, user, files, runs };
}

async function used(page) {
  const log = [];
  assert.equal(await act(page, 'xxd', 'install'), 'ok', JSON.stringify(await items(page)));
  await state(page, 'xxd', 'installed');
  const row = (await items(page)).find(({ id }) => id === 'xxd');
  assert.equal(row.version, HEX, JSON.stringify(row));
  for (const user of ['root', 'cone']) {
    log.push(await sh(page, `pnpm add -g ${DIG}@0.1.0-4 && pnpm remove -g ${DIG}`, user));
    log.push(await sh(page, `pnpm add -g ${DIG}@0.1.0-2`, user));
  }
  log.push(await sh(page, 'pnpm add is-odd@3.0.1 && pnpm remove is-odd', 'root', '/opt/user'));
  return log.map(steady);
}

async function moved(page, to) {
  const from = await version(page);
  deployed(chrome.overrides, PINS[to]);
  await page.evaluate(() => {
    window.candidateLog = '';
    document.querySelector('slicc-app').model.updates.on('items', (list) => {
      const row = list.find((item) => item.id === 'bios');
      if (row?.log && row.state !== 'ready') window.candidateLog = row.log;
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page
    .within(5 * 60 * 1000, () =>
      ['ready', 'failed'].includes(
        document
          .querySelector('slicc-app')
          .model.updates.list()
          .find((item) => item.id === 'bios')?.state
      )
    )
    .catch(async (error) => {
      throw new Error(`${from} → ${to} never ended: ${JSON.stringify(await bios(page))} ${error}`);
    });
  const row = await bios(page);
  assert.equal(row.state, 'ready', JSON.stringify(row));
  assert.equal(row.log, `@ai-ecoverse/wasi-pnpm ${from} → ${to}`);
  assert.equal(await version(page), to);
  return steady(await page.evaluate(() => window.candidateLog))
    .replaceAll(from, '<from>')
    .replaceAll(to, '<to>');
}

test('the unpublished wasi-pnpm build replaces the published one in a running seven and goes back, and each works on what the other installed', {
  timeout: 60 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(DEBUG);
  offer({ [XXD]: HEX });
  deployed(chrome.overrides, PINS[PUBLISHED]);
  await boot(page, PROMPTS);
  assert.equal(await version(page), PUBLISHED);
  await state(page, 'xxd', 'available');
  assert.ok(await settled(page, 'opt/user/package.json', Boolean), 'no /opt/user/package.json');
  await sh(page, 'pnpm add is-number@7.0.0', 'root', '/opt/user');
  const again = async () => {
    assert.equal(await act(page, 'xxd', 'remove'), 'ok', JSON.stringify(await items(page)));
    await state(page, 'xxd', 'available');
    return used(page);
  };

  await used(page);
  const logged = await again();
  const { files: _, ...before } = await facts(page);
  console.log(`candidate: ${PUBLISHED} ${JSON.stringify({ logged, before })}`);
  const placed = [];
  for (const to of [SHIPPED_PNPM, PUBLISHED]) {
    console.log(`candidate: first move to ${to} ${JSON.stringify(await moved(page, to))}`);
    assert.deepEqual(await again(), logged, `${to}, before the reload`);
    for (const when of ['before', 'after']) {
      if (when === 'after') {
        await page.reload();
        await ready(page, PROMPTS);
        await checked(page);
        assert.equal(await version(page), to);
      }
      const { files, ...found } = await facts(page);
      assert.deepEqual(found, before, `${to}, ${when} the reload`);
      placed.push(files);
    }
  }
  assert.deepEqual([...new Set(placed)], [placed[0]], 'both have the same files, modes and owners');
  const logs = [];
  for (const to of [SHIPPED_PNPM, PUBLISHED]) {
    logs.push(await moved(page, to));
    await page.reload();
    await ready(page, PROMPTS);
    await checked(page);
  }
  assert.equal(logs[1], logs[0], 'each build logs the update to the other the same way');
  assert.deepEqual(
    page.errors.filter((error) => !/Transition was skipped/.test(error)),
    []
  );
});

test('the BIOS installs the unpublished wasi-pnpm build over the published one at a page load, and goes back', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(DEBUG);
  await page.init('() => { globalThis.sliccTools = false; }');
  deployed(chrome.overrides, PINS[PUBLISHED]);
  await boot(page, PROMPTS, { tools: false });
  assert.equal(await version(page), PUBLISHED);
  for (const to of [SHIPPED_PNPM, PUBLISHED]) {
    deployed(chrome.overrides, PINS[to]);
    await boot(page, PROMPTS, { tools: false });
    assert.equal(await version(page), to);
    assert.equal(await sh(page, 'pnpm --version'), '12.9.1');
    await checked(page);
  }
  assert.deepEqual(
    page.errors.filter((error) => !/Transition was skipped/.test(error)),
    []
  );
});
