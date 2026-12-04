import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLeaders, LEADERS_KEY, readLeaders } from '../../src/seed/leaders.js';
import { createFolders, KEY, remember } from '../../src/seed/mounts.js';
import {
  createTray,
  DENIED_KEY,
  DEVICES_KEY,
  RUNTIME,
  SESSION_KEY,
  TRAY_HUB_KEY,
  UNLINKED_KEY,
} from '../../src/seed/tray.js';
import { protectInstalls } from '../../src/seed/update.js';
import { dropProtectedMounts } from '../../src/seed/users.js';

const REFUSALS = ['QuotaExceededError', 'SecurityError'];
const ORIGIN = 'http://127.0.0.1:9';
const refusal = (name) => () => new DOMException(`localStorage refused the write (${name})`, name);
const imposter = (name) => Object.assign(new Error(`a plain Error named ${name}`), { name });
const rethrown = () => [
  ['a TypeError', new TypeError('storage broke')],
  ...REFUSALS.map((name) => [`a plain Error named ${name}`, imposter(name)]),
];
const timers = {
  setTimeout: () => 0,
  clearTimeout() {},
  setInterval: () => 0,
  clearInterval() {},
};

function storage(
  entries = {},
  { set = [], remove = [], error = refusal('QuotaExceededError') } = {}
) {
  const kept = new Map(
    Object.entries(entries).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : JSON.stringify(value),
    ])
  );
  const refuses = (keys, key) => keys.includes('*') || keys.includes(key);
  return {
    kept,
    getItem: (key) => kept.get(key) ?? null,
    setItem(key, value) {
      if (refuses(set, key)) throw error();
      kept.set(key, String(value));
    },
    removeItem(key) {
      if (refuses(remove, key)) throw error();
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
      {
        set: [KEY],
        remove: [KEY],
        error: () => (calls++ === 0 ? refusal('QuotaExceededError')() : error),
      }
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

async function attached(kept) {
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

for (const name of REFUSALS) {
  test(`under enforce, with a mounts list localStorage refuses to change (${name}), a boot's restore mounts no protected folder from it, finishes, and still says what is mounted`, async (t) => {
    protectInstalls(true, true);
    t.after(() => protectInstalls(false));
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

const JOIN = `${ORIGIN}/join/leader`;
const unlinkedError = () =>
  Object.assign(new Error('EACCES: unlinked'), { code: 'EACCES', unlinked: true });

function leaders(kept, post) {
  return createLeaders({
    storage: kept,
    post,
    name: 'seven on test',
    timers,
    cert: async () => ({}),
    forget: async () => {},
    newId: () => 'node-1',
  });
}

for (const name of REFUSALS) {
  test(`a leader that unlinked this seven is dropped and not dialled again, though localStorage refuses its unlink mark with ${name}`, async () => {
    const kept = storage({ [TRAY_HUB_KEY]: ORIGIN }, { set: [LEADERS_KEY], error: refusal(name) });
    const posts = [];
    const following = leaders(kept, async (url) => {
      posts.push(url);
      throw unlinkedError();
    });
    await assert.rejects(bounded(following.open(JOIN, {}), 'the unlink'), {
      code: 'EACCES',
      message: 'that seven unlinked this one; run slicc again to link as a new device',
    });
    assert.deepEqual(posts, [JOIN]);
    assert.deepEqual(following.status(), []);
    assert.deepEqual(readLeaders(kept), {});
  });

  test(`a followed leader disconnects though localStorage refuses to record it with ${name}`, async () => {
    const kept = storage(
      {
        [TRAY_HUB_KEY]: ORIGIN,
        [LEADERS_KEY]: { kept: { hub: ORIGIN, url: JOIN, name: 'SLICC on Mac', at: 1 } },
      },
      { set: [LEADERS_KEY], error: refusal(name) }
    );
    const following = leaders(kept, () => new Promise(() => {}));
    following.start();
    await bounded(following.disconnect('kept'), 'the disconnect');
    assert.deepEqual(
      following.status().map(({ id, state }) => ({ id, state })),
      [{ id: 'kept', state: 'disconnected' }]
    );
  });
}

for (const [what, error] of rethrown()) {
  test(`a leaders write that throws ${what} is rethrown unchanged`, async () => {
    const kept = storage(
      {
        [TRAY_HUB_KEY]: ORIGIN,
        [LEADERS_KEY]: { kept: { hub: ORIGIN, url: JOIN, name: 'SLICC on Mac', at: 1 } },
      },
      { set: [LEADERS_KEY], error: () => error }
    );
    const following = leaders(kept, () => new Promise(() => {}));
    following.start();
    await assert.rejects(following.disconnect('kept'), (thrown) => thrown === error);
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

function hub() {
  const requests = [];
  const reply = (status, value) => ({
    status,
    ok: status < 400,
    json: async () => value,
    headers: new Headers(),
  });
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    requests.push({ path, body: init.body ? JSON.parse(init.body) : null });
    if (path === '/tray')
      return reply(201, {
        trayId: 'fresh',
        capabilities: {
          controller: { url: `${ORIGIN}/controller/fresh` },
          join: { url: `${ORIGIN}/join/fresh` },
        },
      });
    if (path === '/controller/fresh')
      return reply(200, {
        role: 'leader',
        leaderKey: 'key-fresh',
        websocket: { url: `${ORIGIN}/ws` },
      });
    if (path.startsWith('/controller/')) return reply(404, {});
    if (path.endsWith('/biscotto'))
      return reply(200, { id: 'minted', url: `${ORIGIN}/seat/minted` });
    if (path.endsWith('/biscotto/stop')) return reply(200, {});
    return reply(500, {});
  };
  return { fetch, requests };
}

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

async function leading(kept, { links = new Map() } = {}) {
  const { fetch, requests } = hub();
  const { made, makePeer } = peers();
  const opened = Promise.withResolvers();
  const sent = [];
  class Socket {
    readyState = 1;
    listeners = {};
    constructor(url) {
      this.url = url;
      opened.resolve(this);
    }
    addEventListener(type, listener) {
      this.listeners[type] = [...(this.listeners[type] ?? []), listener];
    }
    send(data) {
      sent.push(JSON.parse(data));
    }
    close() {}
    deliver(message) {
      for (const listener of this.listeners.message ?? [])
        listener({ data: JSON.stringify(message) });
    }
  }
  const tray = createTray({
    links: { links, on() {}, drop: (key) => links.delete(key), identify() {} },
    origin: ORIGIN,
    page: ORIGIN,
    fetch,
    WebSocket: Socket,
    storage: kept,
    timers,
    onGuest: async () => {},
    makePeer,
    now: () => 1000,
  });
  tray.start();
  const socket = await bounded(opened.promise, "the tray hub's socket");
  socket.deliver({ type: 'leader.connected' });
  return { tray, socket, sent, requests, made };
}

for (const name of REFUSALS) {
  test(`a tray session localStorage refuses with ${name} still connects, its seats are minted on the live session, and the stale stored session is removed so the next boot starts a fresh tray`, async () => {
    const kept = storage({ [SESSION_KEY]: session('stale') }, { set: ['*'], error: refusal(name) });
    const { tray, requests } = await leading(kept);
    assert.equal(tray.status().state, 'ready');
    assert.equal(tray.status().joinUrl, `${ORIGIN}/join/fresh`);
    assert.equal(kept.getItem(SESSION_KEY), null);
    await tray.guests.mint({ label: 'Guest' });
    assert.equal(requests.at(-1).path, '/api/tray/fresh/biscotto');
  });

  test(`a device permission taken back while localStorage refuses it with ${name} is gone for this tab, and the stored devices are removed so no reload grants it again`, async () => {
    const kept = storage(
      { [DEVICES_KEY]: { aabb: { name: 'Laptop', control: true, view: true } } },
      { set: ['*'], error: refusal(name) }
    );
    const { tray } = await leading(kept);
    assert.equal(tray.controlAllowed('aabb'), true);
    await tray.setAccess('aabb', 'control', false);
    assert.equal(tray.controlAllowed('aabb'), false);
    assert.equal(kept.getItem(DEVICES_KEY), null);
  });

  test(`a device permission taken back while localStorage refuses both its write and its removal with ${name} is still gone for this tab`, async () => {
    const kept = storage(
      { [DEVICES_KEY]: { aabb: { name: 'Laptop', control: true, view: true } } },
      { set: [DEVICES_KEY, UNLINKED_KEY], remove: [DEVICES_KEY], error: refusal(name) }
    );
    const { tray } = await leading(kept);
    await tray.setAccess('aabb', 'control', false);
    assert.equal(tray.controlAllowed('aabb'), false);
  });

  test(`a device unlinked while localStorage refuses it with ${name} is refused for the rest of the tab, and the stored unlinks are left as they were`, async () => {
    const links = new Map([['controller-1', { bootstrapId: 'bootstrap-1' }]]);
    const kept = storage(
      { [DEVICES_KEY]: { aabb: { name: 'Laptop' } }, [UNLINKED_KEY]: ['ccdd'] },
      { set: ['*'], error: refusal(name) }
    );
    const { tray, socket, sent } = await leading(kept, { links });
    await tray.forget('aabb');
    assert.equal(tray.known('aabb'), false);
    assert.deepEqual(JSON.parse(kept.getItem(UNLINKED_KEY)), ['ccdd']);
    socket.deliver({
      type: 'bootstrap.answer',
      controllerId: 'controller-1',
      bootstrapId: 'bootstrap-1',
      answer: { sdp: 'a=fingerprint:sha-256 AA:BB' },
    });
    assert.deepEqual(
      sent.filter(({ type }) => type === 'bootstrap.failed').map(({ code }) => code),
      ['UNLINKED']
    );
    assert.equal(links.has('controller-1'), false);
  });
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

for (const name of REFUSALS) {
  test(`with localStorage refusing revoked seats (${name}), a revoked seat's links close, the hub stops the seat, and the seat stays refused for the rest of the tab`, async () => {
    const kept = storage({}, { set: ['*'], error: refusal(name) });
    const { tray, socket, sent, requests, made } = await leading(kept);
    socket.deliver(guestJoin('guest-1', 'seat-1'));
    socket.deliver(guestJoin('guest-2', 'seat-2'));
    assert.deepEqual(
      made.map(({ closed }) => closed),
      [false, false]
    );
    await tray.guests.revoke('seat-1');
    socket.deliver({ type: 'biscotto.revoked', biscottoId: 'seat-2' });
    assert.deepEqual(
      made.map(({ closed }) => closed),
      [true, true]
    );
    assert.equal(requests.at(-1).path, '/api/tray/fresh/biscotto/stop');
    assert.deepEqual(requests.at(-1).body, { id: 'seat-1' });
    socket.deliver(guestJoin('guest-3', 'seat-1'));
    socket.deliver(guestJoin('guest-4', 'seat-2'));
    assert.deepEqual(refusedJoins(sent), [
      ['guest-3', 'this guest seat was revoked'],
      ['guest-4', 'this guest seat was revoked'],
    ]);
    assert.equal(kept.getItem(DENIED_KEY), null);
  });
}

for (const [what, error] of rethrown()) {
  test(`a revoked seat whose write throws ${what} still closes its links and is stopped on the hub, and then that same error is thrown`, async () => {
    const kept = storage({}, { set: [DENIED_KEY], error: () => error });
    const { tray, socket, sent, requests, made } = await leading(kept);
    socket.deliver(guestJoin('guest-1', 'seat-1'));
    await assert.rejects(tray.guests.revoke('seat-1'), (thrown) => thrown === error);
    assert.equal(made[0].closed, true);
    assert.equal(requests.at(-1).path, '/api/tray/fresh/biscotto/stop');
    socket.deliver(guestJoin('guest-2', 'seat-1'));
    assert.deepEqual(refusedJoins(sent), [['guest-2', 'this guest seat was revoked']]);
  });

  test(`a refused tray device write whose removal throws ${what} rethrows that error unchanged`, async () => {
    let calls = 0;
    const kept = storage(
      { [DEVICES_KEY]: { aabb: { name: 'Laptop', control: true, view: true } } },
      {
        set: [DEVICES_KEY],
        remove: [DEVICES_KEY],
        error: () => (calls++ === 0 ? refusal('QuotaExceededError')() : error),
      }
    );
    const { tray } = await leading(kept);
    await assert.rejects(tray.setAccess('aabb', 'control', false), (thrown) => thrown === error);
  });

  test(`a tray device write that throws ${what} is rethrown unchanged`, async () => {
    const kept = storage(
      { [DEVICES_KEY]: { aabb: { name: 'Laptop', control: true, view: true } } },
      { set: [DEVICES_KEY], error: () => error }
    );
    const { tray } = await leading(kept);
    await assert.rejects(tray.setAccess('aabb', 'control', false), (thrown) => thrown === error);
  });
}
