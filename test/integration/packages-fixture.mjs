import { after } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { actPackage } from './bios.mjs';
import { launch } from './chrome.mjs';
import { fakeCatalog } from './fake-catalog.mjs';
import { runAs } from './run-as.mjs';

export const chrome = await launch({ timeout: 120000, intercept: [] });

export const registry = await fakeCatalog(chrome.cdp);

after(() => chrome.close());

export const XXD = '@ai-ecoverse/wasm-xxd';

export const RSYNC = '@ai-ecoverse/wasm-rsync';

export const GIT = '@ai-ecoverse/wasm-git';

export const REGISTRY = 'https://registry.npmjs.org/';

export const doc = async (name, version) =>
  JSON.parse(await download(`${REGISTRY}${name}/${encodeURIComponent(version)}`));

export function offer(latest) {
  const catalog = {
    [XXD]: { id: 'xxd', label: 'xxd', notes: ['Hex dumps of any file.'] },
    [RSYNC]: { id: 'rsync', label: 'rsync', requires: ['xxd'] },
    [GIT]: { id: 'git', label: 'git' },
  };
  registry.reset();
  for (const [name, version] of Object.entries(latest)) registry.latest.set(name, version);
  chrome.overrides.set(
    '/packages/optional/catalog.json',
    JSON.stringify(Object.fromEntries(Object.keys(latest).map((name) => [name, catalog[name]])))
  );
}

export const items = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .filter((item) => !item.preinstalled)
      .map(({ id, state, version, offered, actions, error }) => ({
        id,
        state,
        version,
        offered,
        actions,
        error,
      }))
  );

export const state = (page, id, wanted) =>
  page.within(
    300000,
    ([id, wanted]) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .filter((item) => !item.preinstalled)
        .some((item) => item.id === id && item.state === wanted && !item.registry),
    [id, wanted]
  );

export const act = (page, id, action) => actPackage(page, id, action);

export async function settled(page, path, done) {
  const end = Date.now() + 60000;
  for (;;) {
    const found = await read(page, path)
      .then(JSON.parse)
      .catch(() => null);
    if ((found && done(found)) || Date.now() > end) return found;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export async function read(page, path) {
  return page.evaluate(async (path) => {
    let dir = await navigator.storage.getDirectory();
    const names = path.split('/');
    const name = names.pop();
    for (const part of names) dir = await dir.getDirectoryHandle(part);
    return (await (await dir.getFileHandle(name)).getFile()).text();
  }, path);
}

export const LATEST = { [XXD]: '9.2.1172-1', [RSYNC]: '3.5.1-4' };

export const packageItems = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .filter((item) => !item.preinstalled)
  );

export const settledRow = async (page, id) => {
  await page.within(
    120000,
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === id && !item.registry),
    id
  );
  return (await packageItems(page)).find((item) => item.id === id);
};

export async function serve(name, change) {
  const packument = JSON.parse(await download(`${REGISTRY}${name}`));
  change(packument);
  for (const path of [name, name.replace('/', '%2f'), name.replace('/', '%2F')])
    registry.docs.set(`${REGISTRY}${path}`, JSON.stringify(packument));
}

export async function sh(page, line, user = 'root') {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  return page.evaluate(
    async ([line, options]) => {
      globalThis.shClient ??= await globalThis.sliccKernelClient();
      const { status, stdout, stderr } = await globalThis.shClient.run(
        ['bash', '-c', line],
        options
      );
      return `${stdout ?? ''}${stderr ?? ''}status=${status}`;
    },
    [line, runAs(user)]
  );
}
