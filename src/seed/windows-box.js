import { exitOf as linuxExit } from './linux.js';
import { readTunnel, SEVEN_PROXY_PORT } from './unkernel-net.js';
import { win64Box } from './windows64.js';

export const WINDOWS_PORT = 7402;
export const WINDOWS_COMMANDS = '/os/windows';
export const ENGINE = '/opt/windows/engine/';
export const IMAGE = '/opt/windows/v48/TinyCore15Wine11.0-web.zip';
export const WINE = '/opt/wine/bin/wine';
export const GUEST_HOME = '/home/username';
export const BASE_ENV = {
  HOME: GUEST_HOME,
  USER: 'username',
  LOGNAME: 'username',
  PATH: '/bin:/usr/bin:/usr/local/bin:/opt/wine/bin',
  WINEDEBUG: '-all',
  WINELOADERNOEXEC: '1',
  WINEDLLOVERRIDES: 'winemenubuilder.exe=d',
  LANG: 'en_US.UTF-8',
  LC_ALL: 'en_US.UTF-8',
  DISPLAY: ':0',
  SLICC_WINDOWS: '1',
};
export const DROPPED = new Set([
  'PATH',
  'HOME',
  'PWD',
  'OLDPWD',
  'SHELL',
  'TMPDIR',
  'USER',
  'LOGNAME',
  'DISPLAY',
  'PNPM_HOME',
  'LD_LIBRARY_PATH',
  'LD_PRELOAD',
]);
export const FRAME = {
  HELLO: 1,
  STDIN: 2,
  EOF: 3,
  SIGNAL: 5,
  ACK: 6,
  FILE: 7,
  READY: 8,
  STARTED: 16,
  STDOUT: 17,
  STDERR: 18,
  EXIT: 19,
  ERROR: 20,
  NEED: 21,
  PUT: 22,
};
export const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGTERM: 15 };
export const WINDOW = 1024 * 1024;
export const MAX_FRAME = 16 * 1024 * 1024;
const HEADER = 5;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function frame(type, payload = new Uint8Array(0)) {
  const bytes = typeof payload === 'string' ? encoder.encode(payload) : payload;
  const out = new Uint8Array(HEADER + bytes.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, bytes.length);
  out.set(bytes, HEADER);
  return out;
}

export function reader(max = MAX_FRAME) {
  let buffer = new Uint8Array(0);
  return (bytes) => {
    const merged = new Uint8Array(buffer.length + bytes.length);
    merged.set(buffer);
    merged.set(bytes, buffer.length);
    buffer = merged;
    const out = [];
    while (buffer.length >= HEADER) {
      const size = new DataView(buffer.buffer, buffer.byteOffset).getUint32(1);
      if (size > max) throw new Error('EPROTO: frame too large');
      if (buffer.length < HEADER + size) break;
      out.push({ type: buffer[0], payload: buffer.slice(HEADER, HEADER + size) });
      buffer = buffer.slice(HEADER + size);
    }
    return out;
  };
}

export function fileFrame(type, path, data) {
  const head = encoder.encode(JSON.stringify({ path }));
  const payload = new Uint8Array(4 + head.length + data.length);
  new DataView(payload.buffer).setUint32(0, head.length);
  payload.set(head, 4);
  payload.set(data, 4 + head.length);
  return frame(type, payload);
}

export function fileOf(payload) {
  const size = new DataView(payload.buffer, payload.byteOffset).getUint32(0);
  const { path } = JSON.parse(decoder.decode(payload.subarray(4, 4 + size)));
  return { path, data: payload.slice(4 + size) };
}

export function guestEnv(env) {
  const out = { ...BASE_ENV };
  for (const [name, value] of Object.entries(env ?? {})) {
    if (typeof value !== 'string' || DROPPED.has(name) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      continue;
    if (/^(WINE|SLICC_)/.test(name) || /_proxy$/i.test(name)) continue;
    out[name] = value;
  }
  return Object.entries(out).map(([name, value]) => `${name}=${value}`);
}

export function guestArgv(file, args) {
  return [WINE, file, ...args.map(String)];
}

export function exitOf({ code, signal }) {
  return signal ? { signal } : { code: code & 255 };
}

export async function opfsFile(root, path) {
  const names = path.split('/').filter(Boolean);
  let dir = root;
  for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
  return (await dir.getFileHandle(names.at(-1))).getFile();
}

const stampKey = ({ size, mtime }) => `${size}:${mtime}`;

function duplex(conn, rest) {
  const source = conn.readable.getReader();
  let first = rest;
  return {
    readable: new ReadableStream({
      async pull(controller) {
        if (first?.length) {
          controller.enqueue(first);
          first = null;
          return;
        }
        const { done, value } = await source.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: () => conn.close(),
    }),
    writable: conn.writable,
    close: () => conn.close(),
  };
}

export function kernelNetwork(kernel, { port = SEVEN_PROXY_PORT } = {}) {
  return {
    async dial(host, to) {
      const conn = await kernel().dial({ port });
      const tunnel = `${host}:${to}`;
      const writer = conn.writable.getWriter();
      await writer.write(encoder.encode(`CONNECT ${tunnel} HTTP/1.1\r\nHost: ${tunnel}\r\n\r\n`));
      writer.releaseLock();
      const source = conn.readable.getReader();
      const rest = await readTunnel(source).catch((error) => {
        conn.close();
        throw error;
      });
      source.releaseLock();
      return duplex(conn, rest);
    },
  };
}

async function pumpRemote(entry, handle, open, post) {
  const source = entry.conn.readable.getReader();
  try {
    for (;;) {
      while (entry.unacked > WINDOW && open.has(handle))
        await new Promise((resolve) => {
          entry.wake = resolve;
        });
      const { done, value } = await source.read();
      if (done || !open.has(handle)) break;
      entry.unacked += value.length;
      const copy = value.slice();
      post({ type: 'net', op: 'data', handle, bytes: copy.buffer }, [copy.buffer]);
    }
    if (open.has(handle)) post({ type: 'net', op: 'end', handle });
  } catch (error) {
    if (open.has(handle)) post({ type: 'net', op: 'error', handle, message: error.message });
  }
}

export function netBridge(network, post, log = () => {}) {
  const open = new Map();
  async function dial({ handle, host, port }) {
    const entry = { writes: Promise.resolve(), unacked: 0, wake: null };
    open.set(handle, entry);
    try {
      entry.conn = await network.dial(host, port);
    } catch (error) {
      log(`dial ${host}:${port}: ${error.message}`);
      open.delete(handle);
      return post({ type: 'net', op: 'error', handle, message: error.message });
    }
    if (!open.has(handle)) return entry.conn.close();
    entry.writer = entry.conn.writable.getWriter();
    post({ type: 'net', op: 'connected', handle });
    void pumpRemote(entry, handle, open, post);
  }
  const ops = {
    ack(entry, { n }) {
      entry.unacked = Math.max(0, entry.unacked - n);
      entry.wake?.();
    },
    data(entry, { handle, bytes }) {
      const data = new Uint8Array(bytes);
      entry.writes = entry.writes
        .then(() => entry.writer?.write(data))
        .then(() => post({ type: 'net', op: 'sent', handle, n: data.length }))
        .catch(() => {});
    },
    end(entry) {
      entry.writes = entry.writes.then(() => entry.writer?.close()).catch(() => {});
    },
    close(entry, { handle }) {
      open.delete(handle);
      entry.wake?.();
      entry.conn?.close();
    },
  };
  return {
    open,
    handle(message) {
      if (message.op === 'open') return dial(message);
      const entry = open.get(message.handle);
      if (entry) ops[message.op]?.(entry, message);
    },
  };
}

async function drainTo(stream, write) {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    write(value);
  }
}

export function run64(win64, { argv, cwd = '/', env = {}, stdio = {}, stamp, signal }) {
  let child = null;
  let killed = null;
  const kill = (name = 'SIGTERM') => {
    killed = name;
    child?.kill(name);
  };
  const promise = (async () => {
    const began = performance.now();
    const target = await win64.ready(stamp);
    const [file, ...args] = argv;
    const plan = win64.plan({ file, args, cwd, env }, target, stamp);
    child = await target.vm.spawn(plan.file, plan.args, plan.options);
    stdio.started?.({ pid: child.pid });
    if (killed) kill(killed);
    signal?.addEventListener?.('abort', () => kill('SIGTERM'), { once: true });
    const pumps = [
      drainTo(child.stdout, (bytes) => stdio.stdout?.(bytes)),
      drainTo(child.stderr, (bytes) => stdio.stderr?.(bytes)),
    ];
    void (async () => {
      const input = child.stdin.getWriter();
      if (stdio.stdin) for await (const chunk of stdio.stdin) await input.write(chunk);
      await input.close();
    })().catch(() => {});
    const end = await child.ended.catch((error) => ({ type: 'error', error }));
    await Promise.all(pumps).catch(() => {});
    if (end.type === 'error') throw end.error;
    return { ...linuxExit(end), ms: Math.round(performance.now() - began), box: 'win64' };
  })();
  promise.kill = kill;
  return promise;
}

export function createBox({
  kernel,
  root,
  network = kernelNetwork(kernel),
  engine = ENGINE,
  image = IMAGE,
  worker = () => new Worker(new URL('./windows-worker.js', import.meta.url)),
  log = () => {},
  now = () => performance.now(),
  win64 = null,
} = {}) {
  let started = null;
  let nextId = 1;
  const info = { state: 'off', bootMs: null, engineMs: null, prefixMs: null, image, engine };
  const staged = new Map();
  const runs = new Map();
  let filed = null;
  let bridge = null;
  let port = null;

  function post(message, transfer = []) {
    port.postMessage(message, transfer);
  }

  function dispatch({ data }) {
    if (data.type === 'log') return log(data.line);
    if (data.type === 'net') return bridge.handle(data);
    if (data.type === 'filed') {
      const done = filed;
      filed = null;
      return done?.(data);
    }
    if (data.type === 'ready' || data.type === 'failed') return port.booted?.(data);
    const run = runs.get(data.id);
    if (!run) return;
    if (data.type === 'started') return run.started(data);
    if (data.type === 'stdout') return run.stdio.stdout?.(new Uint8Array(data.bytes));
    if (data.type === 'stderr') return run.stdio.stderr?.(new Uint8Array(data.bytes));
    if (data.type === 'exit' || data.type === 'error') {
      runs.delete(data.id);
      return run.ended(data);
    }
  }

  function guest(argv, { cwd = GUEST_HOME, env = {}, stdio = {}, files } = {}) {
    const id = nextId++;
    let started;
    let ended;
    const run = {
      stdio,
      started: (data) => started(data),
      ended: (data) => ended(data),
    };
    const begun = new Promise((resolve) => {
      started = resolve;
    });
    const done = new Promise((resolve) => {
      ended = resolve;
    });
    runs.set(id, run);
    post({ type: 'spawn', id, argv, cwd, env: guestEnv(env) });
    return { id, begun, done, files };
  }

  async function boot() {
    const began = now();
    info.state = 'booting';
    const zip = await opfsFile(root, image);
    port = worker();
    bridge = netBridge(network, post, log);
    port.onmessage = dispatch;
    const ready = await new Promise((resolve) => {
      port.booted = resolve;
      post({ type: 'boot', engine: new URL(engine, globalThis.location?.href).href, zip });
    });
    if (ready.type !== 'ready') throw new Error(ready.message ?? 'the Windows box failed to boot');
    info.engineMs = Math.round(now() - began);
    const warm = guest([WINE, 'cmd', '/c', 'exit 0']);
    const warmed = await warm.done;
    if (warmed.type === 'error') throw new Error(warmed.message);
    info.prefixMs = warmed.ms;
    info.state = 'ready';
    info.bootMs = Math.round(now() - began);
  }

  function start() {
    started ??= boot().catch((error) => {
      started = null;
      info.state = 'failed';
      info.error = error?.message ?? String(error);
      log(`boot failed: ${info.error}`);
      port?.terminate?.();
      throw error;
    });
    return started;
  }

  async function stage(files) {
    if (!files?.stamps?.length) return;
    const need = files.stamps.filter((stamp) => staged.get(stamp.path) !== stampKey(stamp));
    if (!need.length) return;
    const got = await files.read(need.map((stamp) => stamp.path));
    const answer = await new Promise((resolve) => {
      filed = resolve;
      post(
        {
          type: 'files',
          files: got.map(({ path, data }) => ({ path, data: data.slice().buffer })),
        },
        []
      );
    });
    for (const stamp of need)
      if (!answer.failed?.some((line) => line.startsWith(`${stamp.path} `)))
        staged.set(stamp.path, stampKey(stamp));
  }

  function run({ argv, cwd = '/', env = {}, stdio = {}, signal, files, machine, stamp } = {}) {
    if (machine === 'x86_64') {
      if (!win64) return Promise.reject(new Error('this Windows box has no win64 support'));
      return run64(win64, { argv, cwd, env, stdio, stamp, signal });
    }
    let child = null;
    let killed = null;
    const kill = (name = 'SIGTERM') => {
      killed = name;
      if (child) post({ type: 'kill', id: child.id, signal: SIGNALS[name] ?? 15 });
    };
    const promise = (async () => {
      const asked = now();
      await start();
      await stage(files);
      const spawned = now();
      const [file, ...args] = argv;
      child = guest(guestArgv(file, args), { cwd, env, stdio, files });
      const begun = await Promise.race([child.begun, child.done]);
      if (begun.type === 'error') throw new Error(begun.message);
      stdio.started?.(begun);
      if (killed) kill(killed);
      signal?.addEventListener?.('abort', () => kill('SIGTERM'), { once: true });
      void pumpInput(child.id, stdio.stdin);
      const end = await child.done;
      if (end.type === 'error') throw new Error(end.message);
      for (const changed of end.changed ?? []) {
        if (staged.has(changed.path)) staged.delete(changed.path);
        await files?.write?.(changed.path, new Uint8Array(changed.data));
      }
      return { ...exitOf(end), ms: end.ms, stagedMs: Math.round(spawned - asked) };
    })();
    promise.kill = kill;
    return promise;
  }

  async function pumpInput(id, stdin) {
    if (stdin) {
      for await (const chunk of stdin) {
        if (!runs.has(id)) return;
        const copy = chunk.slice();
        post({ type: 'stdin', id, bytes: copy.buffer }, [copy.buffer]);
      }
    }
    if (runs.has(id)) post({ type: 'eof', id });
  }

  return { info, start, run, staged, win64 };
}

function inputQueue() {
  const items = [];
  let wake = null;
  let ended = false;
  return {
    push(bytes) {
      items.push(bytes);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (!items.length && !ended)
          await new Promise((resolve) => {
            wake = resolve;
          });
        wake = null;
        if (items.length) yield items.shift();
        else return;
      }
    },
  };
}

function session(box, stamp, onRun) {
  const conn = { onmessage: null, onclose: null };
  const parse = reader();
  const stdin = inputQueue();
  const state = { finished: false, running: null, unacked: 0, held: [], fetching: null };
  const out = (bytes) => {
    if (!state.finished) conn.onmessage?.(bytes);
  };
  const output = (bytes) => {
    if (state.unacked > WINDOW) state.held.push(bytes);
    else {
      state.unacked += bytes.length - HEADER;
      out(bytes);
    }
  };
  const finish = () => {
    if (state.finished) return;
    state.finished = true;
    stdin.end();
    conn.onclose?.();
  };
  const fail = (message) => {
    out(frame(FRAME.ERROR, message));
    finish();
  };
  const files = (stamps) => ({
    stamps,
    read: (paths) =>
      new Promise((resolve) => {
        state.fetching = { want: paths.length, got: [], resolve };
        out(frame(FRAME.NEED, JSON.stringify({ paths })));
      }),
    write: async (path, data) => out(fileFrame(FRAME.PUT, path, data)),
  });

  async function launch(hello) {
    if (hello?.v !== 1 || typeof hello.file !== 'string' || !hello.file) return fail('EPROTO');
    const asked = now();
    state.running = box.run({
      argv: [hello.file, ...(Array.isArray(hello.args) ? hello.args : [])],
      cwd: typeof hello.cwd === 'string' ? hello.cwd : '/',
      env: hello.env,
      uid: stamp?.uid,
      stamp,
      machine: hello.machine,
      files: files(Array.isArray(hello.stamps) ? hello.stamps : []),
      stdio: {
        stdin,
        stdout: (bytes) => output(frame(FRAME.STDOUT, bytes)),
        stderr: (bytes) => output(frame(FRAME.STDERR, bytes)),
        started: (begun) => {
          out(frame(FRAME.STARTED, JSON.stringify({ pid: begun.pid })));
          state.startedMs = Math.round(now() - asked);
        },
      },
    });
    const end = await state.running;
    onRun({
      uid: stamp?.uid,
      file: hello.file,
      startedMs: state.startedMs,
      machine: hello.machine ?? 'i386',
      stagedMs: end.stagedMs,
      guestMs: end.ms,
      totalMs: Math.round(now() - asked),
    });
    while (state.held.length) await new Promise((resolve) => setTimeout(resolve, 5));
    out(frame(FRAME.EXIT, JSON.stringify(end)));
    finish();
  }

  function handle({ type, payload }) {
    if (!state.started) {
      state.started = true;
      if (type !== FRAME.HELLO) return fail('EPROTO');
      void launch(JSON.parse(decoder.decode(payload))).catch((error) =>
        fail(error?.message ?? String(error))
      );
      return;
    }
    if (type === FRAME.FILE && state.fetching) return state.fetching.got.push(fileOf(payload));
    if (type === FRAME.READY && state.fetching) {
      const { got, resolve } = state.fetching;
      state.fetching = null;
      return resolve(got);
    }
    if (type === FRAME.ACK) {
      state.unacked = Math.max(0, state.unacked - (JSON.parse(decoder.decode(payload)).n ?? 0));
      while (state.held.length && state.unacked <= WINDOW) {
        const next = state.held.shift();
        state.unacked += next.length - HEADER;
        out(next);
      }
      return;
    }
    if (type === FRAME.STDIN) return stdin.push(payload);
    if (type === FRAME.EOF) return stdin.end();
    if (type === FRAME.SIGNAL) return state.running?.kill(decoder.decode(payload));
  }

  conn.send = (bytes) => {
    if (state.finished) return;
    let messages;
    try {
      messages = parse(bytes);
    } catch (error) {
      return fail(error.message);
    }
    for (const message of messages) handle(message);
  };
  conn.close = () => {
    if (state.finished) return;
    state.running?.kill('SIGHUP');
    finish();
  };
  return conn;
}

const now = () => performance.now();

export function windowsFacade(box, { onRun = () => {} } = {}) {
  return (stamp) => session(box, stamp, onRun);
}

export function sliccWindows({ kernel, attach, root, log }) {
  const win64 = win64Box({ kernel, attach, root, log: (line) => log(`[win64] ${line}`) });
  const box = createBox({ kernel, root, log, win64 });
  const runs = [];
  const hook = windowsFacade(box, { onRun: (run) => runs.push(run) });
  return { box, hook, runs };
}
