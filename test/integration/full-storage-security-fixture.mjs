import { registerHooks } from 'node:module';
import { joinKey } from '../../src/seed/leaders.js';
import { createNetwork } from '../../src/seed/network.js';
import { createOs } from '../../src/seed/tabs.js';
import { createTray, RUNTIME, seatNotices } from '../../src/seed/tray.js';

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

export const { joinTray, mirrorNetwork, mirrorUpdates, present, serveNetwork, serveUpdates } =
  await import('../../src/seed/present.js');

const UNSAVED = 'but couldn’t save it because this browser’s storage is full or blocked, so';

export const FORGET_UNSAVED = `SLICC forgot that leader in this tab, ${UNSAVED} it comes back after a reload.`;

export const DISCONNECT_UNSAVED = `SLICC disconnected that leader in this tab, ${UNSAVED} it reconnects after a reload.`;

export const ACCESS_UNSAVED = `SLICC changed that device’s access in this tab, ${UNSAVED} a reload brings the old access back.`;

export const UNLINK_UNSAVED = `SLICC unlinked that device in this tab, ${UNSAVED} it can link again after a reload.`;

export const ROTATE_UNSAVED = `SLICC moved to a new join URL, ${UNSAVED} the old one can come back after a reload.`;

export const REFUSALS = ['QuotaExceededError', 'SecurityError'];

export const ORIGIN = 'http://127.0.0.1:9';

export const JOIN = `${ORIGIN}/join/leader`;

export const GONE = `${ORIGIN}/join/gone`;

export const KEPT = await joinKey(JOIN);

export const FORGOTTEN = await joinKey(GONE);

export const refusal = (name) => () =>
  new DOMException(`localStorage refused the write (${name})`, name);

export const quota = refusal('QuotaExceededError');

const imposter = (name) => Object.assign(new Error(`a plain Error named ${name}`), { name });

export const rethrown = () => [
  ['a TypeError', new TypeError('storage broke')],
  ...REFUSALS.map((name) => [`a plain Error named ${name}`, imposter(name)]),
];

export const flush = () => new Promise((resolve) => setImmediate(resolve));

export function clock(start = 1_000) {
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

export function storage(entries = {}, { set = [], remove = [], get = [], error = quota } = {}) {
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

export async function bounded(promise, what, ms = 5000) {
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

export const leaderRecord = { [KEPT]: { hub: ORIGIN, url: JOIN, name: 'SLICC on Mac', at: 1 } };

export const session = (id) => ({
  trayId: id,
  controllerId: `controller-${id}`,
  controllerUrl: `${ORIGIN}/controller/${id}`,
  joinUrl: `${ORIGIN}/join/${id}`,
  webhookUrl: null,
  leaderKey: `key-${id}`,
});

export function hub({ stop } = {}) {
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

export const stops = (requests) =>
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

export function tray(
  kept,
  { links = new Map(), timers = clock(), stop, shared = hub({ stop }), vault, ...given } = {}
) {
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
    vault,
    ...given,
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

export const guestJoin = (controllerId, seat) => ({
  type: 'follower.join_requested',
  trust: 'biscotto',
  runtime: RUNTIME,
  controllerId,
  bootstrapId: `bootstrap-${controllerId}`,
  biscotto: { id: seat, label: 'Guest' },
});

export const refusedJoins = (sent) =>
  sent
    .filter(({ type }) => type === 'bootstrap.failed')
    .map(({ controllerId, message }) => [controllerId, message]);

export const trays = (requests) =>
  requests.filter(({ path }) => path === '/tray' || path.startsWith('/controller/')).length;

export const networkOf = (made) =>
  createNetwork(PAGE, {
    tray: made.tray,
    guests: made.guests ?? made.tray.guests,
    router: { defaultExit: () => null, choose() {}, chosen: () => null },
    links: { devices: () => [], on() {} },
    storage: storage(),
  }).port;

export async function follower(t, owner, followingTray, notices = { show() {}, remove() {} }) {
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

export const PAGE = { kind: 'page', transport: { fetch: async () => new Response('') } };

export function listening() {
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

export const joinOf = (id) => `${ORIGIN}/join/${id}`;

export const unreadable = () => ({
  get message() {
    throw new Error('this message cannot be read');
  },
});

export const brokenConsole = (t) =>
  t.mock.method(console, 'warn', () => {
    throw new Error('the console is gone');
  });

export const warnings = (warned) => [
  ...new Set(warned.mock.calls.map(({ arguments: [line] }) => line)),
];
