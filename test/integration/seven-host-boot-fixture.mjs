import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer as createPlain, request } from 'node:http';
import { createServer } from 'node:https';
import { after } from 'node:test';
import { IMS_ORIGINS } from '../../src/seed/adobe.js';
import { PREFIX } from '../../src/seed/handoff.js';
import { notSevenText } from '../../src/seed/seven-host.js';
import { BROWSERS, LOCK_CACHE, lockKey } from '../../src/sw/lock.js';
import { scanImports } from '../../src/sw/scan.js';
import { AGENT, MCP_CALLBACK } from '../../src/sw/seven-agent.js';
import { ready } from './bios.mjs';
import { launch, RELEASE } from './chrome.mjs';
import { certificate } from './real-extension.mjs';
import {
  frontRequestsSince,
  observeNetwork,
  recordFrontRequest,
  watchVersions,
  workerPath,
} from './seven-host-observation.mjs';

export const PILOT = 'https://lease-pilot.sliccy.ai';

export const SEVEN = 'https://seven.sliccy.ai';

export const SEVEN_HOST = new URL(SEVEN).host;

export const PREVIEW = 'https://bb-x.sliccy.ai';

export const WWW = 'https://www.sliccy.ai';

export const BOOT_MS = 10 * 60 * 1000;

export const SRC = new URL('../../src/', import.meta.url);

const SEED = new URL('seed/', SRC);

const files = (dir) =>
  readdirSync(new URL(dir, SRC), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(`${dir}${entry.name}/`) : [`/${dir}${entry.name}`]
  );

function graph(starts) {
  const seen = new Set();
  const queue = [...starts];
  while (queue.length) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    if (!path.endsWith('.js')) continue;
    const at = new URL(`.${path}`, SRC);
    for (const { value } of scanImports(readFileSync(at, 'utf8'))) {
      if (!value.startsWith('.')) continue;
      queue.push(`/${new URL(value, at).href.slice(SRC.href.length)}`);
    }
  }
  return [...seen];
}

export const lock = JSON.parse(readFileSync(new URL('packages/package-lock.json', SRC), 'utf8'));

const CDN_MODULE = /'(https:\/\/cdn\.jsdelivr\.net\/npm\/[^']+\/)dist\//g;

const NPM_INSTALLS = {
  tarballs: new Set(Object.values(lock.packages).flatMap(({ resolved }) => resolved ?? [])),
  modules: Array.from(
    readFileSync(new URL('installer.js', SRC), 'utf8').matchAll(CDN_MODULE),
    ([, folder]) => folder
  ),
};

export const npmInstall = (url) =>
  NPM_INSTALLS.tarballs.has(url) || NPM_INSTALLS.modules.some((folder) => url.startsWith(folder));

const CATALOG_JSON = '/node_modules/@ai-ecoverse/slicc-browsers/catalog.json';

export const LOCK_PATH = '/packages/package-lock.json';

const SWC_CSS = '/node_modules/@ai-ecoverse/slicc-spectrum/dist/swc.css';

export const AGENT_CALLBACK = `${AGENT}node_modules/@ai-ecoverse/slicc-agent/dist/oauth/mcp-callback.html`;

const AGENT_ASSET = `${AGENT}asset.txt`;

export const AGENT_ROUTES = [MCP_CALLBACK, AGENT_CALLBACK, AGENT_ASSET];

export const UNAVAILABLE = 'sw: SLICC’s policy is unavailable. Reload through the BIOS.';

const ICONS = files('icons/');

const FONTS = ['/fonts/AdobeClean-Regular.otf', '/fonts/AdobeClean-Bold.otf'];

const NETWORK_ASSETS = new Set([
  ...ICONS,
  ...FONTS,
  '/manifest.json',
  '/os/favicon.svg',
  '/os/manifest.json',
  '/favicon.ico',
]);

const SW_GRAPH = new Set(graph(['/sw.js']));

const BIOS_PAGE = new Set([
  '/',
  '/index.html',
  '/bios.css',
  '/manifest.json',
  '/installer.js',
  '/sw.js',
  '/packages/package.json',
  ...ICONS,
  ...graph(['/sw/home.js', '/bios.js']),
  '/seed/lend-worker.js',
]);

const LENT_WORKER = new Set(graph(['/seed/lend-worker.js']));

const INSTALLER = new Set([
  '/installer.js',
  '/sw/integrity.js',
  '/sw/kernel-worker-policy.js',
  '/sw/semver.js',
  '/sw/seven-rule.js',
  '/sw/shown-types.js',
  ...files('packages/'),
  ...files('seed/').concat(RELEASE[0]),
]);

const OS_MODULES = ['/os/seven-host.js', '/os/handoff.js', '/os/seven-rule.js', CATALOG_JSON];

const ENTRY = {
  'index.html': new Set([
    '/os/',
    '/os/index.html',
    '/os/os.css',
    '/os/start.js',
    '/os/favicon.svg',
    '/os/manifest.json',
    '/icons/favicon.svg',
    '/manifest.json',
    ...OS_MODULES,
  ]),
  'join.html': new Set([
    '/os/join.html',
    '/os/join.css',
    '/os/join-start.js',
    '/os/entry.js',
    SWC_CSS,
    '/os/favicon.svg',
    '/icons/favicon.svg',
    ...FONTS,
    ...OS_MODULES,
  ]),
  'callback.html': new Set([
    '/auth/callback',
    '/os/callback.html',
    '/os/callback-start.js',
    '/os/entry.js',
    '/favicon.ico',
    ...OS_MODULES,
  ]),
  agent: new Set([MCP_CALLBACK, AGENT_CALLBACK, '/favicon.ico']),
};

const MUST_LOAD = {
  'index.html': ['/os/start.js', '/os/seven-host.js'],
  'join.html': ['/os/join-start.js', '/os/entry.js', '/os/seven-host.js'],
  'callback.html': ['/os/callback-start.js', '/os/entry.js', '/os/seven-host.js'],
  agent: [],
};

export const hits = [];

export const shared = { lockOffline: false, sevenOffline: false };

const PROXIED = new Set(['lease-pilot.sliccy.ai', 'seven.sliccy.ai', 'bb-x.sliccy.ai']);

function proxy(req, res, path, extra = {}) {
  const upstream = new URL(chrome.url);
  const proxied = request(
    {
      hostname: upstream.hostname,
      port: upstream.port,
      path,
      method: req.method,
      headers: { ...req.headers, host: upstream.host },
    },
    (answer) => {
      res.writeHead(answer.statusCode, { ...answer.headers, ...extra });
      answer.pipe(res);
    }
  );
  proxied.on('error', () => res.writeHead(502).end());
  req.pipe(proxied);
}

const front = createServer(await certificate(), (req, res) => {
  const url = new URL(req.url, `https://${req.headers.host}`);
  if (recordFrontRequest(hits, req, url, shared.sevenOffline ? SEVEN : undefined)) return;
  if (shared.lockOffline && url.origin === SEVEN && url.pathname === LOCK_PATH) {
    req.socket.destroy();
    return;
  }
  if (PROXIED.has(url.host)) return proxy(req, res, req.url);
  if (url.host !== 'www.sliccy.ai') return res.writeHead(404).end();
  if (url.pathname === '/7') return res.writeHead(301, { location: '/7/' }).end();
  if (url.pathname.startsWith('/7/')) {
    const allowed = url.pathname === '/7/sw.js' ? { 'service-worker-allowed': '/' } : {};
    return proxy(req, res, req.url.slice(2), allowed);
  }
  if (url.pathname.startsWith('/fonts/')) return proxy(req, res, req.url);
  if (url.pathname.startsWith('/os/') && req.headers['sec-fetch-mode'] === 'navigate')
    return res.writeHead(302, { location: '/7/' }).end();
  return res.writeHead(404).end();
});

const reached = [];

const hub = createPlain((req, res) => {
  reached.push(`${req.method} ${req.url}`);
  res
    .writeHead(404, { 'access-control-allow-origin': '*', 'content-type': 'application/json' })
    .end('{}');
});

await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve));

await new Promise((resolve) => hub.listen(0, '127.0.0.1', resolve));

const frontAt = `127.0.0.1:${front.address().port}`;

const mapped = ['*.sliccy.ai', 'sliccy.ai', ...IMS_ORIGINS.map((origin) => new URL(origin).host)];

export const chrome = await launch({
  tools: false,
  vault: false,
  args: [
    '--ignore-certificate-errors',
    '--no-proxy-server',
    `--host-resolver-rules=${mapped.map((host) => `MAP ${host} ${frontAt}`).join(', ')}`,
  ],
});

export const { sent, failures, workerSession } = observeNetwork(chrome.cdp);

after(async () => {
  for (const server of [front, hub]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await chrome.close();
});

export const JOIN = `http://127.0.0.1:${hub.address().port}/join/j1`;

export const SEAT = `http://127.0.0.1:${hub.address().port}/join/g1`;

export const mark = () => ({
  hits: hits.length,
  sent: sent.length,
  npm: chrome.cdn.requests.length,
  hub: reached.length,
});

export const sevenLockReads = (since) =>
  hits.slice(since).filter(({ host, path }) => host === new URL(SEVEN).host && path === LOCK_PATH)
    .length;

export function traffic(since, entry, { bios = false } = {}) {
  const own = ({ origin, method }) => origin === PILOT && method === 'GET';
  const page = new Set([...ENTRY[entry], ...(bios ? BIOS_PAGE : [])]);
  const network = new Set([
    ...SW_GRAPH,
    ...NETWORK_ASSETS,
    ...(entry === 'agent' ? [LOCK_PATH] : []),
    ...(bios ? [...BIOS_PAGE, ...INSTALLER] : []),
  ]);
  const line = ({ kind, method, url }) => `${kind} ${method} ${url}`;
  const window = sent.slice(since.sent);
  return {
    page: window
      .filter((seen) => seen.kind === 'page' && !(own(seen) && page.has(seen.path)))
      .map(line),
    installer: window
      .filter(
        (seen) =>
          seen.kind === 'shared_worker' &&
          !(bios && (npmInstall(seen.url) || (own(seen) && INSTALLER.has(seen.path))))
      )
      .map(line),
    worker: window
      .filter(
        (seen) =>
          seen.kind === 'service_worker' &&
          !(own(seen) && workerPath(seen.path, { network, installer: INSTALLER, bios }))
      )
      .map(line),
    others: window
      .filter(
        (seen) =>
          !seen.kind.startsWith('foreign ') &&
          !['page', 'shared_worker', 'service_worker'].includes(seen.kind) &&
          !(bios && seen.kind === 'worker' && own(seen) && LENT_WORKER.has(seen.path))
      )
      .map(line),
    network: hits
      .slice(since.hits)
      .filter(
        ({ host, method, path }) =>
          host !== 'lease-pilot.sliccy.ai' || method !== 'GET' || !network.has(path)
      )
      .map(({ method, host, path }) => `${method} ${host}${path}`),
    npm: chrome.cdn.requests.slice(since.npm).filter((url) => !bios || !npmInstall(url)),
    hub: reached.slice(since.hub),
  };
}

export const NOTHING_ELSE = {
  page: [],
  installer: [],
  worker: [],
  others: [],
  network: [],
  npm: [],
  hub: [],
};

export function stored() {
  const cookie = document.cookie;
  const hex = async (bytes) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
  const web = (storage) =>
    Promise.all(
      Object.keys(storage)
        .sort()
        .map(async (key) => [key, await hex(new TextEncoder().encode(storage.getItem(key)))])
    );
  const local = web(localStorage);
  const session = web(sessionStorage);
  const count = (name, version) =>
    new Promise((resolve, reject) => {
      const open = indexedDB.open(name, version);
      open.onupgradeneeded = () => open.transaction.abort();
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const names = [...db.objectStoreNames];
        if (!names.length) {
          db.close();
          resolve([]);
          return;
        }
        const tx = db.transaction(names, 'readonly');
        const counts = names.map((store) => [store, tx.objectStore(store).count()]);
        tx.oncomplete = () => {
          db.close();
          resolve(counts.map(([store, result]) => [store, result.result]));
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
      };
    });
  const idb = async () =>
    Promise.all(
      (await indexedDB.databases())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(async ({ name, version }) => [name, await count(name, version)])
    );
  const cached = async () =>
    Promise.all(
      (await caches.keys())
        .sort()
        .map(async (name) => [name, (await (await caches.open(name)).keys()).length])
    );
  const databases = idb();
  const cacheCounts = cached();
  const walk = async (dir, prefix, out) => {
    for await (const [name, handle] of dir.entries()) {
      const path = `${prefix}${name}`;
      if (handle.kind === 'file')
        out.push(`${path} ${await hex(await (await handle.getFile()).arrayBuffer())}`);
      else {
        out.push(`${path}/`);
        if (path !== 'node_modules' && path !== 'opt') await walk(handle, `${path}/`, out);
      }
    }
    return out;
  };
  return (async () => ({
    opfs: (await walk(await navigator.storage.getDirectory(), '', [])).sort(),
    local: await local,
    session: await session,
    idb: await databases,
    caches: await cacheCounts,
    cookie,
  }))();
}

export const storage = (page) => page.evaluate(stored);

export const atStart = (page) => page.evaluate(() => window.sliccStoredAtStart ?? null);

export const withoutHandOffs = (state) => ({
  ...state,
  local: state.local.filter(([key]) => !key.startsWith(PREFIX)),
});

export async function shownOn(page) {
  await page.until(() => document.readyState === 'complete');
  return page.evaluate(() => {
    const box = document.querySelector('[data-refused]');
    return {
      refused: box?.dataset.refused ?? null,
      visible: Boolean(box?.checkVisibility()),
      text: box ? [...box.children].map((node) => `${node.localName}: ${node.textContent}`) : [],
      app: Boolean(document.querySelector('slicc-app')),
      chat: customElements.get('slicc-chat') !== undefined,
      frames: document.querySelectorAll('iframe').length,
      booted: ['users', 'tools', 'follow'].filter((key) => key in document.documentElement.dataset),
    };
  });
}

export const REFUSED = {
  refused: 'not-seven',
  visible: true,
  text: ['h1: SLICC doesn’t run here', `p: ${notSevenText(PILOT)}`],
  app: false,
  chat: false,
  frames: 0,
  booted: [],
};

export const loadedOn = (since, entry) =>
  MUST_LOAD[entry].filter(
    (path) => !sent.slice(since.sent).some((seen) => seen.kind === 'page' && seen.path === path)
  );

export const visible = () => !!document.querySelector('[data-refused]')?.checkVisibility();

export const ENTRY_PAGES = readdirSync(SEED).filter((name) => name.endsWith('.html'));

export const ROUTES = [
  ['/os/', 'index.html', '/os/'],
  ['/os/index.html', 'index.html', '/os/index.html'],
  ['/os/?x=1#y=2', 'index.html', '/os/'],
  [`/os/#follow=${encodeURIComponent(JOIN)}`, 'index.html', '/os/'],
  ['/os/join.html', 'join.html', '/os/join.html'],
  [`/os/join.html?straight#seat=${encodeURIComponent(SEAT)}`, 'join.html', '/os/join.html'],
  ['/auth/callback?nonce=n1#access_token=t0k3n&expires_in=60', 'callback.html', '/auth/callback'],
  [
    '/os/callback.html?nonce=n2#access_token=t0k3n&expires_in=60',
    'callback.html',
    '/os/callback.html',
  ],
];

const STAND_IN = `<!doctype html><title>stand-in</title><p>stand-in</p><script type="module">
const params = new URLSearchParams(location.search);
const state = params.get('state');
const named = localStorage.getItem('slicc-mcp-oauth:' + state);
localStorage.setItem('stand-in-ran', String(named));
new BroadcastChannel('slicc-mcp-oauth').postMessage({ code: params.get('code'), state, named });
</script>`;

export async function plantAgent(page) {
  await page.evaluate(
    async (path, body, asset) => {
      let dir = await navigator.storage.getDirectory();
      const parts = path.split('/').filter(Boolean);
      const name = parts.pop();
      for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
      const writer = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writer.write(body);
      await writer.close();
      const agent = await (
        await (await navigator.storage.getDirectory()).getDirectoryHandle('opt')
      ).getDirectoryHandle('agent');
      const file = await (await agent.getFileHandle(asset, { create: true })).createWritable();
      await file.write('agent asset');
      await file.close();
      localStorage.setItem('slicc-mcp-oauth:s1', 'Docs server');
    },
    AGENT_CALLBACK,
    STAND_IN,
    AGENT_ASSET.split('/').at(-1)
  );
}

export async function servedAgent(page, status, body) {
  for (const path of AGENT_ROUTES) {
    const seen = await page.evaluate(async (path) => {
      const response = await fetch(path, { cache: 'no-store' });
      return { status: response.status, body: (await response.text()).trim() };
    }, path);
    assert.deepEqual(
      seen,
      {
        status,
        body: body ?? (path === AGENT_ASSET ? 'agent asset' : STAND_IN),
      },
      path
    );
  }
}

export async function setCatalog(page, replacement) {
  await page.evaluate(
    async (path, source, replacement) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (
        await (await root.getDirectoryHandle('node_modules')).getDirectoryHandle('@ai-ecoverse')
      ).getDirectoryHandle('slicc-browsers');
      const file = await dir.getFileHandle('catalog.json');
      const before = await (await file.getFile()).text();
      const data = replacement
        ? Uint8Array.fromBase64(replacement.bytes)
        : before.replace('lease-pilot', 'lease-pilox');
      if (!replacement && data === before) throw new Error('catalog did not contain lease-pilot');
      const out = await file.createWritable();
      await out.write(data);
      await out.close();
      if (replacement) {
        const { openIntegrity } = await import('/sw/integrity.js');
        const ledger = await openIntegrity();
        await ledger.record(
          source,
          [{ path, size: data.byteLength, sha256: replacement.sha256 }],
          replacement.integrity
        );
      }
    },
    CATALOG_JSON,
    BROWSERS,
    replacement
  );
}

export async function listen(page, channel) {
  await page.evaluate((channel) => {
    window.heard = [];
    window.channel = new BroadcastChannel(channel);
    window.channel.onmessage = ({ data }) => window.heard.push(data);
  }, channel);
}

export async function sentinel(page, listener, channel, mark) {
  await page.evaluate(
    (channel, mark) => {
      window.sentinel = new BroadcastChannel(channel);
      window.sentinel.postMessage({ sentinel: mark });
    },
    channel,
    mark
  );
  await listener.until((mark) => window.heard.some((data) => data?.sentinel === mark), mark);
  return listener.evaluate(() => window.heard.splice(0));
}

export async function booted(page, origin) {
  await ready(page, undefined, { tools: false });
  return page
    .evaluate(() => ({
      origin: location.origin,
      refused: document.querySelector('[data-refused]')?.dataset.refused ?? null,
      app: Boolean(document.querySelector('slicc-app')),
    }))
    .then((seen) => assert.deepEqual(seen, { origin, refused: null, app: true }));
}

export async function versionsOn(page, t) {
  const versions = watchVersions(chrome.cdp, SEVEN, {
    mark,
    evidence: (since) => ({
      updateConsole: page.console.filter((text) =>
        /didn.t update|ServiceWorker cannot be started/.test(text)
      ),
      requests: hits
        .slice(since.hits)
        .filter(({ host }) => host === SEVEN_HOST)
        .map(({ method, path, destination, scriptQuery }) => [
          `${method} ${path}${scriptQuery}`,
          destination,
        ]),
      seen: sent
        .slice(since.sent)
        .filter(({ origin }) => origin === SEVEN)
        .map(({ kind, method, path }) => `${kind} ${method} ${path}`),
    }),
  });
  t.after(versions.off);
  await page.send('ServiceWorker.enable');
  return {
    ...versions,
    stop: (status, options) => versions.stop(page.send, status, `${SEVEN}/sw.js`, options),
  };
}

export const networkSince = (since) => [
  ...frontRequestsSince(hits, since, SEVEN_HOST),
  ...sent
    .slice(since.sent)
    .filter(({ kind, origin }) => kind === 'service_worker' && origin === SEVEN)
    .map(({ method, path }) => ({ path, line: `service_worker ${method} ${path}` })),
];

export async function moduleReleaseResult(page, probe) {
  await page.goto(`${SEVEN}/`);
  await booted(page, SEVEN);
  return page.evaluate(async (probe) => {
    const stub = await (await fetch('/__slicc/node/fs.js')).text();
    const worker = new URL(navigator.serviceWorker.controller.scriptURL);
    return { probe: stub.includes(probe), worker: worker.pathname + worker.search };
  }, probe);
}

export async function releaseUpdate(page, edition) {
  const worker = readFileSync(new URL('sw.js', SRC), 'utf8');
  const waiting = worker.replace('.then(() => self.skipWaiting())', '');
  assert.notEqual(waiting, worker);
  chrome.overrides.set('/sw.js', `${waiting}${'\n'.repeat(edition)}`);
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    window.pendingWorker = null;
    registration.addEventListener(
      'updatefound',
      () => {
        window.pendingWorker = registration.installing;
      },
      { once: true }
    );
    await registration.update();
    window.pendingWorker ??= registration.installing ?? registration.waiting;
  });
}

export const workerState = (page, state) =>
  page.within(30000, (state) => window.pendingWorker?.state === state, state);

export const activateWorker = async (page) => {
  await page.evaluate(() => window.pendingWorker.postMessage({ activate: 'now' }));
  await workerState(page, 'activated');
};

const workerKey = (name) => lockKey(`${SEVEN}/sw.js`, name);

export const readPointer = (page, name) =>
  page.evaluate(
    async (cache, key) => (await (await caches.open(cache)).match(key))?.json(),
    LOCK_CACHE,
    workerKey(name)
  );

export const lockEntry = (page, name, action, value) =>
  page.evaluate(
    async (cache, key, action, value) => {
      const stored = await caches.open(cache);
      if (action === 'save') return stored.put(key, Response.json(value));
      if (action === 'delete') return stored.delete(key);
      return Boolean(await stored.match(key));
    },
    LOCK_CACHE,
    workerKey(name),
    action,
    value
  );

export async function installBrowsers(page) {
  return page.evaluate(
    (path) =>
      new Promise((resolve, reject) => {
        const { port } = new SharedWorker('/installer.js', 'slicc-installer-2');
        port.onmessage = ({ data }) => {
          if ('progress' in data) return;
          port.close();
          if ('error' in data) reject(new Error(data.error));
          else resolve(data.result);
        };
        port.postMessage({
          id: 1,
          op: 'packages',
          args: { from: new URL(path, location.href).href },
        });
      }),
    LOCK_PATH
  );
}
