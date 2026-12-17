import { readFile } from 'node:fs/promises';
import { after } from 'node:test';
import { launch } from './chrome.mjs';
import { fakeCatalog } from './fake-catalog.mjs';

export const chrome = await launch({ timeout: 120000, persistent: true, intercept: [] });

export const registry = await fakeCatalog(chrome.cdp);

after(() => chrome.close());

export const INSTALL = { budget: 14 * 60 * 1000, stall: 8 * 60 * 1000 };

export const PROBE = 5 * 60 * 1000;

export const PACKAGES = [
  'py-python-dateutil',
  'py-tzdata',
  'py-six',
  'py-numpy',
  'py-pandas',
  'py-pillow',
  'py-scipy',
];

const repo = new URL('../../', import.meta.url);

export const read = (path) => readFile(new URL(path, repo), 'utf8');

const SHIPPED = 'src/packages/optional/projects/pydata';

export const SERVED = '/packages/optional/projects/pydata/';

export async function shipped(dir = SHIPPED) {
  const project = JSON.parse(await read(`${dir}/package.json`));
  const lock = await read(`${dir}/pnpm-lock.yaml`);
  const block = lock.slice(lock.indexOf('\npackages:\n'), lock.indexOf('\nsnapshots:\n'));
  const locked = Object.fromEntries(
    [...block.matchAll(/^ {2}'@ai-ecoverse\/([^@']+)@([^']+)':$/gm)].map(([, name, at]) => [
      name,
      at,
    ])
  );
  return { version: project.version, locked };
}

export const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const row = (page, id) =>
  page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === id),
    id
  );
