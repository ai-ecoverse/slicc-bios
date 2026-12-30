import { BIOS } from './site.js';
import { SWITCHBOARD_LOCK, TAB_LOCK, VERSION } from './switchboard.js';

const failure = (error) => {
  try {
    const message = error?.message;
    return typeof message === 'string' ? message : null;
  } catch {
    return null;
  }
};

const warned = (line) => {
  try {
    console.warn(line);
  } catch {}
};

export const told = (label, listener, value) => {
  try {
    listener(value);
    return true;
  } catch (error) {
    warned(`${label}: ${failure(error) ?? 'a subscriber failed without a message'}`);
    return false;
  }
};

export const OWNER_LOCK = 'slicc-agent';
export const EXTENSION = 'chrome-extension://akjjllgokmbgpbdbmafpiefnhidlmbgf';
export const PANEL = 'slicc-seven-panel';

export function inPanel(win = globalThis) {
  const origins = win.location?.ancestorOrigins;
  return win.top !== win && origins?.length === 1 && origins[0] === EXTENSION;
}

export function tellPanel({ role, stalled, skew }, parent = globalThis.parent) {
  parent.postMessage({ type: PANEL, role, stalled, skew: Boolean(skew) }, EXTENSION);
}
export const NOTICE = '\r\x1b[2K[the tab running SLICC closed; starting a new shell]\r\n';

export function hold(locks, name) {
  return new Promise((acquired, failed) => {
    locks
      .request(name, { mode: 'exclusive' }, () => new Promise((release) => acquired(release)))
      .catch(failed);
  });
}

export function claim(locks = navigator.locks, name = OWNER_LOCK, panel = inPanel()) {
  if (panel) return Promise.resolve({ owner: false, next: new Promise(() => {}) });
  return new Promise((resolve, failed) => {
    locks
      .request(name, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve({ owner: false, next: hold(locks, name) });
          return undefined;
        }
        return new Promise((release) => resolve({ owner: true, release }));
      })
      .catch(failed);
  });
}

export function supported(scope = globalThis) {
  return typeof scope.SharedWorker === 'function';
}

function openSwitchboard() {
  const url = new URL('switchboard-worker.js', import.meta.url);
  return new SharedWorker(url, { type: 'module', name: 'slicc-switchboard' }).port;
}

const LATE = 10000;
const AGAIN = 2500;
const LATE_TITLE = 'SLICC is still starting';
const LATE_TEXT =
  'It’s waiting for the part that all SLICC tabs share, and that part hasn’t answered. Reload this page. If that doesn’t help, close SLICC’s other tabs, or quit the browser and open SLICC again.';

export function offerReload({
  doc = document,
  kind,
  title,
  text,
  reload = () => location.replace(`${BIOS}${location.hash}`),
}) {
  const box = doc.createElement('main');
  box.dataset.refused = kind;
  const heading = doc.createElement('h1');
  heading.textContent = title;
  const body = doc.createElement('p');
  body.textContent = text;
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Reload';
  button.addEventListener('click', () => reload());
  box.append(heading, body, button);
  doc.body.prepend(box);
  return box;
}

export async function sayingLate(joining, { doc = document, after = LATE, reload } = {}) {
  let box = null;
  const timer = setTimeout(() => {
    box = offerReload({ doc, kind: 'late', title: LATE_TITLE, text: LATE_TEXT, reload });
  }, after);
  try {
    return await joining;
  } finally {
    clearTimeout(timer);
    box?.remove();
  }
}

export const CUT_OFF = ['UnknownError', 'InvalidStateError'];

export async function keepsStorage(root, reload, lost = CUT_OFF) {
  try {
    await root.getDirectoryHandle('os');
  } catch (error) {
    if (lost.includes(error?.name)) {
      reload();
      return false;
    }
  }
  return true;
}

const NAMES = ['agent', 'kernel', 'os'];

function pick(given, names) {
  return Object.fromEntries(
    NAMES.map((name) => [name, names.includes(name) ? (given[name] ?? null) : null])
  );
}

export function giving({ kernel, agent, os }) {
  const agentPort = async () => {
    try {
      return await agent();
    } catch (error) {
      warned(`the agent gives no port: ${failure(error)}`);
      return null;
    }
  };
  return async (from, names) => ({
    kernel: names.includes('kernel') ? await kernel(from) : null,
    agent: names.includes('agent') ? await agentPort() : null,
    os: names.includes('os') ? os() : null,
  });
}

export function localBoard({ id = crypto.randomUUID(), versions = null } = {}) {
  const listeners = new Set();
  const holding = new Set();
  let serving = null;
  let owner = { tab: null, versions: null };
  return {
    id,
    owner: () => owner,
    on(type, listener) {
      const into = type === 'owner' ? listeners : type === 'holders' ? holding : null;
      if (!into) return () => undefined;
      into.add(listener);
      return () => into.delete(listener);
    },
    show() {},
    hold(holds) {
      const holders = holds.length ? [{ tab: id, holds }] : [];
      for (const listener of [...holding]) listener(holders);
    },
    own(give, next = versions) {
      serving = give;
      versions = next;
      owner = { tab: id, versions };
      for (const listener of [...listeners]) listener(owner);
    },
    async ports(names = NAMES) {
      if (!serving) throw new Error('no tab runs SLICC');
      return pick(await serving(id, names), names);
    },
  };
}

export function createTabs({
  reload = () => location.replace(BIOS),
  tell = inPanel() ? tellPanel : null,
} = {}) {
  const listeners = new Set();
  let state = { role: 'connecting', stalled: false, skew: null };
  return {
    on(type, listener) {
      if (type !== 'tabs') return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => state,
    reload: () => reload(),
    set(patch) {
      const next = { ...state, ...patch };
      if (Object.keys(next).every((key) => next[key] === state[key])) return;
      state = next;
      tell?.(state);
      for (const listener of [...listeners]) listener(state);
    },
  };
}

export async function joinSwitchboard({
  open = openSwitchboard,
  locks = navigator.locks,
  id = crypto.randomUUID(),
  visible = true,
  versions = null,
  retry = 1000,
  again = AGAIN,
  usable = async () => true,
} = {}) {
  const listeners = new Map();
  const pending = new Map();
  let port = null;
  let owner = null;
  let serving = null;
  let shown = visible;
  let holds = [];
  let next = 0;

  const emit = (type, value) => {
    for (const listener of listeners.get(type) ?? []) listener(value);
  };
  const send = (frame, transfer = []) => port?.postMessage({ v: VERSION, ...frame }, transfer);
  const fail = (error) => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };

  async function answer(want) {
    const to = want.from;
    try {
      const given = await serving(to, want.names ?? NAMES);
      const names = NAMES.filter((name) => given[name]);
      send(
        { give: { id: want.id, to, names } },
        names.map((name) => given[name])
      );
    } catch (error) {
      send({ give: { id: want.id, to, error: error.message } });
    }
  }

  function delivered(give, ports) {
    const waiting = pending.get(give.id);
    if (!waiting) {
      for (const given of ports) given.close?.();
      return;
    }
    pending.delete(give.id);
    if (give.error) waiting.reject(new Unanswered(give.error));
    else
      waiting.resolve(
        Object.fromEntries(NAMES.map((name) => [name, ports[give.names.indexOf(name)] ?? null]))
      );
  }

  function receive(data, ports) {
    if (data.owner) {
      owner = data.owner;
      fail(new Moved());
      emit('owner', owner);
    } else if (data.want && serving) void answer(data.want);
    else if (data.give) delivered(data.give, ports);
    else if ('ping' in data) send({ pong: data.ping });
    else if (data.stalled) emit('stalled', data.stalled);
    else if (data.unstalled) emit('unstalled', true);
    else if (data.replaced) emit('replaced', true);
    else if (data.holders) emit('holders', data.holders);
  }

  function greet() {
    port?.close();
    port = null;
    const asked = new Set();
    let asking = null;
    return new Promise((welcomed, refused) => {
      const ask = () => {
        const near = open();
        asked.add(near);
        near.addEventListener('message', ({ data, ports }) => {
          if (port === near) receive(data, ports);
          else if (port) return;
          else if (data.welcome) {
            port = near;
            owner = data.welcome.owner;
            welcomed();
          } else if (data.refused && (data.refused !== 'tab' || asked.size === 1))
            refused(new Error(`the switchboard refused this tab: ${data.refused}`));
        });
        near.start();
        near.postMessage({ v: VERSION, hello: { tab: id, visible: shown, versions } });
      };
      ask();
      asking = setInterval(ask, again);
    }).finally(() => {
      clearInterval(asking);
      for (const near of asked) if (near !== port) near.close();
    });
  }

  function connect() {
    return greet().then(() => {
      send({ visible: shown });
      if (serving) send({ own: { versions } });
      if (holds.length) send({ holds });
      locks
        .request(SWITCHBOARD_LOCK, () => {
          owner = { tab: null, versions: null };
          fail(new Moved());
          emit('owner', owner);
          void rejoin();
        })
        .catch(() => {});
    });
  }

  async function rejoin() {
    if (!(await usable())) return;
    await connect();
    emit('owner', owner);
  }

  function settled() {
    if (owner?.tab) return Promise.resolve(owner);
    return new Promise((resolve) => {
      const off = board.on('owner', (value) => {
        off();
        resolve(value);
      });
    });
  }

  const board = {
    id,
    owner: () => owner,
    on(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
      return () => listeners.get(type).delete(listener);
    },
    show(value) {
      shown = Boolean(value);
      send({ visible: shown });
    },
    hold(list) {
      holds = list;
      send({ holds });
    },
    own(give, next = versions) {
      serving = give;
      versions = next;
      send({ own: { versions } });
    },
    async ports(names = NAMES) {
      for (;;) {
        const current = await settled();
        if (current.tab === id && serving) return pick(await serving(id, names), names);
        next += 1;
        const request = next;
        const answered = new Promise((resolve, reject) =>
          pending.set(request, { resolve, reject })
        );
        send({ want: { id: request, names } });
        try {
          return await answered;
        } catch (error) {
          if (error instanceof Unanswered)
            await new Promise((resolve) => setTimeout(resolve, retry));
        }
      }
    },
  };

  await hold(locks, `${TAB_LOCK}${id}`);
  await connect();
  return board;
}

export class Moved extends Error {
  constructor() {
    super('the tab running SLICC changed');
    this.name = 'Moved';
  }
}

export class Unanswered extends Error {
  constructor(message) {
    super(message);
    this.name = 'Unanswered';
  }
}

const gone = (error) => error?.name === 'KernelGoneError';
export const TINY = { cols: 20, rows: 4 };
export const QUIET = 250;
const encoder = new TextEncoder();

export function followKernel({ port, attach, notice = NOTICE, quiet = QUIET }) {
  let current = null;
  let live = null;

  function forget(attached) {
    if (live !== attached) return;
    live = null;
    current = null;
  }

  function client() {
    if (current) return current;
    const attaching = (async () => {
      for (;;) {
        try {
          const attached = await attach(await port());
          void attached.closed.then(() => forget(attached));
          live = attached;
          return attached;
        } catch (error) {
          if (!gone(error)) {
            current = null;
            throw error;
          }
        }
      }
    })();
    current = attaching;
    return attaching;
  }

  async function openTerminal(argv, { cwd, env, cols, rows, onData }) {
    const size = { cols, rows };
    let inner = null;
    let closed = false;
    const queued = [];
    let waiting = false;
    let settling = null;
    let finish;
    const exited = new Promise((resolve) => {
      finish = resolve;
    });
    const flush = (target) => {
      settling = null;
      if (inner !== target) return;
      waiting = false;
      for (const data of queued.splice(0)) inner.write(data);
    };
    const output = (bytes) => {
      onData?.(bytes);
      if (!waiting || !inner) return;
      clearTimeout(settling);
      settling = setTimeout(flush, quiet, inner);
    };
    async function open() {
      let used;
      for (;;) {
        used = await client();
        try {
          const opened = { ...size };
          inner = await used.openTerminal(argv, { cwd, env, ...opened, onData: output });
          if (closed) inner.close();
          if (opened.cols !== size.cols || opened.rows !== size.rows)
            inner.resize(size.cols, size.rows);
          break;
        } catch (error) {
          if (!gone(error)) throw error;
          forget(used);
        }
      }
      inner.exited.then(finish, (error) => {
        clearTimeout(settling);
        inner = null;
        if (gone(error)) forget(used);
        if (!gone(error)) {
          output(encoder.encode(`\r\n${error.message}\r\n`));
          finish(1);
          return;
        }
        waiting = true;
        output(encoder.encode(notice));
        open().catch((failure) => {
          output(encoder.encode(`\r\n${failure.message}\r\n`));
          finish(1);
        });
      });
    }
    await open();
    return {
      get pid() {
        return inner?.pid ?? null;
      },
      exited,
      write(data) {
        if (inner && !waiting) inner.write(data);
        else if (!closed) queued.push(data);
      },
      resize(columns, lines) {
        if (columns < TINY.cols || lines < TINY.rows) return;
        size.cols = columns;
        size.rows = lines;
        inner?.resize(columns, lines);
      },
      signal: (name) => inner?.signal(name),
      close() {
        closed = true;
        inner?.close();
      },
    };
  }

  const through =
    (name) =>
    async (...args) =>
      (await client())[name](...args);

  return {
    openTerminal,
    loopbackFetch: through('loopbackFetch'),
    ps: through('ps'),
    kill: through('kill'),
    mounts: through('mounts'),
  };
}

export function createOs(handlers) {
  const ports = new Set();
  return {
    open() {
      const { port1, port2 } = new MessageChannel();
      ports.add(port1);
      port1.addEventListener('message', async ({ data }) => {
        if (data?.close) {
          ports.delete(port1);
          port1.close();
          return;
        }
        const { id, call, args = [] } = data ?? {};
        const handler = Object.hasOwn(handlers, call) ? handlers[call] : null;
        try {
          if (!handler) throw new Error(`the tab running SLICC has no ${call}`);
          port1.postMessage({ id, result: await handler(...args) });
        } catch (error) {
          const message =
            typeof error?.message === 'string'
              ? error.message
              : `the tab running SLICC failed ${call} without a message`;
          port1.postMessage({ id, error: message });
        }
      });
      port1.start();
      return port2;
    },
    emit(event, value) {
      for (const port of ports) port.postMessage({ event, value });
    },
  };
}

export function osClient(port) {
  const pending = new Map();
  const listeners = new Map();
  let next = 0;
  let ended = null;
  port.addEventListener('message', ({ data }) => {
    if (data.event) {
      for (const listener of [...(listeners.get(data.event) ?? [])])
        told(data.event, listener, data.value);
      return;
    }
    const waiting = pending.get(data.id);
    if (!waiting) return;
    pending.delete(data.id);
    if ('error' in data) waiting.reject(new Error(data.error));
    else waiting.resolve(data.result);
  });
  port.start();
  return {
    call(call, ...args) {
      if (ended) return Promise.reject(ended);
      next += 1;
      const id = next;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        port.postMessage({ id, call, args });
      });
    },
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(listener);
      return () => listeners.get(event).delete(listener);
    },
    close(error = new Moved()) {
      if (ended) return;
      ended = error;
      for (const { reject } of pending.values()) reject(error);
      pending.clear();
      port.postMessage({ close: true });
      port.close();
    },
  };
}

function parts(version) {
  const [core, pre] = String(version).split('+')[0].split(/-(.*)/s);
  const number = (part) => (/^\d+$/.test(part) ? Number(part) : part);
  return { core: core.split('.').map(number), pre: pre ? pre.split('.').map(number) : [] };
}

function order(x, y) {
  if (typeof x !== typeof y) return typeof x === 'number' ? -1 : 1;
  return x > y ? 1 : -1;
}

function compare(x, y, missing) {
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if (x[i] === y[i]) continue;
    if (x[i] === undefined) return -missing;
    if (y[i] === undefined) return missing;
    return order(x[i], y[i]);
  }
  return 0;
}

export function newer(a, b) {
  const [x, y] = [parts(a), parts(b)];
  const core = compare(x.core, y.core, 1);
  if (core) return core > 0;
  if (!x.pre.length || !y.pre.length) return !x.pre.length && y.pre.length > 0;
  return compare(x.pre, y.pre, 1) > 0;
}

export function skew(mine, theirs) {
  for (const key of ['bios', 'agent']) {
    const [a, b] = [mine?.[key], theirs?.[key]];
    if (!a || !b || (!newer(a, b) && !newer(b, a))) continue;
    return newer(b, a) ? 'newer' : 'older';
  }
  return null;
}
