import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { scanImports } from '../../src/sw/scan.js';
import { seedFiles as installed, seedPlan } from './seed.mjs';

const src = new URL('../../src/', import.meta.url);
const seed = new URL('seed/', src);
const aliased = new Set(['manifest.json', 'favicon.svg']);

function local(specifier, from) {
  if (specifier.startsWith('/os/')) return specifier.slice('/os/'.length);
  if (!specifier.startsWith('.')) return null;
  return new URL(specifier, new URL(from, 'https://seed.test/os/')).pathname.slice('/os/'.length);
}

test('the BIOS installs every file in src/seed, and nothing else', async () => {
  const found = await readdir(seed, { recursive: true, withFileTypes: true });
  const files = found
    .filter((entry) => entry.isFile())
    .map((entry) => relative(fileURLToPath(seed), join(entry.parentPath, entry.name)));
  assert.deepEqual((await installed()).sort(), files.sort());
});

test('every page, script and import the seed reaches is installed with it', async () => {
  const plan = await seedPlan();
  const files = new Set(plan.files);
  const pages = (await readdir(seed)).filter((name) => name.endsWith('.html'));
  const queue = [];
  for (const page of pages) {
    const html = await readFile(new URL(page, seed), 'utf8');
    for (const [, target] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const name = local(target.startsWith('/') ? target : `./${target}`, page);
      if (name && !aliased.has(name)) queue.push([name, page]);
    }
  }
  const seen = new Set();
  while (queue.length) {
    const [name, from] = queue.shift();
    assert.ok(files.has(name), `${from} reaches os/${name}, which src/bios.js does not install`);
    if (seen.has(name) || !name.endsWith('.js')) continue;
    seen.add(name);
    const source = new URL(plan.sources[name] ?? name, seed);
    for (const { value } of scanImports(await readFile(source, 'utf8'))) {
      const target = local(value, name);
      if (target) queue.push([target, name]);
    }
  }
  assert.ok(seen.has('os.js'));
  assert.ok(seen.has('loopback.js'));
});
