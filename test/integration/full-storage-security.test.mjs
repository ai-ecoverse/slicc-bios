import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createExitRouter, DIRECT } from '../../src/seed/exits.js';
import { createFollow } from '../../src/seed/follow.js';
import {
  BACKOFF,
  createLeaders,
  joinKey,
  LEADERS_KEY,
  readLeaders,
} from '../../src/seed/leaders.js';
import { createLinks } from '../../src/seed/link.js';
import { createFolders, KEY, remember } from '../../src/seed/mounts.js';
import { createNetwork, EXIT_KEY } from '../../src/seed/network.js';
import { createOs, osClient } from '../../src/seed/tabs.js';
import {
  createTray,
  DENIED_KEY,
  DENY_MS,
  DEVICES_KEY,
  RUNTIME,
  SESSION_KEY,
  seatNotices,
  TRAY_HUB_KEY,
  trayPort,
  UNLINKED_KEY,
} from '../../src/seed/tray.js';
import { protectInstalls, update } from '../../src/seed/update.js';
import { createUpdates } from '../../src/seed/updates.js';
import { dropProtectedMounts } from '../../src/seed/users.js';

const STUBS = {
  '@ai-ecoverse/slicc-spectrum/ui':
    'export const panelCommand = () => undefined; export const confirm = () => undefined; export const surfaces = {};',
  '@ai-ecoverse/slicc-spectrum/kernel': 'export const createKernelModel = () => ({});',
};
registerHooks({
  resolve(specifier, context, next) {
    if (!Object.hasOwn(STUBS, specifier)) return next(specifier, context);
    return {
      url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`,
      shortCircuit: true,
    };
  },
});
const { joinTray, mirrorNetwork, mirrorUpdates, present, serveNetwork, serveUpdates } =
  await import('../../src/seed/present.js');

async function followPage() {
  const page = {
    location: new URL('http://127.0.0.1:9/os/follow.html'),
    localStorage: storage({}),
    history: { state: null, replaceState() {} },
  };
  const kept = Object.keys(page).map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]);
  for (const [key, value] of Object.entries(page))
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try {
    return await import('../../src/seed/follower.js');
  } finally {
    for (const [key, descriptor] of kept) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

const UNSAVED = 'but couldn’t save it because this browser’s storage is full or blocked, so';
const FORGET_UNSAVED = `Seven forgot that leader in this tab, ${UNSAVED} it comes back after a reload.`;
const DISCONNECT_UNSAVED = `Seven disconnected that leader in this tab, ${UNSAVED} it reconnects after a reload.`;
const ACCESS_UNSAVED = `Seven changed that device’s access in this tab, ${UNSAVED} a reload brings the old access back.`;
const UNLINK_UNSAVED = `Seven unlinked that device in this tab, ${UNSAVED} it can link again after a reload.`;
const ROTATE_UNSAVED = `Seven moved to a new join URL, ${UNSAVED} the old one can come back after a reload.`;
const REFUSALS = ['QuotaExceededError', 'SecurityError'];
const ORIGIN = 'http://127.0.0.1:9';
const JOIN = `${ORIGIN}/join/leader`;
const GONE = `${ORIGIN}/join/gone`;
const KEPT = await joinKey(JOIN);
const FORGOTTEN = await joinKey(GONE);
const refusal = (name) => () => new DOMException(`localStorage refused the write (${name})`, name);
const quota = refusal('QuotaExceededError');
const imposter = (name) => Object.assign(new Error(`a plain Error named ${name}`), { name });
const rethrown = () => [
  ['a TypeError', new TypeError('storage broke')],
  ...REFUSALS.map((name) => [`a plain Error named ${name}`, imposter(name)]),
];
const flush = () => new Promise((resolve) => setImmediate(resolve));

function clock(start = 1_000) {
  let at = start;
  let next = 0;
  const queue = new Map();
  const waiters = new Set();
  return {
    now: () => at,
    setTimeout(callback, ms = 0) {
      next += 1;
      queue.set(next, { at: at + ms, ms, callback });
      for (const waiter of [...waiters]) if (waiter.ms === ms) waiter.resolve();
      return next;
    },
    pending: () => queue.size,
    armed(ms) {
      if ([...queue.values()].some((item) => item.ms === ms)) return Promise.resolve();
      const waiter = { ms, ...Promise.withResolvers() };
      waiters.add(waiter);
      return waiter.promise.finally(() => waiters.delete(waiter));
    },
    clearTimeout: (id) => queue.delete(id),
    setInterval: () => 0,
    clearInterval() {},
    async advance(ms) {
      const end = at + ms;
      for (;;) {
        const [id, due] =
          [...queue].filter(([, item]) => item.at <= end).sort((a, b) => a[1].at - b[1].at)[0] ??
          [];
        if (!due) break;
        queue.delete(id);
        at = due.at;
        due.callback();
        await flush();
      }
      at = end;
      await flush();
    },
  };
}

function storage(entries = {}, { set = [], remove = [], get = [], error = quota } = {}) {
  const kept = new Map(
    Object.entries(entries).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : JSON.stringify(value),
    ])
  );
  return {
    set,
    remove,
    get,
    error,
    getItem(key) {
      if (this.get.includes(key)) throw this.error(key);
      return kept.get(key) ?? null;
    },
    setItem(key, value) {
      if (this.set.includes(key)) throw this.error(key);
      kept.set(key, String(value));
    },
    removeItem(key) {
      if (this.remove.includes(key)) throw this.error(key);
      kept.delete(key);
    },
  };
}

async function bounded(promise, what, ms = 5000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} didn't come in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

const folder = (target) => ({ type: 'hostfs', source: `laptop${target}`, target, options: {} });

for (const name of REFUSALS) {
  test(`a mounts list localStorage refuses with ${name} is removed, so no remembered folder is mounted again on the next boot`, () => {
    const kept = storage({ [KEY]: [folder('/mnt/old')] }, { set: [KEY], error: refusal(name) });
    assert.doesNotThrow(() => remember(kept, false, [], [folder('/mnt/new')]));
    assert.equal(kept.getItem(KEY), null);
    const stuck = storage(
      { [KEY]: [folder('/mnt/old')] },
      { set: [KEY], remove: [KEY], error: refusal(name) }
    );
    assert.doesNotThrow(() => remember(stuck, false, [], [folder('/mnt/new')]));
  });

  test(`under enforce, a mounts list whose rewrite without the protected folders is refused with ${name} is removed, and the notice still names them`, () => {
    const kept = storage(
      { [KEY]: [folder('/os/x'), folder('/mnt/a')] },
      { set: [KEY], error: refusal(name) }
    );
    const shown = [];
    const dropped = dropProtectedMounts({
      storage: kept,
      key: KEY,
      paths: ['/os'],
      notices: { show: (notice) => shown.push(notice.id) },
    });
    assert.deepEqual(
      dropped.map(({ target }) => target),
      ['/os/x']
    );
    assert.equal(kept.getItem(KEY), null);
    assert.deepEqual(shown, ['mounts-protected:/os/x']);
  });
}

for (const [what, error] of rethrown()) {
  test(`a mounts list write that throws ${what} is rethrown unchanged`, () => {
    const kept = storage({}, { set: [KEY], error: () => error });
    assert.throws(
      () => remember(kept, false, [], [folder('/mnt/new')]),
      (thrown) => thrown === error
    );
  });

  test(`a refused mounts list write whose removal throws ${what} rethrows that error unchanged`, () => {
    let calls = 0;
    const kept = storage(
      { [KEY]: [] },
      { set: [KEY], remove: [KEY], error: () => (calls++ === 0 ? quota() : error) }
    );
    assert.throws(
      () => remember(kept, false, [], [folder('/mnt/new')]),
      (thrown) => thrown === error
    );
  });

  test(`under enforce, a protected-folder rewrite that throws ${what} is rethrown unchanged`, () => {
    const kept = storage({ [KEY]: [folder('/os/x')] }, { set: [KEY], error: () => error });
    assert.throws(
      () =>
        dropProtectedMounts({ storage: kept, key: KEY, paths: ['/os'], notices: { show() {} } }),
      (thrown) => thrown === error
    );
  });
}

async function attached(kept, secret = false) {
  const table = [];
  const mounted = [];
  const kernel = {
    connect: async () => ({}),
    mounts: async () => table.map((entry) => ({ ...entry })),
    async mount(entry) {
      mounted.push(entry.target);
      table.push({ ...entry, state: 'ok' });
    },
  };
  const fs = {
    exists: async () => true,
    readdir: async () => [],
    stat: async () => null,
    watch: async () => {},
  };
  const folders = createFolders({
    storage: kept,
    secret,
    persist: async () => false,
    mark() {},
    attach: async () => ({ fs }),
  });
  const interval = globalThis.setInterval;
  globalThis.setInterval = () => 0;
  let port;
  try {
    port = await folders.attach(kernel, { files: { on() {}, list: async () => [] } });
  } finally {
    globalThis.setInterval = interval;
  }
  const events = [];
  port.files.on('mounts', (list) => events.push(list));
  return { folders, mounted, events };
}

const enforcing = (t) => {
  protectInstalls(true, true);
  t.after(() => protectInstalls(false));
};

for (const name of REFUSALS) {
  test(`under enforce, with a mounts list localStorage refuses to change (${name}), a boot's restore mounts no protected folder from it, finishes, and still says what is mounted`, async (t) => {
    enforcing(t);
    const kept = storage(
      { [KEY]: [folder('/os/x'), folder('/opt/agent'), folder('/mnt/a')] },
      { set: [KEY], remove: [KEY], error: refusal(name) }
    );
    const { folders, mounted, events } = await attached(kept);
    await bounded(folders.restore(), 'the restore');
    assert.deepEqual(mounted, ['/mnt/a']);
    assert.deepEqual(events, [['/mnt/a']]);
  });

  test(`with users not enforced, a mounts list localStorage refuses to change (${name}) is restored in full, and the restore finishes`, async () => {
    const kept = storage(
      { [KEY]: [folder('/os/x'), folder('/mnt/a')] },
      { set: [KEY], remove: [KEY], error: refusal(name) }
    );
    const { folders, mounted, events } = await attached(kept);
    await bounded(folders.restore(), 'the restore');
    assert.deepEqual(mounted, ['/os/x', '/mnt/a']);
    assert.deepEqual(events, [['/os/x', '/mnt/a']]);
  });
}

test('under enforce, a restore skips malformed remembered folders one at a time and still mounts the rest', async (t) => {
  enforcing(t);
  const kept = storage({
    [KEY]: [{ type: 'hostfs', source: 'laptop/x' }, null, 'junk', 7, folder('/mnt/a')],
  });
  const { folders, mounted, events } = await attached(kept);
  await bounded(folders.restore(), 'the restore');
  assert.deepEqual(mounted, ['/mnt/a']);
  assert.deepEqual(events, [['/mnt/a']]);
});

test('in a profile that keeps no folder handles, a restore skips the remembered fsa folders and mounts the rest', async () => {
  const kept = storage({
    [KEY]: [{ type: 'fsa', source: 'none', target: '/mnt/picked', options: {} }, folder('/mnt/a')],
  });
  const { folders, mounted } = await attached(kept, true);
  await bounded(folders.restore(), 'the restore');
  assert.deepEqual(mounted, ['/mnt/a']);
});

const unlinkedError = () =>
  Object.assign(new Error('EACCES: unlinked'), { code: 'EACCES', unlinked: true });
const offline = () => Object.assign(new Error('ENOTCONN: offline'), { code: 'ENOTCONN' });
const leaderRecord = { [KEPT]: { hub: ORIGIN, url: JOIN, name: 'SLICC on Mac', at: 1 } };

function leaders(kept, post, timers = clock()) {
  const posts = [];
  const forgets = [];
  const forgot = Promise.withResolvers();
  const following = createLeaders({
    storage: kept,
    post: (url, body) => {
      posts.push(url);
      return post(url, body);
    },
    name: 'seven on test',
    timers,
    now: timers.now,
    cert: async () => ({}),
    forget: async (hub) => {
      forgets.push(hub);
      forgot.resolve(hub);
    },
    newId: () => 'node-1',
  });
  return { following, posts, forgets, forgot: forgot.promise, timers };
}

const states = (following) => following.status().map(({ id, state }) => [id, state]);

for (const name of REFUSALS) {
  test(`a leader that unlinked this seven is dropped and not dialled again though its unlink mark is refused with ${name}, and a later open in the tab relinks with a fresh certificate`, async () => {
    const kept = storage({ [TRAY_HUB_KEY]: ORIGIN }, { set: [LEADERS_KEY], error: refusal(name) });
    const { following, posts, forgets, timers } = leaders(kept, async () => {
      throw unlinkedError();
    });
    await assert.rejects(bounded(following.open(JOIN, {}), 'the unlink'), {
      code: 'EACCES',
      message: 'that seven unlinked this one; run slicc again to link as a new device',
    });
    await timers.advance(BACKOFF.at(-1) * 2);
    assert.deepEqual(posts, [JOIN]);
    assert.deepEqual(following.status(), []);
    assert.deepEqual(readLeaders(kept), {});
    assert.deepEqual(forgets, []);
    await assert.rejects(bounded(following.open(JOIN, {}), 'the second open'), { code: 'EACCES' });
    assert.deepEqual(forgets, [ORIGIN]);
  });

  test(`a disconnect localStorage refuses with ${name} stops the leader's backoff in the tab and is reported as not saved`, async () => {
    const kept = storage(
      { [TRAY_HUB_KEY]: ORIGIN, [LEADERS_KEY]: leaderRecord },
      { set: [LEADERS_KEY], error: refusal(name) }
    );
    const { following, posts, timers } = leaders(kept, async () => {
      throw offline();
    });
    following.start();
    await bounded(timers.armed(BACKOFF[0]), 'the first backoff');
    await timers.advance(BACKOFF[0]);
    await bounded(timers.armed(BACKOFF[1]), 'the second backoff');
    assert.equal(posts.length, 2);
    await assert.rejects(following.disconnect(KEPT), { message: DISCONNECT_UNSAVED });
    await timers.advance(BACKOFF.at(-1) * 3);
    assert.equal(posts.length, 2);
    assert.deepEqual(states(following), [[KEPT, 'disconnected']]);
  });

  test(`a forget localStorage refuses with ${name} is reported as not saved, and a later open in the tab relinks with a fresh certificate`, async () => {
    const kept = storage(
      { [TRAY_HUB_KEY]: ORIGIN, [LEADERS_KEY]: leaderRecord },
      { set: [LEADERS_KEY], error: refusal(name) }
    );
    const { following, forgets, forgot } = leaders(kept, () => new Promise(() => {}));
    following.start();
    await assert.rejects(following.forget(KEPT), { message: FORGET_UNSAVED });
    assert.deepEqual(following.status(), []);
    void following.open(JOIN, {});
    assert.equal(await bounded(forgot, 'the relink that drops the old certificate'), ORIGIN);
    assert.deepEqual(forgets, [ORIGIN]);
  });
}

test('a disconnect and a forget localStorage keeps are saved: after a reload the disconnected leader is listed but not dialled, and the forgotten one is not followed', async () => {
  const kept = storage({
    [TRAY_HUB_KEY]: ORIGIN,
    [LEADERS_KEY]: {
      ...leaderRecord,
      [FORGOTTEN]: { hub: ORIGIN, url: GONE, name: 'SLICC on PC', at: 2 },
    },
  });
  const first = leaders(kept, () => new Promise(() => {}));
  first.following.start();
  await first.following.disconnect(KEPT);
  await first.following.forget(FORGOTTEN);
  const reloaded = leaders(kept, () => new Promise(() => {}));
  reloaded.following.start();
  await reloaded.timers.advance(BACKOFF.at(-1));
  assert.deepEqual(states(reloaded.following), [[KEPT, 'disconnected']]);
  assert.deepEqual(reloaded.posts, []);
});

for (const [what, error] of rethrown()) {
  test(`a leaders write that throws ${what} is rethrown unchanged`, async () => {
    const kept = storage(
      { [TRAY_HUB_KEY]: ORIGIN, [LEADERS_KEY]: leaderRecord },
      { set: [LEADERS_KEY], error: () => error }
    );
    const { following } = leaders(kept, () => new Promise(() => {}));
    following.start();
    await assert.rejects(following.disconnect(KEPT), (thrown) => thrown === error);
  });
}

const session = (id) => ({
  trayId: id,
  controllerId: `controller-${id}`,
  controllerUrl: `${ORIGIN}/controller/${id}`,
  joinUrl: `${ORIGIN}/join/${id}`,
  webhookUrl: null,
  leaderKey: `key-${id}`,
});

function hub({ stop } = {}) {
  const requests = [];
  const made = new Set();
  const seats = new Map();
  const holds = new Map();
  const refusing = { create: false };
  const hold = (id) => {
    const gate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    holds.set(id, gate);
    return {
      arrived: gate.arrived.promise,
      release: (failure) => gate.release.resolve(failure),
    };
  };
  const reply = (status, value) => ({
    status,
    ok: status < 400,
    json: async () => value,
    headers: new Headers(),
  });
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    requests.push({ path, body: init.body ? JSON.parse(init.body) : null });
    if (path === '/tray') {
      if (refusing.create === 'odd') throw { reason: 'odd' };
      if (refusing.create) return reply(503, {});
      const id = `fresh-${made.size + 1}`;
      made.add(id);
      return reply(201, {
        trayId: id,
        capabilities: {
          controller: { url: `${ORIGIN}/controller/${id}` },
          join: { url: `${ORIGIN}/join/${id}` },
        },
      });
    }
    const controller = /^\/controller\/(.+)$/.exec(path)?.[1];
    const gate = holds.get(controller);
    if (gate) {
      holds.delete(controller);
      gate.arrived.resolve();
      const failure = await gate.release.promise;
      if (failure) throw failure;
    }
    if (controller)
      return made.has(controller)
        ? reply(200, {
            role: 'leader',
            leaderKey: `key-${controller}`,
            websocket: { url: `${ORIGIN}/ws` },
          })
        : reply(404, {});
    const tray = /^\/api\/tray\/([^/]+)\//.exec(path)?.[1];
    if (path.endsWith('/biscotto/stop')) {
      if (stop === 'offline') throw new TypeError('the tray hub is offline');
      if (stop === 'hung') throw { toString: () => 'the tray hub hung up' };
      if (stop) return reply(stop, {});
      const seat = seats.get(JSON.parse(init.body).id);
      if (seat?.tray !== tray || seat.revoked) return reply(404, {});
      seat.revoked = true;
      return reply(200, {});
    }
    if (path.endsWith('/biscotto')) {
      const id = `minted-${seats.size + 1}`;
      seats.set(id, { tray, revoked: false });
      return reply(200, { id, url: `${ORIGIN}/s/${id}` });
    }
    return reply(500, {});
  };
  return { fetch, requests, seats, hold, refusing };
}

const stops = (requests) =>
  requests
    .filter(({ path }) => path.endsWith('/biscotto/stop'))
    .map(({ path, body }) => [path.split('/')[3], body.id]);

function peers() {
  const made = [];
  const channel = (label) => ({
    label,
    readyState: 'connecting',
    binaryType: '',
    addEventListener() {},
    send() {},
    close() {},
  });
  const makePeer = () => {
    const pc = {
      closed: false,
      localDescription: null,
      createDataChannel: channel,
      addEventListener() {},
      createOffer: async () => ({ type: 'offer', sdp: 'v=0' }),
      async setLocalDescription(description) {
        pc.localDescription = description;
      },
      close() {
        pc.closed = true;
      },
    };
    made.push(pc);
    return pc;
  };
  return { made, makePeer };
}

function tray(kept, { links = new Map(), timers = clock(), stop, shared = hub({ stop }) } = {}) {
  const { fetch, requests } = shared;
  const { made, makePeer } = peers();
  const sockets = [];
  const sent = [];
  let opened = Promise.withResolvers();
  const faults = { open: 0 };
  class Socket {
    readyState = 1;
    listeners = {};
    constructor(url) {
      if (faults.open > 0) {
        faults.open -= 1;
        throw new TypeError('the socket would not open');
      }
      this.url = url;
      sockets.push(this);
      opened.resolve(this);
    }
    addEventListener(type, listener) {
      this.listeners[type] = [...(this.listeners[type] ?? []), listener];
    }
    send(data) {
      sent.push(JSON.parse(data));
    }
    close() {
      const at = sockets.indexOf(this);
      if (at >= 0) sockets.splice(at, 1);
    }
    deliver(message) {
      this.raw(JSON.stringify(message));
    }
    raw(data) {
      for (const listener of this.listeners.message ?? []) listener({ data });
    }
    drop() {
      for (const listener of this.listeners.close ?? []) listener({});
    }
  }
  const created = createTray({
    links: { links, on() {}, drop: (key) => links.delete(key), identify() {} },
    origin: ORIGIN,
    page: ORIGIN,
    fetch,
    WebSocket: Socket,
    storage: kept,
    timers,
    onGuest: async () => {},
    makePeer,
    now: timers.now,
  });
  const lead = async () => {
    opened = Promise.withResolvers();
    created.start();
    const socket = await bounded(opened.promise, "the tray hub's socket");
    socket.deliver({ type: 'leader.connected' });
    return socket;
  };
  return { tray: created, lead, sent, requests, made, sockets, timers, faults };
}

const guestJoin = (controllerId, seat) => ({
  type: 'follower.join_requested',
  trust: 'biscotto',
  runtime: RUNTIME,
  controllerId,
  bootstrapId: `bootstrap-${controllerId}`,
  biscotto: { id: seat, label: 'Guest' },
});

const refusedJoins = (sent) =>
  sent
    .filter(({ type }) => type === 'bootstrap.failed')
    .map(({ controllerId, message }) => [controllerId, message]);

const trays = (requests) =>
  requests.filter(({ path }) => path === '/tray' || path.startsWith('/controller/')).length;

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
        'Seven refuses this guest until this tab closes, because this browser’s storage is full or blocked, and the tray hub didn’t revoke the link: the tray hub answered 500',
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
      'Seven refuses this guest from now on, but the tray hub didn’t revoke the link: the tray hub answered 500',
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
      'Seven refuses this guest from now on, but the tray hub didn’t revoke the link: the tray hub hung up',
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

const networkOf = (made) =>
  createNetwork(PAGE, {
    tray: made.tray,
    router: { defaultExit: () => null, choose() {}, chosen: () => null },
    links: { devices: () => [], on() {} },
    storage: storage(),
  }).port;

async function follower(t, owner, followingTray, notices = { show() {}, remove() {} }) {
  const serving = createOs(serveNetwork(networkOf(owner)).handlers);
  const local = networkOf(followingTray);
  const opened = [];
  t.after(() => {
    for (const port of opened) port.close();
  });
  const guests = Promise.withResolvers();
  const versions = { agent: '9.0.0' };
  const presentation = present({
    app: {},
    board: {
      id: 'tab-2',
      owner: () => ({ tab: 'tab-1', versions }),
      on() {},
      ports: async (wanted) => ({
        ...(wanted.includes('os') ? { os: opened[opened.push(serving.open()) - 1] } : {}),
        ...(wanted.includes('agent') ? { agent: {} } : {}),
      }),
    },
    tabs: { set() {} },
    base: (os) => ({ network: os ? mirrorNetwork(os, local) : local, notices }),
    versions,
    chat: async () => ({
      connectAgent: async () => ({ close: async () => undefined }),
      createAgentModel: (_joined, options) => {
        guests.resolve(options.guests);
        return { agent: {} };
      },
    }),
    storage: followingTray.kept,
    disk: async () => null,
    guests: seatNotices(followingTray.tray.guests, notices),
  });
  void presentation.attach();
  return bounded(guests.promise, "the follower tab's guests");
}

const PAGE = { kind: 'page', transport: { fetch: async () => new Response('') } };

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

function listening() {
  const told = [];
  const gates = new Map();
  const broken = new Map();
  const link = {
    id: 'aabb',
    key: 'controller-1',
    mode: 'remote',
    peer: {},
    offer: {
      session: {
        caps: () => ['join'],
        open: async (meta) => {
          told.push(meta.url);
          const gate = gates.get(meta.url);
          if (gate) {
            gates.delete(meta.url);
            gate.arrived.resolve();
            await gate.release.promise;
          }
          const failure = broken.get(meta.url);
          broken.delete(meta.url);
          return {
            closeWrite() {
              if (failure) throw failure;
            },
          };
        },
      },
    },
  };
  const hold = (url) => {
    const gate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    gates.set(url, gate);
    return { arrived: gate.arrived.promise, release: () => gate.release.resolve() };
  };
  const breaking = (url, failure) => broken.set(url, failure);
  return { links: new Map([['controller-1', link]]), told, hold, breaking };
}

const joinOf = (id) => `${ORIGIN}/join/${id}`;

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
      'Seven stopped linking devices, or made another new join URL, before this one was in use.',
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
      'Seven stopped linking devices, or made another new join URL, before this one was in use.',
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
      'Seven stopped linking devices, or made another new join URL, before this one was in use.',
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
      'Seven stopped linking devices, or made another new join URL, before this one was in use.',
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
      'Seven stopped linking devices, or made another new join URL, before this one was in use.',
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

const throwingOnce = (tray, when, failure) => {
  const seen = { thrown: 0 };
  tray.on(() => {
    if (seen.thrown || !when(tray.status())) return;
    seen.thrown += 1;
    throw failure;
  });
  return seen;
};

const unreadable = () => ({
  get message() {
    throw new Error('this message cannot be read');
  },
});

const brokenConsole = (t) =>
  t.mock.method(console, 'warn', () => {
    throw new Error('the console is gone');
  });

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

const warnings = (warned) => [...new Set(warned.mock.calls.map(({ arguments: [line] }) => line))];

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

test('the BIOS packages row keeps the reason, the install log and Retry of an update whose write the browser refuses, without pointing at the network, and still points there when the deployment was not reachable', async (t) => {
  const FROM = 'https://seven.invalid/packages/';
  const deployed = { 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n", 'package.json': '{}\n' };
  const refused = new DOMException(
    'the browser refused to write package.json',
    'QuotaExceededError'
  );
  const missing = (name) => new DOMException(`${name} isn't there`, 'NotFoundError');
  const root = {
    getDirectoryHandle: async (name) => {
      throw missing(name);
    },
    getFileHandle: async (name, { create = false } = {}) => {
      if (!create) throw missing(name);
      return {
        createWritable: async () => {
          throw refused;
        },
      };
    },
  };
  const was = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    fetch: globalThis.fetch,
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { locks: globalThis.navigator.locks, storage: { getDirectory: async () => root } },
    configurable: true,
    writable: true,
  });
  t.after(() => {
    globalThis.fetch = was.fetch;
    Object.defineProperty(globalThis, 'navigator', was.navigator);
  });
  const row = async (answer) => {
    globalThis.fetch = answer;
    const updates = createUpdates({ ready: true });
    await bounded(
      update(null, { from: FROM, report: updates.track('bios') }).then(
        () => assert.fail('the update resolved'),
        (error) => updates.fail('bios', error)
      ),
      'the BIOS packages update'
    );
    const { state, error, log, actions } = updates.get('bios');
    return { state, error, log, actions };
  };
  assert.deepEqual(
    await row(async (url) => new Response(deployed[String(url).slice(FROM.length)])),
    {
      state: 'failed',
      error:
        "Couldn't check the BIOS packages for updates (the browser refused to write package.json). Retry.",
      log: 'the browser refused to write package.json',
      actions: ['retry'],
    }
  );
  assert.deepEqual(
    await row(async () => {
      throw new TypeError('Failed to fetch');
    }),
    {
      state: 'failed',
      error:
        "Couldn't check the BIOS packages for updates: the network wasn't reachable. Retry, or check the network.",
      log: `Failed to fetch ${FROM}pnpm-lock.yaml`,
      actions: ['retry'],
    }
  );
});

test("links subscribers that throw, registered before the Network port's, still leaves the Network port's subscribers hearing the change", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const router = createExitRouter();
  const links = createLinks({ router, makePeer: () => ({}), timers: clock() });
  links.on(() => {
    throw new TypeError('the device record broke');
  });
  links.on(() => {
    throw { reason: 'an odd failure' };
  });
  const network = createNetwork(PAGE, { links, router, storage: storage() }).port;
  const heard = [];
  network.on('network', (current) => heard.push(current));
  links.changed();
  assert.equal(heard.length, 1);
  assert.deepEqual(warnings(warned), [
    'links: the device record broke',
    'links: a subscriber failed without a message',
  ]);
});

test("a links subscriber that throws a value whose message can't be read, while the console throws too, still leaves the Network port's subscribers hearing the change", async (t) => {
  const warned = brokenConsole(t);
  const router = createExitRouter();
  const links = createLinks({ router, makePeer: () => ({}), timers: clock() });
  links.on(() => {
    throw unreadable();
  });
  const network = createNetwork(PAGE, { links, router, storage: storage() }).port;
  const heard = [];
  network.on('network', (current) => heard.push(current));
  links.changed();
  assert.equal(heard.length, 1);
  assert.deepEqual(warnings(warned), ['links: a subscriber failed without a message']);
});

test('a follow subscriber that throws, registered before a healthy one, leaves the healthy one hearing why the follow is reconnecting', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const follow = createFollow({
    kept: { hub: ORIGIN, url: JOIN },
    storage: storage(),
    post: async () => {
      throw new TypeError('the tray hub is down');
    },
    makePeer: () => ({}),
    cert: async () => ({}),
    forget: async () => undefined,
    hello: () => ({ name: 'seven on test', mode: 'remote', kind: 'seven', caps: [] }),
    timers: clock(),
  });
  t.after(() => follow.leave());
  follow.on(() => {
    throw new TypeError('the follow panel broke');
  });
  const heard = Promise.withResolvers();
  follow.on(() => heard.resolve(follow.status()));
  follow.start();
  const status = await bounded(heard.promise, 'the healthy follow subscriber');
  assert.deepEqual([status.link, status.error], ['connecting', 'the tray hub is down']);
  assert.deepEqual(warnings(warned), ['follow: the follow panel broke']);
});

test("a Follow subscriber that throws on the follow page's refusal of another agent version, registered before a healthy one, still leaves the healthy one the refusal, sync() resolved and the notice shown", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const { agentFollower, followPort, OTHER_VERSION, refusals } = await followPage();
  const session = {};
  const heard = new Set();
  const follow = {
    session: () => session,
    status: () => ({ owner: 'SLICC on Mac', link: 'connected', access: { view: true } }),
    on(listener) {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    open: async () => ({}),
  };
  const refusal = refusals();
  const shown = [];
  const version = Object.assign(
    new Error('SLICC on Mac runs agent 9.0.0, and this tab runs 8.4.0.'),
    {
      code: 'EVERSION',
    }
  );
  const follower = agentFollower({
    follow,
    show() {},
    connect: async () => {
      throw version;
    },
    notices: { show: (notice) => shown.push(notice.id), remove() {} },
    refusal,
    timers: clock(),
  });
  const port = followPort(follow, { refusal });
  port.on('follow', (current) => {
    if (current.refused) throw new TypeError('the follow panel broke');
  });
  const states = [];
  port.on('follow', (current) => states.push(current.refused ?? null));
  await follower.sync();
  assert.deepEqual(states, [version.message]);
  assert.equal(refusal.text(), version.message);
  assert.deepEqual(shown, [OTHER_VERSION]);
  assert.deepEqual(
    warned.mock.calls.map(({ arguments: [line] }) => line),
    [`following the agent: ${version.message}`, 'follow: the follow panel broke']
  );
});

test('an unlink localStorage refuses still says it was not saved when a Network subscriber throws on every update, and later subscribers still hear it', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const kept = storage({ [DEVICES_KEY]: { aabb: { name: 'Laptop' } } }, { set: [UNLINKED_KEY] });
  const leader = tray(kept);
  await leader.lead();
  const network = networkOf(leader);
  network.on('network', () => {
    throw { reason: 'an odd failure' };
  });
  const heard = [];
  network.on('network', (current) => heard.push(current.links.devices.length));
  await assert.rejects(network.unlink('aabb'), { message: UNLINK_UNSAVED });
  assert.ok(heard.length > 0);
  assert.equal(leader.tray.known('aabb'), false);
  assert.deepEqual(warnings(warned), ['network: a subscriber failed without a message']);
});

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
        'Seven stopped linking devices, or made another new join URL, before this one was in use.',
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
          'Seven refuses this guest from now on, but couldn’t read which tray it leads from this browser’s storage, so it can’t tell whether the tray hub revoked the link.',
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
      'Seven refuses this guest until this tab closes, but couldn’t read which tray it leads from this browser’s storage, so it can’t tell whether the tray hub revoked the link.',
  });
});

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

const exiting = (error) =>
  storage(
    { [DEVICES_KEY]: { aabb: { name: 'Laptop', exit: true } }, [EXIT_KEY]: 'link:aabb' },
    {
      set: [UNLINKED_KEY],
      remove: [EXIT_KEY],
      error: (key) => (key === EXIT_KEY ? error : quota()),
    }
  );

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
      `${UNLINK_UNSAVED} Seven also couldn’t forget that device as the exit for the next load: ${said}`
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
    [['guest-seat-stop:seat-1', 'Seven couldn’t confirm that the tray hub revoked the link.']]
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
