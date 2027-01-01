const TAR = 'https://cdn.jsdelivr.net/npm/modern-tar@0.8.7/dist/web/index.js';
const RELEASE = 'https://cdn.jsdelivr.net/npm/@ai-ecoverse/slicc-kernel@1.232.10/dist/index.js';
const ASKER = new URL('seed/writers.js', self.location.href).href;
const LENDING = new URL('seed/lend.js', self.location.href).href;
const LOCKS = new URL('seed/installer-locks.js', self.location.href).href;
const LIMITS = new URL('seed/limits.js', self.location.href).href;
const INTEGRITY = new URL('sw/integrity.js', self.location.href).href;
const IMPORT = 60000;
const PROBE = 10000;
const LISTED = 30000;
const WATCH = 15000;
const WRITERS = 'slicc-storage-writers';
const WRITES = new Set(['install', 'packages', 'retire']);
const SETTLE = 2000;
const FILES = 4;
const DOWNLOADS = 12;
const HELD = 'NoModificationAllowedError';
const halted = new AbortController();
const born = Date.now();
const running = new Map();
const TICK = 5000;
let lived = 0;
let looked = born;
let ticking = null;
let serial = 0;
let stopping = null;
let ledger;
let decoder;

function awake(most = TICK) {
  const now = Date.now();
  lived += Math.min(Math.max(now - looked, 0), most);
  looked = now;
  return lived;
}

function begin(key, work) {
  if (ticking === null) {
    awake(Number.POSITIVE_INFINITY);
    ticking = setInterval(() => awake(), TICK);
  }
  running.set(key, work);
  work.at = awake();
}

function finish(key) {
  running.delete(key);
  rest();
  if (running.size) return;
  clearInterval(ticking);
  ticking = null;
}

function bounded(promise, ms, what) {
  let timer;
  promise.catch(() => {});
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} didn't answer within ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function integrity() {
  if (!ledger) {
    ledger = import(INTEGRITY).then(({ openIntegrity }) => openIntegrity());
    ledger.catch(() => {
      ledger = null;
    });
  }
  return bounded(ledger, IMPORT, 'the integrity ledger');
}

function tar() {
  decoder ??= bounded(import(TAR), IMPORT, `modern-tar from ${new URL(TAR).host}`);
  decoder.catch(() => {
    decoder = null;
  });
  return decoder;
}

async function helper() {
  const { requestRelease } = await bounded(
    import(RELEASE),
    PROBE,
    `requestRelease from ${new URL(RELEASE).host}`
  );
  return requestRelease;
}

async function asking() {
  const { asker } = await import(ASKER);
  return asker(helper, { signal: halted.signal });
}

async function unheld(path, change) {
  return (await import(ASKER)).unheld(path, change);
}

let root = navigator.storage.getDirectory();
let connections = 0;
let handles = new Map();

function directory(names, create = true) {
  const key = names.join('/');
  if (handles.has(key)) return handles.get(key);
  if (!names.length) return root;
  const dir = directory(names.slice(0, -1), create).then((handle) =>
    handle.getDirectoryHandle(names.at(-1), { create })
  );
  if (create) {
    handles.set(key, dir);
    dir.catch(() => {
      if (handles.get(key) === dir) handles.delete(key);
    });
  }
  return dir;
}

const changed = { paths: new Set(), trees: new Set() };

async function wrote(path, tree = false) {
  const { written } = await import(INTEGRITY);
  const at = written(path);
  for (const name of at) changed.paths.add(name);
  if (tree) changed.trees.add(at.at(-1));
}

async function announce() {
  if (!changed.paths.size) return;
  const { postNotice } = await import(INTEGRITY);
  const notice = { paths: [...changed.paths], trees: [...changed.trees] };
  changed.paths.clear();
  changed.trees.clear();
  postNotice(notice);
}

function forget(path) {
  for (const key of handles.keys()) {
    if (key === path || key.startsWith(`${path}/`)) handles.delete(key);
  }
}

async function open(path, create = false) {
  const names = path.split('/');
  const name = names.pop();
  return (await directory(names, create)).getFileHandle(name, { create });
}

async function read(path) {
  return (await open(path)).getFile();
}

const scope = self;
const LIFE = `slicc-installer-alive:${self.name ?? ''}${self.location.pathname}:${crypto.randomUUID()}`;
const watching = new Set();
let living = null;
let leading = null;
let free = null;

function stop(why, told = `the installer stopped: ${why}`) {
  stopping = told;
  halted.abort();
}

function alive() {
  living ??= new Promise((resolve, reject) => {
    let had = false;
    navigator.locks
      .request(LIFE, () => {
        had = true;
        resolve(LIFE);
        return new Promise((release) => {
          free = release;
        });
      })
      .catch((error) => {
        if (!had) return reject(error);
        stop('a newer one took over');
        scope.close();
      });
  });
  return living;
}

function rest() {
  if (watching.size || [...running.values()].some(({ op }) => WRITES.has(op))) return;
  living = null;
  free?.();
  free = null;
}

function lead() {
  leading ??= Promise.all([import(LOCKS), alive()])
    .then(([{ supersede }]) => supersede(LIFE))
    .finally(() => {
      leading = null;
    });
  return leading;
}

async function leads() {
  const { held = [] } = await navigator.locks.query();
  return !stopping && held.some(({ name }) => name === LIFE);
}

const refused = () => new DOMException(stopping ?? 'a newer installer took over', 'AbortError');

let lent = null;

async function workers() {
  const [{ borrow }, life] = await Promise.all([import(LENDING), alive()]);
  lent ??= borrow({ life });
  return lent;
}

async function stored() {
  await (await import(LENDING)).stored();
}

async function borrowing(port, task) {
  if (!port) return task();
  const giveBack = (await workers()).add(port);
  const { clear } = await import(LENDING);
  await clear(root).catch(() => {});
  try {
    return await task();
  } finally {
    await giveBack();
  }
}

async function streamed(path, bytes) {
  const writable = await (await open(path, true)).createWritable();
  await writable.write(bytes);
  if (!(await leads())) {
    await writable.abort();
    throw refused();
  }
  await writable.close();
}

const turns = new Map();

function inTurn(path, task) {
  const turn = (turns.get(path) ?? Promise.resolve()).then(task);
  const over = turn
    .catch(() => {})
    .then(() => {
      if (turns.get(path) === over) turns.delete(path);
    });
  turns.set(path, over);
  return turn;
}

const bytesOf = (data) =>
  typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);

async function put(path, bytes) {
  const storage = await workers();
  if (stopping) throw refused();
  await unheld(path, () => storage.store(path, bytes, streamed));
  await wrote(path);
}

function save(path, data) {
  return inTurn(path, () => put(path, bytesOf(data)));
}

async function holds(path, bytes) {
  try {
    const file = await read(path);
    if (file.size !== bytes.length) return false;
    const kept = new Uint8Array(await file.arrayBuffer());
    return bytes.every((byte, at) => byte === kept[at]);
  } catch {
    return false;
  }
}

function refresh(path, data) {
  const bytes = bytesOf(data);
  return inTurn(path, async () => {
    if (!(await holds(path, bytes))) await put(path, bytes);
  });
}

async function remove(path) {
  const names = path.split('/');
  const name = names.pop();
  const dir = await directory(names);
  await unheld(path, () => dir.removeEntry(name, { recursive: true })).catch((error) => {
    if (error?.name === HELD) throw error;
  });
  forget(path);
  await wrote(path, true);
}

async function settle(base, name) {
  const parts = name.split('/');
  const last = parts.pop();
  let dir = await directory(base.split('/'));
  let at = base;
  for (const part of parts) {
    at = `${at}/${part}`;
    const parent = dir;
    dir = await parent.getDirectoryHandle(part, { create: true }).catch(async () => {
      await unheld(at, () => parent.removeEntry(part));
      forget(at);
      await wrote(at, true);
      return parent.getDirectoryHandle(part, { create: true });
    });
  }
  await dir.getFileHandle(last, { create: true }).catch(async () => {
    await unheld(`${at}/${last}`, () => dir.removeEntry(last, { recursive: true }));
    forget(`${at}/${last}`);
    await wrote(`${at}/${last}`, true);
  });
}

async function place(base, name, data, store) {
  await store(`${base}/${name}`, data).catch(async (error) => {
    if (error?.name === HELD) throw error;
    await inTurn(base, () => settle(base, name));
    await store(`${base}/${name}`, data);
  });
}

async function pooled(items, size, task) {
  const queue = [...items];
  let failure = null;
  const worker = async () => {
    while (queue.length && !failure) {
      try {
        await task(queue.shift());
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: size }, worker));
  if (failure) throw failure;
}

async function sweep(path, keep) {
  const walk = async (dir, at) => {
    const handles = [];
    for await (const handle of dir.values()) handles.push(handle);
    let kept = false;
    for (const handle of handles) {
      const { name } = handle;
      const full = `${at}/${name}`;
      if (at === path && name === 'node_modules') kept = true;
      else if (handle.kind === 'directory' ? await walk(handle, full) : keep.has(`/${full}`))
        kept = true;
      else {
        await unheld(full, () => dir.removeEntry(name, { recursive: true }));
        forget(full);
        await wrote(full, true);
      }
    }
    return kept;
  };
  await walk(await directory(path.split('/')), path);
}

const IDLE = 30000;
const stalled = Symbol('stalled');
let heard = 0;
let fetched = null;

function within(promise) {
  let timer;
  promise.catch(() => {});
  const since = awake();
  const idle = new Promise((resolve) => {
    const wait = () => {
      const quiet = awake() - Math.max(heard, since);
      if (quiet >= IDLE) resolve(stalled);
      else timer = setTimeout(wait, IDLE - quiet);
    };
    timer = setTimeout(wait, IDLE);
  });
  return Promise.race([promise, idle]).finally(() => clearTimeout(timer));
}

function madeByWorker(url, response, origin = self.location.origin) {
  return (
    new URL(url).origin !== origin && (response.type === 'basic' || response.type === 'default')
  );
}

async function receive(url, signal) {
  const response = await within(fetch(url, { signal }));
  if (response === stalled) return stalled;
  if (madeByWorker(url, response)) {
    throw new Error(
      `${response.status} ${url} came from a service worker, not the network: close every tab of ${self.location.origin} and open SLICC again`
    );
  }
  heard = awake();
  const remote = new URL(url).origin !== self.location.origin;
  if (remote) fetched = heard;
  if (!response.ok) throw new Error(`${response.status} ${response.url}`);
  const reader = response.body.getReader();
  const chunks = [];
  for (;;) {
    const next = await within(reader.read());
    if (next === stalled) return stalled;
    heard = awake();
    if (remote) fetched = heard;
    if (next.done) return new Blob(chunks).arrayBuffer();
    chunks.push(next.value);
  }
}

async function download(url, signal = new AbortController().signal) {
  for (let attempt = 1; ; attempt += 1) {
    const controller = new AbortController();
    const bytes = await receive(url, AbortSignal.any([controller.signal, signal]));
    if (bytes !== stalled) return bytes;
    controller.abort();
    if (attempt === 2) throw new Error(`stalled: ${url}`);
    console.warn(`no data for ${IDLE / 1000} s, fetching again: ${url}`);
  }
}

async function verify(bytes, integrity, path) {
  const [algorithm, expected] = integrity.split('-');
  const digest = await crypto.subtle.digest(algorithm.replace('sha', 'SHA-'), bytes);
  const actual = btoa(String.fromCharCode(...new Uint8Array(digest)));
  if (actual !== expected) throw new Error(`integrity mismatch for ${path}`);
}

function entryName(name) {
  const parts = name.split('/').filter((part) => part && part !== '.');
  if (parts.includes('..')) return '';
  return (parts.length > 1 ? parts.slice(1) : parts).join('/');
}

const KERNEL = 'node_modules/@ai-ecoverse/slicc-kernel';

async function meta() {
  try {
    const manifest = JSON.parse(await (await read(`${KERNEL}/package.json`)).text());
    const entry = manifest.exports?.['./meta'];
    const target = typeof entry === 'string' ? entry : entry?.default;
    if (!target) return {};
    const code = await (await read(`${KERNEL}/${target.replace(/^\.\//, '')}`)).text();
    const url = `data:text/javascript;charset=utf-8,${encodeURIComponent(code)}`;
    return await import(url);
  } catch {
    return {};
  }
}

async function metadata() {
  return (await meta()).writeMetadata ?? null;
}

async function stamp(entries) {
  if (!entries.length) return false;
  const write = await metadata();
  if (!write) return false;
  try {
    await write(await root, entries);
    return true;
  } catch (error) {
    console.warn(`modes not recorded: ${error.message}`);
    return false;
  }
}

function entryPoints(manifest) {
  const ranks = new Map([['package.json', 3]]);
  let pkg = {};
  try {
    pkg = JSON.parse(new TextDecoder().decode(manifest ?? new ArrayBuffer(0)));
  } catch {
    return ranks;
  }
  const rank = (file, value) => {
    if (typeof file !== 'string') return;
    const name = entryName(`package/${file}`);
    ranks.set(name, Math.max(ranks.get(name) ?? 0, value));
  };
  const targets = (value) =>
    typeof value === 'string'
      ? [value]
      : Object.values(value && typeof value === 'object' ? value : {}).flatMap(targets);
  const bin = typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin ?? {});
  for (const file of [...bin, pkg.main, ...targets(pkg.exports)]) rank(file, 2);
  const commands = pkg.slicc?.commands;
  for (const command of Object.values(commands && typeof commands === 'object' ? commands : {})) {
    if (!command || typeof command !== 'object') continue;
    const variants = Array.isArray(command.variants) ? command.variants : [];
    for (const file of [command.wasm, ...variants.map((variant) => variant?.wasm)]) rank(file, 1);
    rank(command.glue, 2);
    rank(command.script, 2);
  }
  return ranks;
}

async function unpack(bytes, path) {
  const { createTarDecoder } = await tar();
  const { sha256 } = await import(INTEGRITY);
  const gzip = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const read = [];
  for await (const { header, body } of gzip.pipeThrough(createTarDecoder())) {
    const name = entryName(header.name);
    if (header.type === 'file' && name) {
      read.push({ name, mode: header.mode, data: await new Response(body).arrayBuffer() });
    } else {
      await body.cancel();
    }
  }
  const ranks = entryPoints(read.find(({ name }) => name === 'package.json')?.data);
  read.sort((a, b) => (ranks.get(a.name) ?? 0) - (ranks.get(b.name) ?? 0));
  const entries = [];
  for (const { name, mode, data } of read) {
    const at = `/${path}/${name}`;
    entries.push({
      name,
      data,
      entry: ranks.has(name),
      file: { path: at, size: data.byteLength, sha256: await sha256(data) },
      stamp: { path: at, mode: (mode ?? 0o644) & 0o7777, uid: 0, gid: 0 },
    });
  }
  return entries;
}

function owner(path, packages) {
  return packages
    .filter((name) => path.startsWith(`/${name}/`))
    .sort((a, b) => b.length - a.length)[0];
}

async function current(path, entry, changed) {
  if (changed.has(path)) return false;
  await read(`${path}/package.json`);
  const ledger = await integrity();
  if ((await ledger.source(path))?.integrity !== entry.integrity) return false;
  for (const { path: at, size } of await ledger.files(path)) {
    if ((await read(at.slice(1))).size !== size) return false;
  }
  return true;
}

async function intact(path) {
  const { sha256 } = await import(INTEGRITY);
  const files = await (await integrity()).files(path);
  for (const { path: at, size, sha256: expected } of files) {
    const bytes = await (await read(at.slice(1))).arrayBuffer();
    if (bytes.byteLength !== size || (await sha256(bytes)) !== expected) return false;
  }
  return files.length > 0;
}

async function headers(bytes, path) {
  const { createTarDecoder } = await tar();
  const gzip = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const found = [];
  for await (const { header, body } of gzip.pipeThrough(createTarDecoder())) {
    await body.cancel();
    const name = entryName(header.name);
    if (header.type !== 'file' || !name) continue;
    found.push({ path: `/${path}/${name}`, mode: (header.mode ?? 0o644) & 0o7777, uid: 0, gid: 0 });
  }
  return found;
}

async function receiptOf(path) {
  return JSON.parse(await (await read(`var/lib/bios/${path}.json`)).text());
}

async function receipted(path, { resolved, integrity }) {
  const kept = await receiptOf(path).then(
    (receipt) => receipt?.integrity === integrity,
    (error) => (error?.name === 'NotFoundError' || error instanceof SyntaxError ? false : null)
  );
  if (kept === false)
    await save(`var/lib/bios/${path}.json`, JSON.stringify({ resolved, integrity }));
}

async function marked(paths) {
  for (const path of paths) {
    const receipt = await receiptOf(path).catch(() => null);
    if (receipt)
      await save(`var/lib/bios/${path}.json`, JSON.stringify({ ...receipt, modes: true }));
  }
}

async function repair(entries, fresh) {
  if (!(await metadata())) return [];
  const stamps = [];
  const repaired = [];
  for (const [path, { resolved, integrity: expected }] of entries) {
    if (fresh.has(path)) continue;
    const receipt = await receiptOf(path).catch(() => null);
    if (!receipt || receipt.modes) continue;
    try {
      const bytes = await download(resolved);
      await verify(bytes, expected, path);
      stamps.push(...(await headers(bytes, path)));
      repaired.push(path);
    } catch (error) {
      console.warn(`modes of ${path} not repaired yet: ${error.message}`);
    }
  }
  if (repaired.length && (await stamp(stamps))) await marked(repaired);
  return repaired;
}

async function add([path, entry], run) {
  const { changed, stamps, fresh, replacing, ask, waits, started, spared } = run;
  const { resolved, integrity: expected } = entry;
  if (await current(path, entry, changed).catch(() => false)) {
    await receipted(path, entry).catch((error) =>
      console.warn(`receipt of ${path} not restored yet: ${error.message}`)
    );
    return 0;
  }
  if (waits(path)) return 0;
  started(path);
  const [bytes] = await Promise.all([
    download(resolved).catch(async (error) => {
      if (await spared(path)) return null;
      throw error;
    }),
    ask.ready(),
  ]);
  if (!bytes) return 0;
  await verify(bytes, expected, path);
  const entries = await unpack(bytes, path);
  const files = new Map(entries.map(({ file }) => [file.path, file]));
  const known = await read(`${path}/package.json`).catch(() => null);
  const write = async ({ name, data, stamp }) => {
    await place(path, name, data, known ? refresh : save);
    stamps.push(stamp);
  };
  const renew = async () => {
    const { true: last = [], false: first = [] } = Object.groupBy(entries, ({ entry }) => entry);
    await pooled(first, FILES, write);
    for (const entry of last) await write(entry);
    await sweep(path, new Set(files.keys()));
    await (await integrity()).record(path, [...files.values()], expected);
  };
  const replace = () => ask(`/${path}`, 'replace', renew);
  await (typeof replacing === 'function' ? replacing([`/${path}`], replace) : replace());
  await save(`var/lib/bios/${path}.json`, JSON.stringify({ resolved, integrity: expected }));
  fresh.add(path);
  return bytes.byteLength;
}

const TOOLS = 'opt/slicc/tools/node_modules';

async function moved(from) {
  const response = await fetch(new URL('tools.json', from), {
    signal: AbortSignal.timeout(LISTED),
  }).catch(() => null);
  if (response?.status === 404) return new Set();
  if (!response?.ok) return null;
  const listed = await response.json().catch(() => null);
  if (!listed || typeof listed !== 'object' || Array.isArray(listed)) return null;
  const names = Object.keys(listed);
  const waiting = new Set();
  for (const name of names) {
    const there = await read(`${TOOLS}/${name}/package.json`).catch(() => null);
    if (!there) waiting.add(`node_modules/${name}`);
  }
  return waiting;
}

async function drop(path, ask) {
  await ask(`/${path}`, 'remove', () => remove(path));
  await remove(`var/lib/bios/${path}.json`);
  await (await integrity()).forget(path);
}

async function prune(locked, kept, ask) {
  if (kept === null) return 0;
  const receipts = await list(await directory(['var', 'lib', 'bios']), '');
  const stale = receipts
    .map((receipt) => receipt.path.replace(/\.json$/, ''))
    .filter((path) => !locked.has(path) && !kept.has(path));
  for (const path of stale) await drop(path, ask);
  return stale.length;
}

async function retire({ names }) {
  const gone = [];
  const ask = await asking();
  for (const name of names) {
    const path = `node_modules/${name}`;
    const there = await read(`${TOOLS}/${name}/package.json`).catch(() => null);
    const receipt = await read(`var/lib/bios/${path}.json`).catch(() => null);
    if (!there || !receipt) continue;
    await drop(path, ask);
    gone.push(name);
  }
  return { retired: gone };
}

function otherRun() {
  return [...running.values()].find((work) => work.op === 'packages' && work.phase === 'running');
}

async function holders() {
  const { held = [], pending = [] } = (await navigator.locks.query?.()) ?? {};
  const mine = otherRun();
  const waiting = pending.filter(({ name }) => name === 'slicc-packages').length;
  const at = mine?.inflight?.size ? [...mine.inflight].join(', ') : mine?.note;
  const by = mine
    ? `this installer's other run, ${Math.round((Date.now() - mine.since) / 1000)} s in${at ? `, at ${at}` : ''}`
    : held.some(({ name }) => name === 'slicc-packages')
      ? 'another SLICC tab'
      : 'nobody now';
  return `held by ${by}${waiting > 1 ? `, ${waiting - 1} more waiting` : ''}`;
}

async function packages(args, progress, work = {}) {
  const { from, held = false, base = '', keep = [], spare = [], past = null } = args;
  const run = () => {
    work.phase = 'running';
    return replay(from, progress, base, work, new Set(keep), new Set(spare));
  };
  if (held) return run();
  const [{ alone }, { INSTALL_WAIT_MS, STUCK_MS }] = await Promise.all([
    import(LOCKS),
    import(LIMITS),
  ]);
  work.phase = 'waiting';
  const since = Date.now();
  const waits = async () =>
    progress({
      note: `waiting ${Math.round((Date.now() - since) / 1000)} s for another install of the packages (${await holders()})`,
    });
  const mine = () => {
    const other = otherRun();
    return other && { stuck: silent(other, STUCK_MS) };
  };
  return alone(run, { limit: INSTALL_WAIT_MS, past, waits, mine });
}

const ROOTED = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc'];
const RECEIPT = 'var/lib/slicc/rooted.json';
const LOCKED = 'var/lib/slicc/pnpm-lock.yaml';

async function bytesAt(path) {
  try {
    return await (await read(path)).arrayBuffer();
  } catch {
    return null;
  }
}

const named = (hashed) =>
  Object.fromEntries(hashed.map(({ path, sha256 }) => [path.split('/').pop(), sha256]));

async function project(from, base, ask) {
  if (!base) {
    const { hashed } = await copy(
      { from, to: '', files: ['package.json', 'pnpm-lock.yaml'] },
      () => {}
    );
    await refresh(RECEIPT, JSON.stringify(named(hashed)));
    return [];
  }
  const files = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];
  const { hashed } = await copy({ from, to: `${base}/`, files }, () => {});
  return retireRoot(named(hashed), ask);
}

async function retireRoot(deployed, ask) {
  const { sha256 } = await import(INTEGRITY);
  const kept = await bytesAt(RECEIPT);
  let receipt = {};
  try {
    receipt = kept ? JSON.parse(new TextDecoder().decode(kept)) : {};
  } catch {
    receipt = {};
  }
  const retired = [];
  for (const name of ROOTED) {
    const bytes = await bytesAt(name);
    if (!bytes) continue;
    const hash = await sha256(bytes);
    if (hash !== deployed[name] && hash !== receipt[name]) continue;
    await ask(`/${name}`, 'remove', () => remove(name));
    retired.push(`/${name}`);
  }
  if (kept) await remove(RECEIPT);
  return retired;
}

const UNTRIED = new Set([HELD, 'AbortError']);

async function outcome(ledger, prefix, task) {
  const { append: appendLog, described } = await import(INTEGRITY);
  let result;
  try {
    result = await task();
  } catch (error) {
    if (!UNTRIED.has(error?.name))
      for (const entry of await ledger.fail(prefix))
        await appendLog(root, described(entry, 'failed'));
    throw error;
  }
  const healed = await ledger.heal(prefix);
  for (const entry of healed) await appendLog(root, described(entry, 'restored'));
  const stopped = await ledger.stopped(prefix);
  return { ...result, repaired: healed.map(({ path }) => path), stopped };
}

async function replay(from, progress, base, work, keep, spare) {
  const ledger = await integrity();
  return outcome(ledger, '/node_modules/', async () => {
    progress({ note: 'reading the lockfile' });
    const lock = JSON.parse(new TextDecoder().decode(await download(from)));
    const queue = Object.entries(lock.packages).filter(
      ([path, entry]) => path && entry.resolved && !entry.os && !entry.cpu && !entry.optional
    );
    const ask = await asking();
    const removed = keep.size
      ? 0
      : await prune(new Set(queue.map(([path]) => path)), await moved(from), ask);
    const tampered = (await ledger.tampered()).filter((path) => path.startsWith('/node_modules/'));
    const names = queue.map(([path]) => path);
    const changed = new Set(tampered.map((path) => owner(path, names)).filter(Boolean));
    const total = queue.length;
    let done = 0;
    let downloaded = 0;
    let bytes = 0;
    const stamps = [];
    const fresh = new Set();
    const entries = [...queue];
    const { replacing } = await meta();
    let failure = null;
    const waiting = new Set();
    const waits = (path) => {
      if (keep.has(path) && !changed.has(path)) waiting.add(path);
      return waiting.has(path);
    };
    const spared = async (path) => {
      if (!spare.has(path) || changed.has(path)) return false;
      if (!(await intact(path).catch(() => false))) return false;
      waiting.add(path);
      return true;
    };
    const inflight = new Set();
    work.inflight = inflight;
    const started = (path) => {
      inflight.add(path);
      progress({ note: `downloading ${path}` });
    };
    const run = { changed, stamps, fresh, replacing, ask, waits, started, spared };
    const worker = async () => {
      while (queue.length && !failure) {
        const entry = queue.shift();
        try {
          const size = await add(entry, run);
          done += 1;
          downloaded += size ? 1 : 0;
          bytes += size;
          progress({ done, total, path: entry[0] });
        } catch (error) {
          failure ??= error;
        } finally {
          inflight.delete(entry[0]);
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    if (failure) {
      if (await stamp(stamps)) await marked([...fresh]);
      throw failure;
    }
    if (await stamp(stamps)) await marked([...fresh]);
    const restamped = await repair(entries, new Set([...fresh, ...waiting]));
    const deployed = new URL('./', from);
    const retired = await project(deployed, base, ask);
    const locked = new TextDecoder().decode(await download(new URL('pnpm-lock.yaml', deployed)));
    const later = waiting.size ? `# waiting for a newer kernel: ${[...waiting].join(' ')}\n` : '';
    await (downloaded || removed ? save : refresh)(LOCKED, `${locked}${later}`);
    await ledger.bump('node_modules');
    return {
      packages: total,
      downloaded,
      removed,
      bytes,
      restamped: restamped.length,
      retired,
      waiting: [...waiting],
    };
  });
}

const versionOf = (bytes) =>
  /^VERSION_ID=(\d{1,10}\.\d{1,10}\.\d{1,10}(?:-(?:alpha|beta|rc)\.\d{1,10})?)\r?$/m.exec(
    new TextDecoder().decode(bytes.slice(0, 4096))
  )?.[1] ?? 'unknown';

async function versionNote(path, data) {
  const before = read(path).then(async (file) =>
    versionOf(await file.slice(0, 4096).arrayBuffer())
  );
  const installed = await bounded(before, 1000, 'the previous seed version').catch(() => 'unknown');
  return `seed repair: version installed=${installed} expected=${versionOf(data)}`;
}

async function* downloads(files, urlOf) {
  const halt = new AbortController();
  const { signal } = halt;
  const left = [...files];
  const start = (file) => {
    const data = download(urlOf(file), signal);
    data.catch((error) => halt.abort(error));
    return { file, data };
  };
  const ahead = left.splice(0, DOWNLOADS).map(start);
  try {
    while (ahead.length) {
      const { file, data } = ahead.shift();
      const bytes = await data.catch(() => null);
      signal.throwIfAborted();
      ahead.push(...left.splice(0, 1).map(start));
      yield [file, bytes];
    }
  } finally {
    halt.abort();
  }
}

async function copy({ from, to, files, sources = {}, hostRepair }, progress, store = refresh) {
  const { sha256 } = await import(INTEGRITY);
  let bytes = 0;
  const hashed = [];
  const urlOf = (file) => new URL(Object.hasOwn(sources, file) ? sources[file] : file, from);
  for await (const [file, data] of downloads(files, urlOf)) {
    const path = to + file;
    if (hostRepair && path === 'opt/slicc/os-release')
      progress({ repair: await versionNote(path, data) });
    await store(path, data);
    hashed.push({ path: `/${path}`, size: data.byteLength, sha256: await sha256(data) });
    bytes += data.byteLength;
    progress({ file, bytes });
  }
  return { bytes, hashed };
}

async function install({ from, to = '', files, sources, source = null, hostRepair }, progress) {
  const input = { from, to, files, sources, hostRepair };
  if (!source) {
    const { bytes } = await copy(input, progress);
    return { files: files.length, bytes };
  }
  const ledger = await integrity();
  return outcome(ledger, `/${to}`, async () => {
    const keep = new Set(await ledger.stopped(`/${to}`));
    const changed = new Set(await ledger.tampered());
    const ask = await asking();
    const { bytes, hashed } = await copy(input, progress, async (path, data) => {
      const at = `/${path}`;
      if (changed.has(at)) await ask(at, 'replace', () => save(path, data));
      else if (!keep.has(at)) await refresh(path, data);
    });
    await stamp(
      hashed
        .filter(({ path }) => !keep.has(path))
        .map(({ path }) => ({ path, mode: 0o644, uid: 0, gid: 0 }))
    );
    await ledger.record(source, hashed);
    await ledger.bump(source);
    return { files: files.length, bytes };
  });
}

async function list(dir, prefix) {
  const entries = [];
  for await (const handle of dir.values()) {
    const path = prefix + handle.name;
    if (handle.kind === 'directory') entries.push(...(await list(handle, `${path}/`)));
    else entries.push({ path, size: (await handle.getFile()).size });
  }
  return entries;
}

async function reach() {
  try {
    const response = await fetch(TAR, { cache: 'no-store', signal: AbortSignal.timeout(PROBE) });
    response.body?.cancel().catch(() => {});
    return madeByWorker(TAR, response) ? 'worker' : 'network';
  } catch (error) {
    return error?.name === 'TimeoutError' ? 'silent' : 'unreachable';
  }
}

function busy(except) {
  const now = Date.now();
  return [...running]
    .filter(([key]) => key !== except)
    .map(([, { op, phase, since, at, note, inflight }]) => ({
      op,
      phase: phase ?? null,
      for: now - since,
      quiet: quietFor({ at }),
      note,
      inflight: [...(inflight ?? [])],
    }));
}

const quietFor = ({ at }) => awake() - Math.max(at, heard);

function silent(work, limit) {
  const quiet = quietFor(work);
  if (work.phase !== 'running' || quiet < 1.5 * limit) return null;
  return `The install made no progress for ${Math.round(quiet / 1000)} s. Try again.`;
}

async function watched(work, answer) {
  const { STUCK_MS } = await import(LIMITS);
  const look = () => {
    const why = silent(work, STUCK_MS);
    if (why) answer.reject(Object.assign(new Error(why), { name: 'StuckError' }));
  };
  const timer = setInterval(look, Math.min(WATCH, STUCK_MS / 4));
  await answer.promise.catch(() => {});
  clearInterval(timer);
}

async function reset(
  { reason = 'the BIOS restarted it', told, settle = SETTLE } = {},
  _progress,
  work
) {
  stop(reason, told);
  let left = 0;
  const others = [];
  for (const [key, { port, id, done, answered }] of running) {
    if (key === work.key) continue;
    running.delete(key);
    if (!answered) port.postMessage({ id, error: stopping });
    left += 1;
    others.push(done.then(() => (left -= 1)));
  }
  let timer;
  const wait = Math.min(Math.max(Number(settle) || 0, 0), SETTLE);
  await Promise.race([
    Promise.all(others),
    new Promise((resolve) => (timer = setTimeout(resolve, wait))),
  ]);
  clearTimeout(timer);
  setTimeout(() => self.close(), 0);
  return { closed: true, unsettled: left };
}

const ops = {
  alive: async (_args, _progress, { port }) => {
    watching.add(port);
    await lead();
    return LIFE;
  },
  leave: async (_args, _progress, { port }) => {
    watching.delete(port);
    rest();
  },
  hello: async (_args, _progress, work) => {
    const count = connections;
    const route = count > 1 ? await reach() : null;
    return {
      connections: count,
      born,
      received: fetched === null ? null : awake() - fetched,
      busy: busy(work.key),
      reach: route,
    };
  },
  install,
  list: async () => (await list(await root, '')).sort((a, b) => (a.path < b.path ? -1 : 1)),
  packages,
  reset,
  retire,
};

function noted(value) {
  if (typeof value?.note === 'string') return value.note;
  if (value?.path) return `${value.done}/${value.total} ${value.path}`;
  return value?.file ?? '';
}

self.onconnect = ({ ports: [port] }) => {
  connections += 1;
  port.onmessage = async ({ data: { id, op, args }, ports: [spare] = [] }) => {
    if (stopping) return port.postMessage({ id, error: stopping });
    root = navigator.storage.getDirectory();
    handles = new Map();
    const key = ++serial;
    const work = { key, port, id, op, since: Date.now(), at: 0, note: '' };
    begin(key, work);
    const progress = (value) => {
      work.at = awake();
      work.note = noted(value);
      port.postMessage({ id, progress: value });
    };
    const writing = WRITES.has(op);
    const answer = Promise.withResolvers();
    const run = async () => {
      try {
        if (writing) {
          await lead();
          if (stopping) throw new Error(stopping);
          work.phase = 'running';
          await stored();
          void watched(work, answer).catch(() => {});
        }
        answer.resolve(await borrowing(spare, () => ops[op](args, progress, work)));
      } catch (error) {
        answer.reject(error);
      } finally {
        if (writing && ledger) await ledger.catch(() => {});
      }
    };
    const task = writing
      ? Promise.resolve().then(() => navigator.locks.request(WRITERS, { mode: 'shared' }, run))
      : run();
    work.done = task.catch(answer.reject);
    try {
      const reply = await answer.promise.then(
        (result) => ({ result }),
        ({ message, name, holder }) => ({ error: message, name, ...(holder && { holder }) })
      );
      await announce();
      if (running.has(key)) {
        work.answered = true;
        port.postMessage({ id, ...reply });
      }
    } finally {
      await work.done;
      finish(key);
    }
  };
};
