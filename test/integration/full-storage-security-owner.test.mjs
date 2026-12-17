import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExitRouter, DIRECT } from '../../src/seed/exits.js';
import { createNetwork, EXIT_KEY } from '../../src/seed/network.js';
import { createOs, osClient } from '../../src/seed/tabs.js';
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
  hub,
  ORIGIN,
  PAGE,
  quota,
  REFUSALS,
  refusal,
  rethrown,
  stops,
  storage,
  tray,
  UNLINK_UNSAVED,
} from './full-storage-security-fixture.mjs';

function exitTab(kept, made) {
  const router = createExitRouter();
  const dropped = [];
  const network = createNetwork(PAGE, {
    ...(made ? { tray: made.tray } : {}),
    router,
    links: { devices: () => [], on() {}, drop: (id) => dropped.push(id) },
    storage: kept,
  }).port;
  let emitted = 0;
  network.on('network', () => {
    emitted += 1;
  });
  return { router, network, dropped, emitted: () => emitted };
}

const exiting = (error) =>
  storage(
    { [DEVICES_KEY]: { aabb: { name: 'Laptop', exit: true } }, [EXIT_KEY]: 'link:aabb' },
    {
      set: [UNLINKED_KEY],
      remove: [EXIT_KEY],
      error: (key) => (key === EXIT_KEY ? error : quota()),
    }
  );

test('a linked device hears about a changed switch and a new join URL, and the rotate says how many were told', async () => {
  const opened = [];
  const link = {
    id: 'aabb',
    key: 'controller-1',
    mode: 'remote',
    peer: {},
    offer: {
      session: {
        caps: () => ['join', 'permissions'],
        open: async (meta) => {
          opened.push(meta.kind);
          return { closeWrite() {} };
        },
      },
    },
  };
  const kept = storage({ [DEVICES_KEY]: { aabb: { name: 'Laptop', view: true, control: true } } });
  const leader = tray(kept, { links: new Map([['controller-1', link]]) });
  await leader.lead();
  await leader.tray.setControl('aabb', false);
  assert.equal(leader.tray.controlAllowed('aabb'), false);
  assert.equal(await leader.tray.rotate(), 1);
  assert.deepEqual(opened, ['permissions', 'join']);
});

test('a claim that fails with something other than an error shows that the tray failed without a message', async () => {
  const shared = hub();
  shared.refusing.create = 'odd';
  const leader = tray(storage({}), { shared });
  leader.tray.start();
  await bounded(leader.timers.armed(1_000), 'the retry');
  assert.deepEqual(
    [leader.tray.status().state, leader.tray.status().error],
    ['failed', 'the tray failed without a message']
  );
});

for (const [what, supersede] of [
  ['a stop', (made) => made.tray.stop()],
  ['a newer rotate', (made) => made.tray.rotate()],
]) {
  test(`${what} during a rotation supersedes it: once its claim answers it tells no follower, publishes no session and opens no socket`, async () => {
    const kept = storage({});
    const shared = hub();
    const told = [];
    const follower = {
      id: 'aabb',
      key: 'controller-1',
      mode: 'remote',
      peer: {},
      offer: {
        session: {
          caps: () => ['join'],
          open: async (meta) => {
            told.push(meta.url);
            return { closeWrite() {} };
          },
        },
      },
    };
    const leader = tray(kept, { shared, links: new Map([['controller-1', follower]]) });
    await leader.lead();
    const held = shared.hold('fresh-2');
    const rotating = leader.tray.rotate();
    await bounded(held.arrived, "the rotation's claim");
    await supersede(leader);
    const sockets = leader.sockets.length;
    const stored = kept.getItem(SESSION_KEY);
    held.release();
    await assert.rejects(rotating, {
      message:
        'SLICC stopped linking devices, or made another new join URL, before this one was in use.',
    });
    assert.equal(leader.sockets.length, sockets);
    assert.equal(kept.getItem(SESSION_KEY), stored);
    assert.notEqual(JSON.parse(stored).trayId, 'fresh-2');
    assert.ok(!told.includes(`${ORIGIN}/join/fresh-2`), told.join(' '));
  });
}

test('a rotate that fails on a connected tray keeps its socket and schedules nothing', async () => {
  const shared = hub();
  const leader = tray(storage({}), { shared });
  await leader.lead();
  shared.refusing.create = true;
  await assert.rejects(leader.tray.rotate(), { message: 'the tray hub answered 503' });
  assert.equal(leader.sockets.length, 1);
  assert.equal(leader.tray.status().state, 'ready');
});

test('a claim that fails only after the tray stopped and started again is dropped, so the tray stays ready', async () => {
  const kept = storage({});
  const shared = hub();
  const first = tray(kept, { shared });
  await first.lead();
  first.tray.stop();
  const late = shared.hold('fresh-1');
  const second = tray(kept, { shared });
  second.tray.start();
  await bounded(late.arrived, 'the first claim');
  second.tray.stop();
  await second.lead();
  assert.equal(second.tray.status().state, 'ready');
  late.release(new TypeError('the hub hung up'));
  await flush();
  assert.equal(second.tray.status().state, 'ready');
  assert.equal(second.sockets.length, 1);
});

for (const [name, get, stale, sent] of [
  ['refuses to be read', [SESSION_KEY], null, 'unconfirmed'],
  ["isn't JSON", [], 'not json', 'stopped'],
]) {
  test(`when the stored tray session ${name}, a revoke of a seat another owner minted, which the led tray doesn't know, is ${sent}`, async () => {
    const kept = storage({});
    const shared = hub();
    const first = tray(storage({}), { shared });
    await first.lead();
    const seat = await first.tray.guests.mint({ label: 'Guest' });
    const leader = tray(kept, { shared });
    await leader.lead();
    if (stale) kept.setItem(SESSION_KEY, stale);
    kept.get = get;
    const revoked = leader.tray.guests.revoke(seat.id);
    if (sent === 'stopped') await revoked;
    else
      await assert.rejects(revoked, {
        message:
          'SLICC refuses this guest from now on, but couldn’t read which tray it leads from this browser’s storage, so it can’t tell whether the tray hub revoked the link.',
      });
    assert.deepEqual(stops(shared.requests), [['fresh-2', seat.id]]);
  });
}

test("when the stored tray session can't be read, a revoke the led tray confirms is stopped, and an unsaved denial says it holds until the tab closes", async () => {
  const kept = storage({});
  const shared = hub();
  const leader = tray(kept, { shared });
  await leader.lead();
  const seat = await leader.tray.guests.mint({ label: 'Guest' });
  const other = tray(kept, { shared });
  await other.lead();
  kept.get = [SESSION_KEY];
  await other.tray.guests.revoke(seat.id);
  assert.deepEqual(shared.seats.get(seat.id), { tray: 'fresh-1', revoked: true });
  kept.set = [DENIED_KEY];
  await assert.rejects(other.tray.guests.revoke(seat.id), {
    message:
      'SLICC refuses this guest until this tab closes, but couldn’t read which tray it leads from this browser’s storage, so it can’t tell whether the tray hub revoked the link.',
  });
});

test('a waiting tab that becomes the owner rereads the chosen exit, so an exit the old owner forgot is forgotten there too, and a stored choice is taken up', async () => {
  const kept = storage(
    { [DEVICES_KEY]: { aabb: { name: 'Laptop', exit: true } }, [EXIT_KEY]: 'link:aabb' },
    { set: [UNLINKED_KEY] }
  );
  const leader = tray(kept);
  await leader.lead();
  const owner = exitTab(kept, leader);
  const waiting = exitTab(kept);
  assert.deepEqual([owner.router.chosen(), waiting.router.chosen()], ['link:aabb', 'link:aabb']);
  await assert.rejects(owner.network.unlink('aabb'), { message: UNLINK_UNSAVED });
  assert.equal(kept.getItem(EXIT_KEY), null);
  assert.equal(waiting.router.chosen(), 'link:aabb');
  waiting.router.attach({});
  assert.equal(waiting.router.chosen(), null);
  for (const [stored, chosen] of [
    [DIRECT, DIRECT],
    ['link:ccdd', 'link:ccdd'],
    ['somewhere', null],
  ]) {
    const later = storage({});
    const tab = exitTab(later);
    assert.equal(tab.router.chosen(), null);
    later.setItem(EXIT_KEY, stored);
    tab.router.attach({});
    assert.equal(tab.router.chosen(), chosen, stored);
  }
});

for (const [what, error] of [...rethrown(), ['something without a message', { reason: 'odd' }]]) {
  test(`an unlink that can't be saved and an exit choice whose removal throws ${what} still emit, and report both, the unlink's error first`, async () => {
    const kept = exiting(error);
    const leader = tray(kept);
    await leader.lead();
    const owner = exitTab(kept, leader);
    const thrown = await owner.network.unlink('aabb').then(
      () => assert.fail('the unlink resolved'),
      (caught) => caught
    );
    assert.ok(thrown instanceof AggregateError);
    assert.equal(thrown.errors[0].message, UNLINK_UNSAVED);
    assert.equal(thrown.errors[1], error);
    const said = typeof error.message === 'string' ? error.message : 'it failed without a message';
    assert.equal(
      thrown.message,
      `${UNLINK_UNSAVED} SLICC also couldn’t forget that device as the exit for the next load: ${said}`
    );
    assert.equal(owner.router.chosen(), null);
    assert.ok(owner.emitted() > 0);
  });
}

test('an exit choice whose removal throws null after a saved unlink still emits, and then throws null', async () => {
  const kept = storage(
    { [DEVICES_KEY]: { aabb: { name: 'Laptop', exit: true } }, [EXIT_KEY]: 'link:aabb' },
    { remove: [EXIT_KEY], error: () => null }
  );
  const leader = tray(kept);
  await leader.lead();
  const owner = exitTab(kept, leader);
  await assert.rejects(owner.network.unlink('aabb'), (thrown) => thrown === null);
  assert.equal(owner.router.chosen(), null);
  assert.equal(leader.tray.known('aabb'), false);
  assert.ok(owner.emitted() > 0);
});

test("a revoke through the agent's guests adapter that rejects with null shows a notice that says so and rejects with null", async () => {
  const kept = storage({}, { set: [DENIED_KEY], error: () => null });
  const leader = tray(kept);
  await leader.lead();
  const shown = [];
  const guests = seatNotices(leader.tray.guests, {
    show: (notice) => shown.push(notice),
    remove() {},
  });
  await assert.rejects(guests.revoke('seat-1'), (thrown) => thrown === null);
  assert.deepEqual(
    shown.map(({ id, body }) => [id, body]),
    [['guest-seat-stop:seat-1', 'SLICC couldn’t confirm that the tray hub revoked the link.']]
  );
});

test('a call to the tab running SLICC whose handler throws null or a string is still answered, with a message', async (t) => {
  const os = createOs({
    nothing: () => {
      throw null;
    },
    words: () => {
      throw 'no';
    },
  });
  const ports = [os.open()];
  t.after(() => {
    for (const port of ports) port.close();
  });
  const client = osClient(ports[0]);
  await assert.rejects(bounded(client.call('nothing'), 'the answer'), {
    message: 'the tab running SLICC failed nothing without a message',
  });
  await assert.rejects(bounded(client.call('words'), 'the answer'), {
    message: 'the tab running SLICC failed words without a message',
  });
  await assert.rejects(bounded(client.call('missing'), 'the answer'), {
    message: 'the tab running SLICC has no missing',
  });
});

test('the leader socket ignores a message that is not JSON, and when the live socket closes the tray reconnects with backoff', async () => {
  const leader = tray(storage({}));
  const socket = await leader.lead();
  socket.raw('not json');
  assert.equal(leader.tray.status().state, 'ready');
  socket.drop();
  assert.equal(leader.tray.status().state, 'reconnecting');
  await bounded(leader.timers.armed(1_000), 'the reconnect backoff');
});

test("a tab that isn't the owner gets an answer and a notice when the owner's revoke rejects with null", async (t) => {
  const kept = storage({});
  const waiting = { ...tray(kept), kept };
  const owner = tray(kept);
  await owner.lead();
  kept.set = [DENIED_KEY];
  kept.error = () => null;
  const shown = [];
  const guests = await follower(t, owner, waiting, {
    show: (notice) => shown.push(notice),
    remove() {},
  });
  await assert.rejects(bounded(guests.revoke('seat-1'), "the owner's answer"), {
    message: 'the tab running SLICC failed networkCall without a message',
  });
  assert.deepEqual(
    shown.map(({ body }) => body),
    ['the tab running SLICC failed networkCall without a message']
  );
});

for (const name of REFUSALS) {
  test(`a tab becoming the owner whose stored exit choice refuses to be read with ${name} drops the cached link choice and finishes attaching`, () => {
    const kept = storage({ [EXIT_KEY]: 'link:aabb' }, { error: refusal(name) });
    const tab = exitTab(kept);
    assert.equal(tab.router.chosen(), 'link:aabb');
    kept.get = [EXIT_KEY];
    const kernel = {
      synced: 0,
      updateTransportTraits: async () => {
        kernel.synced += 1;
      },
    };
    assert.doesNotThrow(() => tab.router.attach(kernel));
    assert.equal(tab.router.chosen(), null);
    assert.ok(kernel.synced > 0);
  });
}

for (const [what, error] of rethrown()) {
  test(`a tab becoming the owner whose stored exit choice throws ${what} on reading drops the cached link choice and throws that error`, () => {
    const kept = storage({ [EXIT_KEY]: 'link:aabb' }, { error: () => error });
    const tab = exitTab(kept);
    kept.get = [EXIT_KEY];
    assert.throws(
      () => tab.router.attach({}),
      (thrown) => thrown === error
    );
    assert.equal(tab.router.chosen(), null);
  });
}
