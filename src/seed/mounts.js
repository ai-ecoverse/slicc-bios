import { attachKernel } from '@ai-ecoverse/slicc-kernel';
import { plainName } from './link.js';
import { told } from './tabs.js';
import { enforced, PROTECTED } from './update.js';
import { keepMounts, underProtected } from './users.js';

export const KEY = 'slicc-os.mounts';
const FOLDERS = new Set(['fsa', 'hostfs']);
const SKIP = new Set(['node_modules', '.git']);
const LIMIT = 5000;
const SETTLE_MS = 16000;
const STEP_MS = 250;
const POLL_MS = 10000;
const IDLE_MS = 120000;
const WATCH_MS = 250;

const under = (path, target) => path.startsWith(`${target}/`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const folders = (table) => table.filter((entry) => FOLDERS.has(entry.type));
const same = (a, b) => a.target === b.target && a.source === b.source;
const ROOT = { uid: 0, gid: 0 };
export const MNT_REPAIRED = '/var/lib/slicc/mnt-mode';
const LAYOUT = [
  'umask 022',
  '[ -e /mnt ] || [ -L /mnt ] || mkdir -m 0755 /mnt || exit',
  '{ [ -e "$1" ] || [ -L "$1" ]; } && exit 0',
  'if [ -d /mnt ] && [ ! -L /mnt ] && [ "$(stat -c %u /mnt)" = 0 ]; then case "$(stat -c %a /mnt)" in *[1357]) ;; *) chmod 0755 /mnt || exit ;; esac; fi',
  'mkdir -p "${1%/*}" && date -u +%Y-%m-%dT%H:%M:%SZ > "$1"',
].join('\n');
const POINT = [
  'umask 022',
  'case "$1/" in */../*|*/./*|*//*|[!/]*) echo "bios: $1 is not a plain absolute path" >&2; exit 1 ;; esac',
  '[ -d "$1" ] && exit 0',
  'mkdir -p -- "$1" || exit',
  'case "$1" in /mnt/*/*/*) ;; /mnt/*) chown -h -- "$2" "$1" ;; esac',
].join('\n');

async function script(kernel, text, args) {
  const { status, stderr } = await kernel.run(['bash', '-c', text, 'bios', ...args], { cwd: '/' });
  if (status) throw new Error(stderr.trim() || `${args[0]}: exited with ${status}`);
}

export async function layoutMnt(kernel) {
  if (!kernel.users || kernel.users.mode === 'off') return;
  await script(kernel, LAYOUT, [MNT_REPAIRED]);
}

export function mountPoint(kernel, target, user = ROOT) {
  return script(kernel, POINT, [target, `${user.uid}:${user.gid}`]);
}

export function owned(options = {}, user = ROOT) {
  return { ...options, uid: String(user.uid), gid: String(user.gid) };
}

function withoutMask(options = {}) {
  const rest = { ...options };
  delete rest.umask;
  delete rest.fmask;
  delete rest.dmask;
  return rest;
}

export function shared(options = {}, user = ROOT) {
  const { umask, fmask, dmask, ...rest } = options;
  const keep =
    fmask !== undefined || dmask !== undefined || (umask !== undefined && umask !== '000');
  if (keep) {
    return owned(
      {
        ...rest,
        ...(umask !== undefined && umask !== '000' ? { umask } : {}),
        ...(fmask !== undefined ? { fmask } : {}),
        ...(dmask !== undefined ? { dmask } : {}),
      },
      user
    );
  }
  return { ...owned(rest, user), umask: '002' };
}

export function mountOpts(type, options = {}, user = ROOT) {
  return type === 'fsa' ? shared(options, user) : owned(withoutMask(options), user);
}

export async function offTheRecord(storage = navigator.storage, memory = performance.memory) {
  if ((await storage.persisted?.()) !== true) return true;
  const { quota } = await storage.estimate();
  return quota < (memory?.jsHeapSizeLimit ?? 2 ** 30) * 2;
}

export function remembered(storage, secret) {
  let list = [];
  try {
    list = JSON.parse(storage.getItem(KEY) ?? '[]');
  } catch {}
  return Array.isArray(list)
    ? list
        .filter((entry) => entry !== null && typeof entry === 'object')
        .filter((entry) => !secret || entry.type !== 'fsa')
    : [];
}

export function remember(storage, secret, previous, next) {
  let list = remembered(storage, secret).filter(
    (entry) => !previous.some((old) => same(old, entry) && !next.some((now) => same(now, old)))
  );
  for (const entry of next) {
    if (secret && entry.type === 'fsa') continue;
    if (previous.some((old) => same(old, entry))) continue;
    const { type, source, target, options } = entry;
    list = [...list.filter((old) => old.target !== target), { type, source, target, options }];
  }
  keepMounts(storage, KEY, list);
}

async function walk(fs, path, out) {
  if (out.length >= LIMIT) return;
  for (const name of await fs.readdir(path)) {
    if (out.length >= LIMIT) return;
    const child = `${path}/${name}`;
    const stat = await fs.stat(child).catch(() => null);
    if (!stat) continue;
    if (stat.isDirectory) {
      out.push({ path: child, kind: 'directory', size: 0, modified: 0 });
      if (!SKIP.has(name)) await walk(fs, child, out).catch(() => {});
    } else {
      out.push({ path: child, kind: 'file', size: stat.size, modified: +stat.mtime });
    }
  }
}

export async function walkMounts(fs, table) {
  const out = [];
  for (const entry of folders(table)) {
    if (entry.state === 'ok') await walk(fs, entry.target, out).catch(() => {});
  }
  return out;
}

export function mountName(name, taken) {
  const base = name.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '') || 'folder';
  let target = `/mnt/${base}`;
  for (let n = 2; taken.has(target); n++) target = `/mnt/${base}-${n}`;
  return target;
}

async function settle(kernel, before, update) {
  const was = JSON.stringify(before);
  for (const end = Date.now() + SETTLE_MS; Date.now() < end; await pause(STEP_MS)) {
    const next = await kernel.mounts();
    if (JSON.stringify(next) !== was) return update(next);
  }
}

export function hostfsHook(linked) {
  if (!linked) return null;
  return (source, options) => {
    if (linked.claims(source)) return linked.fsGrant(source, options);
    return Promise.reject(new Error(`no host folder ${source}`));
  };
}

function kernelOptions({ secret, pick, pending, allow, linked }) {
  const hostfs = hostfsHook(linked);
  return {
    ...(secret ? { media: false } : {}),
    requestDirectory: () => pick(),
    onMountPending: pending,
    processMounts: allow,
    ...(hostfs ? { hostfs } : {}),
  };
}

export function chosen(picking) {
  return picking.then(
    (value) => value ?? true,
    (error) => {
      if (error?.name === 'AbortError') return null;
      throw error;
    }
  );
}

function markFolders(session) {
  document.documentElement.dataset.folders = session ? 'session' : 'remembered';
}

const info = ({ target, source, type }) =>
  type === 'hostfs' ? { target, source, type } : { target, type };

function linkedActions(state, update, owner) {
  const at = (source) =>
    folders(state().table).find((entry) => entry.type === 'hostfs' && entry.source === source)
      ?.target;
  return {
    mountedAt: at,
    async mountLinked(source) {
      const parts = String(source).split('/');
      if (parts.length !== 2 || !parts.every(plainName))
        throw new Error(`${source} is not a linked folder`);
      const { fs, kernel } = state();
      const target = `/mnt/${source}`;
      const user = owner();
      if (!(await fs.exists(target))) await mountPoint(kernel, target, user);
      await kernel.mount({
        type: 'hostfs',
        source,
        target,
        options: mountOpts('hostfs', {}, user),
      });
      await update(await kernel.mounts());
      return target;
    },
    async ejectLinked(source) {
      const target = at(source);
      if (!target) throw new Error(`${source} is not mounted`);
      const { kernel } = state();
      await kernel.umount(target);
      await update(await kernel.mounts());
    },
  };
}

export const NO_PICKER = 'This browser can’t open a folder from this device.';

export async function pickFolder(scope = globalThis) {
  if (!scope.showDirectoryPicker) throw new Error(NO_PICKER);
  return scope.showDirectoryPicker({ mode: 'readwrite' });
}

async function restoreMounts({ kernel, fs, storage, secret, owner, update, protects }) {
  for (const { type, source, target, options } of remembered(storage, secret)) {
    if (typeof target !== 'string') {
      console.warn('a remembered folder without a target was not mounted again');
      continue;
    }
    if (protects(target)) {
      console.warn(`${target} was not mounted again: it is under a protected path`);
      continue;
    }
    try {
      const user = owner();
      if (!(await fs.exists(target))) await mountPoint(kernel, target, user);
      await kernel.mount({
        type,
        source,
        target,
        options: mountOpts(type, options, user),
      });
    } catch (error) {
      console.warn(`${target} was not mounted again: ${error.message}`);
    }
  }
  await update(await kernel.mounts());
}

function folderUpdates({ timers, page, mounts, scan, publish }) {
  let running = null;
  let again = false;
  let forced = false;
  let dirty = false;
  let timer;
  let delay = POLL_MS;
  let finished = 0;

  const active = () => mounts().some((entry) => entry.state === 'ok');

  function schedule() {
    if (running || !active()) return;
    timers.clearTimeout(timer);
    timer = timers.setTimeout(() => void refresh(), dirty ? WATCH_MS : delay);
  }

  function invalidate({ paths, overflow }) {
    if (dirty) return;
    const targets = mounts().map((entry) => entry.target);
    if (
      overflow ||
      paths.some((path) => targets.some((root) => path === root || under(path, root)))
    ) {
      dirty = true;
      schedule();
    }
  }

  function refresh(force = false) {
    forced ||= force;
    if (running !== null) {
      again = true;
      return running;
    }
    timers.clearTimeout(timer);
    running = run();
    return running;
  }

  async function run() {
    try {
      do {
        again = false;
        dirty = false;
        const force = forced;
        forced = false;
        if ((await scan()) || force) {
          delay = POLL_MS;
          await publish();
        } else delay = Math.min(delay * 2, IDLE_MS);
      } while (again);
    } finally {
      running = null;
      finished = Date.now();
      schedule();
    }
  }

  async function watch(fs) {
    await fs.watch(['/'], { recursive: true }, invalidate).catch(() => {});
    page?.addEventListener('visibilitychange', () => {
      if (
        page.visibilityState === 'visible' &&
        !running &&
        active() &&
        Date.now() - finished >= POLL_MS
      )
        void refresh();
    });
  }

  return { refresh, watch };
}

export function createFolders({
  storage,
  secret: initial = false,
  pick = pickFolder,
  persist = () => navigator.storage.persist?.(),
  check = offTheRecord,
  mark = markFolders,
  attach = attachKernel,
  timers = globalThis,
  document: page = globalThis.document,
  linked = null,
  owner = () => ROOT,
  protects = (target) => enforced() && underProtected(target, PROTECTED),
}) {
  let secret = initial;
  mark(secret);
  const listeners = new Map();
  const waiting = new Map();
  const inserting = new Set();
  let kernel = null;
  let fs = null;
  let files = null;
  let table = [];
  let entries = [];
  const removed = [];

  const emit = (type, detail) => {
    for (const listener of [...(listeners.get(type) ?? [])]) told('folders', listener, detail);
  };
  const mounted = () => folders(table).map((entry) => entry.target);
  const inside = (path) => mounted().some((target) => under(path, target));

  async function scan() {
    const out = await walkMounts(fs, table);
    const changed = JSON.stringify(out) !== JSON.stringify(entries);
    const kept = new Set(out.map((entry) => entry.path));
    removed.push(...entries.filter((entry) => entry.kind === 'file' && !kept.has(entry.path)));
    entries = out;
    return changed;
  }

  async function list() {
    const listed = (await files.list()).filter((entry) => !inside(entry.path));
    return [...listed, ...entries].sort((a, b) => a.path.localeCompare(b.path));
  }

  const { refresh, watch } = folderUpdates({
    timers,
    page,
    mounts: () => folders(table),
    scan,
    async publish() {
      emit('files', await list());
      for (const entry of removed.splice(0)) emit('file', entry.path);
    },
  });

  async function update(next) {
    const previous = folders(table);
    table = next;
    remember(storage, secret, previous, folders(next));
    for (const target of waiting.keys()) {
      if (next.find((mount) => mount.target === target)?.state !== 'nomedium') {
        waiting.delete(target);
      }
    }
    emit('mounts', mounted());
    await refresh(true);
  }

  async function upgrade() {
    if (!secret || !(await persist()) || (await check())) return;
    secret = false;
    mark(secret);
    remember(storage, secret, [], folders(table));
  }

  function pending({ target, insert }) {
    if (inserting.has(target)) return;
    waiting.set(target, insert);
    emit('mounts', mounted());
  }

  async function fill(target) {
    const insert = waiting.get(target);
    if (!insert) throw new Error(`${target} is not waiting for a folder`);
    const inserted = chosen(insert());
    void upgrade().catch(() => {});
    if ((await inserted) === null) return null;
    await update(await kernel.mounts());
    return target;
  }

  async function allow(req) {
    const hostfs = req.op === 'mount' && req.type === 'hostfs';
    const link = hostfs && linked?.claims(req.source);
    if (hostfs && !link) return false;
    void settle(kernel, await kernel.mounts(), update);
    return true;
  }

  const port = {
    on(type, listener) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(listener);
      return () => set.delete(listener);
    },
    list,
    read: (path) => (inside(path) ? fs.readText(path) : files.read(path)),
    async write(path, text, agentId) {
      if (!inside(path)) return files.write(path, text, agentId);
      await fs.writeFile(path, text);
      await refresh();
      emit('file', path);
    },
    async remove(path, agentId) {
      if (!inside(path)) return files.remove(path, agentId);
      await fs.rm(path);
      await refresh();
    },
    changes: () => files.changes(),
    accept: (path) => files.accept(path),
    revert: (path) => files.revert(path),
    mounts: mounted,
    mountInfo: () => folders(table).map(info),
    needsFolder: () => [...waiting.keys()],
    async mountFolder(path) {
      if (path) return fill(path);
      const handle = await chosen(pick());
      if (!handle) return null;
      const target = mountName(handle.name, new Set(table.map((entry) => entry.target)));
      const user = owner();
      if (!(await fs.exists(target))) await mountPoint(kernel, target, user);
      inserting.add(target);
      try {
        await kernel.mount({
          type: 'fsa',
          source: 'none',
          target,
          options: mountOpts('fsa', {}, user),
        });
        await kernel.insert(target, handle);
      } finally {
        inserting.delete(target);
      }
      await update(await kernel.mounts());
      return target;
    },
    async eject(path) {
      await kernel.umount(path);
      await update(await kernel.mounts());
    },
  };

  return {
    options: kernelOptions({ secret: initial, pick, pending, allow, linked }),
    async attach(attached, model) {
      kernel = attached;
      files = model.files;
      fs = (await attach(await kernel.connect())).fs;
      files.on('files', () => void list().then((all) => emit('files', all)));
      files.on('file', (path) => emit('file', path));
      files.on('changes', (changes) => emit('changes', changes));
      await watch(fs);
      return { ...model, files: port };
    },
    ...linkedActions(() => ({ fs, kernel, table }), update, owner),
    restore: () => restoreMounts({ kernel, fs, storage, secret, owner, update, protects }),
  };
}
