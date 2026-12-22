import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { boot, ready, run, shows, watch } from './bios.mjs';
import { KERNEL, previous, shipped } from './older-kernel.mjs';
import {
  bash,
  bootOlder,
  chrome,
  deploy,
  OLDER,
  OLDER_BASH,
  read,
  row,
  SHIPPED,
  version,
} from './update-fixture.mjs';

const LOCK = '/packages/package-lock.json';
const kernelOn = async (page) => JSON.parse(await read(page, `${KERNEL}/package.json`)).version;

async function works(page, kernel, seen) {
  await page.send('Page.bringToFront');
  const command = `read -r _ _ _ _ at _ < /proc/version; echo "${seen}-$((40 + 2)) on $at"`;
  await run(page, `clear; bash -c '${command}'`);
  await shows(page, `${seen}-42 on ${kernel})`);
}

test('an update whose bash needs the new kernel leaves bash as it is while the older kernel runs, whether the running tab or a second tab’s BIOS installs it, and offers Reload; after Reload both tabs run the new kernel and the new bash', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const old = await previous();
  const page = await chrome.page(t);
  await bootOlder(page, [
    [shipped.version, old.version],
    [shipped.integrity, old.integrity],
  ]);
  await works(page, old.version, 'older');

  deploy();
  const lock = JSON.parse(
    await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
  );
  lock.packages[bash].engines = { 'slicc-kernel': `>=${shipped.version}` };
  chrome.overrides.set(LOCK, JSON.stringify(lock));
  t.after(() => chrome.overrides.delete(LOCK));

  const other = await page.tab();
  const bios = await watch(other);
  await boot(other, OLDER);
  assert.match(bios.texts('packages').at(-1), /, 1 waiting for the other tab to reload$/);
  assert.deepEqual([await version(page), await kernelOn(page)], [OLDER_BASH, shipped.version]);
  await works(other, old.version, 'second');

  await page.send('Page.bringToFront');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.until(() =>
    /ready|failed/.test(document.querySelector('slicc-app').model.updates.get('bios').state)
  );
  const { state, error, log, actions } = await row(page, 'bios');
  assert.deepEqual(
    { state, error, log, actions },
    {
      state: 'ready',
      error: null,
      log: `@ai-ecoverse/wasm-bash ${OLDER_BASH} → ${SHIPPED}`,
      actions: ['reload'],
    }
  );
  assert.equal(await version(page), OLDER_BASH);
  await works(page, old.version, 'waiting');

  await page.evaluate(() => {
    window.stale = true;
    void document.querySelector('slicc-app').model.updates.act('bios', 'reload');
  });
  await page.until(() => !window.stale && location.pathname === '/os/');
  await ready(page, OLDER);
  assert.deepEqual([await version(page), await kernelOn(page)], [SHIPPED, shipped.version]);
  await works(page, shipped.version, 'reloaded');
  await works(other, shipped.version, 'followed');
  assert.deepEqual(page.errors, []);
  assert.deepEqual(other.errors, []);
});
