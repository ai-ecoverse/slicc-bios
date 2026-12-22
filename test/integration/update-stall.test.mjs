import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';
import { fakeCatalog } from './fake-catalog.mjs';
import { shorter } from './limits.mjs';
import { deployed, PNPM_PINS, SHIPPED_PNPM } from './older-packages.mjs';
import { slowTarballs } from './slow-tarballs.mjs';

const IDLE = 10;
const SLOW = 3 * IDLE * 1000;

const chrome = await launch({ tools: false, timeout: 120000, intercept: [] });
const registry = await fakeCatalog(chrome.cdp);
const slow = await slowTarballs(
  new RegExp(`/wasi-pnpm-${SHIPPED_PNPM.replaceAll('.', '\\.')}\\.tgz$`),
  (bytes, pace) => Math.ceil((bytes * pace) / SLOW)
);
after(() => {
  slow.close();
  return chrome.close();
});

const bash = 'node_modules/@ai-ecoverse/wasm-bash';
const locked = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
).packages[bash];
const older =
  'sha512-pusddMmR2Y7k1fSDtF8vCNzPcpe4LCPEvwPhsxhnx9V7NmMcdudBvPE1nKLzetnqNQtXLjVaMNvKPxzrLO9KGw==';
const files = ['package.json', 'package-lock.json', 'pnpm-lock.yaml'];

async function downgrade() {
  for (const file of files) {
    const text = await readFile(new URL(`../../src/packages/${file}`, import.meta.url), 'utf8');
    const pinned = text.replaceAll(locked.version, '5.3.0-13').replaceAll(locked.integrity, older);
    chrome.overrides.set(`/packages/${file}`, pinned);
  }
}

const row = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.list()
      .find((item) => item.id === 'bios')
  );

test('an update whose pnpm goes quiet is stopped after its idle limit, fails its row saying so, and lets go of the packages lock', async (t) => {
  const page = await chrome.page(t);
  await shorter(chrome, { PNPM_IDLE: IDLE });
  registry.reset();
  await downgrade();
  await boot(page, ['slicc:/home# ', 'slicc:/home$ '], { tools: false });
  assert.equal((await row(page)).state, 'current');

  registry.hold = new RegExp(`/wasm-bash-${locked.version.replaceAll('.', '\\.')}\\.tgz$`);
  for (const file of files) chrome.overrides.delete(`/packages/${file}`);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.within(60000, async () => {
    const { held = [] } = await navigator.locks.query();
    return held.some(({ name }) => name === 'slicc-packages');
  });
  const bios = await page.within((IDLE + 60) * 1000, () => {
    const item = document
      .querySelector('slicc-app')
      .model.updates.list()
      .find((entry) => entry.id === 'bios');
    return item?.state === 'failed' && item;
  });
  assert.match(
    bios.log ?? '',
    new RegExp(`\\npnpm wrote nothing for ${IDLE} s$`),
    JSON.stringify(bios)
  );
  assert.ok(
    registry.asked.some((url) => registry.hold.test(url)),
    'the update asked npm for the held tarball'
  );
  const { held = [] } = await page.evaluate(() => navigator.locks.query());
  assert.deepEqual(
    held.filter(({ name }) => name === 'slicc-packages'),
    [],
    'the update let go of slicc-packages'
  );
  registry.hold = null;
});

test('an update whose one large tarball takes three times the idle limit to arrive shows its bytes, keeps its pnpm and finishes', async (t) => {
  const page = await chrome.page(t);
  await shorter(chrome, { PNPM_IDLE: IDLE });
  registry.reset();
  deployed(chrome.overrides, PNPM_PINS);
  await boot(page, ['slicc:/home# ', 'slicc:/home$ '], { tools: false });
  assert.equal((await row(page)).state, 'current');

  registry.slow = slow.route;
  deployed(chrome.overrides);
  await page.evaluate(() => {
    window.sliccBytes = [];
    document.querySelector('slicc-app').model.updates.on('items', (items) => {
      const { progress } = items.find((item) => item.id === 'bios');
      if (progress?.bytes) window.sliccBytes.push(progress.bytes);
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const bios = await page
    .within(SLOW + 120000, () => {
      const item = document
        .querySelector('slicc-app')
        .model.updates.list()
        .find((entry) => entry.id === 'bios');
      return ['failed', 'ready'].includes(item?.state) && item;
    })
    .catch(async (error) => {
      throw new Error(`the update never ended, last ${JSON.stringify(await row(page))}: ${error}`);
    });
  assert.equal(bios.state, 'ready', JSON.stringify(bios));
  assert.match(
    bios.log,
    new RegExp(`wasi-pnpm \\S+ → ${SHIPPED_PNPM.replaceAll('.', '\\.')}$`, 'm')
  );
  const [{ bytes, ms }] = slow.served;
  assert.ok(ms > 2 * IDLE * 1000, `the tarball took ${ms} ms, more than twice the idle limit`);
  const seen = await page.evaluate(() => window.sliccBytes);
  assert.ok(new Set(seen.map(({ done }) => done)).size > 10, JSON.stringify(seen));
  assert.ok(seen.at(-1).total >= bytes, JSON.stringify(seen.at(-1)));
  assert.deepEqual(page.errors, []);
});
