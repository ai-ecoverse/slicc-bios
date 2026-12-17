import assert from 'node:assert/strict';
import { test } from 'node:test';
import { managedWriters } from '../../src/seed/cutover.js';
import {
  resetInstaller,
  tracker,
  untrackedReset,
  WAITING,
  WRITERS,
  writers,
} from '../../src/seed/writers.js';
import { fakeHold, fakeLocks, flush } from './cutover-host-fixture.mjs';

test('a lease gates new writers before this tab drops its own shared hold, is held only when no other seven writer runs, and goes back to sharing on release', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  assert.equal(await hold.take(), true);
  const drained = [];
  const acquire = managedWriters({
    locks: mine,
    hold,
    drain: async () => drained.push('drained'),
    census: async () => 'clear',
    wait: 200,
  });
  const leasing = acquire({ key: 'k' });
  assert.deepEqual(
    locks.queue.map(({ name, mode }) => [name, mode]),
    [[WRITERS, 'exclusive']]
  );
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['shared']
  );
  const lease = await leasing;
  assert.equal(lease.status, 'held');
  assert.deepEqual(drained, ['drained']);
  assert.deepEqual(
    locks.held.map(({ name, mode, clientId }) => [name, mode, clientId]),
    [[WRITERS, 'exclusive', 'mine']]
  );
  const other = writers(locks.client('late'));
  const waiting = [];
  const late = other.take((line) => waiting.push(line));
  await flush();
  assert.deepEqual(waiting, [WAITING]);
  assert.equal(locks.queue.length, 1);
  await lease.release();
  await lease.release();
  assert.equal(await late, true);
  assert.deepEqual(locks.held.map(({ mode, clientId }) => [mode, clientId]).sort(), [
    ['shared', 'late'],
    ['shared', 'mine'],
  ]);
});

test('the same deadline bounds an unresponsive drain or census; a late answer cannot grant a lease', {
  timeout: 2000,
}, async () => {
  for (const phase of ['drain', 'census']) {
    const locks = fakeLocks().client('mine');
    const hold = fakeHold(locks);
    await hold.take();
    const pause = Promise.withResolvers();
    let drains = 0;
    let counts = 0;
    const acquire = managedWriters({
      locks,
      hold,
      wait: 30,
      drain: () => {
        drains++;
        return phase === 'drain' ? pause.promise : undefined;
      },
      census: () => {
        counts++;
        return phase === 'census' ? pause.promise : 'clear';
      },
    });
    const status = phase === 'drain' ? 'busy' : 'unknown';
    assert.deepEqual(await acquire({ key: 'k' }), { status }, phase);
    await flush();
    assert.deepEqual(await acquire({ key: 'k' }), { status }, 'fresh request while still stalled');
    pause.resolve('clear');
    await flush();
    assert.equal(drains, phase === 'drain' ? 1 : 2);
    assert.equal(counts, phase === 'drain' ? 0 : 2);
    assert.deepEqual(
      (await locks.query()).held.map(({ mode }) => mode),
      ['shared']
    );
    const fresh = await acquire({ key: 'k' });
    assert.equal(fresh.status, 'held');
    await fresh.release();
  }
});

test('a late lock callback after timeout immediately gives the grant back; an uncertain profile never requests it', {
  timeout: 2000,
}, async () => {
  const mine = fakeLocks().client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  let grant;
  let uncertain = false;
  let drains = 0;
  const acquire = managedWriters({
    locks: {
      query: mine.query,
      request: (_name, _options, callback) =>
        new Promise((resolve) => {
          grant = () => {
            const kept = callback({ name: WRITERS, mode: 'exclusive' });
            resolve(kept);
            return kept;
          };
        }),
    },
    hold,
    wait: 30,
    drain: () => drains++,
    census: async () => 'clear',
    uncertain: () => uncertain,
  });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.equal(grant(), undefined, 'the late grant is given back at once');
  await flush();
  assert.equal(drains, 0, 'no work from the expired grant');
  uncertain = true;
  grant = null;
  assert.deepEqual(await acquire({ key: 'some other root' }), { status: 'unknown' });
  assert.equal(grant, null, 'an unscoped marker vetoes every root before acquisition');
});

test('a silent or refused shared restoration cannot delay the busy response or allow writes', {
  timeout: 1500,
}, async () => {
  const restore = Promise.withResolvers();
  const manager = fakeLocks();
  const other = writers(manager.client('other'));
  await other.take();
  const writes = tracker();
  let restores = 0;
  const acquire = managedWriters({
    locks: manager.client('mine'),
    writes,
    hold: {
      drop() {},
      take() {
        restores++;
        return restore.promise;
      },
    },
    census: async () => 'clear',
    wait: 30,
  });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.equal(restores, 1);
  let wrote = false;
  void writes.run(() => {
    wrote = true;
  });
  restore.reject(new Error('not granted'));
  await flush();
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'unknown' });
  assert.equal(wrote, false);
  await other.drop();
});

test('a late reset-history read and a missing exclusive release acknowledgement stay inside the deadline', {
  timeout: 2000,
}, async () => {
  const manager = fakeLocks();
  const mine = manager.client('mine');
  const hold = writers(mine);
  await hold.take();
  const late = Promise.withResolvers();
  const preflight = managedWriters({
    locks: mine,
    hold,
    history: () => late.promise,
    wait: 30,
    census: () => assert.fail('expired history must not count'),
  });
  assert.deepEqual(await preflight({ key: 'k' }), { status: 'unknown' });
  late.resolve(false);
  assert.deepEqual(
    manager.held.map((lock) => lock.mode),
    ['shared']
  );
  const ack = Promise.withResolvers();
  const observed = Promise.withResolvers();
  let calls = 0;
  let counted = 0;
  const acquire = managedWriters({
    locks: {
      query: mine.query,
      request: (...args) =>
        mine.request(...args).then(() => {
          observed.resolve();
          return ack.promise;
        }),
    },
    hold,
    history: async () => ++calls === 2,
    census: () => {
      counted += 1;
      return 'clear';
    },
    wait: 50,
  });
  const attempt = acquire({ key: 'k' });
  assert.equal(
    await Promise.race([
      observed.promise.then(() => 'released'),
      attempt.then((lease) => lease.status),
    ]),
    'released',
    'the marker recheck returns the exclusive hold instead of granting it'
  );
  assert.deepEqual(
    await attempt,
    { status: 'unknown' },
    'an unresponsive release acknowledgement cannot hang the answer'
  );
  ack.resolve();
  assert.equal(counted, 0, 'a fallback marker found under the exclusive hold vetoes before census');
  assert.equal(
    await untrackedReset({
      databases: async () => {
        throw new Error('unavailable');
      },
    }),
    true
  );
  const blocked = {
    open() {
      const request = {};
      queueMicrotask(() => request.onblocked());
      return request;
    },
  };
  await assert.rejects(
    resetInstaller(null, 'lost', () => assert.fail('no durable intent'), blocked),
    /could not record/
  );
});

test('a competing exclusive keeps page writes gated, not the busy answer or a new prompt', {
  timeout: 2000,
}, async () => {
  const manager = fakeLocks();
  const locks = manager.client('mine');
  const hold = fakeHold(locks);
  const writes = tracker();
  await hold.take();
  const release = Promise.withResolvers();
  const other = manager
    .client('other')
    .request(WRITERS, { mode: 'exclusive' }, () => release.promise);
  const acquire = managedWriters({ locks, hold, writes, census: async () => 'clear', wait: 30 });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  let wrote = false;
  const writing = writes.run(() => {
    wrote = true;
  });
  await flush();
  assert.equal(wrote, false);
  assert.equal(
    manager.queue.filter(({ name }) => name === WRITERS).length,
    1,
    'only one shared restoration is queued'
  );
  release.resolve();
  await other;
  await writing;
  assert.equal(wrote, true);
});

test('another writer that keeps its shared hold makes the lease busy within the bounded wait, and this tab keeps writing', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  await writers(locks.client('other tab')).take();
  const counted = [];
  const acquire = managedWriters({
    locks: mine,
    hold,
    census: async () => counted.push('census') && 'clear',
    wait: 50,
  });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.deepEqual(counted, []);
  assert.deepEqual(locks.queue, []);
  assert.deepEqual(locks.held.map(({ clientId }) => clientId).sort(), ['mine', 'other tab']);
});
