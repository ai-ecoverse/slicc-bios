import { text } from './update.js';

export const FOLDER = 'opt/slicc/runtimes';
export const MODULES = `/${FOLDER}/node_modules`;
export const STUBS = '/os/runtimes';
export const PORTS = Object.freeze({ linux: 7401, windows: 7402, darwin: 7403 });
export const FIELDS = ['runtime', 'rootfs', 'layer', 'unkernel'];
export const HOST = '1.0.0';
const FACADE = /^[a-z][a-z0-9-]*$/;
const SCOPE = /^@[a-z0-9][\w.-]*$/;
const PACKAGE = /^[a-z0-9][\w.-]*$/;
const PAGE = /\.m?js$/;
const NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;
export const WAIT_MS = 60000;
export const SETTLE_MS = 300;
const CONNECT_MAX = 16384;
const PROXY_PORT = 3128;
const encoder = new TextEncoder();
const latin1 = new TextDecoder('latin1');

const parse = (data) => {
  try {
    return JSON.parse(data ?? 'null');
  } catch {
    return null;
  }
};

async function names(root, path) {
  let dir = root;
  try {
    for (const part of path.split('/')) dir = await dir.getDirectoryHandle(part);
  } catch {
    return [];
  }
  const found = [];
  for await (const [name, handle] of dir.entries())
    if (handle.kind === 'directory') found.push(name);
  return found.sort();
}

async function packages(root) {
  const top = `${FOLDER}/node_modules`;
  const found = [];
  for (const name of await names(root, top)) {
    if (SCOPE.test(name)) {
      for (const inner of await names(root, `${top}/${name}`))
        if (PACKAGE.test(inner)) found.push(`${name}/${inner}`);
    } else if (PACKAGE.test(name)) found.push(name);
  }
  return found;
}

export async function installed(root) {
  const list = [];
  for (const name of await packages(root)) {
    const manifest = parse(await text(root, `${FOLDER}/node_modules/${name}/package.json`));
    const slicc = manifest?.slicc;
    if (manifest?.name !== name || !slicc || typeof slicc !== 'object') continue;
    const fields = FIELDS.filter((field) => slicc[field] && typeof slicc[field] === 'object');
    if (!fields.length) continue;
    const info = { name, version: String(manifest.version ?? ''), dir: `${MODULES}/${name}` };
    for (const field of fields) info[field] = slicc[field];
    list.push(info);
  }
  return list;
}

export function inside(path, folder = false) {
  const asked = String(path).replace(/^\.\//, '');
  const dir = folder && asked.endsWith('/');
  const parts = (dir ? asked.slice(0, -1) : asked).split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  return `${parts.join('/')}${dir ? '/' : ''}`;
}

export function hosts(range, version = HOST) {
  const asked = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(String(range).trim());
  if (!asked) return false;
  const want = asked.slice(1).map(Number);
  const have = version.split('.').map(Number);
  if (have[0] !== want[0] || (want[0] === 0 && have[1] !== want[1])) return false;
  for (let at = 0; at < 3; at++) if (have[at] !== want[at]) return have[at] > want[at];
  return true;
}

export function pageOf(info) {
  const page = typeof info.runtime?.page === 'string' ? inside(info.runtime.page) : null;
  return page && PAGE.test(page) ? `${info.dir}/${page}` : null;
}

function facadeOf(info) {
  const facade = info.runtime?.facade;
  if (!facade || !FACADE.test(facade.name ?? '')) return null;
  const port = facade.port;
  return Number.isInteger(port) && port > 0 && port < 65536 ? { name: facade.name, port } : null;
}

export function facades(list, taken = []) {
  const declared = Object.fromEntries(
    Object.entries(PORTS).map(([name, port]) => [name, { port }])
  );
  const used = new Set([9222, PROXY_PORT, ...taken, ...Object.values(PORTS)]);
  for (const info of list) {
    const facade = facadeOf(info);
    if (!facade || declared[facade.name] || used.has(facade.port)) continue;
    declared[facade.name] = { port: facade.port };
    used.add(facade.port);
  }
  return declared;
}

function headEnd(bytes) {
  for (let i = 3; i < bytes.length; i++)
    if (bytes[i] === 10 && bytes[i - 1] === 13 && bytes[i - 2] === 10 && bytes[i - 3] === 13)
      return i + 1;
  return -1;
}

async function answered(reader) {
  let got = new Uint8Array(0);
  for (;;) {
    const end = headEnd(got);
    if (end >= 0) {
      const line = latin1.decode(got.subarray(0, end)).split('\r\n')[0];
      if (!/^HTTP\/1\.[01] 200\b/.test(line)) throw new Error(`proxy: ${line}`);
      return got.subarray(end);
    }
    if (got.length > CONNECT_MAX) throw new Error('proxy: answer head too large');
    const { done, value } = await reader.read();
    if (done) throw new Error('proxy: closed before answering CONNECT');
    const next = new Uint8Array(got.length + value.length);
    next.set(got);
    next.set(value, got.length);
    got = next;
  }
}

export async function tunnel(conn, host, port) {
  const target = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
  const writer = conn.writable.getWriter();
  await writer.write(encoder.encode(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
  writer.releaseLock();
  const reader = conn.readable.getReader();
  let rest;
  try {
    rest = await answered(reader);
  } catch (error) {
    reader.releaseLock();
    await conn.close();
    throw error;
  }
  const readable = new ReadableStream({
    start(controller) {
      if (rest.length) controller.enqueue(rest);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { readable, writable: conn.writable, close: () => conn.close() };
}

export function kernelConnect(kernel, attach, options) {
  return async () => attach(await kernel.connect(options));
}

export function proxyPort(connect) {
  let client = null;
  return async () => {
    client ??= connect();
    const current = client;
    try {
      return await (await current).dial({ port: PROXY_PORT });
    } catch (error) {
      if (client === current) client = null;
      throw error;
    }
  };
}

export function proxyDial(open) {
  return async (host, port) => {
    if (typeof host !== 'string' || !host || /[\s/@]/.test(host))
      throw new TypeError(`can't dial ${host}`);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new TypeError(`can't dial port ${port}`);
    return tunnel(await open(), host, port);
  };
}

export const touches = (path) => path === `/${FOLDER}` || path.startsWith(`/${FOLDER}/`);

export function createRuntimes({
  root,
  client,
  origin,
  declared,
  dial,
  approve,
  storage,
  log = (line) => console.warn(line),
  load = (url) => import(url),
  wait = WAIT_MS,
}) {
  const active = new Map();
  const errors = new Map();
  const modules = new Map();
  let queue = Promise.resolve();

  const say = (name) => (line) => log(`${name}: ${line}`);

  function waited(asker, pkg) {
    const found = modules.get(pkg);
    if (!found) return Promise.reject(new Error(`${pkg} isn't a runtime that seven runs`));
    if (pkg === asker) return Promise.reject(new Error(`${pkg} can't wait for itself`));
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${pkg} didn't start within ${wait / 1000} s`)),
        wait
      );
    });
    return Promise.race([found, late]).finally(() => clearTimeout(timer));
  }

  function host(info, own) {
    const facade = facadeOf(info);
    const kernel = () => {
      own.client ??= client();
      return own.client;
    };
    return {
      kernel,
      root,
      storage,
      approve,
      log: say(info.name),
      network: { dial },
      runtimes: () => installed(root),
      module: (pkg) => waited(info.name, pkg),
      files(pkg, path) {
        const file = inside(path, true);
        if (!file || !NAME.test(String(pkg)))
          throw new TypeError(`${info.name}: ${pkg}/${path} isn't a package file`);
        return new URL(`${MODULES}/${pkg}/${file}`, origin);
      },
      async serveFacade(name, hook) {
        if (!facade || name !== facade.name)
          throw new Error(`${info.name} declares no facade named ${name}`);
        if (declared[name]?.port !== facade.port)
          throw new Error(
            `${info.name}: seven declares the ${name} facade only after a reload; reload seven`
          );
        const handle = await (await kernel()).serveFacade(name, hook);
        own.served.add(handle);
        return handle;
      },
    };
  }

  async function start(info) {
    const page = pageOf(info);
    if (!page) throw new Error(`its slicc.runtime.page isn't a script in the package`);
    const range = info.runtime.engines?.['slicc-runtime'];
    if (range !== undefined && !hosts(range))
      throw new Error(`it needs slicc-runtime ${range}, and this seven hosts ${HOST}`);
    const url = new URL(`${page}?v=${encodeURIComponent(info.version)}`, origin).href;
    const module = await load(url);
    if (typeof module.activate !== 'function') throw new Error(`${page} exports no activate()`);
    const own = { served: new Set(), client: null };
    const running = { version: info.version, instance: null, own, started: false };
    active.set(info.name, running);
    try {
      running.instance = await module.activate(host(info, own));
      running.started = true;
    } catch (error) {
      await stop(info.name);
      throw error;
    }
    return module;
  }

  async function stop(name) {
    const { instance, own } = active.get(name);
    active.delete(name);
    modules.delete(name);
    await Promise.resolve()
      .then(() => instance?.stop?.())
      .catch((error) => say(name)(`stop failed: ${error.message}`));
    for (const handle of own.served) handle.close();
    await own.client?.then((kernel) => kernel.close()).catch(() => {});
  }

  async function settle() {
    const list = (await installed(root)).filter((info) => info.runtime);
    const wanted = new Map(list.map((info) => [info.name, info]));
    for (const [name, running] of [...active]) {
      if (wanted.get(name)?.version !== running.version) await stop(name);
    }
    for (const name of [...errors.keys()]) if (!wanted.has(name)) errors.delete(name);
    const starting = list.filter((info) => !active.has(info.name));
    for (const info of starting) errors.delete(info.name);
    const pending = starting.map((info) => {
      let settled;
      const promise = new Promise((resolve, reject) => {
        settled = { resolve, reject };
      });
      promise.catch(() => {});
      modules.set(info.name, promise);
      return settled;
    });
    await Promise.all(
      starting.map(async (info, at) => {
        try {
          pending[at].resolve(await start(info));
        } catch (error) {
          modules.delete(info.name);
          pending[at].reject(error);
          errors.set(info.name, error.message);
          say(info.name)(`couldn't start: ${error.message}`);
        }
      })
    );
  }

  function refresh() {
    queue = queue.then(settle, settle);
    return queue;
  }

  let timer = null;
  function changed() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      refresh().catch((error) => log(`runtimes: ${error.message}`));
    }, SETTLE_MS);
  }

  async function watch(kernel) {
    return kernel.fs.watch(['/opt'], { recursive: true }, ({ paths: hit = [], overflow }) => {
      if (overflow || hit.some(touches)) changed();
    });
  }

  const status = () => ({
    active: Object.fromEntries(
      [...active].filter(([, one]) => one.started).map(([name, { version }]) => [name, version])
    ),
    starting: [...active].filter(([, one]) => !one.started).map(([name]) => name),
    errors: Object.fromEntries(errors),
  });

  return { refresh, status, watch, installed: () => installed(root) };
}
