import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { appendLog } from '../../src/sw/integrity.js';
import { MCP_CALLBACK } from '../../src/sw/seven-agent.js';
import { eventually } from './bios.mjs';
import {
  CATALOG,
  directory,
  files,
  good,
  hash,
  ledger,
  nativeLocks,
  reset,
  SCRIPT,
  SRC,
  shared,
  start,
  writerLocks,
} from './seven-host-worker-fixture.mjs';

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

test('a refused UI import waits for its own repair navigation, not another tab’s', {
  timeout: 10000,
}, async (t) => {
  await reset();
  const running = await start();
  const path = '/os/os.js';
  const log = '/var/log/slicc/integrity.log';
  files.set(path, 'changed');
  files.set(log, '');
  await ledger.record('repair-probe', [{ path, size: 1, sha256: hash('x') }]);
  await ledger.bump('os');
  const visits = [];
  const tabs = ['importer', 'other'].map((id) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    return {
      id,
      url: new URL(`/os/#${id}`, SCRIPT).href,
      resolve,
      reject,
      navigate(to) {
        visits.push(to);
        return promise;
      },
    };
  });
  self.clients.matchAll = async () => tabs;
  t.after(async () => {
    for (const tab of tabs) tab.resolve();
    delete self.clients.matchAll;
    files.delete(path);
    files.delete(log);
    await ledger.forget('repair-probe');
  });
  const request = new Request(new URL(path, SCRIPT));
  Object.defineProperty(request, 'destination', { value: 'script' });
  const replies = [];
  const imported = running
    .fetchFile(path, { clientId: 'importer', request })
    .then((reply) => replies.push(reply));
  await eventually(() =>
    assert.deepEqual(
      visits,
      tabs.map(({ id }) => new URL(`/?restore#${id}`, SCRIPT).href)
    )
  );
  const refusal = await running.request(path, { clientId: 'importer' });
  assert.equal(refusal.status, 500);
  assert.deepEqual(replies, []);
  tabs[0].reject(new DOMException('navigation cancelled', 'AbortError'));
  await imported;
  assert.equal(replies.length, 1);
  assert.equal(replies[0].status, 500);
  assert.equal(await replies[0].text(), `sw: ${path} was changed after SLICC installed it\n`);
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
  url.searchParams.set('failed-ledger', String(++shared.instance));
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
    assert.deepEqual(messages.at(-1), {
      id,
      error: 'ledger not available',
      name: 'Error',
    });
  }
  assert.equal(open.mock.callCount(), 2);
});

test('an installer that times out opening the ledger reports the deadline, but its hold and reset still account for the late upgrade', {
  timeout: 5000,
}, async (t) => {
  const closed = Promise.withResolvers();
  globalThis.self = { location: new URL('installer.js', SRC), close: closed.resolve };
  const url = new URL('../../src/installer.js', import.meta.url);
  url.searchParams.set('late-ledger', String(++shared.instance));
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
  url.searchParams.set('probe', String(++shared.instance));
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
    url.searchParams.set('reset', String(++shared.instance));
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
