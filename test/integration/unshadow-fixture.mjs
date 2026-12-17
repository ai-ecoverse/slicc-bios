import assert from 'node:assert/strict';
import { after } from 'node:test';
import { actPackage } from './bios.mjs';
import { offered } from './catalog.mjs';
import { launch } from './chrome.mjs';
import { fakeCatalog } from './fake-catalog.mjs';

export const MCPCAT = '@ai-ecoverse/mcpcat';

export const GLUE = '@ai-ecoverse/hot-glue';

export const pins = { [MCPCAT]: '0.16.3', [GLUE]: '0.3.0' };

export const SHIPPED = await offered(MCPCAT);

export const chrome = await launch({ timeout: 120000, intercept: [] });

const registry = await fakeCatalog(chrome.cdp);

after(() => chrome.close());

export function offer() {
  const release = '.github/workflows/release.yml';
  const catalog = {
    [MCPCAT]: {
      id: 'mcpcat',
      label: 'mcpcat',
      source: { repo: 'ai-ecoverse/mcpcat', workflow: release },
    },
    [GLUE]: {
      id: 'hot-glue',
      label: 'hot-glue',
      notes: ['A package with only a Node bin.'],
      source: { repo: 'ai-ecoverse/hot-glue', workflow: release },
    },
  };
  registry.reset();
  for (const [name, version] of Object.entries(pins)) registry.latest.set(name, version);
  chrome.overrides.set('/packages/optional/catalog.json', JSON.stringify(catalog));
}

export async function sh(page, command) {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  return page.evaluate(async (command) => {
    globalThis.unshadowClient ??= await globalThis.sliccKernelClient();
    return globalThis.unshadowClient.run(['bash', '-c', command], { cwd: '/' }).then(
      ({ status, stdout, stderr }) => ({
        code: String(status),
        out: `${stdout ?? ''}${stderr ?? ''}`.trim(),
      }),
      (error) => ({ code: 'error', out: error.message })
    );
  }, command);
}

const rows = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .map(({ id, state, version, offered, error }) => ({ id, state, version, offered, error }))
  );

export async function install(page, id, limits) {
  const started = Date.now();
  await page
    .within(
      120000,
      (id) =>
        document
          .querySelector('slicc-app')
          .model.updates.packages()
          .some((item) => item.id === id && item.state === 'available'),
      id
    )
    .catch(async (error) => {
      throw new Error(`${error.message}\nrows: ${JSON.stringify(await rows(page))}`);
    });
  console.log(`unshadow: the ${id} row was available after ${Date.now() - started} ms`);
  const installing = Date.now();
  assert.equal(
    await actPackage(page, id, 'install', limits),
    'ok',
    JSON.stringify(await rows(page))
  );
  console.log(`unshadow: ${id} installed in ${Date.now() - installing} ms`);
}
