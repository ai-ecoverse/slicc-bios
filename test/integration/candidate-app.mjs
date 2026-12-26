import assert from 'node:assert/strict';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { actPackage, boot } from './bios.mjs';
import { CANDIDATE, PACKAGE, PUBLISHED } from './candidate.mjs';
import { launch } from './chrome.mjs';
import { fakeCatalog } from './fake-catalog.mjs';

export const REGISTRY = 'https://registry.npmjs.org/';
const BUDGET = { budget: 14 * 60 * 1000, stall: 8 * 60 * 1000 };

export const extra = { serve: null };
export const chrome = await launch({ timeout: 120000, intercept: [] });
export const registry = await fakeCatalog(
  chrome.cdp,
  async (url) => (await extra.serve?.(url)) ?? download(url)
);

export const row = (page, id) =>
  page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === id),
    id
  );

export async function reaches(page, id, state) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page
    .within(
      5 * 60 * 1000,
      ([id, state]) =>
        document
          .querySelector('slicc-app')
          .model.updates.packages()
          .find((item) => item.id === id)?.state === state,
      [id, state]
    )
    .catch(async (error) => {
      throw new Error(`${id} never ${state}: ${JSON.stringify(await row(page, id))} ${error}`);
    });
}

export async function act(page, id, action) {
  const said = await actPackage(page, id, action, BUDGET);
  assert.equal(said, 'ok', (await row(page, id))?.log);
  return row(page, id);
}

export async function start(t) {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page);
  return page;
}

export async function onlyPublished() {
  const all = JSON.parse(await download(`${REGISTRY}${PACKAGE}`));
  delete all.versions[CANDIDATE];
  delete all.time[CANDIDATE];
  all['dist-tags'].latest = PUBLISHED;
  for (const name of [PACKAGE, PACKAGE.replace('/', '%2F'), PACKAGE.replace('/', '%2f')])
    registry.docs.set(`${REGISTRY}${name}`, JSON.stringify(all));
  registry.docs.set(`${REGISTRY}${PACKAGE}/latest`, JSON.stringify(all.versions[PUBLISHED]));
}
