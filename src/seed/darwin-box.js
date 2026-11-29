import { consoleHub, shell } from './kido-host.js';
import { FRAME, frame, reader, WINDOW } from './linux.js';
import { readTunnel, SEVEN_PROXY_PORT } from './unkernel-net.js';

export const DARWIN_PORT = 7403;
export const DARWIN_COMMANDS = '/os/darwin';
export const HOST = '10.0.2.2';
export const BOOTSTRAP_HOST = 'boot.slicc-darwin.invalid';
export const AGENT_HOST = 'agent.slicc-darwin.invalid';
export const BOOTSTRAP_PORT = 1;
export const AGENT_PORT = 2;
export const CACHE = '/var/slicc/cache';
export const AGENT_PATH = '/var/slicc/slicc-darwin-agent';
export const WARM_DIR = 'var/cache/slicc-darwin';
export const GSS_PATH = '/System/Library/Frameworks/GSS.framework/Versions/A/GSS';
export const GUEST_PATH = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
export const AGENT = {
  HELLO: 1,
  STDIN: 2,
  EOF: 3,
  SIGNAL: 5,
  STARTED: 16,
  STDOUT: 17,
  STDERR: 18,
  EXITED: 19,
  FAILED: 20,
  FILE_BEGIN: 32,
  FILE_DATA: 33,
  FILE_END: 34,
  FILED: 35,
  FILE_ACK: 36,
  READY: 48,
};
export const DARWIN_SIGNALS = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGTERM: 15,
  SIGUSR1: 30,
  SIGUSR2: 31,
};
export const LINUX_SIGNAL = {
  1: 1,
  2: 2,
  3: 3,
  4: 4,
  5: 5,
  6: 6,
  8: 8,
  9: 9,
  10: 7,
  11: 11,
  12: 31,
  13: 13,
  14: 14,
  15: 15,
  30: 10,
  31: 12,
};
export const KEPT_ENV = ['TERM', 'LANG', 'LC_ALL', 'TZ', 'USER', 'LOGNAME', 'NO_COLOR', 'COLUMNS'];
const CHUNK = 32768;
const FILE_WINDOW = 65536;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const nul = (parts) => encoder.encode(parts.map((part) => `${part}\0`).join(''));

export function helloPayload({ cwd, file, argv, env }) {
  const pairs = Object.entries(env).map(([name, value]) => `${name}=${value}`);
  return nul([cwd, file, String(argv.length), ...argv, String(pairs.length), ...pairs]);
}

export function guestEnv(env = {}) {
  const out = { PATH: GUEST_PATH, HOME: '/var/root', TMPDIR: '/tmp/', SLICC_DARWIN: '1' };
  for (const name of KEPT_ENV) if (typeof env[name] === 'string') out[name] = env[name];
  return out;
}

export function exitOf(text) {
  const [kind, number] = String(text).split(' ');
  const n = Number(number);
  if (kind === 'signal') return { signal: LINUX_SIGNAL[n] ?? n };
  return { code: Number.isInteger(n) ? n : 255 };
}

export function machOOf(head) {
  if (head.length < 12) return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (view.getUint32(0) === 0xcafebabe) return 'fat';
  if (view.getUint32(0, true) !== 0xfeedfacf) return null;
  const cpu = view.getUint32(4, true);
  const sub = view.getUint32(8, true) & 0xff;
  if (cpu === 0x0100000c) return sub === 2 ? 'arm64e' : 'arm64';
  if (cpu === 0x01000007) return 'x86_64';
  return `cpu ${cpu.toString(16)}`;
}

async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function opfsBytes(root, path) {
  const names = path.split('/').filter(Boolean);
  let dir = root;
  for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
  const file = await (await dir.getFileHandle(names.at(-1))).getFile();
  return new Uint8Array(await file.arrayBuffer());
}

export function proxyNetwork(kernel, port = SEVEN_PROXY_PORT) {
  return {
    async dial(host, to) {
      const socket = await kernel().dial({ port });
      const writer = socket.writable.getWriter();
      const target = `${host}:${to}`;
      await writer.write(encoder.encode(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      const read = socket.readable.getReader();
      const rest = await readTunnel(read);
      return { rest, reader: read, writer, close: () => socket.close() };
    },
  };
}

function agentLink(worker, id) {
  const parse = reader();
  const link = { id, onframe: null, onclose: null, closed: false, ready: null };
  link.ready = new Promise((resolve) => {
    link.onframe = (message) => {
      if (message.type === AGENT.READY) resolve(link);
    };
  });
  link.send = (type, payload) => {
    if (link.closed) return;
    const data = frame(type, payload);
    worker.postMessage({ type: 'net-data', id, data }, [data.buffer]);
  };
  link.end = () => {
    if (link.closed) return;
    link.closed = true;
    worker.postMessage({ type: 'net-end', id });
  };
  link.data = (bytes) => {
    for (const message of parse(bytes)) link.onframe?.(message);
  };
  link.gone = () => {
    link.closed = true;
    link.onclose?.();
  };
  return link;
}

function proxied(worker, network, { id, host, port }, log) {
  const pending = [];
  let far = null;
  let closed = false;
  const post = (data) => worker.postMessage({ type: 'net-data', id, data }, [data.buffer]);
  const opened = network.dial(host, port).then(
    async (link) => {
      far = link;
      for (const bytes of pending.splice(0)) await link.writer.write(bytes);
      if (link.rest.byteLength) post(link.rest.slice());
      for (;;) {
        const { done, value } = await link.reader.read();
        if (done || closed) break;
        post(value.slice());
      }
      if (!closed) worker.postMessage({ type: 'net-end', id });
    },
    (error) => {
      log(`${host}:${port}: ${error?.message ?? error}`);
      worker.postMessage({ type: 'net-refuse', id, reason: 0x42 });
    }
  );
  return {
    data(bytes) {
      if (far) void far.writer.write(bytes).catch(() => {});
      else pending.push(bytes);
    },
    gone() {
      closed = true;
      void opened.then(() => far?.close());
    },
  };
}

function wireNet(worker, network, log, info) {
  const links = new Map();
  const idle = [];
  const waiting = [];
  let agentBytes = null;
  const offer = (link) => {
    const next = waiting.shift();
    if (next) next(link);
    else idle.push(link);
  };
  const post = (message, transfer) => worker.postMessage(message, transfer);
  const opened = ({ id, host, port }) => {
    info.connects.push(`${host}:${port}`);
    if (host === BOOTSTRAP_HOST && port === BOOTSTRAP_PORT && agentBytes) {
      const data = agentBytes.slice();
      post({ type: 'net-data', id, data }, [data.buffer]);
      post({ type: 'net-end', id });
    } else if (host === AGENT_HOST && port === AGENT_PORT) {
      const link = agentLink(worker, id);
      links.set(id, link);
      void link.ready.then(offer);
    } else if (host === HOST || host.endsWith('.slicc-darwin.invalid'))
      post({ type: 'net-refuse', id });
    else links.set(id, proxied(worker, network, { id, host, port }, log));
  };
  const handle = (data) => {
    if (data?.type === 'net-open') opened(data);
    else if (data?.type === 'net-data') links.get(data.id)?.data(new Uint8Array(data.data));
    else if (data?.type === 'net-close') {
      links.get(data.id)?.gone();
      links.delete(data.id);
    }
  };
  return {
    handle,
    serve(bytes) {
      agentBytes = bytes;
    },
    take: () =>
      idle.length ? Promise.resolve(idle.shift()) : new Promise((resolve) => waiting.push(resolve)),
    put: (link) => idle.unshift(link),
  };
}

async function warmDir(root, create = false) {
  let dir = root;
  for (const name of WARM_DIR.split('/')) dir = await dir.getDirectoryHandle(name, { create });
  return dir;
}

export async function readWarm(root, key) {
  try {
    const dir = await warmDir(root);
    const meta = JSON.parse(await (await (await dir.getFileHandle('warm.json')).getFile()).text());
    if (meta.key !== key) return null;
    const file = await (await dir.getFileHandle('warm.kwsn')).getFile();
    return { meta, bytes: await file.arrayBuffer() };
  } catch {
    return null;
  }
}

async function writeFileTo(dir, name, data) {
  const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await writable.write(data);
  await writable.close();
}

export async function writeWarm(root, meta, bytes) {
  const dir = await warmDir(root, true);
  await dir.removeEntry('warm.json').catch(() => {});
  await writeFileTo(dir, 'warm.kwsn', bytes);
  await writeFileTo(dir, 'warm.json', JSON.stringify(meta));
}

function snapshotOf(worker) {
  const id = Math.random().toString(36).slice(2);
  return new Promise((resolve, reject) => {
    const listen = ({ data }) => {
      if (data?.type !== 'snapshot' || data.id !== id) return;
      worker.removeEventListener('message', listen);
      if (data.error) reject(new Error(`darwin: snapshot: ${data.error}`));
      else resolve(data.bytes);
    };
    worker.addEventListener('message', listen);
    worker.postMessage({ type: 'snapshot', id, compression: 'lz4' });
  });
}

async function persist(ctx, box) {
  if (!ctx.warm || box.saving) return;
  box.saving = true;
  const began = ctx.now();
  try {
    const bytes = await snapshotOf(box.worker);
    await writeWarm(ctx.root, { key: box.key, cached: [...box.cached] }, bytes);
    ctx.info.warm = { state: 'saved', bytes: bytes.byteLength, ms: Math.round(ctx.now() - began) };
  } catch (error) {
    ctx.info.warm = { state: 'failed', error: String(error?.message ?? error) };
  } finally {
    box.saving = false;
  }
}

async function bytesAt(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`darwin: ${response.status} for ${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

function kidoReady(worker, handle, info, log) {
  return new Promise((resolve, reject) => {
    worker.addEventListener('message', ({ data }) => {
      if (data?.type === 'ready') resolve(data);
      else if (data?.type === 'error') reject(new Error(data.message));
      else if (data?.type === 'halted') {
        info.state = 'halted';
        log(`kido halted: ${JSON.stringify(data)}`);
      } else handle(data);
    });
    worker.addEventListener('error', (event) => reject(new Error(event.message ?? 'worker')));
  });
}

async function startAgent(exec, net, bytes, restored) {
  if (restored) {
    const again = await exec(`${AGENT_PATH} ${AGENT_HOST} ${AGENT_PORT}`);
    if (again.exitCode !== 0) throw new Error(`darwin: agent: ${again.stdout}`);
    net.put(await net.take());
    return;
  }
  const fetched = await exec(
    `mkdir -p /var/slicc && netcat ${BOOTSTRAP_HOST} ${BOOTSTRAP_PORT} </dev/null >${AGENT_PATH}.part; wc -c <${AGENT_PATH}.part`,
    { timeout: 120000 }
  );
  if (Number(fetched.stdout.trim()) !== bytes.byteLength)
    throw new Error(
      `darwin: the guest got ${fetched.stdout.trim()} of the agent's ${bytes.byteLength} bytes`
    );
  const launched = await exec(
    `chmod 755 ${AGENT_PATH}.part && mv ${AGENT_PATH}.part ${AGENT_PATH} && ${AGENT_PATH} ${AGENT_HOST} ${AGENT_PORT}`
  );
  if (launched.exitCode !== 0) throw new Error(`darwin: agent: ${launched.stdout}`);
  net.put(await net.take());
}

async function boot(ctx) {
  const { info, now } = ctx;
  const began = now();
  info.state = 'booting';
  const worker = new Worker(new URL('kido-worker.js', ctx.base), { type: 'module' });
  const hub = consoleHub(worker);
  const net = wireNet(worker, ctx.network, ctx.log, info);
  const ready = kidoReady(worker, net.handle, info, ctx.log);
  const [agent, gss] = await Promise.all([
    bytesAt(new URL('darwin-guest/slicc-darwin-agent', ctx.base)),
    bytesAt(new URL('darwin-guest/GSS', ctx.base)),
  ]);
  net.serve(agent);
  const key = `${await sha256(agent)} ${await sha256(gss)} ${ctx.wasm} ${ctx.assets}`;
  const warm = ctx.warm ? await readWarm(ctx.root, key) : null;
  worker.postMessage(
    {
      type: 'boot',
      mode: 'instant',
      assets: ctx.assets,
      wasmUrl: ctx.wasm,
      net: { relay: true },
      ...(warm ? { snapshot: warm.bytes } : {}),
    },
    warm ? [warm.bytes] : []
  );
  const booted = await ready;
  info.bootMs = Math.round(now() - began);
  const exec = shell(hub);
  const agentAt = now();
  await startAgent(exec, net, agent, Boolean(warm));
  info.agentMs = Math.round(now() - agentAt);
  const cached = new Set(warm?.meta.cached ?? []);
  const box = { worker, hub, exec, take: net.take, cached, booted, key, fresh: false };
  info.warm = { state: warm ? 'restored' : 'none', cached: cached.size };
  if (!warm) await upload(ctx, box, GSS_PATH, gss, 0o755);
  info.state = 'ready';
  info.totalMs = Math.round(now() - began);
  return box;
}

function sendFile(link, path, bytes, mode) {
  let sent = 0;
  let acked = 0;
  const more = () => {
    while (sent < bytes.byteLength && sent - acked < FILE_WINDOW) {
      const chunk = bytes.subarray(sent, sent + CHUNK).slice();
      sent += chunk.byteLength;
      link.send(AGENT.FILE_DATA, chunk);
    }
    if (sent >= bytes.byteLength && acked >= sent) link.send(AGENT.FILE_END);
  };
  link.send(AGENT.FILE_BEGIN, nul([path, mode.toString(8)]));
  if (!bytes.byteLength) link.send(AGENT.FILE_END);
  else more();
  return (n) => {
    acked += n;
    more();
  };
}

async function upload(ctx, box, path, data, mode = 0o644) {
  const bytes = new Uint8Array(data);
  const began = ctx.now();
  const link = await box.take();
  let ack = () => {};
  const done = new Promise((resolve, reject) => {
    link.onframe = ({ type, payload }) => {
      if (type === AGENT.FILE_ACK) ack(Number(decoder.decode(payload)));
      if (type === AGENT.FILED) resolve();
      if (type === AGENT.FAILED) reject(new Error(`darwin: ${path}: ${decoder.decode(payload)}`));
    };
    link.onclose = () => reject(new Error(`darwin: the agent closed while writing ${path}`));
  });
  ack = sendFile(link, path, bytes, mode);
  await done;
  link.end();
  ctx.info.uploads.push({ path, bytes: bytes.byteLength, ms: Math.round(ctx.now() - began) });
}

async function program(ctx, box, file) {
  if (!file.includes('/')) return { path: '/usr/bin/env', prefix: [file] };
  const bytes = await ctx.readFile(file);
  const kind = machOOf(bytes.subarray(0, 16));
  if (!kind) throw new Error(`${file}: not a Mach-O file`);
  if (kind !== 'arm64' && kind !== 'fat')
    throw new Error(`${file}: a ${kind} Mach-O; the Darwin box runs arm64 programs only`);
  const hash = await sha256(bytes);
  const path = `${CACHE}/${hash}/${file.split('/').at(-1)}`;
  if (!box.cached.has(hash)) {
    await upload(ctx, box, path, bytes, 0o755);
    box.cached.add(hash);
    box.fresh = true;
  }
  return { path, prefix: [] };
}

function pumpStdin(link, stdin) {
  return (async () => {
    if (stdin) {
      const input = stdin.getReader();
      for (;;) {
        const { done, value } = await input.read().catch(() => ({ done: true }));
        if (done || link.closed) break;
        link.send(AGENT.STDIN, value);
      }
    }
    link.send(AGENT.EOF);
  })();
}

function outcome(ctx, link, stdio, asked) {
  let writes = Promise.resolve();
  return new Promise((resolve, reject) => {
    link.onframe = ({ type, payload }) => {
      if (type === AGENT.STARTED) {
        const pid = Number(decoder.decode(payload));
        stdio.started?.({ pid, spawnMs: Math.round(ctx.now() - asked) });
        void pumpStdin(link, stdio.stdin);
      } else if (type === AGENT.STDOUT) writes = writes.then(() => stdio.stdout?.(payload));
      else if (type === AGENT.STDERR) writes = writes.then(() => stdio.stderr?.(payload));
      else if (type === AGENT.EXITED)
        void writes.then(() => resolve(exitOf(decoder.decode(payload))));
      else if (type === AGENT.FAILED) reject(new Error(decoder.decode(payload)));
    };
    link.onclose = () =>
      void writes.then(() => reject(new Error('darwin: the agent closed the session')));
  });
}

async function runIn(ctx, box, { argv, file, cwd = '/', env = {}, stdio = {}, signals }) {
  const asked = ctx.now();
  const target = await program(ctx, box, file ?? argv[0]);
  const link = await box.take();
  const argv0 = target.prefix.length ? 'env' : argv[0];
  const result = outcome(ctx, link, stdio, asked);
  signals?.((name) => link.send(AGENT.SIGNAL, String(DARWIN_SIGNALS[name] ?? 15)));
  link.send(
    AGENT.HELLO,
    helloPayload({
      cwd,
      file: target.path,
      argv: [argv0, ...target.prefix, ...argv.slice(1)],
      env: guestEnv(env),
    })
  );
  try {
    return await result;
  } finally {
    link.end();
    if (box.fresh) {
      box.fresh = false;
      void persist(ctx, box);
    }
  }
}

export function createBox({
  kernel,
  root,
  network = proxyNetwork(kernel),
  base = new URL('./', import.meta.url),
  assets = new URL('../opt/darwin/r4/', base).href,
  wasm = new URL('../opt/darwin/kido_wasm_entry.wasm', base).href,
  readFile = (path) => opfsBytes(root, path),
  log = () => {},
  warm = true,
  now = () => performance.now(),
} = {}) {
  const info = { state: 'off', bootMs: null, agentMs: null, uploads: [], connects: [] };
  const ctx = { info, root, network, base, assets, wasm, readFile, log, warm, now };
  let started = null;
  const api = {
    info,
    start() {
      started ??= boot(ctx).catch((error) => {
        started = null;
        info.state = 'failed';
        info.error = String(error?.message ?? error);
        throw error;
      });
      return started;
    },
    async run(request) {
      return runIn(ctx, await api.start(), request);
    },
  };
  return api;
}

function credit() {
  let unacked = 0;
  let waiting = [];
  return {
    async spend(n) {
      unacked += n;
      while (unacked > WINDOW) await new Promise((resolve) => waiting.push(resolve));
    },
    ack(n) {
      unacked = Math.max(0, unacked - n);
      const woken = waiting;
      waiting = [];
      for (const wake of woken) wake();
    },
    release() {
      unacked = 0;
      this.ack(0);
    },
  };
}

function facadeSession(box, stamp, onRun) {
  const conn = { onmessage: null, onclose: null };
  const parse = reader();
  const window = credit();
  let started = false;
  let finished = false;
  let stdin = null;
  let forward = null;
  const out = (bytes) => {
    if (!finished) conn.onmessage?.(bytes);
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    window.release();
    conn.onclose?.();
  };
  const fail = (message) => {
    out(frame(FRAME.ERROR, message));
    finish();
  };
  const emit = (type) => async (bytes) => {
    out(frame(type, bytes));
    await window.spend(bytes.byteLength);
  };

  async function launch(hello) {
    if (hello?.v !== 1 || typeof hello.file !== 'string' || !hello.file) return fail('EPROTO');
    const asked = performance.now();
    const input = new ReadableStream({
      start(controller) {
        stdin = controller;
      },
    });
    const end = await box.run({
      argv: [hello.argv0 ?? hello.file, ...(hello.args ?? []).map(String)],
      file: hello.file,
      cwd: typeof hello.cwd === 'string' ? hello.cwd : '/',
      env: hello.env ?? {},
      uid: stamp?.uid,
      signals: (send) => {
        forward = send;
      },
      stdio: {
        stdin: input,
        stdout: emit(FRAME.STDOUT),
        stderr: emit(FRAME.STDERR),
        started: (timing) => {
          const waitMs = Math.round(performance.now() - asked);
          out(frame(FRAME.STARTED, JSON.stringify({ ...timing, waitMs })));
          onRun({ stamp, file: hello.file, ...timing, waitMs, info: { ...box.info } });
        },
      },
    });
    out(frame(FRAME.EXIT, JSON.stringify(end)));
    finish();
  }

  function handle({ type, payload }) {
    if (!started) {
      started = true;
      if (type !== FRAME.HELLO) return fail('EPROTO');
      void launch(JSON.parse(decoder.decode(payload))).catch((error) =>
        fail(error?.message ?? String(error))
      );
      return;
    }
    if (type === FRAME.ACK) return window.ack(JSON.parse(decoder.decode(payload)).n ?? 0);
    if (type === FRAME.STDIN) return stdin?.enqueue(payload);
    if (type === FRAME.EOF) return stdin?.close();
    if (type === FRAME.SIGNAL) forward?.(decoder.decode(payload));
  }

  conn.send = (bytes) => {
    if (finished) return;
    let messages;
    try {
      messages = parse(bytes);
    } catch (error) {
      return fail(error.message);
    }
    for (const message of messages) handle(message);
  };
  conn.close = () => {
    if (finished) return;
    forward?.('SIGHUP');
    try {
      stdin?.close();
    } catch {}
    finished = true;
    window.release();
  };
  return conn;
}

export function darwinFacade(box, { onRun = () => {} } = {}) {
  return (stamp) => facadeSession(box, stamp, onRun);
}

export function sliccDarwin({ kernel, root, log = () => {} }) {
  const box = createBox({ kernel, root, log });
  const runs = [];
  const hook = darwinFacade(box, { onRun: (run) => runs.push(run) });
  return { box, hook, runs };
}
