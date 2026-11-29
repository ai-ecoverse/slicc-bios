import { postFsNotice } from '@ai-ecoverse/slicc-kernel/meta';
import { opfsFs } from './unkernel-host.js';
import {
  guestScript,
  proxyEnv,
  readCa,
  SEVEN_PROXY_PORT,
  serveProxy,
  sevenBackend,
} from './unkernel-net.js';

export const LINUX_PORT = 7401;
export const LINUX_COMMANDS = '/os/linux';
export const MOUNT = '/mnt/slicc';
export const HIDDEN = ['/os', '/.slicc', '/.slicc-unlinked'];
export const RESERVED = new Set([
  'bin',
  'boot',
  'dev',
  'etc',
  'lib',
  'lib64',
  'media',
  'mnt',
  'proc',
  'run',
  'sbin',
  'srv',
  'sys',
  'usr',
  'var',
  'os',
  '.slicc',
  '.slicc-unlinked',
  'lost+found',
]);
export const DROPPED = ['PATH', 'SHELL', 'PNPM_HOME', 'LD_LIBRARY_PATH', 'LD_PRELOAD', 'OLDPWD'];
export const MAPPED = ['HOME', 'PWD', 'TMPDIR'];
export const FRAME = {
  HELLO: 1,
  STDIN: 2,
  EOF: 3,
  RESIZE: 4,
  SIGNAL: 5,
  ACK: 6,
  STARTED: 16,
  STDOUT: 17,
  STDERR: 18,
  EXIT: 19,
  ERROR: 20,
};
export const WINDOW = 1024 * 1024;
export const MAX_FRAME = 16 * 1024 * 1024;
const HEADER = 5;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGUSR1', 'SIGUSR2'];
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

export function guestPath(path, shared, mount = MOUNT) {
  const clean = `/${path.split('/').filter(Boolean).join('/')}`;
  const top = clean.split('/')[1];
  return top && shared.has(top) ? clean : `${mount}${clean === '/' ? '' : clean}`;
}

export function guestEnv(env, map) {
  const out = {};
  for (const [name, value] of Object.entries(env ?? {})) {
    if (DROPPED.includes(name) || typeof value !== 'string') continue;
    out[name] = MAPPED.includes(name) && value.startsWith('/') ? map(value) : value;
  }
  out.SLICC_LINUX = '1';
  return out;
}

export function guestUser(stamp) {
  return stamp?.uid === 0 ? 'root' : 'user';
}

export function sharedDirs(names) {
  return names.filter((name) => !RESERVED.has(name) && /^[A-Za-z0-9._-]+$/.test(name)).sort();
}

export function bindScript(dirs, mount = MOUNT) {
  return dirs.map((dir) => `mkdir -p /${dir} && mount --bind ${mount}/${dir} /${dir}`).join(' && ');
}

export function kernelMeta(client, { ttl = 1000, now = () => Date.now() } = {}) {
  const cache = new Map();
  const ask = async (path) => {
    const st = await client().then((fs) => fs.lstat(path));
    const link = st.isSymbolicLink ? await client().then((fs) => fs.readlink(path)) : undefined;
    return {
      mode: st.mode & 0o7777,
      ...(st.uid === undefined ? {} : { uid: st.uid }),
      ...(st.gid === undefined ? {} : { gid: st.gid }),
      ...(link === undefined ? {} : { link }),
    };
  };
  const meta = (path) => {
    const hit = cache.get(path);
    if (hit && now() - hit.at < ttl) return hit.value;
    const value = ask(path).catch(() => undefined);
    cache.set(path, { at: now(), value });
    return value;
  };
  meta.forget = (path) => (path === undefined ? cache.clear() : cache.delete(path));
  return meta;
}

async function topNames(root) {
  const names = [];
  for await (const [name, handle] of root.entries())
    if (handle.kind === 'directory') names.push(name);
  return names;
}

export function linuxBox({
  load = () => import('unkernel'),
  root,
  meta,
  chmod,
  notice = postFsNotice,
  distro = 'alpine',
  worker = true,
  cpus,
  shell = true,
  dial,
  ca = () => readCa(root),
  now = () => performance.now(),
  log = () => {},
} = {}) {
  let started = null;
  const info = { state: 'off', bootMs: null, distro, worker, net: 'off', netMs: null };
  const wired = Boolean(dial) && Boolean(distro) && distro !== 'none';

  async function distroUrl(unkernel) {
    if (!distro || distro === 'none') return undefined;
    if (distro.startsWith('opfs:'))
      return URL.createObjectURL(await opfsFile(root, distro.slice(5)));
    if (/^https?:|^\//.test(distro)) return distro;
    const version = unkernel.VERSION ?? (await unkernelVersion());
    const local = await opfsFile(root, localDistro(version, distro)).catch(() => null);
    if (local) return URL.createObjectURL(local);
    return `https://mirror.unkernel.dev/github/pithings/unkernel/releases/download/v${version}/${distro}.erofs`;
  }

  async function start() {
    const began = now();
    info.state = 'booting';
    const unkernel = await load();
    const backend = wired && !worker ? sevenBackend({ dial }) : null;
    const vm = await unkernel.createKernel({
      distro: await distroUrl(unkernel),
      worker,
      ...(worker && cpus > 1 ? { cpus } : {}),
      ...(backend ? { net: backend } : {}),
      mounts: { [MOUNT]: opfsFs(root, { hide: HIDDEN, meta, chmod, notice }) },
      log: (line) => log(line),
    });
    const shared = new Set(distro && distro !== 'none' ? sharedDirs(await topNames(root)) : []);
    if (shared.size) {
      const bound = await vm.exec('sh', ['-c', bindScript([...shared])], { user: 'root' });
      if (bound.exitCode !== 0) {
        log(`bind mounts failed: ${bound.stderr.trim()}`);
        shared.clear();
      }
    }
    const renamer = shell ? await argv0Shell(vm) : null;
    const net = wired ? await connect(vm, Boolean(backend)) : 'off';
    void vm.exited?.then(() => {
      started = null;
      info.state = 'off';
      backend?.close();
    });
    info.state = 'ready';
    info.bootMs = Math.round(now() - began);
    return { vm, shared, shell: renamer, net };
  }

  async function connect(vm, transparent) {
    const began = now();
    if (!transparent) serveProxy(vm, { dial });
    const pem = await Promise.resolve()
      .then(ca)
      .catch(() => '');
    const setup = await vm.exec('sh', ['-c', guestScript({ pem, proxy: !transparent })], {
      user: 'root',
    });
    info.netMs = Math.round(now() - began);
    if (setup.exitCode !== 0) {
      log(`network setup failed: ${setup.stderr.trim()}`);
      info.net = 'failed';
      return 'off';
    }
    info.net = transparent ? 'transparent' : 'proxy';
    return info.net;
  }

  return {
    info,
    start() {
      started ??= start().catch((error) => {
        started = null;
        info.state = 'failed';
        throw error;
      });
      return started;
    },
  };
}

export const localDistro = (version, name) => `/opt/unkernel/v${version}/${name}.erofs`;

export async function opfsFile(root, path) {
  const names = path.split('/').filter(Boolean);
  let dir = root;
  for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
  return (await dir.getFileHandle(names.at(-1))).getFile();
}

export const SHELLS = ['/bin/sh', '/bin/bash'];

export async function argv0Shell(vm, shells = SHELLS) {
  for (const shell of shells) {
    const probe = await vm
      .exec(shell, ['-c', 'exec -a sh /bin/sh -c :'])
      .catch(() => ({ exitCode: 1 }));
    if (probe.exitCode === 0) return shell;
  }
  return null;
}

async function unkernelVersion() {
  const response = await fetch(new URL('../node_modules/unkernel/package.json', import.meta.url));
  return (await response.json()).version;
}

export function launchPlan(hello, { shared, shell, net }, stamp) {
  const map = (path) => guestPath(path, shared);
  const file = hello.file.includes('/') ? map(hello.file) : hello.file;
  const args = Array.isArray(hello.args) ? hello.args.map(String) : [];
  const argv0 = typeof hello.argv0 === 'string' ? hello.argv0 : file;
  const renamed = Boolean(shell) && argv0 !== file && argv0 !== hello.file;
  const options = {
    cwd: map(typeof hello.cwd === 'string' ? hello.cwd : '/'),
    env:
      net === 'proxy' ? { ...guestEnv(hello.env, map), ...proxyEnv() } : guestEnv(hello.env, map),
    user: guestUser(stamp),
  };
  if (hello.tty) Object.assign(options, { cols: hello.cols || 80, rows: hello.rows || 24 });
  else options.pty = false;
  if (hello.tty && typeof hello.env?.TERM === 'string') options.term = hello.env.TERM;
  return renamed
    ? { file: shell, args: ['-c', 'exec -a "$0" "$@"', argv0, file, ...args], options }
    : { file, args, options };
}

export function exitOf(end) {
  if (end?.type === 'exit') return { code: end.code };
  if (end?.type === 'signal') return { signal: end.signal };
  return { code: 255, lost: end?.type ?? 'unknown' };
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

async function pump(stream, type, out, window, closed) {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done || closed()) return;
    out(frame(type, value));
    await window.spend(value.length);
  }
}

function control(child, input, { type, payload }) {
  if (type === FRAME.STDIN) return input ? input.write(payload) : child.write(payload);
  if (type === FRAME.EOF) return input?.close();
  if (type === FRAME.RESIZE) {
    const { cols, rows } = JSON.parse(decoder.decode(payload));
    return child.resize?.(cols, rows);
  }
  if (type !== FRAME.SIGNAL) return undefined;
  const name = decoder.decode(payload);
  if (SIGNALS.includes(name)) child.kill(name);
}

function session(box, stamp, onRun) {
  const conn = { onmessage: null, onclose: null };
  const parse = reader();
  const window = credit();
  const state = { child: null, input: null, finished: false, started: false };
  let queue = Promise.resolve();
  let ready;
  const spawned = new Promise((resolve) => {
    ready = resolve;
  });
  const out = (bytes) => {
    if (!state.finished) conn.onmessage?.(bytes);
  };
  const finish = () => {
    if (state.finished) return;
    state.finished = true;
    window.release();
    ready(false);
    conn.onclose?.();
  };
  const fail = (message) => {
    out(frame(FRAME.ERROR, message));
    finish();
  };

  async function run(child, tty) {
    const closed = () => state.finished;
    const pumps = tty
      ? [pump(child.output, FRAME.STDOUT, out, window, closed)]
      : [
          pump(child.stdout, FRAME.STDOUT, out, window, closed),
          pump(child.stderr, FRAME.STDERR, out, window, closed),
        ];
    const end = await child.ended.catch((error) => ({ type: 'error', error }));
    await Promise.all(pumps).catch(() => {});
    if (end.type === 'error') return fail(end.error?.message ?? String(end.error));
    out(frame(FRAME.EXIT, JSON.stringify(exitOf(end))));
    finish();
  }

  async function launch(hello) {
    if (hello?.v !== 1 || typeof hello.file !== 'string' || !hello.file) return fail('EPROTO');
    const asked = performance.now();
    const target = await box.start();
    const booted = performance.now();
    const plan = launchPlan(hello, target, stamp);
    const child = await target.vm.spawn(plan.file, plan.args, plan.options);
    if (state.finished) return child.close();
    const timing = {
      waitMs: Math.round(booted - asked),
      spawnMs: Math.round(performance.now() - booted),
    };
    state.child = child;
    state.input = hello.tty ? null : child.stdin.getWriter();
    ready(true);
    out(frame(FRAME.STARTED, JSON.stringify({ pid: child.pid, ...timing })));
    onRun({ stamp, plan, ...timing });
    await run(child, hello.tty);
  }

  async function handle(message) {
    if (!state.started) {
      state.started = true;
      if (message.type !== FRAME.HELLO) return fail('EPROTO');
      void launch(JSON.parse(decoder.decode(message.payload))).catch((error) =>
        fail(error?.message ?? String(error))
      );
      return;
    }
    if (message.type === FRAME.ACK)
      return window.ack(JSON.parse(decoder.decode(message.payload)).n ?? 0);
    if (await spawned) return control(state.child, state.input, message);
  }

  conn.send = (bytes) => {
    if (state.finished) return;
    let messages;
    try {
      messages = parse(bytes);
    } catch (error) {
      return fail(error.message);
    }
    for (const message of messages) queue = queue.then(() => handle(message)).catch(() => {});
  };
  conn.close = () => {
    if (state.finished) return;
    state.finished = true;
    window.release();
    ready(false);
    if (!state.child) return;
    state.child.kill('SIGHUP');
    void state.child.close().catch(() => {});
  };
  return conn;
}

export function linuxFacade(box, { onRun = () => {} } = {}) {
  return (stamp) => session(box, stamp, onRun);
}

export const OPTIONS_KEY = 'slicc-os.linux';
export const DEFAULTS = { distro: 'alpine', worker: true, cpus: 1, net: true };

export function linuxOptions(storage, warn = console.warn) {
  const text = storage?.getItem?.(OPTIONS_KEY);
  if (!text) return { ...DEFAULTS };
  try {
    const given = JSON.parse(text);
    return {
      distro: typeof given.distro === 'string' ? given.distro : DEFAULTS.distro,
      worker: typeof given.worker === 'boolean' ? given.worker : DEFAULTS.worker,
      cpus: Number.isInteger(given.cpus) && given.cpus > 0 ? given.cpus : DEFAULTS.cpus,
      net: typeof given.net === 'boolean' ? given.net : DEFAULTS.net,
    };
  } catch {
    warn(`${OPTIONS_KEY} isn't JSON; the Linux box keeps its defaults`);
    return { ...DEFAULTS };
  }
}

export function sliccLinux({ kernel, attach, root, storage, log }) {
  let fs = null;
  const client = () => {
    fs ??= kernel()
      .connect()
      .then(attach)
      .then((attached) => attached.fs);
    return fs;
  };
  const meta = kernelMeta(client);
  const { net, ...options } = linuxOptions(storage);
  const box = linuxBox({
    root,
    meta,
    ...(net ? { dial: () => kernel().dial({ port: SEVEN_PROXY_PORT }) } : {}),
    chmod: (path, mode) =>
      kernel()
        .chmod(path, mode)
        .catch((error) => {
          log(`chmod ${path}: ${error.code ?? ''} ${error.message}`);
          throw error;
        }),
    log,
    ...options,
  });
  const runs = [];
  const hook = linuxFacade(box, { onRun: (run) => runs.push(run) });
  return { box, hook, runs, meta };
}
