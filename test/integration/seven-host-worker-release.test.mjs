import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { test } from 'node:test';
import { init, parse } from 'es-module-lexer';
import { publishBranch } from '../../edge/publish.mjs';
import { BROWSERS, lockKey } from '../../src/sw/lock.js';
import { intercept } from '../../src/sw/register.js';
import { seedPlan } from './seed.mjs';
import {
  assertWorkerProbeRecorded,
  errorsOf,
  frontRequestsSince,
  observeNetwork,
  recordFrontRequest,
  workerPath,
} from './seven-host-observation.mjs';
import {
  cache,
  files,
  good,
  hash,
  installCatalog,
  ledger,
  OTHER_PIN,
  POLICY_MODULES,
  pointer,
  reset,
  SCRIPT,
  SRC,
  serves,
  start,
  worker,
  writerLocks,
} from './seven-host-worker-fixture.mjs';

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

test('only the host module response names the SHA-256 of the bytes served after import rewriting, including on a cache hit', async (t) => {
  const host = '/os/seven-host.js';
  const rule = '/os/seven-rule.js';
  const sources = [
    [host, "import './seven-rule.js'; export {};"],
    [rule, 'export {};'],
  ];
  for (const [path, source] of sources) files.set(path, source);
  await ledger.record(
    'os',
    sources.map(([path, source]) => ({
      path,
      size: Buffer.byteLength(source),
      sha256: hash(source),
    }))
  );
  await ledger.bump('os');
  const running = await worker();
  for (const path of [host, host, rule]) {
    const response = await running.fetchFile(path);
    const body = await response.text();
    assert.equal(response.status, 200, body);
    const timing = response.headers.get('server-timing');
    if (path === rule) assert.doesNotMatch(timing, /host;desc/);
    else {
      assert.equal(body, "import '/os/seven-rule.js'; export {};");
      assert.ok(timing.endsWith(`, host;desc="${hash(body)}"`), timing);
    }
  }
  t.mock.method(crypto.subtle, 'digest', async () => {
    throw new Error('receipt unavailable');
  });
  const stillServed = await running.fetchFile(host);
  assert.equal(stillServed.status, 200);
  assert.match(stillServed.headers.get('server-timing'), /host;desc="unknown"$/);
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
