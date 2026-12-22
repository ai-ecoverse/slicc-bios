import { after } from 'node:test';
import { terminalTag } from '../../src/seed/tags.js';
import { launch } from './chrome.mjs';
import { fakeCatalog } from './fake-catalog.mjs';

export const chrome = await launch({ timeout: 120000, intercept: [] });

export const registry = await fakeCatalog(chrome.cdp);

after(() => chrome.close());

export const packages = new URL('../../src/packages/', import.meta.url);

async function client(page) {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  await page.evaluate(async () => {
    globalThis.fnoxClient ??= await globalThis.sliccKernelClient();
    globalThis.fnoxRuns ??= new Map();
  });
}

export async function start(page, command, label) {
  await client(page);
  await page.evaluate(
    ({ command, label, tag }) => {
      globalThis.fnoxRuns.set(
        label,
        globalThis.fnoxClient.run(['bash', '-c', command], { cwd: '/', tag }).then(
          ({ status, stdout, stderr }) => ({
            code: String(status),
            out: `${stdout ?? ''}${stderr ?? ''}`.trim(),
          }),
          (error) => ({ code: 'error', out: error.message })
        )
      );
    },
    { command, label, tag: terminalTag('fnox') }
  );
}

export const finish = (page, label) =>
  page.evaluate((label) => globalThis.fnoxRuns.get(label), label);

export async function sh(page, command, label) {
  await start(page, command, label);
  return finish(page, label);
}

export const config = (page) =>
  sh(page, 'cat /etc/fnox/config.toml; stat -c "%u %a" /etc/fnox/config.toml', 'config');
