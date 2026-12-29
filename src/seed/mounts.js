import { attachKernel, serveHostfsPort } from '@ai-ecoverse/slicc-kernel';
import { plainName } from './link.js';
import { laidOut, mountGate, takesNoOther } from './mount-access.js';
import { whyNot } from './rights.js';
import { told } from './tabs.js';
import { enforced, PROTECTED } from './update.js';
import { joinCone, keepMounts, underProtected } from './users.js';

export const KEY = 'slicc-os.mounts';
export const CREST_KEY = 'slicc-os.crest-folders';
export const CREST = 'crest:';
const CREST_GONE = new Set(['ENOENT', 'EACCES']);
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
const UMASK = '007';
const OLD_UMASKS = new Set([undefined, '000', '002']);
const MNT_REPAIRED = '/var/lib/slicc/mnt-mode';
export const MNT_AGENTS = '/var/lib/slicc/mnt-agents';
const LAYOUT = [
  'umask 022',
  'agents() { chgrp cone /mnt && chmod 0750 /mnt; }',
  'there() { [ -e "$1" ] || [ -L "$1" ]; }',
  'there /mnt || { mkdir -m 0750 /mnt && agents; } || exit',
  'if there "$1"; then stat -c "$3" /mnt; exit; fi',
  'if [ -d /mnt ] && [ ! -L /mnt ] && [ "$(stat -c %u /mnt)" = 0 ]; then',
  '  case "$(stat -c %a /mnt)" in *0) there "$2" ;; *) false ;; esac || agents || exit',
  'fi',
  'mkdir -p "${1%/*}" && date -u +%Y-%m-%dT%H:%M:%SZ > "$1" && stat -c "$3" /mnt',
].join('\n');
const POINT = [
  'umask 022',
  'case "$1/" in */../*|*/./*|*//*|[!/]*) echo "bios: $1 is not a plain absolute path" >&2; exit 1 ;; esac',
  '[ -d "$1" ] && exit 0',
  'mkdir -p -- "$1" || exit',
  'case "$1" in /mnt/*/*/*) ;; /mnt/*) chown -h -- "$2" "$1" ;; esac',
].join('\n');

async function script(kernel, text, args) {
  const { status, stdout, stderr } = await kernel.run(['bash', '-c', text, 'bios', ...args], {
    cwd: '/',
  });
  if (status) throw new Error(stderr.trim() || `${args[0]}: exited with ${status}`);
  return stdout;
}

export async function layoutMnt(kernel) {
  if (!kernel.users || kernel.users.mode === 'off') return;
  await joinCone(kernel);
  laidOut(kernel, await script(kernel, LAYOUT, [MNT_AGENTS, MNT_REPAIRED, '%F|%u|%G|%a']));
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
  const keep = fmask !== undefined || dmask !== undefined || !OLD_UMASKS.has(umask);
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
  return { ...owned(rest, user), umask: UMASK };
}

export function mountOpts(type, options = {}, user = ROOT, noOther = false) {
  if (type === 'fsa') return shared(options, user);
  const { noother: _, ...rest } = withoutMask(options);
  return { ...owned(rest, user), ...(noOther ? { noother: '' } : {}) };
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

async function settle(kernel, before, update, { op, target }) {
  const was = JSON.stringify(before);
  const done = (next) =>
    JSON.stringify(next) !== was &&
    (op !== 'mount' || next.some((entry) => entry.target === target));
  for (const end = Date.now() + SETTLE_MS; Date.now() < end; await pause(STEP_MS)) {
    const next = await kernel.mounts();
    if (done(next)) return update(next);
  }
}

export const fromCrest = (entry) =>
  entry?.type === 'hostfs' && typeof entry.source === 'string' && entry.source.startsWith(CREST);
const bridgeOf = (scope) => scope?.crestFolders ?? null;

async function crestGrant({ scope, serve, lost }, source, { readonly }) {
  const bridge = bridgeOf(scope);
  if (!bridge) {
    const error = new Error(`ENOTCONN: Sliccy Browser's folders aren't here for ${source}`);
    throw Object.assign(error, { code: 'ENOTCONN' });
  }
  let transport;
  try {
    transport = await bridge.connect(source, { readonly: Boolean(readonly) });
  } catch (error) {
    if (CREST_GONE.has(error?.code)) lost(source, error);
    throw error;
  }
  const { port1, port2 } = new MessageChannel();
  serve(port1, transport);
  return { port: port2, token: transport.token, capabilities: transport.capabilities };
}

export function hostfsHook({
  linked = null,
  scope = globalThis,
  serve = serveHostfsPort,
  lost = () => {},
} = {}) {
  return (source, options) => {
    if (fromCrest({ type: 'hostfs', source }))
      return crestGrant({ scope, serve, lost }, source, options);
    if (linked?.claims(source)) return linked.fsGrant(source, options);
    return Promise.reject(new Error(`no host folder ${source}`));
  };
}

function kernelOptions({ secret, pick, pending, allow, hostfs }) {
  return {
    ...(secret ? { media: false } : {}),
    requestDirectory: () => pick(),
    onMountPending: pending,
    processMounts: allow,
    hostfs,
  };
}

function crestNames(storage) {
  try {
    const names = JSON.parse(storage.getItem(CREST_KEY) ?? '{}');
    if (names && typeof names === 'object' && !Array.isArray(names)) return names;
  } catch {}
  return {};
}

function nameCrest(storage, source, name) {
  const names = crestNames(storage);
  if (name === undefined) delete names[source];
  else names[source] = name;
  keepMounts(storage, CREST_KEY, names);
}

function unremember(storage, source) {
  nameCrest(storage, source);
  let list;
  try {
    list = JSON.parse(storage.getItem(KEY) ?? '[]');
  } catch {
    return;
  }
  if (Array.isArray(list))
    keepMounts(
      storage,
      KEY,
      list.filter((entry) => entry?.source !== source)
    );
}

function crestName(storage, source) {
  const names = crestNames(storage);
  const name = Object.hasOwn(names, source) ? names[source] : undefined;
  return typeof name === 'string' && name ? name : 'Sliccy Browser folder';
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

const info = (storage) => (entry) => {
  const { target, source, type } = entry;
  if (fromCrest(entry)) return { target, source: crestName(storage, source), type };
  return type === 'hostfs' ? { target, source, type } : { target, type };
};

function emptyDrives({ pick, state, place, update }) {
  const returned = new Set();
  const waiting = new Map();
  let picked = null;

  async function renew(target, folder) {
    const { kernel } = state();
    const { options } = (await kernel.mounts()).find((entry) => entry.target === target) ?? {};
    await kernel.umount(target).catch((error) => {
      if (error.code !== 'EBUSY') throw error;
      throw new Error(`A program is using ${target}. Close it, then insert the folder again.`);
    });
    try {
      await place({ type: 'fsa', source: 'none', target, options });
      await kernel.insert(target, folder);
    } catch (error) {
      await update(await kernel.mounts());
      throw error;
    }
  }

  return {
    waiting: () => [...waiting.keys()],
    wait: ({ target, source, insert }) => void waiting.set(target, { source, insert }),
    settled(table) {
      for (const target of waiting.keys())
        if (table.find((mount) => mount.target === target)?.state !== 'nomedium')
          waiting.delete(target);
    },
    returning(entries) {
      for (const { type, source } of entries) if (type === 'fsa') returned.add(source);
    },
    pick() {
      return picked ? pick().then(picked) : pick();
    },
    async insert(target) {
      if (!waiting.has(target)) throw new Error(`${target} is not waiting for a folder`);
      const { source, insert } = waiting.get(target);
      if (!returned.has(source)) return chosen(insert());
      let folder = null;
      picked = (handle) => {
        folder = handle;
        throw new Error(`${target} gets a new drive for this folder`);
      };
      const inserting = chosen(insert());
      picked = null;
      try {
        return await inserting;
      } catch (error) {
        if (!folder) throw error;
      }
      await renew(target, folder);
      return true;
    },
  };
}

function linkedActions(state, update, { owner, place }) {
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
      await place({
        type: 'hostfs',
        source,
        target,
        options: mountOpts('hostfs', {}, user, takesNoOther(kernel)),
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

async function restoreMounts({ entries, kernel, fs, owner, update, protects, crest }) {
  for (const { type, source, target, options } of entries) {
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
      if (fromCrest({ type, source }))
        await crest({ source, target, options, user, attach: (spec) => kernel.mount(spec) });
      else
        await kernel.mount({
          type,
          source,
          target,
          options: mountOpts(type, options, user, takesNoOther(kernel)),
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

function crestMounts({ storage, scope, owner, update, state, place }) {
  const gone = new Map();
  const connecting = new Set();
  let deferred = null;
  const forget = (source) => Promise.resolve(bridgeOf(scope)?.forget(source));

  function released(previous, next) {
    const kept = new Set(
      folders(next)
        .filter(fromCrest)
        .map((entry) => entry.source)
    );
    for (const { source } of previous.filter(fromCrest)) {
      if (kept.has(source)) continue;
      kept.add(source);
      nameCrest(storage, source);
      void forget(source).catch((error) =>
        console.warn(`Sliccy Browser kept ${source}: ${error.message}`)
      );
    }
  }

  async function drop(source, error) {
    const { kernel, table } = state();
    const targets = folders(table).filter((entry) => entry.source === source);
    if (targets.length === 0) return;
    for (const { target } of targets) {
      console.warn(`${target} was ejected: ${error.message}`);
      await kernel.umount(target).catch(() => {});
    }
    await update(await kernel.mounts());
  }

  function lost(source, error) {
    gone.set(source, error);
    if (!connecting.has(source)) void drop(source, error).catch(() => {});
  }

  async function mount({ source, target, options = {}, user, attach = place }) {
    const { kernel } = state();
    gone.delete(source);
    connecting.add(source);
    try {
      const opts = mountOpts('hostfs', options, user, takesNoOther(kernel));
      await attach({ type: 'hostfs', source, target, options: opts });
    } finally {
      connecting.delete(source);
    }
    const error = gone.get(source);
    if (!error) return;
    await kernel.umount(target).catch(() => {});
    unremember(storage, source);
    throw error;
  }

  async function pick(picking) {
    const picked = await picking;
    if (!picked) return null;
    const { source, name } = picked;
    if (!fromCrest({ type: 'hostfs', source }))
      throw new Error(`Sliccy Browser gave a folder this page can’t mount: ${source}`);
    const { kernel, fs, table } = state();
    const label = typeof name === 'string' && name ? name : 'folder';
    const target = mountName(label, new Set(table.map((entry) => entry.target)));
    nameCrest(storage, source, label);
    try {
      const user = owner();
      if (!(await fs.exists(target))) await mountPoint(kernel, target, user);
      await mount({ source, target, user });
    } catch (error) {
      nameCrest(storage, source);
      void forget(source).catch(() => {});
      throw error;
    }
    await update(await kernel.mounts());
    return target;
  }

  function restore(all, restoring) {
    const later = bridgeOf(scope) ? [] : all.filter(fromCrest);
    deferred = later.length ? later : null;
    return restoring(all.filter((entry) => !later.includes(entry)));
  }

  function listen(restoring) {
    scope.addEventListener?.('crestfolders', () => {
      if (!bridgeOf(scope) || !deferred) return;
      const entries = deferred;
      deferred = null;
      void restoring(entries).catch((error) =>
        console.warn(`Sliccy Browser folders: ${error.message}`)
      );
    });
  }

  return { released, lost, mount, pick, restore, listen };
}

function mountPolicy({ state, linked, gate, update }) {
  return async (req) => {
    if (req.caller && whyNot(req.caller, 'mounts')) return false;
    const hostfs = req.op === 'mount' && req.type === 'hostfs';
    const link = hostfs && !fromCrest(req) && linked?.claims(req.source);
    if (hostfs && !link) return false;
    const arrived = await gate.admit(req);
    if (!arrived) return false;
    const kernel = state();
    void settle(kernel, await kernel.mounts(), update, req).finally(arrived);
    return true;
  };
}

function restorer({ state, list, gate, crest, owner, ...rest }) {
  const restoring = (entries) =>
    restoreMounts({ entries, ...state(), owner, ...rest, crest: crest.mount }).finally(() =>
      gate.arrived(entries)
    );
  return {
    restoring,
    restore() {
      const entries = list();
      const noOther = takesNoOther(state().kernel);
      gate.expect(entries, ({ type, source, target, options }) => ({
        type,
        source,
        target,
        options: mountOpts(type, options, owner(), noOther),
      }));
      return crest.restore(entries, restoring);
    },
  };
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
  scope = globalThis,
  serve = serveHostfsPort,
  refused = () => {},
  leftRenames = async () => {},
}) {
  let secret = initial;
  mark(secret);
  const listeners = new Map();
  const inserting = new Set();
  let kernel = null;
  let fs = null;
  let files = null;
  let table = [];
  let entries = [];
  const removed = [];
  const gate = mountGate(() => ({ kernel, fs }), refused);

  const emit = (type, detail) => {
    for (const listener of [...(listeners.get(type) ?? [])]) told('folders', listener, detail);
  };
  const mounted = () => folders(table).map((entry) => entry.target);
  const inside = (path) => mounted().some((target) => under(path, target));

  async function scan() {
    const out = await walkMounts(fs, table);
    await leftRenames(kernel, fs);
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
    crest.released(previous, next);
    drives.settled(next);
    emit('mounts', mounted());
    await refresh(true);
  }

  async function upgrade() {
    if (!secret || !(await persist()) || (await check())) return;
    secret = false;
    mark(secret);
    remember(storage, secret, [], folders(table));
  }

  function pending(drive) {
    if (inserting.has(drive.target)) return;
    drives.wait(drive);
    emit('mounts', mounted());
  }

  async function fill(target) {
    const inserted = drives.insert(target);
    void upgrade().catch(() => {});
    if ((await inserted) === null) return null;
    await update(await kernel.mounts());
    return target;
  }

  const drives = emptyDrives({ pick, state: () => ({ kernel }), place: gate.place, update });
  const allow = mountPolicy({ state: () => kernel, linked, gate, update });

  const crest = crestMounts({
    storage,
    scope,
    owner,
    update,
    state: () => ({ kernel, fs, table }),
    place: gate.place,
  });
  const { restore, restoring } = restorer({
    state: () => ({ kernel, fs }),
    list() {
      const saved = remembered(storage, secret);
      drives.returning(saved);
      return saved;
    },
    gate,
    crest,
    owner,
    update,
    protects,
  });
  const hostfs = hostfsHook({ linked, scope, serve, lost: crest.lost });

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
    mountInfo: () => folders(table).map(info(storage)),
    needsFolder: drives.waiting,
    async mountFolder(path) {
      if (path) return fill(path);
      const bridge = bridgeOf(scope);
      if (bridge) return crest.pick(bridge.pick());
      const handle = await chosen(pick());
      if (!handle) return null;
      const target = mountName(handle.name, new Set(table.map((entry) => entry.target)));
      const user = owner();
      if (!(await fs.exists(target))) await mountPoint(kernel, target, user);
      inserting.add(target);
      try {
        await gate.place({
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
    options: kernelOptions({ secret: initial, pick: drives.pick, pending, allow, hostfs }),
    async attach(attached, model) {
      kernel = attached;
      files = model.files;
      fs = (await attach(await kernel.connect())).fs;
      files.on('files', () => void list().then((all) => emit('files', all)));
      files.on('file', (path) => emit('file', path));
      files.on('changes', (changes) => emit('changes', changes));
      await watch(fs);
      crest.listen(restoring);
      return { ...model, files: port };
    },
    ...linkedActions(() => ({ fs, kernel, table }), update, { owner, place: gate.place }),
    restore,
  };
}
