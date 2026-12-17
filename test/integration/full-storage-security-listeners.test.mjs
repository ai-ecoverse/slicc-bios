import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOs, osClient } from '../../src/seed/tabs.js';
import { DENIED_KEY, SESSION_KEY, trayPort } from '../../src/seed/tray.js';
import { createUpdates } from '../../src/seed/updates.js';
import {
  bounded,
  brokenConsole,
  guestJoin,
  hub,
  joinOf,
  joinTray,
  listening,
  mirrorNetwork,
  mirrorUpdates,
  networkOf,
  refusedJoins,
  serveNetwork,
  serveUpdates,
  storage,
  tray,
  unreadable,
  warnings,
} from './full-storage-security-fixture.mjs';

const throwingOnce = (tray, when, failure) => {
  const seen = { thrown: 0 };
  tray.on(() => {
    if (seen.thrown || !when(tray.status())) return;
    seen.thrown += 1;
    throw failure;
  });
  return seen;
};

const counting = () => {
  const reads = { count: 0 };
  return {
    reads,
    failure: {
      get message() {
        reads.count += 1;
        return `read-${reads.count}`;
      },
    },
  };
};

const syncing = (network, when) => {
  const sync = trayPort(network, { name: 'SLICC on Mac' });
  const seen = [];
  const fresh = Promise.withResolvers();
  sync.on('status', (current) => {
    if (when(current)) throw new TypeError('the panel broke');
  });
  sync.on('status', (current) => {
    seen.push(current.joinUrl);
    if (when(current)) fresh.resolve();
  });
  return { seen, fresh: fresh.promise };
};

test("a tray status listener that throws a value whose message can't be read, while the console throws too, leaves the listener after it hearing the drop and a reconnect that leads the tray again, and the tray says it failed without a message", async (t) => {
  const warned = brokenConsole(t);
  const leader = tray(storage({}));
  const socket = await leader.lead();
  const seen = throwingOnce(
    leader.tray,
    (current) => current.state === 'reconnecting',
    unreadable()
  );
  const heard = [];
  leader.tray.on(() => heard.push(leader.tray.status().state));
  socket.drop();
  assert.equal(seen.thrown, 1);
  assert.equal(heard.at(-1), 'reconnecting');
  assert.deepEqual(
    [leader.tray.status().state, leader.tray.status().error],
    ['reconnecting', 'the tray failed without a message']
  );
  assert.deepEqual(warnings(warned), ['tray: the tray failed without a message']);
  await bounded(leader.timers.armed(1_000), 'the reconnect');
  const before = leader.sockets.length;
  await leader.timers.advance(1_000);
  assert.equal(leader.sockets.length, before + 1);
  leader.sockets.at(-1).deliver({ type: 'leader.connected' });
  assert.deepEqual([leader.tray.status().state, leader.tray.status().error], ['ready', null]);
});

test("a tray status listener that throws reads its error's message once, so the tray's status and the console name the same failure", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const leader = tray(storage({}));
  const socket = await leader.lead();
  const { reads, failure } = counting();
  throwingOnce(leader.tray, (current) => current.state === 'reconnecting', failure);
  socket.drop();
  assert.equal(reads.count, 1);
  assert.equal(leader.tray.status().error, 'read-1');
  assert.deepEqual(warnings(warned), ['tray: read-1']);
});

test("a rotation whose replayed handler throws reads that error's message once, so the tray's status and the console name the same failure", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const { reads, failure } = counting();
  const kept = storage({}, { error: () => failure });
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  await leader.lead();
  kept.set = [DENIED_KEY];
  const slow = followers.hold(joinOf('fresh-2'));
  const rotating = leader.tray.rotate();
  await bounded(slow.arrived, "the rotation's telling");
  const staged = leader.sockets.at(-1);
  staged.deliver({ type: 'biscotto.revoked', biscottoId: 'seat-1' });
  staged.deliver({ type: 'leader.connected' });
  slow.release();
  assert.equal(await rotating, 1);
  assert.equal(reads.count, 1);
  assert.equal(leader.tray.status().error, 'read-1');
  assert.deepEqual(warnings(warned), ['tray: read-1']);
});

test('a tray status listener that throws when the tray goes reconnecting still leaves a reconnect that leads the tray again, and the tray reports its error', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const leader = tray(storage({}));
  const socket = await leader.lead();
  const seen = throwingOnce(
    leader.tray,
    (current) => current.state === 'reconnecting',
    new TypeError('the panel broke')
  );
  socket.drop();
  assert.equal(seen.thrown, 1);
  assert.deepEqual(
    [leader.tray.status().state, leader.tray.status().error],
    ['reconnecting', 'the panel broke']
  );
  assert.deepEqual(
    warned.mock.calls.map(({ arguments: [line] }) => line),
    ['tray: the panel broke']
  );
  await bounded(leader.timers.armed(1_000), 'the reconnect');
  const before = leader.sockets.length;
  await leader.timers.advance(1_000);
  assert.equal(leader.sockets.length, before + 1);
  leader.sockets.at(-1).deliver({ type: 'leader.connected' });
  assert.deepEqual([leader.tray.status().state, leader.tray.status().error], ['ready', null]);
});

test("a tray status listener that throws when a claim fails leaves the claim's failure in the tray's status, logs the listener's error, and still schedules the retry", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const shared = hub();
  shared.refusing.create = true;
  const leader = tray(storage({}), { shared });
  const seen = throwingOnce(
    leader.tray,
    (current) => current.state === 'failed',
    new TypeError('the panel broke')
  );
  leader.tray.start();
  await bounded(leader.timers.armed(1_000), 'the retry after the claim failed');
  assert.equal(seen.thrown, 1);
  assert.deepEqual(
    [leader.tray.status().state, leader.tray.status().error],
    ['failed', 'the tray hub answered 503']
  );
  assert.deepEqual(
    warned.mock.calls.map(({ arguments: [line] }) => line),
    ['tray: the panel broke']
  );
  shared.refusing.create = false;
  await leader.timers.advance(1_000);
  assert.equal(leader.sockets.length, 1);
});

test('a tray status listener that throws when a rotation publishes its new join URL leaves the tray leading the new socket, resolves the rotation, and the tray reports its error', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const kept = storage({});
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  await leader.lead();
  const network = networkOf(leader);
  const seen = throwingOnce(
    leader.tray,
    (current) => current.joinUrl === joinOf('fresh-2'),
    new TypeError('the panel broke')
  );
  const slow = followers.hold(joinOf('fresh-2'));
  const rotating = leader.tray.rotate();
  await bounded(slow.arrived, "the rotation's telling");
  const staged = leader.sockets.at(-1);
  staged.deliver({ type: 'biscotto.revoked', biscottoId: 'seat-1' });
  slow.release();
  assert.equal(await rotating, 1);
  assert.equal(seen.thrown, 1);
  assert.deepEqual(leader.sockets, [staged]);
  assert.deepEqual(followers.told, [joinOf('fresh-2')]);
  assert.equal(network.status().links.joinUrl, joinOf('fresh-2'));
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-2');
  assert.equal(leader.tray.status().error, 'the panel broke');
  assert.deepEqual(
    warned.mock.calls.map(({ arguments: [line] }) => line),
    ['tray: the panel broke']
  );
  staged.deliver(guestJoin('guest-1', 'seat-1'));
  assert.deepEqual(refusedJoins(leader.sent), [['guest-1', 'this guest seat was revoked']]);
  staged.deliver({ type: 'leader.connected' });
  assert.deepEqual(
    [leader.tray.status().state, leader.tray.status().joinUrl, leader.tray.status().error],
    ['ready', joinOf('fresh-2'), null]
  );
});

test('a Sync subscriber that throws on the new join URL, registered before a healthy one, leaves the rotation resolved and the healthy one seeing that URL', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const kept = storage({});
  const followers = listening();
  const leader = tray(kept, { links: followers.links });
  await leader.lead();
  const network = networkOf(leader);
  const sync = syncing(network, (current) => current.joinUrl === joinOf('fresh-2'));
  assert.equal(await network.rotateJoinUrl(), 1);
  assert.equal(sync.seen.at(-1), joinOf('fresh-2'));
  assert.deepEqual(warnings(warned), ['network: the panel broke']);
  assert.deepEqual(
    [leader.tray.status().joinUrl, leader.tray.status().error],
    [joinOf('fresh-2'), null]
  );
  assert.equal(JSON.parse(kept.getItem(SESSION_KEY)).trayId, 'fresh-2');
  assert.deepEqual(followers.told, [joinOf('fresh-2')]);
});

test("a Sync subscriber on a follower tab's mirror that throws on the new join URL, registered before a healthy one, leaves the healthy one seeing that URL", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const leader = tray(storage({}));
  await leader.lead();
  const owned = networkOf(leader);
  const served = serveNetwork(owned);
  const serving = createOs(served.handlers);
  served.forward(serving);
  const port = serving.open();
  t.after(() => port.close());
  const os = osClient(port);
  const mirror = mirrorNetwork(os, { status: () => ({}) });
  const sync = syncing(mirror, (current) => current.joinUrl === joinOf('fresh-2'));
  assert.equal(await owned.rotateJoinUrl(), 0);
  await bounded(sync.fresh, 'the healthy subscriber seeing the new join URL');
  await bounded(os.call('network'), 'every update the rotation sent');
  assert.equal(sync.seen.at(-1), joinOf('fresh-2'));
  assert.equal(mirror.status().links.joinUrl, joinOf('fresh-2'));
  assert.deepEqual(warnings(warned), ['network: the panel broke']);
});

test("a follower tab's Install / Update mirror runs each subscriber in its own try, so one that throws doesn't keep the next from the update", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const serving = createOs({ updates: () => ({ items: [], ready: true, packages: [] }) });
  const port = serving.open();
  t.after(() => port.close());
  const os = osClient(port);
  const mirror = mirrorUpdates(os);
  const heard = { items: Promise.withResolvers(), packages: Promise.withResolvers() };
  for (const type of ['items', 'packages']) {
    mirror.on(type, (value) => {
      if (value.length) throw new TypeError(`the ${type} panel broke`);
    });
    mirror.on(type, (value) => {
      if (value.length) heard[type].resolve(value);
    });
  }
  await bounded(os.call('updates'), "the mirror's first snapshot");
  serving.emit('updates', { items: [{ id: 'xxd' }], ready: true });
  serving.emit('packages', [{ id: 'rsync' }]);
  assert.deepEqual(await bounded(heard.items.promise, 'the healthy items subscriber'), [
    { id: 'xxd' },
  ]);
  assert.deepEqual(await bounded(heard.packages.promise, 'the healthy packages subscriber'), [
    { id: 'rsync' },
  ]);
  assert.deepEqual(mirror.list(), [{ id: 'xxd' }]);
  assert.deepEqual(warnings(warned), [
    'updates: the items panel broke',
    'packages: the packages panel broke',
  ]);
});

test("a Sync subscriber that throws on an update from the agent's tray or from this tab's own, registered before a healthy one, leaves the healthy one seeing it", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const agentListeners = new Set();
  let budget = 10;
  const agent = {
    status: () => ({ budget }),
    on(type, listener) {
      agentListeners.add(listener);
      return () => agentListeners.delete(listener);
    },
  };
  const leader = tray(storage({}));
  await leader.lead();
  const sync = joinTray(agent, trayPort(networkOf(leader), { name: 'SLICC on Mac' }));
  const heard = [];
  sync.on('status', (current) => {
    if (current.budget === 42) throw new TypeError('the panel broke');
  });
  sync.on('status', (current) => heard.push([current.budget, current.joinUrl]));
  budget = 42;
  for (const listener of [...agentListeners]) listener();
  assert.deepEqual(heard, [[42, joinOf('fresh-1')]]);
  leader.tray.stop();
  assert.deepEqual(heard, [
    [42, joinOf('fresh-1')],
    [42, ''],
  ]);
  assert.deepEqual(
    warned.mock.calls.map(({ arguments: [line] }) => line),
    ['tray: the panel broke', 'tray: the panel broke']
  );
});

test("the owner's Install / Update subscribers that throw, registered before the follower tab's forwarding, still leave the follower tab's mirror the update", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const updates = createUpdates({ ready: true });
  updates.on('items', (items) => {
    if (items.some((item) => item.state === 'available'))
      throw new TypeError('the owner panel broke');
  });
  updates.on('packages', (list) => {
    if (list.length) throw new TypeError('the owner packages broke');
  });
  const served = serveUpdates(updates);
  const serving = createOs(served.handlers);
  served.forward(serving);
  const port = serving.open();
  t.after(() => port.close());
  const os = osClient(port);
  const mirror = mirrorUpdates(os);
  await bounded(os.call('updates'), "the mirror's first snapshot");
  const heard = { items: Promise.withResolvers(), packages: Promise.withResolvers() };
  mirror.on('items', (items) => {
    if (items.some((item) => item.state === 'available')) heard.items.resolve(items);
  });
  mirror.on('packages', (list) => {
    if (list.length) heard.packages.resolve(list);
  });
  updates.set('kernel', { state: 'available', to: '2.0.0' });
  updates.setPackages([{ id: 'rsync' }]);
  const items = await bounded(heard.items.promise, "the mirror's updated items");
  assert.equal(items.find((item) => item.id === 'kernel').to, '2.0.0');
  assert.deepEqual(await bounded(heard.packages.promise, "the mirror's packages"), [
    { id: 'rsync' },
  ]);
  assert.equal(mirror.get('kernel').state, 'available');
  assert.deepEqual(warnings(warned), [
    'updates: the owner panel broke',
    'packages: the owner packages broke',
  ]);
});
