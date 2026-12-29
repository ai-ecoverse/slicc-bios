import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { openIntegrity } from '../../src/sw/integrity.js';
import { BROWSERS, LOCK_CACHE, lockKey } from '../../src/sw/lock.js';
import { AGENT, MCP_CALLBACK } from '../../src/sw/seven-agent.js';

export const LOCK = JSON.parse(
  readFileSync(new URL('../../src/packages/package-lock.json', import.meta.url))
);

export const CATALOG = `/${BROWSERS}/catalog.json`;

export const SRC = new URL('../../src/', import.meta.url);

export const POLICY_MODULES = ['sw/seven-rule.js', 'sw/seven-agent.js'];

const PATH = `${AGENT}node_modules/@ai-ecoverse/slicc-agent/dist/oauth/mcp-callback.html`;

export const ASSET = `${AGENT}asset.html`;

export const ROUTES = [MCP_CALLBACK, PATH, ASSET];

export const SLASH_ROUTES = [
  '//opt/agent/asset.html',
  '/opt//agent/asset.html',
  '/opt/agent//asset.html',
  '//oauth/mcp-callback',
];

export const UNAVAILABLE = 'sw: SLICC’s policy is unavailable. Reload through the BIOS.\n';

export const SCRIPT = 'https://seven.sliccy.ai/sw.js';

export const OTHER_PIN = `sha512-${Buffer.alloc(64, 123).toString('base64')}`;

export const OTHER_LOCK = { packages: { [BROWSERS]: { integrity: OTHER_PIN } } };

export const NEXT_PIN = `sha512-${Buffer.alloc(64, 124).toString('base64')}`;

export const good = JSON.stringify(catalog);

export const stale = JSON.stringify({
  ...catalog,
  seven: {
    ...catalog.seven,
    excludedLabels: catalog.seven.excludedLabels.filter((label) => label !== 'lease-pilot'),
  },
});

export const hash = (text) => createHash('sha256').update(text).digest('hex');

export const nativeLocks = navigator.locks;

export const files = new Map();

export const modified = new Map();

export let packageLocks = 0;

export let writerLocks = 0;

export const entries = new Map();

export const cache = {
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

export const directory = (path = '') => ({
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

let life = null;

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    storage: { getDirectory: async () => directory() },
    locks: {
      query: async () => ({ held: life ? [{ name: life }] : [] }),
      async request(name, ...rest) {
        const read = rest.pop();
        const [{ mode, signal } = {}] = rest;
        if (name.startsWith('slicc-installer-alive:')) {
          life = name;
          return read();
        }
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

export const shared = { responseLock: LOCK, instance: 0 };

export let network = [];

globalThis.fetch = async (url, options) => {
  network.push(String(url));
  assert.ok(new URL(url).pathname.endsWith('/packages/package-lock.json'));
  assert.equal(options.cache, 'no-cache');
  assert.equal(options.mode, 'same-origin');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  if (shared.responseLock instanceof Error) throw shared.responseLock;
  if (shared.responseLock instanceof Response) return shared.responseLock.clone();
  return Response.json(shared.responseLock);
};

export const ledger = await openIntegrity();

export async function installCatalog(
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

export async function worker(script = SCRIPT) {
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
  url.searchParams.set('worker', String(++shared.instance));
  await import(url.href);
  function event(type, properties = {}) {
    globalThis.self = self;
    const result = [];
    const accept = (promise) => result.push(promise);
    for (const listener of listeners.get(type))
      listener({ ...properties, waitUntil: accept, respondWith: accept });
    return Promise.all(result);
  }
  async function fetchFile(path, extra = {}) {
    const url = new URL(script);
    url.pathname = path;
    url.search = '';
    const [response] = await event('fetch', { request: new Request(url), ...extra });
    return response;
  }
  return {
    changes,
    install: () => event('install'),
    activate: () => event('activate'),
    fetchFile,
    async request(path, extra) {
      const response = await fetchFile(path, extra);
      return { status: response.status, body: await response.text() };
    },
  };
}

export async function start(script) {
  const running = await worker(script);
  await running.install();
  await running.activate();
  return running;
}

export const pointer = async (name, script = SCRIPT) =>
  (await cache.match(lockKey(script, name)))?.json();

export async function denied(running) {
  for (const path of ROUTES)
    assert.deepEqual(await running.request(path), { status: 503, body: UNAVAILABLE }, path);
}

export async function serves(running) {
  for (const path of ROUTES) {
    assert.deepEqual(
      await running.request(path),
      { status: 200, body: path === ASSET ? 'agent asset' : 'agent callback' },
      path
    );
  }
}

export function reset() {
  entries.clear();
  modified.clear();
  packageLocks = 0;
  shared.responseLock = LOCK;
  network = [];
  files.set(PATH, 'agent callback');
  files.set(ASSET, 'agent asset');
  return installCatalog();
}

export const RELEASED_FILES = { '/sw/integrity.js': 'integrity', '/sw/stubs.js': 'stubs' };

export const PROBED_FILES = {
  '/sw/integrity.js': 'integrity\nexport const PROBE = 1;\n',
  '/sw/stubs.js': 'stubs probe',
};
