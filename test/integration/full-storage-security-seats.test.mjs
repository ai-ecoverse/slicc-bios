import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DENIED_KEY,
  DENY_MS,
  DEVICES_KEY,
  SESSION_KEY,
  UNLINKED_KEY,
} from '../../src/seed/tray.js';
import {
  ACCESS_UNSAVED,
  clock,
  guestJoin,
  hub,
  ORIGIN,
  quota,
  REFUSALS,
  ROTATE_UNSAVED,
  refusal,
  refusedJoins,
  rethrown,
  session,
  stops,
  storage,
  tray,
  trays,
  UNLINK_UNSAVED,
} from './full-storage-security-fixture.mjs';

for (const name of REFUSALS) {
  test(`a tray session localStorage refuses with ${name} still connects, seats are minted on the live session, and the stale stored session is removed so the next boot starts a fresh tray`, async () => {
    const kept = storage(
      { [SESSION_KEY]: session('stale') },
      { set: [SESSION_KEY], error: refusal(name) }
    );
    const leader = tray(kept);
    await leader.lead();
    assert.equal(leader.tray.status().state, 'ready');
    assert.equal(leader.tray.status().joinUrl, `${ORIGIN}/join/fresh-1`);
    assert.equal(kept.getItem(SESSION_KEY), null);
    await leader.tray.guests.mint({ label: 'Guest' });
    assert.equal(leader.requests.at(-1).path, '/api/tray/fresh-1/biscotto');
  });

  test(`a reconnect in the same owner keeps its live tray session though localStorage refused it with ${name}`, async () => {
    const kept = storage({}, { set: [SESSION_KEY], error: refusal(name) });
    const leader = tray(kept);
    await leader.lead();
    leader.tray.stop();
    const before = trays(leader.requests);
    await leader.lead();
    assert.equal(leader.tray.status().joinUrl, `${ORIGIN}/join/fresh-1`);
    assert.deepEqual(
      leader.requests.slice(before).map(({ path }) => path),
      ['/controller/fresh-1']
    );
  });

  test(`a rotated join URL whose session localStorage refuses both to write and to remove with ${name} is used in the tab and reported as not saved`, async () => {
    const kept = storage(
      { [SESSION_KEY]: session('stale') },
      { set: [SESSION_KEY], remove: [SESSION_KEY], error: refusal(name) }
    );
    const leader = tray(kept);
    await leader.lead();
    await assert.rejects(leader.tray.rotate(), { message: ROTATE_UNSAVED });
    leader.sockets.at(-1).deliver({ type: 'leader.connected' });
    assert.equal(leader.tray.status().joinUrl, `${ORIGIN}/join/fresh-2`);
  });

  test(`a device permission taken back while localStorage refuses it with ${name} is gone in the tab, and the stored devices are removed so a reload grants nothing`, async () => {
    const kept = storage(
      { [DEVICES_KEY]: { aabb: { name: 'Laptop', control: true, view: true } } },
      { set: [DEVICES_KEY], error: refusal(name) }
    );
    const leader = tray(kept);
    await leader.lead();
    assert.equal(leader.tray.controlAllowed('aabb'), true);
    await leader.tray.setAccess('aabb', 'control', false);
    assert.equal(leader.tray.controlAllowed('aabb'), false);
    assert.equal(kept.getItem(DEVICES_KEY), null);
    const reloaded = tray(kept);
    await reloaded.lead();
    assert.equal(reloaded.tray.controlAllowed('aabb'), false);
  });

  test(`a device permission taken back while localStorage refuses both its write and its removal with ${name} is gone in the tab and reported as not saved`, async () => {
    const kept = storage(
      { [DEVICES_KEY]: { aabb: { name: 'Laptop', control: true, view: true } } },
      { set: [DEVICES_KEY], remove: [DEVICES_KEY], error: refusal(name) }
    );
    const leader = tray(kept);
    await leader.lead();
    await assert.rejects(leader.tray.setAccess('aabb', 'control', false), {
      message: ACCESS_UNSAVED,
    });
    assert.equal(leader.tray.controlAllowed('aabb'), false);
  });

  test(`a device unlinked while localStorage refuses it with ${name} is refused for the rest of the tab, the stored unlinks are left as they were, and the unlink is reported as not saved`, async () => {
    const links = new Map([['controller-1', { bootstrapId: 'bootstrap-1' }]]);
    const kept = storage(
      { [DEVICES_KEY]: { aabb: { name: 'Laptop' } }, [UNLINKED_KEY]: ['ccdd'] },
      { set: [UNLINKED_KEY], error: refusal(name) }
    );
    const leader = tray(kept, { links });
    const socket = await leader.lead();
    await assert.rejects(leader.tray.forget('aabb'), { message: UNLINK_UNSAVED });
    assert.equal(leader.tray.known('aabb'), false);
    assert.deepEqual(JSON.parse(kept.getItem(UNLINKED_KEY)), ['ccdd']);
    socket.deliver({
      type: 'bootstrap.answer',
      controllerId: 'controller-1',
      bootstrapId: 'bootstrap-1',
      answer: { sdp: 'a=fingerprint:sha-256 AA:BB' },
    });
    assert.deepEqual(
      leader.sent.filter(({ type }) => type === 'bootstrap.failed').map(({ code }) => code),
      ['UNLINKED']
    );
    assert.equal(links.has('controller-1'), false);
  });

  test(`with localStorage refusing revoked seats (${name}), a revoked seat's links close, the hub stops it, and it stays refused for the rest of the tab, past the seat's expiry`, async () => {
    const kept = storage({}, { set: [DENIED_KEY], error: refusal(name) });
    const leader = tray(kept);
    const socket = await leader.lead();
    socket.deliver(guestJoin('guest-1', 'seat-1'));
    socket.deliver(guestJoin('guest-2', 'seat-2'));
    await leader.tray.guests.revoke('seat-1');
    socket.deliver({ type: 'biscotto.revoked', biscottoId: 'seat-2' });
    assert.deepEqual(
      leader.made.map(({ closed }) => closed),
      [true, true]
    );
    assert.deepEqual(leader.requests.at(-1), {
      path: '/api/tray/fresh-1/biscotto/stop',
      body: { id: 'seat-1' },
    });
    await leader.timers.advance(DENY_MS * 2);
    socket.deliver(guestJoin('guest-3', 'seat-1'));
    socket.deliver(guestJoin('guest-4', 'seat-2'));
    assert.deepEqual(refusedJoins(leader.sent), [
      ['guest-3', 'this guest seat was revoked'],
      ['guest-4', 'this guest seat was revoked'],
    ]);
    assert.equal(kept.getItem(DENIED_KEY), null);
  });

  test(`a revoke whose denial localStorage refuses with ${name} and whose hub stop fails says the guest is refused only until the tab closes`, async () => {
    const kept = storage({}, { set: [DENIED_KEY], error: refusal(name) });
    const leader = tray(kept, { stop: 500 });
    const socket = await leader.lead();
    socket.deliver(guestJoin('guest-1', 'seat-1'));
    await assert.rejects(leader.tray.guests.revoke('seat-1'), {
      message:
        'SLICC refuses this guest until this tab closes, because this browser’s storage is full or blocked, and the tray hub didn’t revoke the link: the tray hub answered 500',
    });
    assert.equal(leader.made[0].closed, true);
  });
}

test("a denial localStorage keeps is honoured by a reloaded tab until the seat's expiry, and a failed hub stop says seven refuses the guest from now on", async () => {
  const kept = storage({});
  const timers = clock();
  const leader = tray(kept, { timers, stop: 500 });
  await leader.lead();
  await assert.rejects(leader.tray.guests.revoke('seat-1'), {
    message:
      'SLICC refuses this guest from now on, but the tray hub didn’t revoke the link: the tray hub answered 500',
  });
  const reloaded = tray(kept, { timers });
  const socket = await reloaded.lead();
  socket.deliver(guestJoin('guest-1', 'seat-1'));
  await timers.advance(DENY_MS + 1);
  socket.deliver(guestJoin('guest-2', 'seat-1'));
  assert.deepEqual(refusedJoins(reloaded.sent), [['guest-1', 'this guest seat was revoked']]);
});

test("a stored deny list that isn't a map of seats is ignored, and the next revoke replaces it", async () => {
  const kept = storage({ [DENIED_KEY]: 7 });
  const leader = tray(kept);
  const socket = await leader.lead();
  socket.deliver(guestJoin('guest-1', 'seat-1'));
  assert.deepEqual(refusedJoins(leader.sent), []);
  await leader.tray.guests.revoke('seat-1');
  assert.deepEqual(Object.keys(JSON.parse(kept.getItem(DENIED_KEY))), ['seat-1']);
});

test('a seat minted before a rotation is stopped on the tray that minted it, so when the denial and the rotated session are refused, a reload that leads that tray again finds the seat stopped', async () => {
  const kept = storage({});
  const shared = hub();
  const leader = tray(kept, { shared });
  await leader.lead();
  const seat = await leader.tray.guests.mint({ label: 'Guest' });
  kept.set = [SESSION_KEY, DENIED_KEY];
  kept.remove = [SESSION_KEY];
  await assert.rejects(leader.tray.rotate(), { message: ROTATE_UNSAVED });
  leader.sockets.at(-1).deliver({ type: 'leader.connected' });
  assert.equal(leader.tray.status().joinUrl, `${ORIGIN}/join/fresh-2`);
  await leader.tray.guests.revoke(seat.id);
  assert.deepEqual(stops(shared.requests), [['fresh-1', seat.id]]);
  assert.equal(kept.getItem(DENIED_KEY), null);
  const reloaded = tray(kept, { shared });
  await reloaded.lead();
  assert.equal(reloaded.tray.status().joinUrl, `${ORIGIN}/join/fresh-1`);
  assert.deepEqual(shared.seats.get(seat.id), { tray: 'fresh-1', revoked: true });
});

test("a seat this tab didn't mint is stopped on the tray it leads and on the tray storage would lead after a reload", async () => {
  const kept = storage({});
  const shared = hub();
  const first = tray(kept, { shared });
  await first.lead();
  const seat = await first.tray.guests.mint({ label: 'Guest' });
  const second = tray(kept, { shared });
  await second.lead();
  kept.set = [SESSION_KEY];
  kept.remove = [SESSION_KEY];
  await assert.rejects(second.tray.rotate(), { message: ROTATE_UNSAVED });
  await second.tray.guests.revoke(seat.id);
  assert.deepEqual(stops(shared.requests).sort(), [
    ['fresh-1', seat.id],
    ['fresh-2', seat.id],
  ]);
  assert.deepEqual(shared.seats.get(seat.id), { tray: 'fresh-1', revoked: true });
});

test('a hub stop that fails with something other than an error is reported with what it said', async () => {
  const leader = tray(storage({}), { stop: 'hung' });
  await leader.lead();
  await assert.rejects(leader.tray.guests.revoke('seat-1'), {
    message:
      'SLICC refuses this guest from now on, but the tray hub didn’t revoke the link: the tray hub hung up',
  });
});

test('a second revoke of a seat its own tray already stopped counts as stopped', async () => {
  const kept = storage({});
  const shared = hub();
  const leader = tray(kept, { shared });
  await leader.lead();
  const seat = await leader.tray.guests.mint({ label: 'Guest' });
  await leader.tray.guests.revoke(seat.id);
  await leader.tray.guests.revoke(seat.id);
  assert.deepEqual(stops(shared.requests), [
    ['fresh-1', seat.id],
    ['fresh-1', seat.id],
  ]);
});

test('a deny-list write that throws null still closes the seat and stops it on the hub, and then throws null', async () => {
  const kept = storage({}, { set: [DENIED_KEY], error: () => null });
  const shared = hub();
  const leader = tray(kept, { shared });
  const socket = await leader.lead();
  const seat = await leader.tray.guests.mint({ label: 'Guest' });
  socket.deliver(guestJoin('guest-1', seat.id));
  await assert.rejects(leader.tray.guests.revoke(seat.id), (thrown) => thrown === null);
  assert.equal(leader.made[0].closed, true);
  assert.deepEqual(stops(shared.requests), [['fresh-1', seat.id]]);
});

test('an unlink localStorage saves overrides the device grants it could neither rewrite nor remove, in the tab and after a reload', async () => {
  const grants = {
    name: 'SLICC on Mac',
    kind: 'seven',
    view: true,
    control: true,
    terminal: true,
    browser: true,
  };
  const kept = storage(
    { [DEVICES_KEY]: { aabb: grants } },
    { set: [DEVICES_KEY], remove: [DEVICES_KEY] }
  );
  const leader = tray(kept);
  await leader.lead();
  assert.deepEqual(
    [leader.tray.controlAllowed('aabb'), leader.tray.browserAllowed('aabb')],
    [true, true]
  );
  assert.ok(Object.values(leader.tray.access('aabb')).every(Boolean));
  assert.deepEqual(
    [leader.tray.controlAllowed('ccdd'), leader.tray.browserAllowed('ccdd')],
    [false, false]
  );
  await leader.tray.forget('aabb');
  assert.deepEqual(JSON.parse(kept.getItem(UNLINKED_KEY)), ['aabb']);
  assert.deepEqual(JSON.parse(kept.getItem(DEVICES_KEY)), { aabb: grants });
  const reloaded = tray(kept);
  const unlinked = (made) => ({
    known: made.known('aabb'),
    control: made.controlAllowed('aabb'),
    browser: made.browserAllowed('aabb'),
    access: Object.values(made.access('aabb')).some(Boolean),
    away: made.away().map(({ id }) => id),
  });
  const none = { known: false, control: false, browser: false, access: false, away: [] };
  assert.deepEqual(unlinked(leader.tray), none);
  assert.deepEqual(unlinked(reloaded.tray), none);
  await reloaded.lead();
  assert.deepEqual(unlinked(reloaded.tray), none);
  await assert.rejects(reloaded.tray.setAccess('aabb', 'control', true), {
    message: 'That device isn’t linked.',
  });
});

test('a tab that becomes the owner reads the tray session, device grants and unlinks the previous owner left, not what it saw when it loaded', async () => {
  const kept = storage({
    [SESSION_KEY]: session('stale'),
    [DEVICES_KEY]: { aabb: { name: 'Laptop', control: true, view: true } },
    [UNLINKED_KEY]: [],
  });
  const waiting = tray(kept);
  assert.equal(waiting.tray.controlAllowed('aabb'), true);
  kept.removeItem(SESSION_KEY);
  kept.removeItem(DEVICES_KEY);
  kept.setItem(UNLINKED_KEY, JSON.stringify(['ccdd']));
  await waiting.lead();
  assert.equal(waiting.tray.controlAllowed('aabb'), false);
  assert.equal(waiting.tray.known('aabb'), false);
  assert.deepEqual(
    waiting.requests.map(({ path }) => path),
    ['/tray', '/controller/fresh-1']
  );
});

for (const [what, error] of rethrown()) {
  test(`a revoked seat whose write throws ${what} still closes its links and is stopped on the hub, and then that same error is thrown`, async () => {
    const kept = storage({}, { set: [DENIED_KEY], error: () => error });
    const leader = tray(kept);
    const socket = await leader.lead();
    socket.deliver(guestJoin('guest-1', 'seat-1'));
    await assert.rejects(leader.tray.guests.revoke('seat-1'), (thrown) => thrown === error);
    assert.equal(leader.made[0].closed, true);
    assert.equal(leader.requests.at(-1).path, '/api/tray/fresh-1/biscotto/stop');
    socket.deliver(guestJoin('guest-2', 'seat-1'));
    assert.deepEqual(refusedJoins(leader.sent), [['guest-2', 'this guest seat was revoked']]);
  });

  test(`a revoked seat whose write throws ${what} and whose hub stop can't reach the hub still throws that same storage error`, async () => {
    const kept = storage({}, { set: [DENIED_KEY], error: () => error });
    const leader = tray(kept, { stop: 'offline' });
    const socket = await leader.lead();
    socket.deliver(guestJoin('guest-1', 'seat-1'));
    await assert.rejects(leader.tray.guests.revoke('seat-1'), (thrown) => thrown === error);
    assert.equal(leader.made[0].closed, true);
    assert.equal(leader.requests.at(-1).path, '/api/tray/fresh-1/biscotto/stop');
  });

  test(`a refused tray device write whose removal throws ${what} rethrows that error unchanged`, async () => {
    let calls = 0;
    const kept = storage(
      { [DEVICES_KEY]: { aabb: { name: 'Laptop', control: true, view: true } } },
      {
        set: [DEVICES_KEY],
        remove: [DEVICES_KEY],
        error: () => (calls++ === 0 ? quota() : error),
      }
    );
    const leader = tray(kept);
    await leader.lead();
    await assert.rejects(
      leader.tray.setAccess('aabb', 'control', false),
      (thrown) => thrown === error
    );
  });

  test(`a tray device write that throws ${what} is rethrown unchanged`, async () => {
    const kept = storage(
      { [DEVICES_KEY]: { aabb: { name: 'Laptop', control: true, view: true } } },
      { set: [DEVICES_KEY], error: () => error }
    );
    const leader = tray(kept);
    await leader.lead();
    await assert.rejects(
      leader.tray.setAccess('aabb', 'control', false),
      (thrown) => thrown === error
    );
  });
}
