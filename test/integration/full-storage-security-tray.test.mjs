import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNetwork, EXIT_KEY } from '../../src/seed/network.js';
import {
  DENIED_KEY,
  DEVICES_KEY,
  SESSION_KEY,
  seatNotices,
  UNLINKED_KEY,
} from '../../src/seed/tray.js';
import {
  bounded,
  flush,
  follower,
  guestJoin,
  hub,
  networkOf,
  ORIGIN,
  PAGE,
  present,
  refusedJoins,
  session,
  storage,
  tray,
  UNLINK_UNSAVED,
} from './full-storage-security-fixture.mjs';

test('the tab running SLICC hands the agent its own guests adapter', async () => {
  const kept = storage({});
  const owner = { ...tray(kept), kept };
  const local = networkOf(owner);
  const handed = Promise.withResolvers();
  const versions = { agent: '9.0.0' };
  const guests = seatNotices(owner.tray.guests, { show() {}, remove() {} });
  const presentation = present({
    app: {},
    board: {
      id: 'tab-1',
      owner: () => ({ tab: 'tab-1', versions }),
      on() {},
      ports: async () => ({ agent: {} }),
    },
    tabs: { set() {} },
    base: () => ({ network: local, notices: {} }),
    versions,
    chat: async () => ({
      connectAgent: async () => ({ close: async () => undefined }),
      createAgentModel: (_joined, options) => {
        handed.resolve(options.guests);
        return { agent: {} };
      },
    }),
    storage: kept,
    disk: async () => null,
    guests,
  });
  void presentation.attach();
  assert.equal(await bounded(handed.promise, "the owner tab's guests"), guests);
});

test('without a tray hub the agent gets no guests adapter', async () => {
  const handed = Promise.withResolvers();
  const versions = { agent: '9.0.0' };
  const presentation = present({
    app: {},
    board: {
      id: 'tab-1',
      owner: () => ({ tab: 'tab-1', versions }),
      on() {},
      ports: async () => ({ agent: {} }),
    },
    tabs: { set() {} },
    base: () => ({ network: {}, notices: {} }),
    versions,
    chat: async () => ({
      connectAgent: async () => ({ close: async () => undefined }),
      createAgentModel: (_joined, options) => {
        handed.resolve(options);
        return { agent: {} };
      },
    }),
    storage: storage({}),
    disk: async () => null,
    guests: null,
  });
  void presentation.attach();
  assert.equal(Object.hasOwn(await bounded(handed.promise, 'the agent options'), 'guests'), false);
});

test("a tab that isn't the owner mints and revokes guest seats through the owner, on the owner's live session, and the owner closes the seat's links", async (t) => {
  const kept = storage({ [SESSION_KEY]: session('stale') });
  const waiting = { ...tray(kept), kept };
  kept.set = [SESSION_KEY];
  const owner = tray(kept);
  const socket = await owner.lead();
  socket.deliver(guestJoin('guest-1', 'seat-1'));
  const guests = await follower(t, owner, waiting);
  assert.deepEqual(await guests.mint({ label: 'Guest' }), {
    id: 'minted-1',
    url: `${ORIGIN}/#seat=${encodeURIComponent(`${ORIGIN}/s/minted-1`)}`,
  });
  assert.equal(owner.requests.at(-1).path, '/api/tray/fresh-1/biscotto');
  await guests.revoke('seat-1');
  assert.equal(owner.made[0].closed, true);
  assert.deepEqual(owner.requests.at(-1), {
    path: '/api/tray/fresh-1/biscotto/stop',
    body: { id: 'seat-1' },
  });
  socket.deliver(guestJoin('guest-2', 'seat-1'));
  assert.deepEqual(refusedJoins(owner.sent), [['guest-2', 'this guest seat was revoked']]);
  assert.deepEqual(waiting.requests, []);
});

test('an unlink localStorage refuses still clears the chosen exit, in the router and in storage, before it says the unlink was not saved', async () => {
  const kept = storage(
    { [DEVICES_KEY]: { aabb: { name: 'Laptop', exit: true } }, [EXIT_KEY]: 'link:aabb' },
    { set: [UNLINKED_KEY] }
  );
  const leader = tray(kept);
  await leader.lead();
  let chosen = null;
  const router = {
    defaultExit: () => null,
    choose(id) {
      chosen = id;
    },
    chosen: () => chosen,
  };
  const dropped = [];
  const network = createNetwork(PAGE, {
    tray: leader.tray,
    router,
    links: { devices: () => [], on() {}, drop: (id) => dropped.push(id) },
    storage: kept,
  }).port;
  assert.equal(chosen, 'link:aabb');
  await assert.rejects(network.unlink('aabb'), { message: UNLINK_UNSAVED });
  assert.equal(chosen, null);
  assert.equal(kept.getItem(EXIT_KEY), null);
  assert.equal(leader.tray.known('aabb'), false);
  await network.unlink('eeff');
  assert.deepEqual(dropped, ['eeff']);
});

test('a claim of the old tray that answers only after a rotation is dropped, so with the denial refused a reload leads the rotated tray, not the old one', async () => {
  const kept = storage({});
  const shared = hub();
  const first = tray(kept, { shared });
  await first.lead();
  const seat = await first.tray.guests.mint({ label: 'Guest' });
  first.tray.stop();
  kept.set = [DENIED_KEY];
  const late = shared.hold('fresh-1');
  const second = tray(kept, { shared });
  second.tray.start();
  await bounded(late.arrived, 'the claim of the old tray');
  await second.tray.rotate();
  second.sockets.at(-1).deliver({ type: 'leader.connected' });
  await second.tray.guests.revoke(seat.id);
  late.release();
  await flush();
  await flush();
  assert.equal(second.tray.status().joinUrl, `${ORIGIN}/join/fresh-2`);
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-2');
  assert.equal(second.sockets.length, 1);
  const before = shared.requests.length;
  const reloaded = tray(kept, { shared });
  await reloaded.lead();
  assert.equal(reloaded.tray.status().joinUrl, `${ORIGIN}/join/fresh-2`);
  assert.deepEqual(
    shared.requests.slice(before).map(({ path }) => path),
    ['/controller/fresh-2']
  );
});

test('a rotate that fails while a reconnect is in flight leaves that reconnect to lead the tray, and schedules nothing more', async () => {
  const kept = storage({});
  const shared = hub();
  const first = tray(kept, { shared });
  await first.lead();
  first.tray.stop();
  const late = shared.hold('fresh-1');
  const second = tray(kept, { shared });
  second.tray.start();
  await bounded(late.arrived, 'the reconnect');
  shared.refusing.create = true;
  await assert.rejects(second.tray.rotate(), { message: 'the tray hub answered 503' });
  assert.equal(second.timers.pending(), 0);
  late.release();
  await flush();
  assert.equal(second.sockets.length, 1);
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-1');
  assert.equal(second.timers.pending(), 0);
});

test('a rotate that fails on a tray with no socket and no reconnect in flight schedules the next reconnect', async () => {
  const shared = hub();
  shared.refusing.create = true;
  const leader = tray(storage({}), { shared });
  leader.tray.start();
  await bounded(leader.timers.armed(1_000), 'the retry after the first claim failed');
  assert.equal(leader.tray.status().state, 'failed');
  await assert.rejects(leader.tray.rotate(), { message: 'the tray hub answered 503' });
  await bounded(leader.timers.armed(2_000), 'the retry the failed rotate scheduled');
  shared.refusing.create = false;
  await leader.timers.advance(2_000);
  assert.equal(leader.sockets.length, 1);
});

for (const [what, fault] of [
  ['the session write throws', 'write'],
  ['the socket would not open', 'open'],
]) {
  test(`a reconnect whose claim answers but ${what} goes failed, schedules a retry, and leads a tray on it`, async () => {
    const failure = new TypeError('storage broke');
    const kept = storage({}, { error: () => failure });
    const leader = tray(kept);
    if (fault === 'write') kept.set = [SESSION_KEY];
    else leader.faults.open = 1;
    leader.tray.start();
    await bounded(leader.timers.armed(1_000), 'the retry');
    assert.equal(leader.sockets.length, 0);
    assert.deepEqual(
      [leader.tray.status().state, leader.tray.status().error],
      ['failed', fault === 'write' ? 'storage broke' : 'the socket would not open']
    );
    kept.set = [];
    await leader.timers.advance(1_000);
    assert.equal(leader.sockets.length, 1);
    assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-2');
  });
}

test('a rotate whose session write throws keeps a connected tray on its old session, schedules nothing, and throws that error', async () => {
  const failure = new TypeError('storage broke');
  const kept = storage({}, { error: () => failure });
  const leader = tray(kept);
  const socket = await leader.lead();
  kept.set = [SESSION_KEY];
  await assert.rejects(leader.tray.rotate(), (thrown) => thrown === failure);
  assert.equal(leader.sockets.length, 1);
  assert.equal(leader.sockets[0], socket);
  assert.equal(leader.tray.status().joinUrl, `${ORIGIN}/join/fresh-1`);
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-1');
  assert.equal(leader.timers.pending(), 0);
});

test('a rotate whose session write throws while a reconnect is in flight leaves that reconnect to lead the tray', async () => {
  const failure = new TypeError('storage broke');
  const kept = storage({});
  const shared = hub();
  const first = tray(kept, { shared });
  await first.lead();
  first.tray.stop();
  const late = shared.hold('fresh-1');
  const second = tray(kept, { shared });
  second.tray.start();
  await bounded(late.arrived, 'the reconnect');
  kept.set = [SESSION_KEY];
  kept.error = () => {
    kept.set = [];
    return failure;
  };
  await assert.rejects(second.tray.rotate(), (thrown) => thrown === failure);
  assert.equal(second.timers.pending(), 0);
  late.release();
  await flush();
  assert.equal(second.sockets.length, 1);
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-1');
});

test('a rotate whose session write throws on a tray with no socket and no reconnect in flight schedules the next reconnect', async () => {
  const failure = new TypeError('storage broke');
  const shared = hub();
  shared.refusing.create = true;
  const kept = storage({});
  const leader = tray(kept, { shared });
  leader.tray.start();
  await bounded(leader.timers.armed(1_000), 'the retry after the first claim failed');
  shared.refusing.create = false;
  kept.set = [SESSION_KEY];
  kept.error = () => {
    kept.set = [];
    return failure;
  };
  await assert.rejects(leader.tray.rotate(), (thrown) => thrown === failure);
  await bounded(leader.timers.armed(2_000), 'the retry the failed rotate scheduled');
  await leader.timers.advance(2_000);
  assert.equal(leader.sockets.length, 1);
});
