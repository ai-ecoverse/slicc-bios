import { readFile } from 'node:fs/promises';
import { after } from 'node:test';
import { emptyAgent, launch } from './chrome.mjs';
import { fakeCatalog } from './fake-catalog.mjs';

export const JQ = '@ai-ecoverse/wasm-jq';

export const TOOLS = '/opt/slicc/tools/node_modules';

export const chrome = await launch({ timeout: 120000, intercept: [] });

export const registry = await fakeCatalog(chrome.cdp);

after(() => chrome.close());

export const source = (file) =>
  readFile(new URL(`../../src/packages/${file}`, import.meta.url), 'utf8');

export const listed = JSON.parse(await source('tools.json'));

export function prepare() {
  registry.reset();
  for (const name of Object.keys(listed)) registry.names.add(name);
  for (const [path, body] of Object.entries(emptyAgent)) chrome.overrides.set(path, body);
}

export async function sh(page, command) {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  return page.evaluate(async (command) => {
    globalThis.toolsClient ??= await globalThis.sliccKernelClient();
    const { status, stdout, stderr } = await globalThis.toolsClient.run(['bash', '-c', command], {
      cwd: '/',
    });
    return { code: String(status), out: `${stdout ?? ''}${stderr ?? ''}`.trim() };
  }, command);
}

export const rows = (page) =>
  page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .filter((item) => item.id.startsWith('tools:'))
      .map(({ id, package: name, state, version, offered, error, newer, actions, notes }) => ({
        id,
        name,
        state,
        version,
        offered,
        error,
        newer,
        actions,
        notes,
      }))
  );

export const CAP = 15 * 60 * 1000;

export const WITHHELD = [
  ['deprecated', /^\S+ \S+ is deprecated on npm: /],
  ['no-provenance', /no record of where/],
  ['not-our-build', /didn't come from SLICC's own build/],
  ['no-checksum', /lists no checksum/],
  ['withdrawn', /^\S+ \S+ was withdrawn/],
  ['not-on-npm', /^npm (?:doesn't have|has no) /],
  ['integrity-mismatch', /doesn't match npm's build/],
  ['placeholder', /^npm has only a placeholder/],
  ['needs', /^(?:\S+ \S+ )?needs /],
];

export const jqRow = async (page) => (await rows(page)).find((row) => row.name === JQ);

export async function act(page, id, action) {
  return page.evaluate(
    ([id, action]) =>
      document
        .querySelector('slicc-app')
        .model.updates.actPackage(id, action)
        .then(
          () => 'ok',
          (error) => error.message
        ),
    [id, action]
  );
}

export const versionOf = (page, path) =>
  page.evaluate(async (path) => {
    let dir = await navigator.storage.getDirectory();
    try {
      for (const part of path.split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(part);
      const file = await (await dir.getFileHandle('package.json')).getFile();
      return JSON.parse(await file.text()).version;
    } catch {
      return null;
    }
  }, path);
