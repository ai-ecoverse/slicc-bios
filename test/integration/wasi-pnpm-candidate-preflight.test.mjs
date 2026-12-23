import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { actPackage, ready } from './bios.mjs';
import { chrome, npm, sh, XXD } from './npm-preflight-fixture.mjs';
import { deployed } from './older-packages.mjs';
import {
  CANDIDATE,
  DEBUG,
  NO_TOOLS,
  PINS,
  PUBLISHED,
  real,
} from './wasi-pnpm-candidate-fixture.mjs';

const DIG = '@ai-ecoverse/wasi-dig';
const BEFORE = { [XXD]: '9.2.1172-1', [DIG]: '0.1.0-3' };
const NOW = { [XXD]: '9.2.1192-1', [DIG]: '0.1.0-4' };
const PROMPT = ['slicc:/home# '];
const WAIT = 5 * 60 * 1000;
const FILTER = 'fetch: revalidating(globalThis.fetch.bind(globalThis)),';
const transport = await readFile(new URL('../../src/seed/transport.js', import.meta.url), 'utf8');
assert.equal(transport.split(FILTER).length, 2, 'the page’s fetch goes through the filter once');
const PLAIN = 'fetch: globalThis.fetch.bind(globalThis),';
const unfiltered = transport.replace(FILTER, PLAIN);

const reaches = (page, id, state) =>
  page.within(
    WAIT,
    ([id, state]) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === id && item.state === state && !item.registry),
    [id, state]
  );

async function updates(t, build, maxAge, ids) {
  const page = await chrome.page(t);
  npm.latest = BEFORE;
  npm.maxAge = maxAge;
  npm.preflights.length = 0;
  deployed(chrome.overrides, PINS[build]);
  chrome.overrides.set('/seed/transport.js', unfiltered);
  chrome.overrides.set(
    '/packages/optional/catalog.json',
    JSON.stringify({ [XXD]: { id: 'xxd', label: 'xxd' }, [DIG]: { id: 'dig', label: 'dig' } })
  );
  await page.init(DEBUG);
  await page.init(NO_TOOLS);
  await page.goto('/#users=enforce');
  await ready(page, PROMPT, { tools: false });
  const running = await page.evaluate(() => fetch('/os/transport.js').then((one) => one.text()));
  assert.ok(running.includes(PLAIN) && !running.includes(FILTER), 'SLICC runs without its filter');
  await reaches(page, 'xxd', 'available');
  assert.equal(await actPackage(page, 'xxd'), 'ok');
  const added = await sh(page, `pnpm add -g ${DIG}@${BEFORE[DIG]} 2>&1`, 'cone');
  assert.match(added, /status=0$/, added);
  npm.latest = NOW;
  await page.reload();
  await ready(page, PROMPT, { tools: false });
  const found = {};
  for (const id of ids) {
    await reaches(page, id, 'outdated');
    const started = Date.now();
    const said = await actPackage(page, id, 'update');
    const row = await page.evaluate(
      (id) =>
        document
          .querySelector('slicc-app')
          .model.updates.packages()
          .find((item) => item.id === id),
      id
    );
    found[id] = [said === 'ok', row.version];
    const why = /ERR_PNPM_\w+/.exec(row.log ?? '')?.[0] ?? '';
    console.log(
      `candidate: ${build} max-age=${maxAge} ${id}: ${said} ${row.version} after ${Date.now() - started} ms ${why}`
    );
  }
  console.log(`candidate: ${build} max-age=${maxAge} preflights: ${npm.preflights.join(' | ')}`);
  assert.deepEqual(real(page.errors), []);
  return { found, preflights: npm.preflights.length };
}

test('without the extension and without SLICC’s own filter, the unpublished build updates to an exact new version once the browser’s copy of npm’s metadata has expired, and sends no preflight', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  assert.deepEqual(await updates(t, CANDIDATE, 1, ['xxd', 'dig']), {
    found: { xxd: [true, NOW[XXD]], dig: [true, NOW[DIG]] },
    preflights: 0,
  });
});

test('the published build fails the same update, after refused preflights', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const { found, preflights } = await updates(t, PUBLISHED, 1, ['xxd']);
  assert.deepEqual(found, { xxd: [false, BEFORE[XXD]] });
  assert.ok(preflights > 0, 'pnpm asked for a preflight');
});

test('while the browser’s copy is still fresh, the unpublished build alone gets the old metadata', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  assert.deepEqual(await updates(t, CANDIDATE, 300, ['xxd']), {
    found: { xxd: [false, BEFORE[XXD]] },
    preflights: 0,
  });
});
