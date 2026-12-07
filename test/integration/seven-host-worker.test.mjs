import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { init, parse } from 'es-module-lexer';
import { publishBranch } from '../../edge/publish.mjs';
import { appendLog, openIntegrity } from '../../src/sw/integrity.js';
import { BROWSERS, LOCK_CACHE, lockKey, lockPin, releaseLock } from '../../src/sw/lock.js';
import { intercept } from '../../src/sw/register.js';
import { AGENT, AGENT_REFUSED, MCP_CALLBACK } from '../../src/sw/seven-agent.js';
import { eventually } from './bios.mjs';
import { seedPlan } from './seed.mjs';
import {
  assertWorkerProbeRecorded,
  checkOfflineObservation,
  errorsOf,
  frontRequestsSince,
  observeNetwork,
  offlineRestart,
  recordFrontRequest,
  serveUntilDisposed,
  watchVersions,
  workerPath,
} from './seven-host-observation.mjs';

const LOCK = JSON.parse(
  readFileSync(new URL('../../src/packages/package-lock.json', import.meta.url))
);
const CATALOG = `/${BROWSERS}/catalog.json`;
const SRC = new URL('../../src/', import.meta.url);
const POLICY_MODULES = ['sw/seven-rule.js', 'sw/seven-agent.js'];
const PATH = `${AGENT}node_modules/@ai-ecoverse/slicc-agent/dist/oauth/mcp-callback.html`;
const ASSET = `${AGENT}asset.html`;
const ROUTES = [MCP_CALLBACK, PATH, ASSET];
const SLASH_ROUTES = [
  '//opt/agent/asset.html',
  '/opt//agent/asset.html',
  '/opt/agent//asset.html',
  '//oauth/mcp-callback',
];
const UNAVAILABLE = 'sw: seven’s policy is unavailable. Reload through the BIOS.\n';
const SCRIPT = 'https://seven.sliccy.ai/sw.js';
const OTHER_PIN = `sha512-${Buffer.alloc(64, 123).toString('base64')}`;
const OTHER_LOCK = { packages: { [BROWSERS]: { integrity: OTHER_PIN } } };
const NEXT_PIN = `sha512-${Buffer.alloc(64, 124).toString('base64')}`;
const good = JSON.stringify(catalog);
const stale = JSON.stringify({
  ...catalog,
  seven: {
    ...catalog.seven,
    excludedLabels: catalog.seven.excludedLabels.filter((label) => label !== 'lease-pilot'),
  },
});
const hash = (text) => createHash('sha256').update(text).digest('hex');
const hashInCallOrder = (t) =>
  t.mock.method(crypto.subtle, 'digest', async (algorithm, bytes) => {
    assert.equal(algorithm, 'SHA-256');
    const view = ArrayBuffer.isView(bytes) ? bytes : new Uint8Array(bytes);
    return Uint8Array.from(createHash('sha256').update(view).digest()).buffer;
  });

const nativeLocks = navigator.locks;
const files = new Map();
const modified = new Map();
let packageLocks = 0;
let writerLocks = 0;
const entries = new Map();
const cache = {
  match: async (url) => entries.get(url)?.clone(),
  put: async (url, response) => entries.set(url, response.clone()),
  delete: async (url) => entries.delete(url),
};
globalThis.caches = {
  open: async (name) => {
    assert.equal(name, LOCK_CACHE);
    return cache;
  },
};
const directory = (path = '') => ({
  getDirectoryHandle: async (name) => directory(`${path}/${name}`),
  getFileHandle: async (name) => ({
    createWritable: async () => ({
      seek: async () => {},
      write: async (bytes) => files.set(`${path}/${name}`, Buffer.from(bytes)),
      close: async () => {},
    }),
    getFile: async () => {
      const text = files.get(`${path}/${name}`);
      if (text === undefined) throw new DOMException(name, 'NotFoundError');
      return new File([text], name, { lastModified: modified.get(`${path}/${name}`) ?? 1 });
    },
  }),
});
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    storage: { getDirectory: async () => directory() },
    locks: {
      query: async () => ({}),
      async request(name, { mode, signal }, read) {
        if (name === 'slicc-storage-writers') {
          assert.equal(mode, 'shared');
          writerLocks += 1;
          return read();
        }
        assert.equal(name, 'slicc-packages');
        assert.equal(mode, 'shared');
        signal.throwIfAborted();
        packageLocks += 1;
        return read();
      },
    },
  },
});

let responseLock = LOCK;
let network = [];
globalThis.fetch = async (url, options) => {
  network.push(String(url));
  assert.ok(new URL(url).pathname.endsWith('/packages/package-lock.json'));
  assert.equal(options.cache, 'no-cache');
  assert.equal(options.mode, 'same-origin');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  if (responseLock instanceof Error) throw responseLock;
  if (responseLock instanceof Response) return responseLock.clone();
  return Response.json(responseLock);
};
const ledger = await openIntegrity();
let instance = 0;

async function installCatalog(
  text = good,
  integrity = LOCK.packages[BROWSERS].integrity,
  source = BROWSERS
) {
  files.set(CATALOG, text);
  await ledger.record(
    source,
    [{ path: CATALOG, size: Buffer.byteLength(text), sha256: hash(text) }],
    integrity
  );
}

async function worker(script = SCRIPT) {
  const listeners = new Map();
  const changes = [];
  const self = {
    location: new URL(script),
    registration: { scope: `${new URL(script).origin}/`, addEventListener() {} },
    addEventListener: (type, listener) =>
      listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    skipWaiting: async () => changes.push('skip waiting'),
    clients: { claim: async () => changes.push('claim') },
  };
  globalThis.self = self;
  const url = new URL('../../src/sw.js', import.meta.url);
  url.searchParams.set('worker', String(++instance));
  await import(url.href);
  function event(type, properties = {}) {
    globalThis.self = self;
    const result = [];
    const accept = (promise) => result.push(promise);
    for (const listener of listeners.get(type))
      listener({ ...properties, waitUntil: accept, respondWith: accept });
    return Promise.all(result);
  }
  return {
    changes,
    install: () => event('install'),
    activate: () => event('activate'),
    async request(path, extra = {}) {
      const url = new URL(script);
      url.pathname = path;
      url.search = '';
      const [response] = await event('fetch', {
        request: new Request(url),
        ...extra,
      });
      return { status: response.status, body: await response.text() };
    },
  };
}

async function start(script) {
  const running = await worker(script);
  await running.install();
  await running.activate();
  return running;
}

const pointer = async (name, script = SCRIPT) => (await cache.match(lockKey(script, name)))?.json();
const savePointer = (name, value, script = SCRIPT) =>
  cache.put(lockKey(script, name), Response.json(value));

async function denied(running) {
  for (const path of ROUTES)
    assert.deepEqual(await running.request(path), { status: 503, body: UNAVAILABLE }, path);
}

async function serves(running) {
  for (const path of ROUTES) {
    assert.deepEqual(
      await running.request(path),
      { status: 200, body: path === ASSET ? 'agent asset' : 'agent callback' },
      path
    );
  }
}

function reset() {
  entries.clear();
  modified.clear();
  packageLocks = 0;
  responseLock = LOCK;
  network = [];
  files.set(PATH, 'agent callback');
  files.set(ASSET, 'agent asset');
  return installCatalog();
}

test('the installed worker derives the pin from the release lock at its own URL', async () => {
  await reset();
  assert.equal(lockPin(LOCK), LOCK.packages[BROWSERS].integrity);
  const running = await start('https://seven.sliccy.ai/7/sw.js?afresh');
  assert.deepEqual(network, ['https://seven.sliccy.ai/7/packages/package-lock.json']);
  assert.equal(
    await releaseLock('https://seven.sliccy.ai/7/sw.js?afresh').pin(),
    LOCK.packages[BROWSERS].integrity
  );
  await serves(running);
  responseLock = OTHER_LOCK;
  await installCatalog(good, OTHER_PIN);
  const next = await start(SCRIPT);
  assert.equal(await releaseLock(SCRIPT).pin(), OTHER_PIN);
  await serves(next);
});

test('the worker refuses a stale package with an internally valid catalog and ledger', async () => {
  await reset();
  const running = await start('https://lease-pilot.sliccy.ai/sw.js');
  await installCatalog(stale, OTHER_PIN);
  responseLock = { packages: { [BROWSERS]: { integrity: NEXT_PIN } } };
  const before = network.length;
  await denied(running);
  await denied(running);
  assert.equal(
    network.length - before,
    1,
    'a repeatedly refused installed integrity reuses the fresh comparison'
  );
  assert.equal(await releaseLock('https://lease-pilot.sliccy.ai/sw.js').pin(), lockPin(LOCK));
  await installCatalog(good);
  for (const path of ROUTES) {
    assert.deepEqual(await running.request(path), { status: 403, body: `${AGENT_REFUSED}\n` });
  }
});

test('the worker refuses warm catalog read, digest and parse failures and serves again after repair', async () => {
  await reset();
  const running = await start();
  await serves(running);
  files.delete(CATALOG);
  await denied(running);
  files.set(CATALOG, good.replace('lease-pilot', 'lease-pilox'));
  await denied(running);
  await installCatalog('{invalid');
  await denied(running);
  await installCatalog(good, LOCK.packages[BROWSERS].integrity, 'unexpected source');
  await denied(running);
  await installCatalog();
  await serves(running);
});

test('agent routes with extra slashes return 403 on an excluded host', async (t) => {
  await reset();
  const running = await start('https://lease-pilot.sliccy.ai/sw.js');
  for (const path of SLASH_ROUTES) {
    await t.test(path, async () => {
      assert.deepEqual(await running.request(path), { status: 403, body: `${AGENT_REFUSED}\n` });
    });
  }
});

test('agent routes with extra slashes return 503 when policy is unavailable', async (t) => {
  await reset();
  const running = await start();
  files.delete(CATALOG);
  for (const path of SLASH_ROUTES) {
    await t.test(path, async () => {
      assert.deepEqual(await running.request(path), { status: 503, body: UNAVAILABLE });
    });
  }
});

test('a seven host serves the agent directory index', async () => {
  await reset();
  const running = await start();
  files.set(`${AGENT}index.html`, 'agent index');
  assert.deepEqual(await running.request(AGENT), { status: 200, body: 'agent index' });
});

test('steady-state agent requests use zero lockfile fetches and zero package locks, even after an offline restart', async () => {
  await reset();
  const running = await start();
  network.length = 0;
  await serves(running);
  await serves(running);
  responseLock = new TypeError('offline');
  await serves(await worker());
  assert.deepEqual(network, []);
  assert.equal(packageLocks, 0);
});

test('a changed catalog file identity discards its verified SHA-256 memo', async (t) => {
  await reset();
  const running = await start();
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let hashedCatalog = 0;
  t.mock.method(crypto.subtle, 'digest', (algorithm, bytes) => {
    if (new TextDecoder().decode(bytes) === good) hashedCatalog += 1;
    return digest(algorithm, bytes);
  });
  await serves(running);
  await serves(running);
  assert.equal(hashedCatalog, 1, 'the same exact file snapshot reuses verification');
  modified.set(CATALOG, 2);
  await serves(running);
  assert.equal(hashedCatalog, 2, 'a new file identity requires a new SHA-256');
  files.set(CATALOG, good.replace('lease-pilot', 'lease-pilox'));
  await denied(running);
});

test('two package bumps serve before and after installation and advance only on a matching catalog', async (t) => {
  hashInCallOrder(t);
  await reset();
  const running = await start();
  const active = await pointer('active');
  const original = LOCK.packages[BROWSERS].integrity;
  const last = () => releaseLock(SCRIPT).pin();
  for (const [before, pin] of [
    [original, OTHER_PIN],
    [OTHER_PIN, NEXT_PIN],
  ]) {
    responseLock = { packages: { [BROWSERS]: { integrity: pin } } };
    await serves(running);
    assert.equal(await last(), before, 'the fresh lock alone cannot advance the pin');
    await installCatalog(good, pin);
    files.set(CATALOG, good.replace('lease-pilot', 'lease-pilox'));
    await denied(running);
    assert.equal(await last(), before, 'a failed catalog digest cannot advance the pin');
    files.set(CATALOG, good);
    const fetches = network.length;
    const locks = packageLocks;
    await Promise.all([serves(running), serves(running), serves(running)]);
    assert.equal(
      network.length - fetches,
      1,
      'concurrent requests share one fresh read for the installed package'
    );
    assert.equal(packageLocks - locks, 1, 'concurrent requests share one package lock');
    assert.equal(await last(), pin);
    assert.deepEqual(await pointer('active'), active);
  }
  responseLock = new Response('', { status: 503 });
  await serves(await worker());
  const key = lockKey(SCRIPT, `validated-${active.id}`);
  const saved = await cache.match(key);
  responseLock = { packages: { [BROWSERS]: { integrity: NEXT_PIN } } };
  await cache.put(key, Response.json({ ...(await saved.clone().json()), pin: OTHER_PIN }));
  await denied(await worker());
  await cache.put(key, new Response('{invalid'));
  await denied(await worker());
  await cache.put(key, saved);
  await serves(await worker());
});

test('an installed package recovers on the next request after a transient lock failure', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const failures = [
    new TypeError('offline'),
    new DOMException('lockfile request timed out', 'TimeoutError'),
    LOCK,
  ];
  for (const failure of failures) {
    await reset();
    const running = await start();
    await installCatalog(good, OTHER_PIN);
    responseLock = failure;
    network.length = 0;

    await Promise.all([denied(running), denied(running)]);
    assert.equal(network.length, 1, 'one read is in flight after the install');
    assert.equal(await releaseLock(SCRIPT).pin(), lockPin(LOCK));
    responseLock = OTHER_LOCK;
    now += 29_999;
    await denied(running);
    assert.equal(network.length, 1, '30-second backoff prevents a read');

    now += 1;
    await Promise.all([serves(running), serves(running), serves(running)]);
    assert.equal(network.length, 2, 'the next request retries once, across concurrent callers');
    assert.equal(await releaseLock(SCRIPT).pin(), OTHER_PIN);
    now += 120_000;
    responseLock = new TypeError('offline again');
    await serves(running);
    assert.equal(network.length, 2, 'the promoted pin serves without another lockfile read');
  }
});

test('persistent lock mismatch stays refused and retries once per capped window', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  await reset();
  const running = await start();
  await installCatalog(good, OTHER_PIN);
  responseLock = { packages: { [BROWSERS]: { integrity: NEXT_PIN } } };
  network.length = 0;
  await denied(running);
  let reads = 1;
  for (const window of [30_000, 120_000, 120_000, 120_000]) {
    now += window - 1;
    await Promise.all([denied(running), denied(running)]);
    assert.equal(network.length, reads);
    now += 1;
    await Promise.all([denied(running), denied(running)]);
    assert.equal(network.length, ++reads);
    assert.equal(await releaseLock(SCRIPT).pin(), lockPin(LOCK), 'a mismatch never promotes');
  }
  await installCatalog(good, NEXT_PIN);
  await Promise.all([serves(running), serves(running)]);
  assert.equal(network.length, reads + 1, 'a different installed integrity resets the backoff');
  assert.equal(await releaseLock(SCRIPT).pin(), NEXT_PIN);
});

test('an agent request waits for the package writer before verifying newly installed bytes', async (t) => {
  await reset();
  const running = await start();
  const waiting = Promise.withResolvers();
  const written = Promise.withResolvers();
  files.set(CATALOG, good.replace('lease-pilot', 'lease-pilox'));
  t.mock.method(navigator.locks, 'request', async (name, { mode }, read) => {
    if (name === 'slicc-storage-writers') return read();
    assert.equal(name, 'slicc-packages');
    assert.equal(mode, 'shared');
    waiting.resolve();
    await written.promise;
    return read();
  });
  const reply = running.request(MCP_CALLBACK);
  try {
    const waited = await Promise.race([waiting.promise.then(() => true), reply.then(() => false)]);
    assert.equal(waited, true, 'an unverified catalog enters the slow path');
    responseLock = OTHER_LOCK;
    await installCatalog(good, OTHER_PIN);
  } finally {
    written.resolve();
  }
  assert.deepEqual(await reply, { status: 200, body: 'agent callback' });
});

test('a waiting worker stages its own copy and only the active pointer serves requests', async () => {
  await reset();
  const first = await start();
  const previous = await pointer('active');
  responseLock = OTHER_LOCK;
  await (await worker()).install();
  const next = await pointer('staged');
  assert.notEqual(next.id, previous.id);
  assert.deepEqual(await pointer('active'), previous);
  await serves(first);
  await serves(await worker());
});

test('a failed worker install stores no unvalidated pin and keeps the active copy and pointer', async () => {
  await reset();
  await start();
  const previous = await pointer('active');
  const keys = [...entries.keys()];
  for (const broken of [
    new TypeError('offline'),
    new Response('', { status: 404 }),
    new Response('{invalid'),
    {},
    { packages: { [BROWSERS]: { integrity: 'wrong' } } },
  ]) {
    responseLock = broken;
    const next = await worker();
    await assert.rejects(next.install());
    assert.deepEqual(next.changes, []);
    assert.deepEqual([...entries.keys()], keys);
    assert.deepEqual(await pointer('active'), previous);
    await serves(await worker());
  }
});

test('after a waiting worker restarts it activates only its freshly staged copy', async () => {
  await reset();
  await start();
  const previous = await pointer('active');
  responseLock = OTHER_LOCK;
  await (await worker()).install();
  const staged = await pointer('staged');
  const next = await worker();
  responseLock = new TypeError('offline');
  await next.activate();
  assert.deepEqual(next.changes, ['claim']);
  assert.deepEqual(await pointer('active'), staged);
  assert.equal(await cache.match(lockKey(SCRIPT, previous.id)), undefined);
  await installCatalog(good, OTHER_PIN);
  await serves(next);
  await serves(await worker());
});

test('activation revalidates the staged copy and preserves the old active pointer on failure', async () => {
  await reset();
  await start();
  const previous = await pointer('active');
  await (await worker()).install();
  const staged = await pointer('staged');
  await cache.put(lockKey(SCRIPT, staged.id), Response.json({ invalid: true }));
  const next = await worker();
  await assert.rejects(next.activate());
  assert.deepEqual(next.changes, []);
  assert.deepEqual(await pointer('active'), previous);
  assert.ok(await cache.match(lockKey(SCRIPT, previous.id)));
  await denied(await worker());
});

test('activation rejects both an abandoned staged ID and a previously activated ID', async () => {
  await reset();
  await start();
  const previous = await pointer('active');
  await (await worker()).install();
  const abandoned = await pointer('staged');
  const next = await worker();
  await next.install();
  assert.notEqual((await pointer('staged')).id, abandoned.id);
  await savePointer('staged', abandoned);
  await assert.rejects(next.activate());
  assert.deepEqual(await pointer('active'), previous);
  await savePointer('staged', previous);
  await assert.rejects((await worker()).activate());
  assert.deepEqual(await pointer('active'), previous);
});

test('a new release cannot use an old release’s lock after a failed install', async () => {
  await reset();
  await start();
  const previous = await pointer('active');
  const script = `${SCRIPT}?afresh`;
  const next = await worker(script);
  responseLock = new TypeError('offline');
  await assert.rejects(next.install());
  await savePointer('active', previous, script);
  await cache.put(lockKey(script, previous.id), await cache.match(lockKey(SCRIPT, previous.id)));
  await denied(await worker(script));
  await serves(await worker());
});

test('tampered, malformed, missing and foreign lock copies return a fixed 503 without hashes', async () => {
  await reset();
  await start();
  const running = await worker();
  await serves(running);
  const previous = await pointer('active');
  await cache.delete(lockKey(SCRIPT, 'active'));
  await denied(running);
  await savePointer('active', previous);
  await serves(running);
  const key = lockKey(SCRIPT, previous.id);
  const original = await cache.match(key);
  await cache.delete(key);
  await denied(running);
  await cache.put(key, original);
  await savePointer('active', { ...previous, id: crypto.randomUUID() });
  await denied(running);
  await savePointer('active', previous);
  for (const malformed of [
    JSON.stringify({ id: previous.id, script: SCRIPT, pin: OTHER_PIN }),
    JSON.stringify({ id: previous.id, script: SCRIPT }),
    JSON.stringify({ id: previous.id, script: SCRIPT, pin: ['invalid'] }),
    '{invalid',
  ]) {
    await cache.put(key, new Response(malformed));
    await denied(running);
  }
  for (const malformed of [
    JSON.stringify({ id: previous.id, script: SCRIPT }),
    JSON.stringify({ id: previous.id, script: SCRIPT, pin: ['invalid'] }),
    '{invalid',
  ]) {
    await cache.put(key, new Response(malformed));
    await savePointer('active', { ...previous, digest: hash(malformed) });
    await denied(running);
  }
  await savePointer('active', { ...previous, digest: 'unknown' });
  await denied(running);
  await cache.put(key, original);
  await savePointer('active', { ...previous, digest: '0'.repeat(64) });
  await denied(running);
  const invalidId = 'not-a-uuid';
  const invalidCopy = JSON.stringify({ id: invalidId, script: SCRIPT, pin: lockPin(LOCK) });
  await cache.put(lockKey(SCRIPT, invalidId), new Response(invalidCopy));
  await savePointer('active', { id: invalidId, digest: hash(invalidCopy) });
  await denied(running);
  await savePointer('active', previous);
  const adopted = await start();
  const active = await pointer('active');
  await savePointer('active', previous);
  await denied(adopted);
  await savePointer('active', active);
  await serves(adopted);
});

test('sw/integrity.js is the release stamp and the first module URL Chrome compares for #1022', async () => {
  await init;
  const origin = 'https://bios.test';
  const entry = new URL('/sw.js', origin);
  const graph = new Set();
  const queue = [entry];
  for (const url of queue) {
    if (graph.has(url.href)) continue;
    graph.add(url.href);
    const [imports] = parse(readFileSync(new URL('.' + url.pathname, SRC), 'utf8'));
    for (const imported of imports) {
      if (imported.d === -2) continue;
      assert.ok(
        imported.specifier,
        url.pathname + ' needs a literal import for the worker URL graph'
      );
      const dependency = new URL(imported.specifier, url);
      assert.equal(dependency.origin, origin, url.pathname + ' imports a worker module off-origin');
      queue.push(dependency);
    }
  }
  graph.delete(entry.href);
  const urls = [...graph].sort().map((url) => url.slice(origin.length));
  assert.equal(
    urls[0],
    '/sw/integrity.js',
    'sw/integrity.js is the per-release stamp and must be first in Chrome’s module URL comparison order for #1022. No worker import may sort before it.'
  );
  for (const name of POLICY_MODULES)
    assert.ok(urls.includes('/' + name), '/' + name + ' is in the BIOS worker inventory');
});

test('the published BIOS contains both Seven worker policy modules', async () => {
  const uploaded = new Map();
  let manifest;
  await publishBranch('bb/module-placement', {
    token: 'fixture',
    async fetcher(url, { method = 'GET', body } = {}) {
      const route = new URL(url).pathname;
      if (method === 'GET') return Response.json({ files: [] });
      if (route.endsWith('/manifest')) manifest = JSON.parse(body).files;
      else uploaded.set(route.split('/files/')[1], body);
      return Response.json({});
    },
  });
  for (const name of POLICY_MODULES) {
    assert.ok(manifest.includes(name), '/' + name + ' is in the BIOS publish set');
    assert.deepEqual(
      uploaded.get(name),
      readFileSync(new URL(name, SRC)),
      '/' + name + ' publishes its source bytes'
    );
  }
});

test('Seven pages still import /os/seven-rule.js and the BIOS inventories its /sw source', async () => {
  await init;
  const page = new URL('https://bios.test/os/seven-host.js');
  const [imports] = parse(readFileSync(new URL('seed/seven-host.js', SRC), 'utf8'));
  assert.ok(
    imports.some(
      ({ specifier }) =>
        specifier === './seven-rule.js' && new URL(specifier, page).pathname === '/os/seven-rule.js'
    ),
    'The page policy must still import /os/seven-rule.js'
  );
  const plan = await seedPlan();
  assert.ok(
    plan.files.includes('seven-rule.js'),
    '/os/seven-rule.js is in the BIOS seed inventory'
  );
  assert.equal(
    plan.sources['seven-rule.js'],
    '../sw/seven-rule.js',
    '/sw/seven-rule.js is the BIOS source for the installed rule'
  );
});

test('the installer records the SHA-256 of the published classifier in the /os ledger', async (t) => {
  const plan = await seedPlan();
  const from = new URL('seed/', SRC);
  const classifier = new URL('sw/seven-rule.js', SRC);
  const bytes = readFileSync(classifier);
  const dest = '/os/seven-rule.js';
  const fetches = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetches.push(url.href);
    return new Response(readFileSync(url));
  });
  globalThis.self = { location: new URL('installer.js', SRC) };
  await import('../../src/installer.js');
  const port = { postMessage() {} };
  self.onconnect({ ports: [port] });
  const install = async (args) => {
    const messages = [];
    port.postMessage = (message) => messages.push(message);
    await port.onmessage({ data: { op: 'install', id: 1, args } });
    assert.ok(messages.at(-1)?.result, JSON.stringify(messages.at(-1)));
  };
  const filesToCopy = plan.files.filter((name) => name === 'seven-rule.js');
  const writing = writerLocks;
  await install({
    from: from.href,
    to: 'os/',
    files: filesToCopy,
    sources: plan.sources,
    source: 'os',
  });
  assert.deepEqual(
    fetches,
    [classifier.href],
    'the installer reads the single /sw classifier source'
  );
  assert.equal(writerLocks - writing, 1, 'the install writes under the shared storage-writer lock');
  assert.deepEqual(files.get(dest), bytes, '/os/seven-rule.js contains the worker module bytes');
  assert.equal(
    (await ledger.lookup(dest))?.sha256,
    hash(bytes),
    '/os/seven-rule.js is verified against the /sw bytes'
  );
  await install({ from: from.href, to: 'plain/', files: ['seven-rule.js'] });
  assert.equal(fetches.at(-1), new URL('seven-rule.js', from).href);
});

test('a module-only update on an allowed host stays at /sw.js while it activates', async () => {
  await reset();
  await start();
  const replacement = await worker();
  await replacement.install();
  const previous = { scriptURL: SCRIPT, state: 'activated' };
  const next = { scriptURL: SCRIPT, state: 'activating' };
  const registration = {
    active: previous,
    async update() {
      registration.active = next;
    },
  };
  const attempted = [];
  const container = {
    getRegistration: async () => registration,
    register: async (url) => {
      attempted.push(url.href);
      return registration;
    },
  };

  await cache.put(lockKey(SCRIPT, 'activating'), new Response());
  await intercept(container, new URL(SCRIPT), '/');
  await intercept(container, new URL(SCRIPT), '/');
  assert.deepEqual(attempted.splice(0), [SCRIPT, SCRIPT]);

  await replacement.activate();
  next.state = 'activated';
  await intercept(container, new URL(SCRIPT), '/');
  assert.deepEqual(attempted.splice(0), [SCRIPT]);
  await serves(replacement);

  const activeKey = lockKey(SCRIPT, 'active');
  const saved = await cache.match(activeKey);
  await cache.put(activeKey, Response.json({ damaged: true }));
  registration.update = async () => {
    registration.active = { ...next };
  };
  await intercept(container, new URL(SCRIPT), '/');
  assert.deepEqual(attempted.splice(0), [SCRIPT]);

  const match = cache.match;
  cache.match = async (key) => {
    registration.active = { ...next, state: 'activating' };
    return match(key);
  };
  try {
    registration.update = async () => {};
    await intercept(container, new URL(SCRIPT), '/');
    assert.deepEqual(attempted, [SCRIPT]);
  } finally {
    cache.match = match;
    await cache.put(activeKey, saved);
  }
});

test('an activating worker with no record yet stays at /sw.js and an absent record never forces a fresh install', async () => {
  await reset();
  const activation = { scriptURL: SCRIPT, state: 'activating' };
  const registration = { active: activation, update: async () => {} };
  const attempted = [];
  const container = {
    getRegistration: async () => registration,
    register: async (url) => {
      attempted.push(url.href);
      return registration;
    },
  };
  await intercept(container, new URL(SCRIPT), '/');
  activation.state = 'activated';
  await intercept(container, new URL(SCRIPT), '/');
  await start();
  await ledger.forget(BROWSERS);
  await intercept(container, new URL(SCRIPT), '/');
  assert.deepEqual(attempted, [SCRIPT, SCRIPT, SCRIPT]);
});

test('BIOS refresh selects a fresh worker only for a definitively unusable active pin', async (t) => {
  await reset();
  await start();
  const attempted = [];
  const registration = {
    active: { scriptURL: SCRIPT, state: 'activated' },
    update: async () => {},
  };
  const container = {
    getRegistration: async () => registration,
    register: async (url) => {
      attempted.push(url.href);
      return registration;
    },
  };
  await intercept(container, new URL(SCRIPT), '/');
  assert.deepEqual(attempted.splice(0), [SCRIPT]);
  await installCatalog(good, OTHER_PIN);
  await intercept(container, new URL(SCRIPT), '/');
  assert.deepEqual(attempted.splice(0), [SCRIPT], 'a package mismatch does not re-register Seven');
  await installCatalog();
  const active = await pointer('active');
  await cache.delete(lockKey(SCRIPT, active.id));
  await intercept(container, new URL(SCRIPT), '/');
  assert.deepEqual(attempted.splice(0), [SCRIPT, `${SCRIPT}?afresh`]);
  await cache.put(lockKey(SCRIPT, 'active'), new Response('{malformed'));
  await intercept(container, new URL(SCRIPT), '/');
  assert.deepEqual(attempted.splice(0), [SCRIPT, `${SCRIPT}?afresh`]);
  t.mock.method(cache, 'match', async () => {
    throw new DOMException('storage interrupted', 'AbortError');
  });
  await intercept(container, new URL(SCRIPT), '/');
  assert.deepEqual(attempted, [SCRIPT]);
});

test('the ViewTransition filter retains a different message with the same prefix', () => {
  const prefix = 'InvalidStateError: Transition was aborted because of invalid state.';
  const different = `${prefix} Another transition failed`;
  assert.deepEqual(errorsOf({ errors: [`${prefix} ViewTransition opt-in disabled`, different] }), [
    different,
  ]);
});

test('boot traffic reports Network.enable rejection and a detach before enabling', async () => {
  let emit;
  const observation = observeNetwork({
    on: (listener) => {
      emit = listener;
    },
    send: async (method) => {
      assert.equal(method, 'Network.enable');
      throw new Error('enable failed');
    },
  });
  for (const sessionId of ['one', 'two']) {
    emit({
      method: 'Target.attachedToTarget',
      params: { sessionId, targetInfo: { type: 'service_worker', url: SCRIPT } },
    });
  }
  emit({ method: 'Target.detachedFromTarget', params: { sessionId: 'two' } });
  assert.deepEqual(await observation.failures(), [
    'service_worker one: enable failed',
    'service_worker two detached before enabling: enable failed',
  ]);
});

test('boot traffic refuses installer paths from the service worker with bios false', () => {
  const path = '/installer.js';
  const network = new Set(['/sw.js']);
  const installer = new Set([path]);
  assert.equal(workerPath(path, { network, installer, bios: false }), false);
  assert.equal(workerPath(path, { network, installer, bios: true }), true);
});

test('the front server refuses offline requests and counts the probe', async (t) => {
  const hits = [];
  const server = createServer((req, res) => {
    if (recordFrontRequest(hits, req, new URL(req.url, origin), origin)) return;
    res.writeHead(200).end('upstream');
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const path = '/offline-worker-probe';
  const since = { hits: hits.length };

  await t.test('the offline gate refuses the probe', async () => {
    const request = new Promise((resolve, reject) => {
      get(origin + path, { signal: AbortSignal.timeout(5000) }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).once('error', reject);
    });
    await assert.rejects(request, { code: 'ECONNRESET' });
  });
  await t.test('the front-server count includes the probe', () => {
    assertWorkerProbeRecorded(frontRequestsSince(hits, since, new URL(origin).host), path);
  });
});

function workerEvents() {
  const events = new EventEmitter();
  const cdp = {
    on: (listener) => {
      events.on('event', listener);
      return () => events.off('event', listener);
    },
  };
  const emit = (method, params) => events.emit('event', { method, params });
  const state = (runningStatus, targetId) => {
    const versions = [
      { versionId: '0', scriptURL: SCRIPT, status: 'activated', runningStatus, targetId },
    ];
    emit('ServiceWorker.workerVersionUpdated', { versions });
  };
  return { cdp, state, emit };
}

test('offline observation reports all failures and requires Seven service-worker observation', async (t) => {
  const origin = new URL(SCRIPT).origin;
  const setup = () => {
    const { cdp, emit } = workerEvents();
    cdp.send = async (method) => {
      assert.equal(method, 'Network.enable');
      throw new Error('enable failed');
    };
    const { failures } = observeNetwork(cdp);
    const attach = (sessionId, type, url) =>
      emit('Target.attachedToTarget', { sessionId, targetInfo: { type, url } });
    const evidence = [];
    return {
      attach,
      detach: (sessionId) => emit('Target.detachedFromTarget', { sessionId }),
      evidence,
      check: () =>
        checkOfflineObservation(failures, origin, (line) => evidence.push(JSON.parse(line))),
    };
  };

  await t.test('a Seven service-worker observation failure fails the offline check', async () => {
    const { attach, check, evidence } = setup();
    attach('seven', 'service_worker', SCRIPT);
    await assert.rejects(check, /Seven service-worker network observation failed/);
    assert.deepEqual(evidence, [{ observationFailures: ['service_worker seven: enable failed'] }]);
  });

  await t.test(
    'a dedicated worker detaching before Network.enable is logged and the offline check passes',
    async () => {
      const { attach, detach, check, evidence } = setup();
      attach('dedicated', 'worker', SCRIPT);
      detach('dedicated');
      attach('other', 'service_worker', 'https://elsewhere.example/sw.js');
      await check();
      assert.deepEqual(evidence, [
        {
          observationFailures: [
            'worker dedicated detached before enabling: enable failed',
            'service_worker other: enable failed',
          ],
        },
      ]);
    }
  );
});

test('a worker stop is seen when the worker stops and starts again before the waiter checks', async (t) => {
  const { cdp, state } = workerEvents();
  const versions = watchVersions(cdp, new URL(SCRIPT).origin, { timeout: 100 });
  t.after(versions.off);
  const timer = setTimeout(() => {}, 1000);
  t.after(() => clearTimeout(timer));
  state('running');
  const sent = [];
  const { versionId, since } = await versions.stop(
    async (method, params) => {
      sent.push([method, params]);
      state('stopping');
      state('stopped');
      state('starting');
      setImmediate(() => state('running'));
    },
    'activated',
    SCRIPT
  );
  await tick();
  assert.deepEqual(
    {
      versionId,
      sent,
      statuses: versions.transitions
        .slice(since.transitions)
        .map(({ runningStatus }) => runningStatus),
    },
    {
      versionId: '0',
      sent: [['ServiceWorker.stopWorker', { versionId: '0' }]],
      statuses: ['stopping', 'stopped', 'starting', 'running'],
    }
  );
});

test('an offline restart requires a fresh stop even when the worker is already stopped', async (t) => {
  const { cdp, state } = workerEvents();
  const versions = watchVersions(cdp, new URL(SCRIPT).origin, { timeout: 100 });
  t.after(versions.off);
  state('stopped');
  const sent = [];
  const { since } = await versions.stop(
    async (method, params) => {
      sent.push([method, params]);
      state('running');
      state('stopped');
    },
    'activated',
    SCRIPT,
    { fresh: true }
  );
  assert.deepEqual(sent, [['ServiceWorker.stopWorker', { versionId: '0' }]]);
  assert.deepEqual(
    versions.transitions.slice(since.transitions).map(({ runningStatus }) => runningStatus),
    ['running', 'stopped']
  );
});

test('the restarted worker has a Network-enabled session', async (t) => {
  for (const reattach of [false, true]) {
    await t.test(reattach ? 'on a replacement target' : 'on the retained target', async () => {
      const { cdp, state, emit } = workerEvents();
      cdp.send = async (method) => assert.equal(method, 'Network.enable');
      const observation = observeNetwork(cdp);
      const attach = (sessionId, targetId) =>
        emit('Target.attachedToTarget', {
          sessionId,
          targetInfo: { type: 'service_worker', url: SCRIPT, targetId },
        });
      const versions = watchVersions(cdp, new URL(SCRIPT).origin);
      attach('first session', 'first target');
      state('running', 'first target');
      assert.equal(await observation.workerSession('first target'), 'first session');

      const since = versions.mark();
      state('stopped');
      const target = reattach ? 'second target' : 'first target';
      state('running', target);
      const observedTarget = await versions.restartedTarget('0', since);
      const session = observation.workerSession(observedTarget);
      if (reattach) {
        emit('Target.detachedFromTarget', { sessionId: 'first session' });
        attach('second session', target);
      }
      assert.equal(await session, reattach ? 'second session' : 'first session');
      assert.deepEqual(await observation.failures(), []);
    });
  }
});

test('an offline restart is proven by its transitions, offline, with zero network requests for the agent routes', async (t) => {
  const restart = ['running', 'stopping', 'stopped', 'starting', 'running'];
  const proof = (runningStatuses, extra = {}) => ({
    versionId: '0',
    transitions: runningStatuses.map((runningStatus) => ({ versionId: '0', runningStatus })),
    online: false,
    network: [],
    routes: ROUTES,
    ...extra,
  });
  await t.test('a stop then a start, offline, with no network request passes', () => {
    offlineRestart(
      proof(restart, {
        network: [{ path: '/packages/package-lock.json', line: 'network GET lock' }],
      })
    );
  });
  await t.test('a worker that never stopped since the mark fails', () => {
    assert.throws(() => offlineRestart(proof(['running'])), /version 0 didn't stop and run again/);
  });
  await t.test('a worker that stopped but never ran again fails', () => {
    assert.throws(
      () => offlineRestart(proof(['running', 'stopping', 'stopped'])),
      /version 0 didn't stop and run again/
    );
  });
  await t.test('an online page fails', () => {
    assert.throws(() => offlineRestart(proof(restart, { online: true })), /the page was online/);
  });
  await t.test('a network request for an agent route fails and is named', () => {
    assert.throws(
      () =>
        offlineRestart(
          proof(restart, {
            network: [
              { path: MCP_CALLBACK, line: `network GET ${MCP_CALLBACK}` },
              { path: ASSET, line: `service_worker GET ${ASSET}` },
            ],
          })
        ),
      (error) =>
        error.message.startsWith('2 network requests for the agent routes') &&
        error.message.includes(`network GET ${MCP_CALLBACK}`) &&
        error.message.includes(`service_worker GET ${ASSET}`)
    );
  });
});

const RELEASED_FILES = { '/sw/integrity.js': 'integrity', '/sw/stubs.js': 'stubs' };
const PROBED_FILES = {
  '/sw/integrity.js': 'integrity\nexport const PROBE = 1;\n',
  '/sw/stubs.js': 'stubs probe',
};

function releaseContext() {
  const overrides = new Map([['/packages/agent/package.json', 'agent']]);
  const bytes = () =>
    JSON.stringify(
      Object.keys(RELEASED_FILES).map((path) => overrides.get(path) ?? RELEASED_FILES[path])
    );
  const seen = { installs: [], disposal: null };
  const open = (t) => {
    let active = bytes();
    const update = (when) => {
      const fetched = bytes();
      if (fetched !== active) seen.installs.push(when);
      active = fetched;
    };
    t.after(() => {
      update('disposal');
      seen.disposal = Object.fromEntries(overrides);
    });
    return { update };
  };
  return { overrides, open, seen };
}

test('a module release whose test body restores the served files has another worker installed by an update check while its browser context is disposed', async (t) => {
  const { overrides, open, seen } = releaseContext();
  await t.test('release', (t) => {
    const context = open(t);
    for (const [path, body] of Object.entries(PROBED_FILES)) overrides.set(path, body);
    try {
      context.update('release');
    } finally {
      for (const path of Object.keys(PROBED_FILES)) overrides.delete(path);
    }
  });
  assert.deepEqual(seen, {
    installs: ['release', 'disposal'],
    disposal: { '/packages/agent/package.json': 'agent' },
  });
});

test('serveUntilDisposed keeps a module release served until its browser context is disposed, so an update check then installs nothing, and removes only its own files after', async (t) => {
  const { overrides, open, seen } = releaseContext();
  await t.test('release', (t) => {
    const context = open(t);
    serveUntilDisposed(t, overrides, PROBED_FILES);
    context.update('release');
  });
  assert.deepEqual(
    { ...seen, after: Object.fromEntries(overrides) },
    {
      installs: ['release'],
      disposal: { '/packages/agent/package.json': 'agent', ...PROBED_FILES },
      after: { '/packages/agent/package.json': 'agent' },
    }
  );
});

test('the cutover census counts other windows and unknown shared workers, never the asker, the switchboard or the installer', async () => {
  await reset();
  const running = await start();
  const origin = new URL(SCRIPT).origin;
  const seven = [
    { id: 'asker', type: 'window', url: `${origin}/os/` },
    { id: 'board', type: 'sharedworker', url: `${origin}/os/switchboard-worker.js` },
    { id: 'installer', type: 'sharedworker', url: `${origin}/installer.js?v=1` },
    { id: 'kernel', type: 'worker', url: `${origin}/node_modules/kernel-worker.js` },
  ];
  let listed = seven;
  let enumerated = 0;
  const controlled = [
    seven[0],
    { id: 'outside', type: 'window', url: origin + '/elsewhere/' },
    { id: 'foreign', type: 'window', url: 'https://other.invalid/os/' },
  ];
  self.clients.matchAll = async (options) => {
    if (options.type === 'window' && !options.includeUncontrolled) return controlled;
    enumerated++;
    assert.deepEqual(options, { includeUncontrolled: true, type: 'all' });
    return listed;
  };
  try {
    assert.deepEqual(await running.request('/__slicc/clients', { clientId: 'asker' }), {
      status: 200,
      body: JSON.stringify({ windows: 0, shared: 0 }),
    });
    const nav = new Request(new URL('/__slicc/clients', SCRIPT));
    Object.defineProperty(nav, 'mode', { value: 'navigate' });
    for (const extra of [
      {},
      { resultingClientId: 'asker' },
      { clientId: 'asker', request: nav },
      { clientId: 'uncontrolled' },
      { clientId: 'outside' },
      { clientId: 'foreign' },
      { clientId: 'installer' },
    ]) {
      const { status, body } = await running.request('/__slicc/clients', extra);
      assert.equal(status, 403);
      assert.doesNotMatch(body, /windows|shared/);
    }
    assert.equal(enumerated, 1, 'rejected callers never enumerate the other clients');
    listed = [
      ...seven,
      { id: 'follower', type: 'window', url: `${origin}/os/` },
      { id: 'panel', type: 'window', url: `${origin}/os/index.html` },
      { id: 'odd', type: 'sharedworker', url: `${origin}/elsewhere-worker.js` },
    ];
    assert.deepEqual(await running.request('/__slicc/clients', { clientId: 'asker' }), {
      status: 200,
      body: JSON.stringify({ windows: 2, shared: 1 }),
    });
  } finally {
    delete self.clients.matchAll;
  }
});

test('an exclusive writer bars SW ledger open, tamper transactions and the matching log append', {
  timeout: 4000,
}, async (t) => {
  await reset();
  const running = await start();
  const name = 'slicc-storage-writers';
  const path = '/os/cutover-probe.js';
  const log = '/var/log/slicc/integrity.log';
  const original = 'original';
  files.set(path, 'changed');
  files.set(log, '');
  await ledger.record('cutover-probe', [{ path, size: original.length, sha256: hash(original) }]);
  await ledger.bump('os');
  self.clients.matchAll = async () => [];
  const open = indexedDB.open.bind(indexedDB);
  let opens = 0;
  t.mock.method(indexedDB, 'open', (...args) => {
    opens++;
    return open(...args);
  });
  let entered = false;
  let requested = 0;
  t.mock.method(navigator.locks, 'request', (lock, options, task) => {
    assert.equal(lock, name);
    requested++;
    return nativeLocks.request(lock, options, async () => {
      entered = true;
      try {
        return await task();
      } finally {
        entered = false;
      }
    });
  });
  const put = IDBObjectStore.prototype.put;
  const transactions = [];
  t.mock.method(IDBObjectStore.prototype, 'put', function (...args) {
    if (this.name === 'tampered') {
      assert.ok(entered, 'tamper put without a writer hold');
      this.transaction.addEventListener('complete', () => transactions.push(entered));
    }
    return put.apply(this, args);
  });
  async function exclusive() {
    const release = Promise.withResolvers();
    const granted = Promise.withResolvers();
    void nativeLocks.request(name, () => {
      granted.resolve();
      return release.promise;
    });
    await granted.promise;
    return release.resolve;
  }
  let release = await exclusive();
  try {
    const status = running.request('/__slicc/integrity');
    await eventually(() => assert.ok(requested, 'the ledger open requested writer admission'));
    assert.equal(opens, 0, 'no open or upgrade under exclusion');
    release();
    assert.equal((await status).status, 200);
    assert.ok(opens > 0);
    let blocked = false;
    t.mock.method(navigator.locks, 'query', async () => {
      release = await exclusive();
      blocked = true;
      return nativeLocks.query();
    });
    const before = requested;
    const reply = running.request(path);
    await eventually(() =>
      assert.ok(blocked && requested >= before + 2, 'tamper requested admission after the check')
    );
    assert.ok(!(await ledger.status()).changed.includes(path));
    assert.equal(files.get(log), '');
    release();
    assert.equal((await reply).status, 500);
    assert.deepEqual(transactions, [true], 'the hold lasted through transaction completion');
    assert.ok((await ledger.status()).changed.includes(path));
    assert.match(String(files.get(log)), /"event":"changed","path":"\/os\/cutover-probe\.js"/);
  } finally {
    release();
    delete self.clients.matchAll;
    files.delete(path);
    files.delete(log);
    await ledger.forget('cutover-probe');
  }
});

test('a missing file that already needed repair records stopped and appends its log', async () => {
  await reset();
  const running = await start();
  const path = '/os/removed-cutover-probe.js';
  const log = '/var/log/slicc/integrity.log';
  files.set(log, '');
  self.clients.matchAll = async () => [];
  try {
    await ledger.record('missing-probe', [{ path, size: 1, sha256: hash('x') }]);
    await ledger.tamper(path, { expected: hash('x') });
    await ledger.heal(path);
    assert.equal((await running.request(path)).status, 500);
    assert.match(String(files.get(log)), /"event":"stopped"/);
    const before = writerLocks;
    await appendLog(directory(), { event: 'changed', path });
    assert.equal(writerLocks, before + 1, 'the standalone log entry point also acquires admission');
  } finally {
    delete self.clients.matchAll;
    files.delete(log);
    await ledger.forget('missing-probe');
  }
});

test('refreshing a changed agent catalog holds the storage writer before the package lock and through the tamper transaction', async (t) => {
  await reset();
  const running = await start();
  files.set(CATALOG, good.replace('lease-pilot', 'lease-pilox'));
  const stack = [];
  const completed = [];
  t.mock.method(navigator.locks, 'request', async (name, options, task) => {
    if (name === 'slicc-packages') assert.deepEqual(stack, ['slicc-storage-writers']);
    stack.push(name);
    try {
      return await task();
    } finally {
      assert.equal(stack.pop(), name);
    }
  });
  const tx = IDBDatabase.prototype.transaction;
  t.mock.method(IDBDatabase.prototype, 'transaction', function (stores, mode, ...args) {
    const made = tx.call(this, stores, mode, ...args);
    if (stores === 'tampered' && mode === 'readwrite') {
      made.addEventListener('complete', () => completed.push([...stack]));
    }
    return made;
  });
  assert.equal((await running.request(MCP_CALLBACK)).status, 503);
  assert.deepEqual(completed, [['slicc-storage-writers', 'slicc-packages']]);
});

test('a failed installer ledger open is reported without caching the failed connection', async (t) => {
  globalThis.self = { location: new URL('installer.js', SRC) };
  const url = new URL('../../src/installer.js', import.meta.url);
  url.searchParams.set('failed-ledger', String(++instance));
  await import(url.href);
  const open = t.mock.method(indexedDB, 'open', () => {
    throw new Error('ledger not available');
  });
  const messages = [];
  const port = { postMessage: (message) => messages.push(message) };
  self.onconnect({ ports: [port] });
  for (const id of [1, 2]) {
    await port.onmessage({
      data: { id, op: 'install', args: { source: 'os', from: SRC.href, to: 'os/', files: [] } },
    });
    assert.deepEqual(messages.at(-1), { id, error: 'ledger not available' });
  }
  assert.equal(open.mock.callCount(), 2);
});

test('an installer that times out opening the ledger reports the deadline, but its hold and reset still account for the late upgrade', {
  timeout: 5000,
}, async (t) => {
  const closed = Promise.withResolvers();
  globalThis.self = { location: new URL('installer.js', SRC), close: closed.resolve };
  const url = new URL('../../src/installer.js', import.meta.url);
  url.searchParams.set('late-ledger', String(++instance));
  await import(url.href);
  const request = {};
  const schema = [];
  request.result = {
    createObjectStore(name) {
      schema.push(name);
      return { createIndex() {} };
    },
  };
  const open = t.mock.method(indexedDB, 'open', () => request);
  t.mock.method(navigator.locks, 'request', nativeLocks.request.bind(nativeLocks));
  const later = globalThis.setTimeout;
  let expire;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms === 60000) expire = callback;
    return later(callback, ms, ...args);
  });
  const messages = [];
  const port = { postMessage: (message) => messages.push(message) };
  self.onconnect({ ports: [port] });
  const work = port.onmessage({
    data: { id: 1, op: 'install', args: { source: 'os', from: SRC.href, to: 'os/', files: [] } },
  });
  await eventually(() => assert.equal(open.mock.callCount(), 1, 'the ledger open is in flight'));
  const exclusive = nativeLocks.request('slicc-storage-writers', () => [...schema]);
  expire();
  await eventually(() =>
    assert.match(
      messages.find((x) => x.id === 1)?.error ?? '',
      /the integrity ledger didn't answer/
    )
  );
  await port.onmessage({ data: { id: 2, op: 'reset', args: { settle: 0 } } });
  assert.deepEqual(messages.at(-1), { id: 2, result: { closed: true, unsettled: 1 } });
  const { held, pending } = await nativeLocks.query();
  assert.ok(held.some((x) => x.name === 'slicc-storage-writers' && x.mode === 'shared'));
  assert.ok(pending.some((x) => x.name === 'slicc-storage-writers' && x.mode === 'exclusive'));
  assert.deepEqual(schema, []);
  request.onupgradeneeded();
  request.onsuccess();
  assert.deepEqual(await exclusive, ['files', 'sources', 'trees', 'tampered']);
  await work;
  await closed.promise;
  assert.equal(
    messages.filter((x) => x.id === 1).length,
    1,
    'no second answer for the expired call'
  );
});

test('an installer probe reports the bytes received during the probe, not the stale snapshot from its start', async (t) => {
  const probe = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).startsWith('https://cdn.jsdelivr.net/')) return probe.promise;
    assert.equal(String(url), 'https://registry.npmjs.org/during-probe.js');
    const response = new Response('downloaded while the probe was pending');
    Object.defineProperty(response, 'type', { value: 'cors' });
    return response;
  });
  globalThis.self = { location: new URL('installer.js', SRC) };
  const url = new URL('../../src/installer.js', import.meta.url);
  url.searchParams.set('probe', String(++instance));
  await import(url.href);
  const connect = () => {
    const messages = [];
    const port = { postMessage: (message) => messages.push(message) };
    self.onconnect({ ports: [port] });
    return { messages, ask: (id, op, args) => port.onmessage({ data: { id, op, args } }) };
  };
  const first = connect();
  await first.ask(1, 'hello');
  assert.equal(first.messages.at(-1).result.received, null);
  const second = connect();
  const probing = second.ask(1, 'hello');
  await first.ask(2, 'install', {
    from: 'https://registry.npmjs.org/',
    files: ['during-probe.js'],
  });
  assert.deepEqual(first.messages.at(-1), { id: 2, result: { files: 1, bytes: 38 } });
  probe.reject(new DOMException('no probe reply', 'TimeoutError'));
  await probing;
  const { received, reach } = second.messages.at(-1).result;
  assert.equal(reach, 'silent');
  assert.equal(typeof received, 'number', 'the installer heard from npm after the probe began');
});

test('an installer reset waits a bounded time for the calls it stops and reports how many hadn’t settled', async (t) => {
  let closed = 0;
  const answers = [];
  t.mock.method(globalThis, 'fetch', (url) => {
    const { promise, resolve } = Promise.withResolvers();
    answers.push(() => resolve(new Response(`bytes of ${new URL(url).pathname}`)));
    return promise;
  });
  globalThis.self = { location: new URL('installer.js', SRC), close: () => ++closed };
  const start = async () => {
    const url = new URL('../../src/installer.js', import.meta.url);
    url.searchParams.set('reset', String(++instance));
    await import(url.href);
  };
  await start();
  const connect = () => {
    const messages = [];
    const port = { postMessage: (message) => messages.push(message) };
    self.onconnect({ ports: [port] });
    return { port, messages };
  };
  const call = (op, args, id) => {
    const { port, messages } = connect();
    const done = port.onmessage({ data: { op, id, args } });
    return { messages, done };
  };
  const from = new URL('seed/', SRC).href;
  const slow = call('install', { from, to: 'plain/', files: ['slow.js'] }, 1);
  await tick();
  assert.equal(answers.length, 1);
  const stopped = call('reset', { reason: 'a test replaced it', settle: 20 }, 2);
  const late = call('install', { from, to: 'plain/', files: ['late.js'] }, 5);
  await late.done;
  assert.deepEqual(late.messages, [{ id: 5, error: 'the installer stopped: a test replaced it' }]);
  assert.equal(answers.length, 1, 'no new task started during the drain');
  await stopped.done;
  assert.deepEqual(stopped.messages.at(-1), { id: 2, result: { closed: true, unsettled: 1 } });
  assert.deepEqual(slow.messages.at(-1), {
    id: 1,
    error: 'the installer stopped: a test replaced it',
  });
  answers[0]();
  await slow.done;
  assert.ok(
    !slow.messages.some((message) => 'result' in message),
    'a stopped call reports no result after its error'
  );
  await eventually(() => assert.equal(closed, 1, 'the timed-out installer closed'));
  await start();
  const quick = call('install', { from, to: 'plain/', files: ['quick.js'] }, 3);
  await tick();
  const settling = call('reset', { reason: 'replaced again', settle: 60000 }, 4);
  await tick();
  answers[1]();
  await settling.done;
  assert.deepEqual(settling.messages.at(-1), { id: 4, result: { closed: true, unsettled: 0 } });
  await quick.done;
  await eventually(() => assert.equal(closed, 2, 'the settled installer closed'));
});
