import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready } from './bios.mjs';
import { deployed } from './older-packages.mjs';
import { chrome, offer, registry, settled } from './packages-fixture.mjs';
import { runAs } from './run-as.mjs';
import {
  bios,
  CANDIDATE,
  DEBUG,
  ended,
  NO_TOOLS,
  PINS,
  PROMPTS,
  PUBLISHED,
  real,
} from './wasi-pnpm-candidate-fixture.mjs';

const PACKAGE = 'is-odd';
const ROW = `user:user:${PACKAGE}`;
const NOWHERE = 'http://127.0.0.1:1/';

const go = (page, line) =>
  page.evaluate(
    async ([line, options]) => {
      const client = await globalThis.sliccKernelClient();
      const started = Date.now();
      const { status, stdout, stderr } = await client.run(['bash', '-c', line], options);
      return { status, said: `${stdout}${stderr}`.trim(), ms: Date.now() - started };
    },
    [line, runAs('root', '/opt/user')]
  );

const offline = (on) => {
  registry.slow = on ? () => NOWHERE : null;
};

async function repaired(page, what) {
  const gone = await go(page, 'rm -rf node_modules && ls -A');
  assert.equal(gone.status, 0, gone.said);
  await page.evaluate((id) => {
    const { updates } = document.querySelector('slicc-app').model;
    const started = Date.now();
    window.candidateRepair = null;
    void updates
      .actPackage(id, 'retry')
      .catch(() => {})
      .then(() => {
        const row = updates.packages().find((item) => item.id === id);
        window.candidateRepair = {
          ms: Date.now() - started,
          state: row?.state,
          error: row?.error,
          actions: row?.actions,
        };
      });
  }, ROW);
  const found = await page.within(6 * 60 * 1000, () => window.candidateRepair);
  console.log(`candidate: offline ${what}: ${JSON.stringify(found)}`);
  return found;
}

test('after the update, SLICC offline: what pnpm install --offline and a missing package of the user’s own do, before and after pnpm was online once', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(DEBUG);
  await page.init(NO_TOOLS);
  offer({});
  deployed(chrome.overrides, PINS[PUBLISHED]);
  await boot(page, PROMPTS, { tools: false });
  assert.ok(await settled(page, 'opt/user/package.json', Boolean), 'no /opt/user/package.json');
  const added = await go(page, `pnpm add ${PACKAGE}@3.0.1`);
  assert.equal(added.status, 0, added.said);

  offline(true);
  const seen = { terminal: {}, row: {} };
  seen.terminal.before = await go(page, 'pnpm install --offline');
  seen.row.typed = await repaired(page, 'with the published build, installed only in the terminal');
  offline(false);
  seen.row.online = await repaired(page, 'online with the published build');
  offline(true);
  seen.row.before = await repaired(page, 'with the published build, installed by SLICC before');
  offline(false);

  deployed(chrome.overrides, PINS[CANDIDATE]);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const moved = await ended(page, ['ready', 'failed'], `the update to ${CANDIDATE}`);
  assert.equal(moved.state, 'ready', JSON.stringify(await bios(page)));
  offline(true);
  seen.terminal.after = await go(page, 'pnpm install --offline');
  seen.row.after = await repaired(page, 'with the unpublished build');
  offline(false);
  seen.row.back = await repaired(page, 'online again with the unpublished build');
  seen.terminal.online = await go(page, 'pnpm install');
  offline(true);
  seen.row.later = await repaired(page, 'offline later with the unpublished build');
  seen.terminal.later = await go(page, 'pnpm install --offline');
  offline(false);
  for (const [when, { status, ms, said }] of Object.entries(seen.terminal))
    console.log(`candidate: terminal ${when}: ${status} in ${ms} ms\n${said}`);
  await page.reload();
  await ready(page, PROMPTS, { tools: false });

  const states = Object.fromEntries(
    Object.entries(seen.row).map(([when, { state }]) => [when, state])
  );
  console.log(`candidate: rows ${JSON.stringify(states)}`);
  assert.equal(states.online, 'installed', JSON.stringify(seen.row));
  assert.equal(states.back, 'installed', JSON.stringify(seen.row));
  assert.equal(states.later, 'installed', JSON.stringify(seen.row));
  assert.equal(seen.terminal.online.status, 0, seen.terminal.online.said);
  assert.equal(seen.terminal.later.status, 0, seen.terminal.later.said);
  assert.deepEqual(real(page.errors), []);
});
