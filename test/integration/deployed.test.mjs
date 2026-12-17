import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { boot, booted, watch } from './bios.mjs';
import { launch, RELEASE } from './chrome.mjs';
import { fakeCatalog } from './fake-catalog.mjs';

const chrome = await launch({ tools: false, intercept: [] });
const registry = await fakeCatalog(chrome.cdp);
after(() => chrome.close());

const ATTESTATION = /^https:\/\/registry\.npmjs\.org\/-\/npm\/v1\/attestations\//;
const CATALOG = '/packages/optional/catalog.json';
registry.missing = ATTESTATION;

const root = new URL('../../', import.meta.url);
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 1 << 28 });

function mainBuild() {
  const shallow = git('rev-parse', '--is-shallow-repository').toString().trim() === 'true';
  git('fetch', '--quiet', ...(shallow ? ['--depth=1'] : []), 'origin', 'main');
  const commit = git('rev-parse', 'FETCH_HEAD').toString().trim();
  const files = git('ls-tree', '-r', '--name-only', commit, 'src/')
    .toString()
    .split('\n')
    .filter(Boolean);
  return { commit, files };
}

async function differing({ commit, files }) {
  const changed = new Map();
  for (const file of files) {
    const deployed = git('show', `${commit}:${file}`);
    const ours = await readFile(new URL(file, root)).catch(() => null);
    if (!ours?.equals(deployed)) changed.set(`/${file.slice('src/'.length)}`, deployed);
  }
  return changed;
}

test('a seven installed from main’s build loads this build’s BIOS page under main’s worker and reaches the UI', async (t) => {
  const main = mainBuild();
  const changed = await differing(main);
  t.diagnostic(`main ${main.commit.slice(0, 8)}, ${changed.size} files differ`);
  const page = await chrome.page(t);
  for (const [path, body] of changed) chrome.overrides.set(path, body);
  chrome.overrides.set(CATALOG, '{}\n');
  await boot(page, undefined, { tools: false });
  const installed = await page.evaluate(
    () => navigator.serviceWorker.controller?.scriptURL ?? null
  );
  assert.equal(installed, new URL('sw.js', chrome.url).href);
  chrome.overrides.clear();
  chrome.overrides.set(CATALOG, '{}\n');
  chrome.overrides.set(...RELEASE);

  const bios = await watch(page);
  const mark = page.responses.length;
  await boot(page);
  const refused = page.responses
    .slice(mark)
    .filter((response) => response.status >= 400)
    .map((response) => `${response.status} ${new URL(response.url).pathname}`);
  assert.deepEqual(refused, []);
  const attestations = registry.asked.filter((url) => ATTESTATION.test(url));
  assert.deepEqual(attestations, []);
  assert.deepEqual(bios.states(), booted);
  assert.deepEqual(page.errors, []);
});
