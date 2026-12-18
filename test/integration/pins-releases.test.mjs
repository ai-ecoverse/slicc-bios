import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { EXCEPTIONS, lockedGated, read, SERVED } from './pins-fixture.mjs';

const served = (name) => readFile(new URL(name, SERVED), 'utf8');

test('the runtime union (certs.json and every lockfile seven ships, Tailscale and the catalog projects included) covers every gated pin with its integrity', async (t) => {
  const { certifiedSet } = await import('../../src/seed/layer.js');
  const certified = await certifiedSet(served);
  const found = await lockedGated();
  assert.ok(found.size >= 15, `found ${found.size} gated packages`);
  const missing = [...found]
    .filter(([key, [, integrity]]) => certified[key]?.integrity !== integrity)
    .map(([key, [file]]) => `${file} ${key}`);
  assert.deepEqual(missing, [], 'neither in src/packages/certs.json nor in a lockfile seven ships');
  const certs = JSON.parse(await read('certs.json'));
  for (const [key, entry] of Object.entries(certs)) {
    assert.match(key, /^@ai-ecoverse\/[\w.-]+@\d+\.\d+\.\d+(-[\w.-]+)?$/, key);
    assert.match(entry.integrity, /^sha512-/, key);
    if (entry.sha256) assert.match(entry.sha256, /^[0-9a-f]{64}$/, key);
    if ('exception' in entry) assert.match(entry.exception, /\(homescoop#\d+/, key);
  }
  t.diagnostic(`pins: PASS ${found.size} packages`);
});

test("a user's gated version is untested unless certs.json or seven's own lockfiles carry it with that integrity", async () => {
  const { untested } = await import('../../src/seed/layer.js');
  const lock = (rows) =>
    `lockfileVersion: '9.0'\n\npackages:\n\n${rows.map(([key, integrity]) => `  '${key}':\n    resolution: {integrity: ${integrity}}\n`).join('\n')}`;
  const files = {
    'packages/certs.json': JSON.stringify({
      '@ai-ecoverse/wasm-a@1.0.0': { integrity: 'sha512-a' },
    }),
    'packages/pnpm-lock.yaml': lock([['@ai-ecoverse/wasm-b@2.0.0', 'sha512-b']]),
    'packages/package-lock.json': JSON.stringify({
      packages: {
        '': {},
        'node_modules/@ai-ecoverse/wasm-c': { version: '3.0.0', integrity: 'sha512-c' },
      },
    }),
  };
  const { certifiedSet } = await import('../../src/seed/layer.js');
  const certs = () =>
    certifiedSet(async (name) => {
      if (!(name in files)) throw new Error(`404 ${name}`);
      return files[name];
    });
  const user = lock([
    ['@ai-ecoverse/wasm-a@1.0.0', 'sha512-a'],
    ['@ai-ecoverse/wasm-b@2.0.0', 'sha512-b'],
    ['@ai-ecoverse/wasm-c@3.0.0', 'sha512-c'],
    ['@ai-ecoverse/wasm-b@2.0.1', 'sha512-b1'],
    ['@ai-ecoverse/wasm-c@3.0.0-x', 'sha512-other'],
  ]);
  assert.deepEqual(
    await untested(
      user,
      lock([]),
      certs,
      async () => new Set(),
      async () => []
    ),
    ['@ai-ecoverse/wasm-b@2.0.1', '@ai-ecoverse/wasm-c@3.0.0-x']
  );
  const swapped = lock([['@ai-ecoverse/wasm-b@2.0.0', 'sha512-forged']]);
  assert.deepEqual(
    await untested(
      swapped,
      lock([]),
      certs,
      async () => new Set(),
      async () => []
    ),
    ['@ai-ecoverse/wasm-b@2.0.0'],
    'the same version with other bytes is untested'
  );
});

test('every test run keeps slicc-cdp off 127.0.0.1:9222-9229', async () => {
  const harness = await readFile(
    new URL('../../test/integration/chrome.mjs', import.meta.url),
    'utf8'
  );
  assert.match(harness, /^env\.SLICC_CDP_PORTS \?\?= '9300-9309';$/m);
});

test("the bundled copy of homescoop's certification exceptions is byte for byte homescoop's at the pinned commit", async () => {
  const { repo, path, ref } = EXCEPTIONS;
  assert.match(ref, /^[0-9a-f]{40}$/);
  const bundled = await read('optional/exceptions.json');
  const url = `https://raw.githubusercontent.com/${repo}/${ref}/${path}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  assert.equal(response.status, 200, url);
  assert.equal(
    bundled,
    await response.text(),
    `bump src/packages/optional/exceptions.json to ${url}`
  );
  const { exceptionsOf } = await import('../../src/seed/packages.js');
  assert.ok(exceptionsOf(JSON.parse(bundled))?.length > 10, 'and the page reads it as schema 1');
});

test('the base set pins exactly what UI boot and the agent install need, and every other tool is in tools.json, first the ones the agent reaches for, and pinned nowhere', async () => {
  const base = Object.keys(JSON.parse(await read('package.json')).dependencies).sort();
  assert.deepEqual(base, [
    '@ai-ecoverse/slicc-audio',
    '@ai-ecoverse/slicc-browsers',
    '@ai-ecoverse/slicc-capture',
    '@ai-ecoverse/slicc-devices',
    '@ai-ecoverse/slicc-kernel',
    '@ai-ecoverse/slicc-spectrum',
    '@ai-ecoverse/slicc-webcomponents',
    '@ai-ecoverse/wasi-fnox',
    '@ai-ecoverse/wasi-pnpm',
    '@ai-ecoverse/wasm-bash',
    '@ai-ecoverse/wasm-coreutils',
    '@ai-ecoverse/wasm-findutils',
    '@ai-ecoverse/wasm-tls-engine',
  ]);
  const lock = JSON.parse(await read('package-lock.json'));
  const browsers = 'node_modules/@ai-ecoverse/slicc-browsers';
  const ws = `${browsers}/node_modules/ws`;
  assert.deepEqual(
    Object.entries(lock.packages)
      .filter(([, entry]) => !entry.optional && entry.dependencies?.ws)
      .map(([path, entry]) => [path, entry.version, entry.dependencies.ws]),
    [[browsers, '1.83.4', '8.23.2']]
  );
  assert.equal(lock.packages[ws]?.version, '8.23.2');
  const needed = new Set();
  const need = (name) => {
    if (needed.has(name)) return;
    needed.add(name);
    for (const dep of Object.keys(lock.packages[`node_modules/${name}`]?.dependencies ?? {}))
      need(dep);
  };
  for (const name of base) need(name);
  assert.deepEqual(
    [...needed].filter((name) => !base.includes(name)).sort(),
    ['atob-lite', 'esptool-js', 'pako', 'ws'],
    'only esptool and the slicc-browsers fixture dependency are in the base install'
  );
  assert.deepEqual(
    Object.entries(lock.packages)
      .filter(([path, entry]) => path && !entry.optional)
      .map(([path]) => path)
      .map((path) => path.split('node_modules/').at(-1))
      .sort(),
    [...needed].sort()
  );
  const tools = JSON.parse(await read('tools.json'));
  assert.equal(Object.keys(tools).length, 23);
  assert.deepEqual(
    Object.entries(tools)
      .filter(([, entry]) => entry.first)
      .map(([name]) => name.split('/').at(-1)),
    [
      'wasm-grep',
      'wasm-sed',
      'wasm-curl',
      'wasm-tar',
      'wasm-gzip',
      'wasm-jq',
      'wasi-ripgrep',
      'wasm-ncurses-utils',
    ]
  );
  const pnpmLock = await read('pnpm-lock.yaml');
  for (const name of Object.keys(tools)) {
    assert.ok(!base.includes(name), name);
    assert.ok(!pnpmLock.includes(`${name}@`), `${name} is out of pnpm-lock.yaml`);
  }
  const ids = Object.values(tools).map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length, 'tool ids are unique');
});
