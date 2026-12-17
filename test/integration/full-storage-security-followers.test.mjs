import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DENIED_KEY, SESSION_KEY } from '../../src/seed/tray.js';
import {
  bounded,
  flush,
  guestJoin,
  hub,
  joinOf,
  listening,
  networkOf,
  refusedJoins,
  storage,
  tray,
  trays,
} from './full-storage-security-fixture.mjs';

test('a rotate whose new socket would not open while a reconnect is in flight leaves that reconnect to lead the tray', async () => {
  const kept = storage({});
  const shared = hub();
  const first = tray(kept, { shared });
  await first.lead();
  first.tray.stop();
  const late = shared.hold('fresh-1');
  const second = tray(kept, { shared });
  second.tray.start();
  await bounded(late.arrived, 'the reconnect');
  second.faults.open = 1;
  await assert.rejects(second.tray.rotate(), { message: 'the socket would not open' });
  late.release();
  await flush();
  assert.equal(second.sockets.length, 1);
  assert.equal(second.tray.status().joinUrl, null);
  second.sockets[0].deliver({ type: 'leader.connected' });
  assert.equal(second.tray.status().joinUrl, joinOf('fresh-1'));
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-1');
});

test('a rotate whose new socket would not open on a connected tray keeps the old session, socket and followers, and schedules nothing', async () => {
  const kept = storage({});
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  const socket = await leader.lead();
  leader.faults.open = 1;
  await assert.rejects(leader.tray.rotate(), { message: 'the socket would not open' });
  assert.deepEqual(leader.sockets, [socket]);
  assert.equal(leader.tray.status().joinUrl, joinOf('fresh-1'));
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-1');
  assert.deepEqual(followers.told, []);
  assert.equal(leader.timers.pending(), 0);
});

test("a rotation overtaken while it was still telling the followers sends them the newer rotation's URL last", async () => {
  const kept = storage({});
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  await leader.lead();
  const slow = followers.hold(joinOf('fresh-2'));
  const older = leader.tray.rotate();
  await bounded(slow.arrived, "the older rotation's telling");
  const newer = leader.tray.rotate();
  await flush();
  slow.release();
  await assert.rejects(older, {
    message:
      'SLICC stopped linking devices, or made another new join URL, before this one was in use.',
  });
  assert.equal(await newer, 1);
  assert.deepEqual(followers.told, [joinOf('fresh-2'), joinOf('fresh-1'), joinOf('fresh-3')]);
  assert.equal(leader.tray.status().joinUrl, joinOf('fresh-3'));
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-3');
});

test('two rotations whose claims answer out of order leave the followers, the tray and storage on the newer one', async () => {
  const kept = storage({});
  const shared = hub();
  const followers = listening();
  const leader = tray(kept, { shared, links: followers.links });
  await leader.lead();
  const held = shared.hold('fresh-2');
  const older = leader.tray.rotate();
  await bounded(held.arrived, "the older rotation's claim");
  await leader.tray.rotate();
  held.release();
  await assert.rejects(older, {
    message:
      'SLICC stopped linking devices, or made another new join URL, before this one was in use.',
  });
  assert.deepEqual(followers.told, [joinOf('fresh-3')]);
  assert.equal(leader.tray.status().joinUrl, joinOf('fresh-3'));
});

test('a rotate whose session write throws after it told the followers tells them the join URL of the tray still led, and closes its new socket', async () => {
  const failure = new TypeError('storage broke');
  const kept = storage({}, { error: () => failure });
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  const socket = await leader.lead();
  kept.set = [SESSION_KEY];
  await assert.rejects(leader.tray.rotate(), (thrown) => thrown === failure);
  assert.deepEqual(followers.told, [joinOf('fresh-2'), joinOf('fresh-1')]);
  assert.deepEqual(leader.sockets, [socket]);
  assert.equal(leader.tray.status().joinUrl, joinOf('fresh-1'));
});

test('a rotation a stop overtook while it told the followers tells them the join URL the tray leads again when it starts', async () => {
  const kept = storage({});
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  await leader.lead();
  const slow = followers.hold(joinOf('fresh-2'));
  const rotating = leader.tray.rotate();
  await bounded(slow.arrived, "the rotation's telling");
  leader.tray.stop();
  slow.release();
  await assert.rejects(rotating, {
    message:
      'SLICC stopped linking devices, or made another new join URL, before this one was in use.',
  });
  assert.equal(followers.told.at(-1), joinOf('fresh-1'));
  assert.deepEqual(leader.sockets, []);
  await leader.lead();
  assert.equal(leader.tray.status().joinUrl, joinOf('fresh-1'));
});

test("a rotation on a tray whose socket dropped takes up the hub's connected message its new socket got while the followers were told, and cancels the pending reconnect", async () => {
  const kept = storage({});
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  const socket = await leader.lead();
  socket.drop();
  assert.equal(leader.tray.status().state, 'reconnecting');
  await bounded(leader.timers.armed(1_000), 'the reconnect the drop scheduled');
  const slow = followers.hold(joinOf('fresh-2'));
  const rotating = leader.tray.rotate();
  await bounded(slow.arrived, "the rotation's telling");
  const staged = leader.sockets.at(-1);
  assert.notEqual(staged, socket);
  staged.deliver({ type: 'leader.connected' });
  assert.equal(leader.tray.status().state, 'reconnecting');
  slow.release();
  assert.equal(await rotating, 1);
  assert.deepEqual(
    [leader.tray.status().state, leader.tray.status().joinUrl],
    ['ready', joinOf('fresh-2')]
  );
  const claims = trays(leader.requests);
  await leader.timers.advance(1_000);
  assert.equal(trays(leader.requests), claims);
  assert.deepEqual(leader.sockets, [socket, staged]);
});

test('a rotation whose new socket closed while the followers were told goes reconnecting once it leads it, and schedules a reconnect', async () => {
  const kept = storage({});
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  await leader.lead();
  const slow = followers.hold(joinOf('fresh-2'));
  const rotating = leader.tray.rotate();
  await bounded(slow.arrived, "the rotation's telling");
  const staged = leader.sockets.at(-1);
  staged.deliver({ type: 'leader.connected' });
  staged.drop();
  assert.equal(leader.tray.status().state, 'ready');
  slow.release();
  await rotating;
  assert.equal(leader.tray.status().state, 'reconnecting');
  await bounded(leader.timers.armed(1_000), 'the reconnect');
});

test("an overtaken rotation's new socket never hands the tray a message it got while staged", async () => {
  const kept = storage({});
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  const socket = await leader.lead();
  socket.drop();
  const slow = followers.hold(joinOf('fresh-2'));
  const rotating = leader.tray.rotate();
  await bounded(slow.arrived, "the rotation's telling");
  const staged = leader.sockets.at(-1);
  staged.deliver({ type: 'leader.connected' });
  leader.tray.stop();
  slow.release();
  await assert.rejects(rotating, {
    message:
      'SLICC stopped linking devices, or made another new join URL, before this one was in use.',
  });
  staged.deliver({ type: 'leader.connected' });
  assert.equal(leader.tray.status().state, 'idle');
});

test("an older rotation's correction can't be the followers' last word while a newer rotation is still telling them its URL", async () => {
  const kept = storage({});
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  await leader.lead();
  const b = followers.hold(joinOf('fresh-2'));
  const c = followers.hold(joinOf('fresh-3'));
  const older = leader.tray.rotate();
  await bounded(b.arrived, "the older rotation's telling");
  const newer = leader.tray.rotate();
  await flush();
  await flush();
  b.release();
  await assert.rejects(older, {
    message:
      'SLICC stopped linking devices, or made another new join URL, before this one was in use.',
  });
  await bounded(c.arrived, "the newer rotation's telling");
  c.release();
  assert.equal(await newer, 1);
  assert.deepEqual(followers.told, [joinOf('fresh-2'), joinOf('fresh-1'), joinOf('fresh-3')]);
  assert.equal(followers.told.at(-1), leader.tray.status().joinUrl);
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-3');
});

test('a rotate whose telling throws closes its new socket, tells the followers the join URL still led, and throws that error', async () => {
  const kept = storage({});
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  const socket = await leader.lead();
  const failure = new TypeError('the data channel is closed');
  followers.breaking(joinOf('fresh-2'), failure);
  await assert.rejects(leader.tray.rotate(), (thrown) => thrown === failure);
  assert.deepEqual(leader.sockets, [socket]);
  assert.deepEqual(followers.told, [joinOf('fresh-2'), joinOf('fresh-1')]);
  assert.equal(leader.tray.status().joinUrl, joinOf('fresh-1'));
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-1');
});

test('a rotate whose telling and correction both throw still closes its new socket and throws the first error', async () => {
  const followers = listening();
  const leader = tray(storage({}), { links: followers.links });
  const socket = await leader.lead();
  const failure = new TypeError('the data channel is closed');
  followers.breaking(joinOf('fresh-2'), failure);
  followers.breaking(joinOf('fresh-1'), new TypeError('still closed'));
  await assert.rejects(leader.tray.rotate(), (thrown) => thrown === failure);
  assert.deepEqual(leader.sockets, [socket]);
});

test('a committed rotation hands the tray every message its new socket got while staged, and its close, even when one of them throws, resolves, and reports that error', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const failure = new TypeError('storage broke');
  const kept = storage({}, { error: () => failure });
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  const socket = await leader.lead();
  socket.drop();
  kept.set = [DENIED_KEY];
  const slow = followers.hold(joinOf('fresh-2'));
  const rotating = leader.tray.rotate();
  await bounded(slow.arrived, "the rotation's telling");
  const staged = leader.sockets.at(-1);
  staged.deliver({ type: 'leader.connected' });
  staged.deliver({ type: 'biscotto.revoked', biscottoId: 'seat-1' });
  staged.drop();
  slow.release();
  assert.equal(await rotating, 1);
  assert.deepEqual(
    warned.mock.calls.map(({ arguments: [line] }) => line),
    ['tray: storage broke']
  );
  assert.equal(leader.tray.status().error, 'storage broke');
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-2');
  assert.equal(leader.tray.status().state, 'reconnecting');
  await bounded(leader.timers.armed(1_000), 'the reconnect the close scheduled');
  const before = leader.sockets.length;
  await leader.timers.advance(1_000);
  assert.equal(leader.sockets.length, before + 1);
  leader.sockets.at(-1).deliver(guestJoin('guest-2', 'seat-1'));
  assert.deepEqual(refusedJoins(leader.sent), [['guest-2', 'this guest seat was revoked']]);
});

test("a new join URL whose taking-up throws in a replayed handler still resolves in the Network panel, which shows the new URL, and the tray's status and the console report the handler's error", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const failure = { reason: 'an odd failure' };
  const kept = storage({}, { error: () => failure });
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  await leader.lead();
  const network = networkOf(leader);
  kept.set = [DENIED_KEY];
  const slow = followers.hold(joinOf('fresh-2'));
  const rotating = network.rotateJoinUrl();
  await bounded(slow.arrived, "the rotation's telling");
  const staged = leader.sockets.at(-1);
  staged.deliver({ type: 'biscotto.revoked', biscottoId: 'seat-1' });
  staged.deliver({ type: 'leader.connected' });
  slow.release();
  await rotating;
  assert.equal(network.status().links.joinUrl, joinOf('fresh-2'));
  assert.deepEqual(
    [leader.tray.status().state, leader.tray.status().joinUrl],
    ['ready', joinOf('fresh-2')]
  );
  assert.equal(leader.tray.status().error, 'the tray failed without a message');
  assert.equal(warned.mock.callCount(), 1);
  assert.equal(warned.mock.calls[0].arguments[0], 'tray: the tray failed without a message');
});
