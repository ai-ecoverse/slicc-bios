import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { deployed } from './older-packages.mjs';
import {
  act,
  chrome,
  items,
  offer,
  read,
  registry,
  settled,
  state,
  XXD,
} from './packages-fixture.mjs';
import {
  bios,
  CANDIDATE,
  DEBUG,
  ended,
  NO_TOOLS,
  PINS,
  PNPM,
  PROMPTS,
  PUBLISHED,
  real,
  sh,
} from './wasi-pnpm-candidate-fixture.mjs';

const DIG = '@ai-ecoverse/wasi-dig';
const HEX = ['9.2.1172-1', '9.2.1192-1', '9.2.1192-2'];
const USERS = ['root', 'cone'];

const version = async (page) => JSON.parse(await read(page, `${PNPM}/package.json`)).version;

const listed = async (page, user) =>
  [...(await sh(page, 'pnpm ls -g --depth 0', user)).matchAll(/ (@?[\w./-]+@\d\S+)/g)]
    .map(([, name]) => name)
    .sort();

async function facts(page) {
  const found = {};
  for (const user of USERS)
    found[user] = {
      folders: await sh(page, 'pnpm store path; pnpm root -g; pnpm bin -g', user),
      installed: await listed(page, user),
      links: await sh(page, 'ls "$(pnpm bin -g)" | sort | tr "\\n" " "', user),
      dig: await sh(page, 'dig -v >/dev/null 2>&1; echo $?', user),
    };
  found.xxd = await sh(page, 'printf slicc | xxd -p');
  found.user = await sh(page, 'cat /opt/user/package.json; ls /opt/user/node_modules');
  return found;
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
  const row = await ended(page, ['ready', 'failed'], `${from} → ${to}`);
  assert.equal(row.state, 'ready', JSON.stringify(row));
  assert.equal(row.log, `@ai-ecoverse/wasi-pnpm ${from} → ${to}`);
  assert.equal(await version(page), to);
  console.log(
    `candidate: ${from} → ${to} logged\n${await page.evaluate(() => window.candidateLog)}`
  );
}

async function reloaded(page, to) {
  await page.reload();
  await ready(page, PROMPTS);
  const row = await ended(page, ['current', 'ready', 'failed'], `the check with ${to}`);
  assert.equal(row.state, 'current', JSON.stringify(row));
  assert.equal(await version(page), to);
}

async function digs(page, to) {
  for (const user of USERS) {
    const said = await sh(page, `pnpm add -g ${DIG}@${to}`, user);
    assert.ok((await listed(page, user)).includes(`${DIG}@${to}`), `${user}: ${said}`);
    assert.equal(await sh(page, 'dig -v >/dev/null 2>&1; echo $?', user), '0', said);
  }
}

async function updated(page, to) {
  registry.latest.set(XXD, to);
  assert.equal(await act(page, 'xxd', 'refresh'), 'ok');
  await state(page, 'xxd', 'outdated');
  assert.equal(await act(page, 'xxd', 'update'), 'ok', JSON.stringify(await items(page)));
  await state(page, 'xxd', 'installed');
  const row = (await items(page)).find(({ id }) => id === 'xxd');
  assert.equal(row.version, to, JSON.stringify(row));
  assert.equal(await sh(page, 'printf slicc | xxd -p'), '736c696363');
}

test('the unpublished wasi-pnpm build replaces the published one in a running seven and goes back, and each runs, lists, updates and removes what the other installed', {
  timeout: 60 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(DEBUG);
  offer({ [XXD]: HEX[0] });
  deployed(chrome.overrides, PINS[PUBLISHED]);
  await boot(page, PROMPTS);
  assert.equal(await version(page), PUBLISHED);
  await state(page, 'xxd', 'available');
  assert.ok(await settled(page, 'opt/user/package.json', Boolean), 'no /opt/user/package.json');
  assert.equal(await act(page, 'xxd', 'install'), 'ok', JSON.stringify(await items(page)));
  await digs(page, '0.1.0-2');
  await sh(page, 'pnpm add is-number@7.0.0', 'root', '/opt/user');

  const steps = [
    [CANDIDATE, '0.1.0-4', HEX[1]],
    [PUBLISHED, '0.1.0-2', HEX[2]],
  ];
  for (const [to, dig, hex] of steps) {
    const before = await facts(page);
    console.log(`candidate: before ${to} ${JSON.stringify(before)}`);
    await moved(page, to);
    assert.deepEqual(await facts(page), before, `${to}, before the reload`);
    await reloaded(page, to);
    assert.deepEqual(await facts(page), before, `${to}, after the reload`);
    await updated(page, hex);
    await digs(page, dig);
    await sh(page, 'pnpm add is-odd@3.0.1', 'root', '/opt/user');
    assert.match(await sh(page, 'ls /opt/user/node_modules'), /^is-number\nis-odd$/m);
    await sh(page, 'pnpm remove is-odd', 'root', '/opt/user');
    assert.equal(await sh(page, 'ls /opt/user/node_modules'), 'is-number');
  }
  await moved(page, CANDIDATE);
  await reloaded(page, CANDIDATE);
  assert.equal(await act(page, 'xxd', 'remove'), 'ok', JSON.stringify(await items(page)));
  for (const user of USERS) {
    await sh(page, `pnpm remove -g ${DIG}`, user);
    assert.deepEqual(await listed(page, user), [], user);
  }
  assert.deepEqual(real(page.errors), []);
});

test('the BIOS installs the unpublished wasi-pnpm build over the published one at a page load, goes back, and installs it again', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(DEBUG);
  await page.init(NO_TOOLS);
  deployed(chrome.overrides, PINS[PUBLISHED]);
  await boot(page, PROMPTS, { tools: false });
  assert.equal(await version(page), PUBLISHED);
  for (const to of [CANDIDATE, PUBLISHED, CANDIDATE]) {
    deployed(chrome.overrides, PINS[to]);
    await boot(page, PROMPTS, { tools: false });
    assert.equal(await version(page), to);
    assert.equal(await sh(page, 'pnpm --version'), to.split('-')[0]);
    const row = await ended(page, ['current', 'ready', 'failed'], `the check with ${to}`);
    assert.equal(row.state, 'current', JSON.stringify(await bios(page)));
  }
  assert.deepEqual(real(page.errors), []);
});
