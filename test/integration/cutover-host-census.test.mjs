import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import {
  busyLock,
  CLIENTS,
  census,
  hostCutover,
  managedWriters,
  PROTOCOL,
  RUNS,
  recorded,
  serviceClients,
} from '../../src/seed/cutover.js';
import {
  resetInstaller,
  UNSETTLED,
  untrackedReset,
  WRITERS,
  writers,
} from '../../src/seed/writers.js';
import { fakeHold, fakeLocks, flush, localStore } from './cutover-host-fixture.mjs';

test('a census that finds work, or can’t be taken, gives the lease back as busy or unknown', async () => {
  for (const [found, status] of [
    ['busy', 'busy'],
    ['unknown', 'unknown'],
    ['odd', 'unknown'],
  ]) {
    const locks = fakeLocks();
    const mine = locks.client('mine');
    const hold = fakeHold(mine);
    await hold.take();
    const acquire = managedWriters({ locks: mine, hold, census: async () => found, wait: 50 });
    assert.deepEqual(await acquire({ key: 'k' }), { status });
    await flush();
    assert.deepEqual(
      locks.held.map(({ mode }) => mode),
      ['shared']
    );
  }
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const failing = managedWriters({
    locks: mine,
    hold,
    drain: async () => {
      throw new Error('the kernel would not stop');
    },
    census: async () => 'clear',
  });
  assert.deepEqual(await failing({ key: 'k' }), { status: 'unknown' });
  assert.deepEqual(await managedWriters({ locks: {}, hold })({ key: 'k' }), { status: 'unknown' });
  assert.deepEqual(await managedWriters({ locks: null, hold })({ key: 'k' }), {
    status: 'unknown',
  });
});

test('an aborted acquire rejects with the kernel’s reason and leaves no exclusive request behind', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const acquire = managedWriters({ locks: mine, hold, census: async () => 'clear', wait: 50 });
  await assert.rejects(acquire({ key: 'k' }, AbortSignal.abort(new Error('gone'))), /gone/);
  await writers(locks.client('other')).take();
  const stop = new AbortController();
  const asking = acquire({ key: 'k' }, stop.signal);
  await flush();
  stop.abort(new Error('kernel aborted'));
  await assert.rejects(asking, /kernel aborted/);
  assert.deepEqual(locks.queue, []);
  const freed = fakeLocks();
  const alone = freed.client('alone');
  const late = new AbortController();
  const quiet = managedWriters({
    locks: alone,
    hold: fakeHold(alone),
    census: async () => {
      late.abort(new Error('aborted during the census'));
      return 'clear';
    },
  });
  await assert.rejects(quiet({ key: 'k' }, late.signal), /aborted during the census/);
  assert.deepEqual(
    freed.held.map(({ mode }) => mode),
    ['shared']
  );
});

test('the census counts other tabs, a waiting owner, bios’s runs and other clients, and leaves this tab and the kernel’s own locks alone', async () => {
  const mine = { name: 'slicc-tab:me' };
  assert.equal(busyLock(mine, 'me', true), false);
  assert.equal(busyLock({ name: 'slicc-tab:you' }, 'me', true), true);
  assert.equal(busyLock({ name: 'slicc-tab:you' }, 'me', false), true);
  assert.equal(busyLock({ name: 'slicc-agent' }, 'me', true), false);
  assert.equal(busyLock({ name: 'slicc-agent' }, 'me', false), true);
  assert.equal(busyLock({ name: WRITERS }, 'me', true), false);
  assert.equal(busyLock({ name: WRITERS }, 'me', false), true);
  for (const name of RUNS) assert.equal(busyLock({ name }, 'me', true), true, name);
  for (const name of ['slicc-kernel:1', 'slicc-kernel-meta:x', 'slicc-switchboard', 'other'])
    assert.equal(busyLock({ name }, 'me', true), false, name);
  assert.equal(busyLock({}, 'me', true), false);
  const complete = (list) =>
    list.map((entry) => ({ mode: 'shared', clientId: 'window-id', ...entry }));
  const query = (held, pending = []) => ({
    query: async () => ({ held: complete(held), pending: complete(pending) }),
  });
  const count = (options) => census({ storage: localStore(), ...options });
  const clear = async () => ({ windows: 0, shared: 0 });
  assert.equal(
    await count({
      locks: {
        query: async () => {
          throw new Error('unreadable');
        },
      },
      tab: 'me',
      clients: clear,
    })(),
    'unknown'
  );
  assert.equal(await count({ locks: query([mine]), tab: 'me', clients: clear })(), 'clear');
  for (const snapshot of [
    {},
    { held: [] },
    { pending: [] },
    { held: null, pending: [] },
    { held: [], pending: [{}] },
    { held: [{ name: 'n', mode: 'shared' }], pending: [] },
    { held: [], pending: [{ name: 'n', mode: 'other', clientId: 'c' }] },
  ]) {
    assert.equal(
      await count({ locks: { query: async () => snapshot }, tab: 'me', clients: clear })(),
      'unknown',
      JSON.stringify(snapshot)
    );
  }
  assert.equal(
    await count({ locks: query([mine, { name: 'slicc-tab:b' }]), tab: 'me', clients: clear })(),
    'busy'
  );
  assert.equal(
    await count({ locks: query([], [{ name: 'slicc-agent' }]), tab: 'me', clients: clear })(),
    'busy'
  );
  for (const seen of [
    { windows: 1, shared: 0 },
    { windows: 0, shared: 1 },
  ])
    assert.equal(await count({ locks: query([]), tab: 'me', clients: async () => seen })(), 'busy');
  assert.equal(
    await count({ locks: query([]), tab: 'me', clients: async () => null })(),
    'unknown'
  );
});

test('a lost reset request stays marked across restart; each verified reply retires only its own pending token', async () => {
  const data = new Map();
  const store = localStore(data);
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const launch = (reply) =>
    resetInstaller(store, 'restarting', () => {
      assert.equal(
        recorded(localStore(data)),
        true,
        'intent already visible to a new page before reset'
      );
      return reply.promise;
    });
  const a = launch(first);
  const b = launch(second);
  assert.equal(data.size, 2);
  second.resolve({ closed: true, unsettled: 0 });
  await b;
  assert.equal(data.size, 1);
  first.reject(new Error('page left'));
  await assert.rejects(a, /page left/);
  const restart = localStore(data);
  assert.equal(recorded(restart), true);
  assert.equal(
    await census({
      storage: restart,
      locks: { query: () => assert.fail('marker must veto another root') },
      tab: 'other',
    })(),
    'unknown'
  );
  store.setItem(UNSETTLED, 'old sticky record');
  await resetInstaller(store, 'clean', async () => ({ closed: true, unsettled: 0 }));
  assert.equal(data.size, 2);
  assert.equal(store.getItem(UNSETTLED), 'old sticky record');
  const denied = {
    ...store,
    setItem() {
      throw new DOMException('full', 'QuotaExceededError');
    },
  };
  const db = new IDBFactory();
  assert.equal(await untrackedReset(db), false);
  for (const noToken of [denied, { ...localStore(), setItem() {} }]) {
    let sent = false;
    await resetInstaller(
      noToken,
      'lost',
      async () => {
        assert.equal(await untrackedReset(db), true, 'fallback committed before sending reset');
        sent = true;
        return { closed: true, unsettled: 0 };
      },
      db
    );
    assert.equal(sent, true);
  }
  assert.equal(
    await untrackedReset(db),
    true,
    'a later clean reset cannot retire the sticky fallback'
  );
  const freshPage = managedWriters({
    locks: fakeLocks().client('elsewhere'),
    hold: { drop: () => assert.fail('fallback must veto before grant') },
    history: () => untrackedReset(db),
  });
  assert.deepEqual(await freshPage({ key: 'unrelated root' }), { status: 'unknown' });
  const clean = localStore();
  await resetInstaller(clean, 'incomplete reply', async () => ({ unsettled: 0 }));
  assert.equal(recorded(clean), true);
});

test('the service worker’s client count is believed only from the service worker, in its own shape', async () => {
  const answer =
    (body, { status = 200, from = 'sw' } = {}) =>
    async (url, init) => {
      assert.equal(url, CLIENTS);
      assert.deepEqual(init, { cache: 'no-store', credentials: 'omit', signal: undefined });
      return {
        ok: status === 200,
        headers: new Map([['x-served-from', from]]),
        json: async () => body,
      };
    };
  assert.deepEqual(await serviceClients(answer({ windows: 2, shared: 0 })), {
    windows: 2,
    shared: 0,
  });
  assert.equal(await serviceClients(answer({ windows: 0, shared: 0 }, { from: 'network' })), null);
  assert.equal(await serviceClients(answer({ windows: 0, shared: 0 }, { status: 404 })), null);
  assert.equal(await serviceClients(answer({ windows: '0', shared: 0 })), null);
  assert.equal(await serviceClients(answer({ windows: -1, shared: 0 })), null);
  assert.equal(await serviceClients(answer({ windows: 0 })), null);
  assert.equal(
    await serviceClients(async () => {
      throw new TypeError('offline');
    }),
    null
  );
});

test('the hooks speak the v0 protocol, remember a cancel, and release every lease still held when the kernel settles', async () => {
  const released = [];
  const asked = [];
  const host = hostCutover({
    ask: async (notice) => {
      asked.push(notice.reason);
      return notice.reason === 'close-other-tabs' ? 'retry' : 'cancel';
    },
    acquire: async (scope) =>
      scope.key === 'busy'
        ? { status: 'busy', release: () => released.push('never') }
        : { status: 'held', release: async () => released.push(scope.key) },
    signal: new AbortController().signal,
  });
  assert.equal(host.hooks.protocol, PROTOCOL);
  assert.equal(PROTOCOL, 'slicc7-cutover-v0');
  assert.equal(host.hooks.signal.aborted, false);
  assert.equal(host.confirmed(), false);
  assert.equal(
    await host.hooks.onBlocked({ reason: 'cutover-required' }, AbortSignal.abort()),
    'cancel'
  );
  assert.equal(
    host.cancelled(),
    false,
    'a cancel the kernel’s attempt signal caused is not the user’s'
  );
  assert.equal(await host.hooks.onBlocked({ reason: 'close-other-tabs' }), 'retry');
  assert.equal(host.cancelled(), false);
  assert.equal(host.confirmed(), true);
  assert.deepEqual(await host.hooks.acquireManagedWriters({ key: 'busy' }), { status: 'busy' });
  const kept = await host.hooks.acquireManagedWriters({ key: 'first' });
  const other = await host.hooks.acquireManagedWriters({ key: 'second' });
  assert.equal(kept.status, 'held');
  await kept.release();
  await kept.release();
  assert.deepEqual(released, ['first']);
  await host.settle();
  await other.release();
  assert.deepEqual(released, ['first', 'second']);
  assert.equal(await host.hooks.onBlocked({ reason: 'cutover-required' }), 'cancel');
  assert.equal(host.cancelled(), true);
  assert.deepEqual(host.notice(), { reason: 'cutover-required' });
  assert.deepEqual(asked, ['cutover-required', 'close-other-tabs', 'cutover-required']);
});

test('page exit or attempt cancellation during acquisition refuses a late grant and releases it exactly once', async () => {
  for (const why of ['page', 'kernel']) {
    const page = new AbortController();
    const kernel = new AbortController();
    const late = Promise.withResolvers();
    let seen;
    let releases = 0;
    const host = hostCutover({
      signal: page.signal,
      acquire: (_scope, signal) => {
        seen = signal;
        return late.promise;
      },
    });
    const asking = host.hooks.acquireManagedWriters({ key: 'k' }, kernel.signal);
    const reason = new DOMException(why, 'AbortError');
    (why === 'page' ? page : kernel).abort(reason);
    assert.equal(seen.reason, reason);
    late.resolve({ status: 'held', release: () => releases++ });
    await assert.rejects(asking, (error) => error === reason);
    await host.settle();
    assert.equal(releases, 1);
  }
});
