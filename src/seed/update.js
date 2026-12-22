import { PNPM_IDLE } from './limits.js';
import { satisfies } from './semver.js';
import { BIOS } from './site.js';
import { INSTALLER_NAME, own, releasing } from './writers.js';

const deployed = new URL('packages/', BIOS);
const LOG = 8192;

async function read(dir, path) {
  const names = path.split('/');
  const name = names.pop();
  for (const part of names) dir = await dir.getDirectoryHandle(part);
  return (await (await dir.getFileHandle(name)).getFile()).text();
}

export async function text(dir, path) {
  try {
    return await read(dir, path);
  } catch {
    return null;
  }
}

async function present(dir, path) {
  try {
    return await read(dir, path);
  } catch (error) {
    if (error?.name === 'NotFoundError') return null;
    throw error;
  }
}

const sink = { files: null };

export function useKernelFiles(files) {
  sink.files = files;
}

export async function rooted(dir) {
  if (!sink.files || typeof dir?.isSameEntry !== 'function') return false;
  return dir.isSameEntry(await navigator.storage.getDirectory()).catch(() => false);
}

export function kernelSink() {
  return sink.files;
}

export function remove(dir, path) {
  return own.run(() => removing(dir, path));
}

async function removing(dir, path) {
  if (await rooted(dir)) return sink.files.rm(path);
  const names = path.split('/');
  const name = names.pop();
  try {
    for (const part of names) dir = await dir.getDirectoryHandle(part);
    await releasing(path, 'remove', () => dir.removeEntry(name, { recursive: true }));
  } catch (error) {
    if (error?.name === 'NoModificationAllowedError') throw error;
  }
}

export function makeDir(dir, path) {
  return own.run(() => making(dir, path));
}

async function making(dir, path) {
  if (await rooted(dir)) return sink.files.mkdir(path);
  for (const part of path.split('/').filter(Boolean))
    dir = await dir.getDirectoryHandle(part, { create: true });
}

export function write(dir, path, data) {
  return own.run(() => putting(dir, path, data));
}

async function putting(dir, path, data) {
  if (await rooted(dir)) return sink.files.write(path, data);
  const names = path.split('/');
  const name = names.pop();
  for (const part of names) dir = await dir.getDirectoryHandle(part, { create: true });
  const handle = await dir.getFileHandle(name, { create: true });
  await releasing(path, 'replace', async () => {
    const writable = await handle.createWritable();
    await writable.write(data);
    await writable.close();
  });
}

export const AGAIN = 1000;
const UNREACHABLE = "the network wasn't reachable";

function answered(response, url, served) {
  const { status, headers } = response;
  if (served === 'sw') {
    const worker = `SLICC's service worker answered ${status}`;
    return headers.get('x-sw-failed') === 'network' ? `${UNREACHABLE} (${worker})` : worker;
  }
  const seen = [
    ['server', headers.get('server')],
    ['ray', headers.get('cf-ray')],
  ]
    .filter(([, value]) => value)
    .map((pair) => pair.join(' '));
  const host = new URL(response.url || url).host;
  return `${host} answered ${status}${seen.length ? ` (${seen.join(', ')})` : ''}`;
}

async function fetchOnce(url) {
  let response;
  try {
    response = await fetch(url, { cache: 'no-cache' });
    if (response.ok) return await response.text();
  } catch (error) {
    throw Object.assign(new Error(`${error.message} ${url}`), {
      hop: UNREACHABLE,
      transient: true,
    });
  }
  const served = response.headers.get('x-served-from');
  const said = served === 'sw' ? (await response.text().catch(() => '')).trim() : '';
  if (served !== 'sw') await response.body?.cancel().catch(() => {});
  const why = said ? `: ${said}` : '';
  throw Object.assign(new Error(`${response.status} ${response.url || url}${why}`), {
    hop: answered(response, url, served),
    transient: response.status >= 500,
  });
}

export async function fetchText(name, from, again = 0) {
  const url = new URL(name, from);
  try {
    return await fetchOnce(url);
  } catch (error) {
    if (!again || !error.transient) throw error;
    await new Promise((resolve) => setTimeout(resolve, again));
    return fetchOnce(url);
  }
}

const UNITS = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9 };
const DOWNLOADING = /Downloading (\S+): ([\d.]+) (B|kB|MB|GB)\/([\d.]+) (B|kB|MB|GB)(, done)?/g;

export function progress(output, downloads = new Map()) {
  for (const [, name, done, unit, total, of, finished] of output.matchAll(DOWNLOADING))
    downloads.set(name, {
      done: Math.round(done * UNITS[unit]),
      total: Math.round(total * UNITS[of]),
      finished: Boolean(finished),
    });
  const last = [
    ...output.matchAll(/resolved (\d+), reused (\d+), downloaded (\d+), added (\d+)/g),
  ].at(-1);
  const [resolved, reused, downloaded, added] = last ? last.slice(1).map(Number) : [0, 0, 0, 0];
  if (added > 0) return { phase: 'link', done: added, total: resolved };
  if (downloads.size) {
    const all = [...downloads.values()];
    const bytes = {
      done: all.reduce((sum, item) => sum + item.done, 0),
      total: all.reduce((sum, item) => sum + item.total, 0),
    };
    const total = Math.max(resolved, all.length);
    const done = Math.min(
      Math.max(reused + downloaded, all.filter((item) => item.finished).length),
      total
    );
    return { phase: 'download', done, total, bytes };
  }
  if (!last) return null;
  return { phase: 'download', done: reused + downloaded, total: resolved };
}

export const WRITER = 'bios-installer';
export const PROTECTED = ['/node_modules', '/opt/agent', '/opt/tailscale', '/opt/slicc', '/os'];
const INSTALLER = '/opt/slicc/.installer';
export const BASE = 'opt/slicc/base';
const SYSTEM = '/usr/local/share/pnpm';
const STORE_DIR = '/opt/slicc/.store';
const HYGIENE = [
  '--ignore-scripts',
  '--ignore-pnpmfile',
  '--config.userconfig=/dev/null',
  `--config.store-dir=${STORE_DIR}`,
  '--config.verify-store-integrity=true',
];
const TRAPS = { SLICC_WASM_BACKTRACE: '1' };
const CLEAN = {
  HOME: INSTALLER,
  XDG_CONFIG_HOME: `${INSTALLER}/.config`,
  XDG_CACHE_HOME: `${INSTALLER}/.cache`,
  PNPM_HOME: SYSTEM,
  PATH: `${SYSTEM}/bin:/usr/local/bin:/usr/bin:/bin`,
  NODE_OPTIONS: '',
  ...TRAPS,
};
const guard = { on: false, enforce: false, writing: new Map(), expected: new Map() };

export function protectInstalls(on, enforce = on) {
  guard.on = on;
  guard.enforce = on && enforce;
}

export function protection() {
  return guard.enforce ? { protect: { paths: PROTECTED, writers: [WRITER] } } : {};
}

export function enforced() {
  return guard.enforce;
}

export function installing(kernel, path = null) {
  if (path === null) guard.expected.get(kernel)?.clear();
  else if (guard.expected.get(kernel)?.delete(path)) return true;
  const held = guard.writing.get(kernel);
  if (!held) return false;
  if (path === null) return true;
  return [...held.keys()].some((root) => path === root || path.startsWith(`${root}/`));
}

async function writing_(kernel, roots, task) {
  const held = guard.writing.get(kernel) ?? new Map();
  guard.writing.set(kernel, held);
  for (const root of roots) held.set(root, (held.get(root) ?? 0) + 1);
  try {
    return await task();
  } finally {
    for (const root of roots) {
      const left = held.get(root) - 1;
      if (left) held.set(root, left);
      else held.delete(root);
    }
    if (!held.size) guard.writing.delete(kernel);
  }
}

function writes(cwd, argv) {
  const modules = argv
    .filter((arg) => arg.startsWith('--modules-dir='))
    .map((arg) => arg.slice('--modules-dir='.length));
  return [cwd, ...modules, STORE_DIR, INSTALLER];
}

export function writing(cwd) {
  return guard.on ? { cwd, tag: WRITER, env: CLEAN } : { cwd, env: TRAPS };
}

export function hygiene(argv) {
  return guard.on && argv[0] === 'pnpm'
    ? [...argv, ...HYGIENE.filter((flag) => !argv.includes(flag))]
    : argv;
}

export function guarded() {
  return guard.on;
}

const ROOTED = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.npmrc',
  '.pnpmfile.cjs',
  '.pnpmfile.mjs',
];
const FENCE = "minimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n";

export async function fence(root, cwd) {
  const folder = cwd.replace(/^\/+|\/+$/g, '');
  if (!folder) return;
  if ((await text(root, `${folder}/pnpm-workspace.yaml`)) === null) {
    await write(root, `${folder}/pnpm-workspace.yaml`, FENCE);
  }
}

export const RECEIPT = 'var/lib/slicc/rooted.json';

export async function digest(data) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function receipt(root) {
  try {
    return JSON.parse((await text(root, RECEIPT)) ?? '{}');
  } catch {
    return {};
  }
}

export async function retire(root, deployed = {}) {
  const kept = await receipt(root);
  const retired = [];
  for (const name of ROOTED) {
    const data = await text(root, name);
    if (data === null) continue;
    if (data !== deployed[name] && (await digest(data)) !== kept[name]) continue;
    await remove(root, name);
    retired.push(`/${name}`);
  }
  if ((await text(root, RECEIPT)) !== null) await remove(root, RECEIPT);
  return retired;
}

const shielded = (path) => PROTECTED.some((root) => path === root || path.startsWith(`${root}/`));

export async function kernelFiles(kernel, attach) {
  const client = await attach(await kernel.connect(guard.on ? { tag: WRITER } : {}));
  let held = guard.expected.get(kernel);
  if (!held) guard.expected.set(kernel, (held = new Set()));
  const expect = async (paths, task) => {
    const mine = paths.filter((path) => shielded(path) && !held.has(path));
    for (const path of mine) held.add(path);
    try {
      return await task();
    } catch (error) {
      for (const path of mine) held.delete(path);
      throw error;
    }
  };
  const parents = async (at) => {
    const parts = at.split('/').filter(Boolean);
    parts.pop();
    let path = '';
    for (const part of parts) {
      path += `/${part}`;
      if (await client.fs.exists(path)) continue;
      const made = path;
      await expect([made], () => client.fs.mkdir(made));
    }
  };
  const put = async (at, data) => {
    await parents(at);
    await expect([at], () => client.fs.writeFile(at, data));
  };
  return {
    async stop({ argv, since, uid }) {
      const same = (one) => one.length === argv.length && one.every((arg, i) => arg === argv[i]);
      const ours = (proc) =>
        same(proc.argv ?? []) && proc.uid === uid && !proc.tty && proc.started >= since - 2000;
      for (const proc of await client.ps())
        if (ours(proc)) await client.kill(proc.pid, 'SIGTERM').catch(() => {});
    },
    write: (path, data) => put(`/${path}`, data),
    async rm(path) {
      const at = `/${path}`;
      if (!(await client.fs.exists(at))) return;
      await expect([at], () => client.fs.rm(at, { force: true }));
    },
    mkdir: (path) => parents(`/${path}/x`),
    async append(path, text, cap) {
      const at = `/${path}`;
      const size = (await client.fs.exists(at)) ? (await client.fs.stat(at)).size : 0;
      const added = new TextEncoder().encode(text).length;
      if (!size) return put(at, text);
      if (size + added > cap) {
        const old = `${at}.1`;
        if (await client.fs.exists(old))
          await expect([old], () => client.fs.rm(old, { force: true }));
        await expect([at, old], () => client.fs.rename(at, old));
        return put(at, text);
      }
      await expect([at], async () => {
        const { status, stderr } = await client.run(['sh', '-c', 'cat >> "$1"', 'sh', at], {
          cwd: '/',
          stdin: text,
        });
        if (status) throw new Error(stderr.trim() || `appending to ${at} exited with ${status}`);
      });
    },
  };
}

export const NO_OPTIONAL = '--no-optional';

export function project() {
  return guard.on
    ? { folder: `${BASE}/`, cwd: `/${BASE}`, flags: ['--modules-dir=/node_modules', NO_OPTIONAL] }
    : { folder: '', cwd: '/', flags: [NO_OPTIONAL] };
}

const INSTALL = ['pnpm', 'install', '--frozen-lockfile', '--trust-lockfile'];

export function installer(
  op,
  args,
  connect = () => new SharedWorker(new URL('installer.js', BIOS), INSTALLER_NAME)
) {
  const { port } = connect();
  return new Promise((resolve, reject) => {
    port.onmessage = ({ data }) => {
      if ('progress' in data) return;
      port.close();
      if ('error' in data) reject(new Error(data.error));
      else resolve(data.result);
    };
    port.postMessage({ id: 1, op, args });
  });
}

export const STORE = 'slicc-pnpm-store';

export function pnpm(
  kernel,
  cwd,
  report,
  to = null,
  argv = INSTALL,
  writer = true,
  limit = 0,
  wait = CEILING
) {
  const run = () => pnpmAlone(kernel, cwd, report, to, argv, writer, null, limit);
  if (!limit) return navigator.locks.request(STORE, run);
  return navigator.locks
    .request(STORE, { signal: AbortSignal.timeout(wait * 1000) }, run)
    .catch((error) => {
      if (error?.name !== 'TimeoutError' && error?.name !== 'AbortError') throw error;
      throw Object.assign(new Error(`the pnpm store stayed busy for ${wait} s`), { to });
    });
}

export function pnpmAs(kernel, { user, home, where }, report, to, argv) {
  const env = { HOME: home, PNPM_HOME: where, PATH: `${where}/bin:/usr/local/bin:/usr/bin:/bin` };
  return pnpmAlone(kernel, home, report, to, argv, false, { user, env: { ...env, ...TRAPS } });
}

export const CEILING = 15 * 60;
export const STALL = PNPM_IDLE;

function watchdog(limit, command) {
  const since = Date.now();
  let last = since;
  let stalled = false;
  const timer = setInterval(
    () => {
      if (stalled || Date.now() - last < limit * 1000) return;
      stalled = true;
      void kernelSink()
        ?.stop?.({ argv: command, since, uid: 0 })
        .catch((error) => console.warn(`pnpm: ${error.message}`));
    },
    Math.min((limit * 1000) / 4, 5000)
  );
  return {
    heard: () => {
      last = Date.now();
    },
    stalled: () => stalled,
    done: () => clearInterval(timer),
  };
}

async function pnpmAlone(kernel, cwd, report, to, argv, writer, as = null, limit = 0) {
  let log = '';
  const downloads = new Map();
  report({ progress: null, log });
  const line = writer ? hygiene(argv) : argv;
  const command = limit ? ['timeout', '-k', '10', String(CEILING), ...line] : line;
  const dog = limit ? watchdog(limit, command) : null;
  const onStdout = (chunk) => {
    dog?.heard();
    log = (log + chunk).slice(-LOG);
    report({ progress: progress(log, downloads), log });
  };
  if (writer && guard.on) await fence(await navigator.storage.getDirectory(), cwd);
  const run = as
    ? { cwd, ...as, onStdout }
    : writer
      ? { ...writing(cwd), onStdout }
      : { cwd, env: TRAPS, onStdout };
  const ran = () => kernel.run(command, run);
  const { status, stderr } = await (writer
    ? writing_(kernel, writes(cwd, argv), ran)
    : ran()
  ).finally(() => dog?.done());
  if (status) {
    const late = limit && (status === 124 || status === 137);
    const reason = dog?.stalled()
      ? `pnpm wrote nothing for ${limit} s`
      : late
        ? `pnpm didn't finish within ${CEILING} s`
        : stderr.trim() || `pnpm exited with ${status}`;
    const error = new Error(reason);
    error.log = (log + stderr).slice(-LOG);
    error.to = to;
    throw error;
  }
}

const UNREADABLE = [
  '(',
  '!',
  '-perm',
  '-a+r',
  '-o',
  '-perm',
  '/111',
  '!',
  '-perm',
  '-a+x',
  '-o',
  '-type',
  'd',
  '!',
  '-perm',
  '-a+x',
  ')',
];

export async function executable(kernel, path) {
  const { status, stderr } = await writing_(kernel, [path], () =>
    kernel.run(['chmod', '-R', 'a+rx', path], writing('/'))
  );
  if (status)
    throw new Error(
      `making ${path} runnable failed: ${stderr.trim() || `chmod exited with ${status}`}`
    );
}

export async function readable(kernel, path) {
  const { status, stderr } = await writing_(kernel, [path], () =>
    kernel.run(['find', path, ...UNREADABLE, '-exec', 'chmod', 'a+rX', '{}', '+'], writing('/'))
  );
  if (status) {
    throw new Error(
      `making ${path} readable failed: ${stderr.trim() || `find exited with ${status}`}`
    );
  }
}

export async function baseManifest(root) {
  return JSON.parse(
    (await text(root, `${project().folder}package.json`)) ??
      (await text(root, 'package.json')) ??
      '{}'
  );
}

export async function versions(dir, names, prefix = '', reading = text) {
  const found = {};
  for (const name of names) {
    found[name] =
      JSON.parse((await reading(dir, `${prefix}node_modules/${name}/package.json`)) ?? '{}')
        .version ?? null;
  }
  return found;
}

const RUNNING = 'slicc-kernel-running:';

export function kernelRuns(version) {
  const name = `${RUNNING}${version}`;
  return navigator.locks.request(name, { mode: 'shared' }, () => new Promise(() => {}));
}

export async function outgrown(from) {
  const { held = [] } = (await navigator.locks.query?.()) ?? {};
  const running = held
    .filter(({ name }) => name.startsWith(RUNNING))
    .map(({ name }) => name.slice(RUNNING.length));
  if (!running.length) return new Map();
  const { packages } = JSON.parse(await fetchText('package-lock.json', from, AGAIN));
  const refused = ({ engines, optional }) =>
    !optional &&
    engines?.['slicc-kernel'] &&
    !running.every((at) => satisfies(at, engines['slicc-kernel']));
  return new Map(
    Object.entries(packages)
      .filter(([, entry]) => refused(entry))
      .map(([path, { version }]) => [path, version])
  );
}

const packageAt = (path) => path.slice('node_modules/'.length);

export async function installedOf(paths) {
  const root = await navigator.storage.getDirectory();
  const found = await versions(root, paths.map(packageAt));
  return paths.filter((path) => found[packageAt(path)]);
}

const LOCKED = 'var/lib/slicc/pnpm-lock.yaml';
const WAITING = /^# waiting for a newer kernel: (.+)$/m;
const KERNEL = 'node_modules/@ai-ecoverse/slicc-kernel';

async function enginesOf(root, path) {
  try {
    return JSON.parse(await read(root, `${path}/package.json`)).engines ?? {};
  } catch {
    return null;
  }
}

export async function spares(from) {
  const root = await navigator.storage.getDirectory();
  const waited = WAITING.exec((await text(root, LOCKED)) ?? '')?.[1].split(' ') ?? [];
  if (!waited.length) return [];
  const { packages } = JSON.parse(await fetchText('package-lock.json', from, AGAIN));
  const { version } = packages[KERNEL];
  const accepted = [];
  for (const path of waited) {
    const engines = await enginesOf(root, path);
    if (engines && satisfies(version, engines['slicc-kernel'] ?? '*')) accepted.push(path);
  }
  return accepted;
}

let told = null;
let unreported = null;

function changes(names, before, after) {
  return names
    .filter((name) => before[name] !== after[name])
    .map((name) => ({ name, from: before[name], to: after[name] }));
}

async function reported(root) {
  if (!unreported) return null;
  const { names, before } = unreported;
  const found = changes(names, before, await versions(root, names, '', present));
  unreported = null;
  return found.length ? found : null;
}

async function waiting(root, keep) {
  const later = Object.fromEntries([...keep].map(([path, at]) => [packageAt(path), at]));
  const names = Object.keys(later);
  return changes(names, await versions(root, names, '', present), later);
}

async function replace(kernel, { from, report, root, lock, manifest }) {
  const { folder, cwd, flags } = project();
  await write(root, `${folder}package.json`, manifest);
  await write(root, `${folder}pnpm-lock.yaml`, lock);
  if (guard.on) {
    const workspace = await fetchText('pnpm-workspace.yaml', from, AGAIN);
    await write(root, `${folder}pnpm-workspace.yaml`, workspace);
    await retire(root, {
      'package.json': manifest,
      'pnpm-lock.yaml': lock,
      'pnpm-workspace.yaml': workspace,
    });
  } else {
    const written = {
      'package.json': await digest(manifest),
      'pnpm-lock.yaml': await digest(lock),
    };
    await write(root, RECEIPT, JSON.stringify(written));
  }
  await pnpm(kernel, cwd, report, null, [...INSTALL, ...flags], true, STALL);
}

async function install(kernel, from, report, record, ready) {
  const root = await navigator.storage.getDirectory();
  const lock = await fetchText('pnpm-lock.yaml', from, AGAIN);
  const installed = await text(root, LOCKED);
  if (lock === installed) return reported(root);
  const keep = await outgrown(from);
  const partly = installed?.startsWith(lock);
  if (keep.size && partly) {
    const found = (await reported(root)) ?? [];
    if (told !== lock) found.push(...(await waiting(root, keep)));
    told = lock;
    return found.length ? found : null;
  }
  await ready();
  const manifest = await fetchText('package.json', from, AGAIN);
  const names = Object.keys(JSON.parse(manifest).dependencies ?? {});
  const before = { ...(await versions(root, names, '', present)), ...unreported?.before };
  unreported = { names, before };
  if (keep.size || partly) report({ progress: null, log: '' });
  else await replace(kernel, { from, report, root, lock, manifest });
  await record('packages', {
    from: new URL('package-lock.json', from).href,
    held: true,
    ...(guard.on ? { base: BASE } : {}),
    keep: [...keep.keys()],
  });
  if (!keep.size) await write(root, LOCKED, lock);
  const found = changes(names, before, await versions(root, names, '', present));
  const later = await waiting(root, keep);
  unreported = null;
  told = lock;
  return [...found, ...later];
}

export function update(
  kernel,
  { from = deployed, report = () => {}, record = installer, ready = async () => {} } = {}
) {
  return navigator.locks.request('slicc-packages', () =>
    install(kernel, from, report, record, ready)
  );
}
