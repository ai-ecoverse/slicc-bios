import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  adapter,
  CLIENTS,
  census,
  INTERRUPTED,
  interrupted,
  live,
  MOCK,
  managedWriters,
  OPT_IN,
  PROTOCOL,
  recorded,
  STOPPED,
  storageCutover,
  UNTOUCHED,
} from '../../src/seed/cutover.js';
import { makeDir, remove, write } from '../../src/seed/update.js';
import { own, resetInstaller, tracker, WRITERS, writers } from '../../src/seed/writers.js';
import {
  fakeDocument,
  fakeHold,
  fakeLocks,
  fixture,
  flush,
  localStore,
  scopeWith,
} from './cutover-host-fixture.mjs';

const source = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');

function pendingClose() {
  const file = { data: 'before' };
  const closing = Promise.withResolvers();
  const closed = [];
  const write = async () => {
    await closing.promise;
    file.data = 'after';
    closed.push('closed');
  };
  return { file, closing, closed, write };
}

test('the installer, the service worker and the pages name the same writer lock, and the service worker answers the census path', () => {
  assert.ok(source('installer.js').includes(`const WRITERS = '${WRITERS}';`));
  assert.ok(source('sw/integrity.js').includes(`export const WRITERS = '${WRITERS}';`));
  assert.ok(source('sw.js').includes(`const CLIENTS = '${CLIENTS}';`));
  assert.ok(
    source('installer.js').includes("const WRITES = new Set(['install', 'packages', 'retire']);")
  );
});

test('the kernel’s attempt signal closes the prompt, a late click changes nothing, and a failure after a confirm never claims the storage was left alone', async () => {
  const page = fakeDocument();
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const went = [];
  const attempt = new AbortController();
  const seen = [];
  const mock =
    () =>
    async ({ cutover }) => {
      const asking = cutover.onBlocked(
        { scope: { key: 'k' }, reason: 'close-other-tabs', retryable: true },
        attempt.signal
      );
      await flush();
      const stale = page.button('retry');
      attempt.abort(new Error('the kernel worker went away'));
      seen.push(await asking, page.dialogs().length);
      stale.click();
      seen.push(
        await cutover.onBlocked({ scope: { key: 'k' }, reason: 'cutover-required' }, undefined)
      );
      const lease = await cutover.acquireManagedWriters({ key: 'k' }, new AbortController().signal);
      seen.push(lease.status);
      throw Object.assign(new Error('the worker stopped during its commit'), {
        name: 'CommitStateUnknown',
      });
    };
  const scope = scopeWith(mock, page, mine);
  const create = storageCutover({
    app: page.app,
    hold,
    tab: 'me',
    scope,
    wait: 50,
    go: () => went.push('bios'),
  });
  const booting = create(async () => 'kernel', {});
  await flush();
  await flush();
  page.button('confirm').click();
  assert.equal(await booting, null);
  assert.deepEqual(seen, ['cancel', 0, 'confirm', 'held']);
  const [box] = page.find((node) => node.dataset.cutover === 'interrupted');
  assert.ok(box.textContent.includes(INTERRUPTED));
  assert.match(box.textContent, /CommitStateUnknown: the worker stopped during its commit/);
  assert.doesNotMatch(box.textContent, /left this storage as it was/);
  box.all((node) => node.localName === 'button')[0].click();
  assert.deepEqual(went, ['bios']);
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['exclusive'],
    'a failure with no known outcome keeps the lease, so no managed writer restarts'
  );
  assert.ok(interrupted(fakeDocument().doc, 'odd', () => {}).textContent.includes('Error: odd'));
});

test('a lease for a storage the kernel didn’t name is unknown, without touching any lock', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const acquire = managedWriters({ locks: mine, hold, census: async () => 'clear' });
  for (const scope of [undefined, {}, { key: '' }, { key: 3 }, { label: 'guess' }])
    assert.deepEqual(await acquire(scope), { status: 'unknown' });
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['shared']
  );
  assert.deepEqual(locks.queue, []);
});

test('Confirm then Cancel on a later notice cannot turn a lost worker into a known rollback', async () => {
  const page = fakeDocument();
  const manager = fakeLocks();
  const locks = manager.client('mine');
  const hold = writers(locks);
  await hold.take();
  const mock =
    () =>
    async ({ cutover }) => {
      const scope = { key: 'k' };
      assert.equal(await cutover.onBlocked({ scope, reason: 'cutover-required' }), 'confirm');
      assert.equal((await cutover.acquireManagedWriters(scope)).status, 'held');
      assert.equal(
        await cutover.onBlocked({ scope, reason: 'close-other-tabs', retryable: true }),
        'cancel'
      );
      throw new Error('worker lost at the commit boundary');
    };
  const opening = storageCutover({
    app: page.app,
    scope: scopeWith(mock, page, locks),
    hold,
    tab: 'mine',
  })(() => assert.fail('unexpected writable boot'), {});
  await flush();
  page.button('confirm').click();
  await flush();
  page.button('cancel').click();
  assert.equal(await opening, null);
  assert.ok(page.doc.body.textContent.includes(INTERRUPTED));
  assert.ok(!page.doc.body.textContent.includes(UNTOUCHED));
  assert.deepEqual(
    manager.held.map(({ mode }) => mode),
    ['exclusive']
  );
});

test('a known pre-commit failure after a confirm releases the lease and says nothing changed', async () => {
  for (const failure of [
    new DOMException('aborted before commit', 'AbortError'),
    Object.assign(new Error('no admission'), { code: 'ECUTOVERUNAVAILABLE' }),
  ]) {
    const page = fakeDocument();
    const locks = fakeLocks();
    const mine = locks.client('mine');
    const hold = fakeHold(mine);
    await hold.take();
    const mock =
      () =>
      async ({ cutover }) => {
        await cutover.onBlocked({ scope: { key: 'k' }, reason: 'cutover-required' });
        await cutover.acquireManagedWriters({ key: 'k' }, new AbortController().signal);
        throw failure;
      };
    const scope = scopeWith(mock, page, mine);
    const booting = storageCutover({ app: page.app, hold, tab: 'me', scope, wait: 50 })(
      async () => 'kernel',
      {}
    );
    await flush();
    page.button('confirm').click();
    assert.equal(await booting, null);
    assert.ok(page.doc.body.textContent.includes(STOPPED), failure.message);
    assert.deepEqual(
      locks.held.map(({ mode }) => mode),
      ['shared']
    );
  }
});

test('the live adapter passes the hooks to the page library itself, only with the debug flag, the opt-in and the library’s exact protocol', async () => {
  const library = { CUTOVER_PROTOCOL: PROTOCOL };
  assert.equal(live({ ...fixture, sliccKernelDebug: true, [OPT_IN]: PROTOCOL }, library), true);
  assert.equal(live({ ...fixture, [OPT_IN]: PROTOCOL }, library), false);
  assert.equal(live({ ...fixture, sliccKernelDebug: true }, library), false);
  assert.equal(live({ ...fixture, sliccKernelDebug: true, [OPT_IN]: 'v1' }, library), false);
  assert.equal(live({ ...fixture, sliccKernelDebug: true, [OPT_IN]: PROTOCOL }, {}), false);
  assert.equal(live({ ...fixture, sliccKernelDebug: true, [OPT_IN]: PROTOCOL }, null), false);
  assert.equal(live(), false);
  assert.equal(adapter({}, library), null);
  const direct = adapter({ ...fixture, sliccKernelDebug: true, [OPT_IN]: PROTOCOL }, library);
  const create = () => {};
  assert.equal(direct(create), create);
  const page = fakeDocument();
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const scope = { ...scopeWith(() => {}, page, mine), [MOCK]: undefined, [OPT_IN]: PROTOCOL };
  const passed = [];
  const kernel = await storageCutover({ app: page.app, hold, tab: 'me', scope, library })(
    async (options) => {
      passed.push(options.cutover.protocol, options.root);
      return 'candidate kernel';
    },
    { root: 'fixture' }
  );
  assert.equal(kernel, 'candidate kernel');
  assert.deepEqual(passed, [PROTOCOL, 'fixture']);
  const old = await storageCutover({ app: page.app, hold, tab: 'me', scope, library: {} })(
    async (options) => ('cutover' in options ? 'hooked' : 'plain'),
    { root: 'fixture' }
  );
  assert.equal(old, 'plain');
  const bare = fakeDocument();
  const unthemed = storageCutover({
    app: null,
    hold,
    tab: 'me',
    scope: { ...scope, document: bare.doc },
    library,
  })(
    async ({ cutover }) => cutover.onBlocked({ scope: { key: 'k' }, reason: 'cutover-required' }),
    {}
  );
  await flush();
  assert.equal(bare.find((node) => node.dataset.cutover !== undefined)[0].parent, bare.doc.body);
  bare.button('cancel').click();
  assert.equal(await unthemed, 'cancel');
});

test('a lease waits for a write this tab already issued, with its close still pending, and only then counts the others', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const writes = tracker();
  const close = pendingClose();
  const issued = writes.run(close.write);
  const seen = [];
  const acquire = managedWriters({
    locks: mine,
    hold,
    writes,
    census: async () => {
      seen.push(`census ${close.file.data}`);
      return 'clear';
    },
    wait: 1000,
  });
  const leasing = acquire({ key: 'k' });
  await flush();
  await flush();
  assert.deepEqual(seen, [], 'no census while the close is pending');
  assert.equal(writes.pending(), 1);
  const late = writes.run(async () => seen.push('a write that started after the gate'));
  await flush();
  assert.deepEqual(seen, []);
  close.closing.resolve();
  await issued;
  const lease = await leasing;
  assert.equal(lease.status, 'held');
  assert.deepEqual(seen, ['census after']);
  assert.deepEqual(close.closed, ['closed']);
  await flush();
  assert.deepEqual(seen, ['census after'], 'a new write waits while the lease is held');
  await lease.release();
  await late;
  assert.deepEqual(seen, ['census after', 'a write that started after the gate']);
  assert.equal(writes.pending(), 0);
});

test('a write whose close doesn’t settle within the bound makes the lease busy, never held, and writing goes on afterwards', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const writes = tracker();
  const close = pendingClose();
  const issued = writes.run(close.write);
  const counted = [];
  const acquire = managedWriters({
    locks: mine,
    hold,
    writes,
    census: async () => counted.push('census') && 'clear',
    wait: 50,
  });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.deepEqual(counted, []);
  await flush();
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['shared']
  );
  assert.equal(await writes.run(async () => 'next'), 'next', 'the gate opened again');
  close.closing.resolve();
  await issued;
  assert.equal(close.file.data, 'after');
  const stuck = pendingClose();
  const pending = tracker();
  void pending.run(stuck.write);
  const stop = new AbortController();
  const asking = managedWriters({
    locks: mine,
    hold,
    writes: pending,
    census: async () => 'clear',
  })({ key: 'k' }, stop.signal);
  await flush();
  await flush();
  stop.abort(new Error('the kernel gave up'));
  await assert.rejects(asking, /the kernel gave up/);
  stuck.closing.resolve();
});

test('seven’s own page writes go through the tracker, and a recorded unsettled installer reset makes the census unknown', async () => {
  const made = [];
  const dir = (path = '') => ({
    getDirectoryHandle: async (name) => dir(`${path}/${name}`),
    getFileHandle: async (name) => ({
      createWritable: async () => ({
        write: async (data) => made.push(`write ${path}/${name} ${data}`),
        close: async () => made.push(`close ${path}/${name}`),
      }),
    }),
    removeEntry: async (name) => made.push(`remove ${path}/${name}`),
  });
  own.close();
  const writing = write(dir(), 'var/x.txt', 'one');
  const removing = remove(dir(), 'var/y.txt');
  const making = makeDir(dir(), 'var/z');
  await flush();
  assert.deepEqual(made, []);
  own.open();
  await Promise.all([writing, removing, making]);
  assert.deepEqual(made.sort(), ['close /var/x.txt', 'remove /var/y.txt', 'write /var/x.txt one']);
  const stored = new Map();
  const storage = localStore(stored);
  assert.equal(recorded(storage), false);
  assert.equal(recorded(null), true);
  const clear = async () => ({ windows: 0, shared: 0 });
  const query = { query: async () => ({ held: [], pending: [] }) };
  assert.equal(await census({ locks: query, tab: 'me', clients: clear, storage })(), 'clear');
  await resetInstaller(storage, 'its packages run made no progress', async () => ({
    closed: true,
    unsettled: 1,
  }));
  assert.equal(stored.size, 1);
  assert.equal(JSON.parse([...stored.values()][0]).why, 'its packages run made no progress');
  assert.equal(recorded(storage), true);
  assert.equal(await census({ locks: query, tab: 'me', clients: clear, storage })(), 'unknown');
  const broken = {
    getItem() {
      throw new DOMException('denied', 'SecurityError');
    },
    setItem() {
      throw new DOMException('denied', 'SecurityError');
    },
  };
  assert.equal(recorded(broken), true, 'storage that can’t be read counts as recorded');
  await assert.rejects(
    resetInstaller(broken, 'not reset', () => assert.fail('reset without either durable record'), {
      open() {
        const request = { error: new Error('no durable reset journal') };
        queueMicrotask(() => request.onerror());
        return request;
      },
    }),
    /no durable reset journal/
  );
  assert.equal(await tracker().settle(AbortSignal.abort()), true);
  const failing = tracker();
  const rejected = failing.run(async () => {
    throw new Error('the disk is full');
  });
  await assert.rejects(rejected, /the disk is full/);
  assert.equal(failing.pending(), 0);
  assert.equal(await failing.settle(AbortSignal.timeout(1000)), true);
});
