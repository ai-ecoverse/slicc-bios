import { compare, loadCatalog, locked } from './packages.js';
import { BIOS } from './site.js';
import { loadTools } from './tools.js';
import {
  AGAIN,
  baseManifest,
  enforced,
  fetchText,
  pnpm,
  readable,
  remove,
  text,
  write,
} from './update.js';

export const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
export const GATED =
  /^@ai-ecoverse\/(?:slicc-kernel|slicc-audio|slicc-capture|slicc-cdp|slicc-clipboard|slicc-devices|slicc-jsh|mcpcat$|wasi-|wasix-|wasm-|py-)/;
const RELAXED = ['pnpm', 'install', '--no-frozen-lockfile'];
const seen = new Map();

const source = (project, name) =>
  project.read ? project.read(name) : fetchText(name, project.from, AGAIN);

const exact = (spec) => typeof spec === 'string' && EXACT.test(spec);

function parse(data) {
  if (data === null) return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function layerOf(found) {
  return { ...found, add: found.add ?? {}, pin: found.pin ?? {} };
}

export function readLayer(data) {
  return layerOf(parse(data) ?? {});
}

export function entries(manifest) {
  const found = new Map();
  for (const field of FIELDS) {
    for (const [name, spec] of Object.entries(manifest?.[field] ?? {})) {
      found.set(name, { spec, field });
    }
  }
  return found;
}

export function sealed(layer, on = enforced()) {
  return on ? { ...layer, add: {}, pin: {} } : layer;
}

export function empty(layer) {
  return !Object.keys(layer.add).length && !Object.keys(layer.pin).length;
}

export function observe(base, current, previous = readLayer(null)) {
  const wanted = entries(base);
  const layer = { add: {}, pin: {} };
  for (const [name, { spec, field }] of entries(current)) {
    const own = wanted.get(name);
    if (!own) {
      layer.add[name] = { spec, field };
    } else if (own.spec !== spec) {
      const kept = previous.pin[name];
      layer.pin[name] = {
        spec,
        field: own.field,
        base: kept?.spec === spec ? kept.base : own.spec,
      };
    }
  }
  if (!previous.error) return layer;
  return {
    add: { ...previous.add, ...layer.add },
    pin: { ...previous.pin, ...layer.pin },
    error: previous.error,
  };
}

function caught({ spec, base }, now) {
  return (
    exact(spec) && exact(base) && exact(now) && compare(spec, base) > 0 && compare(now, spec) >= 0
  );
}

export function settle(layer, base, provided = {}) {
  const wanted = entries(base);
  const next = { add: {}, pin: {} };
  if (layer.error) next.error = layer.error;
  const refused = [];
  const dropped = [];
  for (const kind of ['pin', 'add']) {
    for (const [name, entry] of Object.entries(layer[kind])) {
      if (Object.hasOwn(provided, name)) {
        refused.push({ name, kind, spec: entry.spec, keeps: provided[name] });
        continue;
      }
      const own = wanted.get(name);
      if (!own) {
        next.add[name] = { spec: entry.spec, field: entry.field };
      } else if (kind === 'add' || entry.spec === own.spec || caught(entry, own.spec)) {
        dropped.push({ name, kind, spec: entry.spec });
      } else {
        next.pin[name] = { ...entry, field: own.field };
      }
    }
  }
  return { layer: next, refused, dropped };
}

export function merge(base, layer) {
  const out = structuredClone(base);
  for (const [name, { spec, field }] of [
    ...Object.entries(layer.pin),
    ...Object.entries(layer.add),
  ]) {
    for (const other of FIELDS) delete out[other]?.[name];
    out[field] = { ...out[field], [name]: spec };
  }
  return out;
}

export function same(a, b) {
  const x = entries(a);
  const y = entries(b);
  if (x.size !== y.size) return false;
  for (const [name, { spec, field }] of x) {
    const other = y.get(name);
    if (other?.spec !== spec || other.field !== field) return false;
  }
  return true;
}

export function importers(lock) {
  const block = lock.split(/^importers:\n/m)[1]?.split(/^\S/m)[0] ?? '';
  const own = block.split(/^ {2}\.:\n/m)[1]?.split(/^ {2}\S/m)[0] ?? '';
  const manifest = {};
  let field = null;
  let name = null;
  for (const line of own.split('\n')) {
    const heading = line.match(/^ {4}(\w+):$/);
    const entry = line.match(/^ {6}'?([^']+?)'?:$/);
    const spec = line.match(/^ {8}specifier: '?(.*?)'?$/);
    if (heading) field = FIELDS.includes(heading[1]) ? heading[1] : null;
    else if (entry) name = entry[1];
    else if (field && name && spec) manifest[field] = { ...manifest[field], [name]: spec[1] };
  }
  return manifest;
}

const SHIPPED_PNPM = [
  'packages/pnpm-lock.yaml',
  'packages/agent/pnpm-lock.yaml',
  'packages/tailscale/pnpm-lock.yaml',
];
const SHIPPED_NPM = ['packages/package-lock.json', 'packages/agent/package-lock.json'];

async function projectLocks(get) {
  const catalog = parse(await get('packages/optional/catalog.json').catch(() => null)) ?? {};
  return Object.values(catalog)
    .filter((entry) => entry?.kind === 'project' && /^[\w-]+$/.test(entry.id ?? ''))
    .map((entry) => `packages/optional/projects/${entry.id}/pnpm-lock.yaml`);
}

export async function certifiedSet(get = (name) => fetchText(name, BIOS)) {
  const found = { ...JSON.parse(await get('packages/certs.json')) };
  const add = (key, integrity) => {
    if (!found[key] && integrity) found[key] = { integrity };
  };
  for (const name of [...SHIPPED_PNPM, ...(await projectLocks(get))]) {
    const lock = await get(name).catch(() => '');
    for (const [key, integrity] of locked(lock)) add(key, integrity);
  }
  for (const name of SHIPPED_NPM) {
    const lock = parse(await get(name).catch(() => null));
    for (const [path, entry] of Object.entries(lock?.packages ?? {}))
      if (path)
        add(
          `${path.slice(path.lastIndexOf('node_modules/') + 13)}@${entry.version}`,
          entry.integrity
        );
  }
  return found;
}

export async function viaCatalog(left, lock, tools = () => loadTools().catch(() => [])) {
  const catalog = await loadCatalog();
  const names = new Set(
    catalog.entries.filter((entry) => entry.kind !== 'project').map((entry) => entry.package)
  );
  for (const entry of await tools()) names.add(entry.package);
  if (!left.some(([key]) => names.has(key.slice(0, key.lastIndexOf('@'))))) return new Set();
  return catalog.npm.admitted(left, lock, names);
}

export async function ruledViaCatalog(keys, lock) {
  return (await loadCatalog()).npm.denied(keys, lock);
}

export async function untested(
  lock,
  base,
  certs = () => certifiedSet(),
  npm = viaCatalog,
  rule = ruledViaCatalog
) {
  const shipped = locked(base);
  const all = locked(lock);
  const found = [...all].filter(
    ([key, integrity]) =>
      GATED.test(key.slice(0, key.lastIndexOf('@'))) && shipped.get(key) !== integrity
  );
  if (!found.length) return [];
  const certified = await certs();
  const exact = found.filter(([key, integrity]) => certified[key]?.integrity === integrity);
  const left = found.filter(([key, integrity]) => certified[key]?.integrity !== integrity);
  const keys = exact.map(([key]) => key);
  const refused = new Set(keys.length ? await rule(keys, all).catch(() => keys) : []);
  const admitted = left.length ? await npm(left, all).catch(() => new Set()) : new Set();
  return found
    .filter(
      ([key]) => refused.has(key) || (!admitted.has(key) && !exact.some(([one]) => one === key))
    )
    .map(([key]) => key);
}

function firstLine(message) {
  return message.split('\n')[0].trim();
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

const MARKER = 'installing';

export const PENDING = (folder) => `An install in /${folder} is still pending. Run Retry first.`;

export const UNREAD = ({ folder, state }) =>
  `SLICC can't read /${state}/user.json, the list of packages you added to /${folder}, so it left the install in /${folder} pending. Fix or move that file in the terminal, then press Retry.`;

async function handle(root, path) {
  const names = path.split('/');
  const name = names.pop();
  let dir = root;
  for (const part of names) dir = await dir.getDirectoryHandle(part);
  return dir.getFileHandle(name);
}

const absent = (error) => {
  if (error?.name === 'NotFoundError') return null;
  throw error;
};

async function strict(root, path) {
  return (await handle(root, path).catch(absent))?.getFile().then((file) => file.text()) ?? null;
}

export async function unfinished(root, { state }) {
  return handle(root, `${state}/${MARKER}`).then(
    () => true,
    (error) => error?.name !== 'NotFoundError'
  );
}

const record = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

const told = new Set();

export async function stored(root, path) {
  const text = await strict(root, path).catch(() => undefined);
  if (text === null) return { text, value: null, lost: false };
  const value = parse(text ?? null);
  const lost = !record(value);
  if (!lost) told.delete(path);
  return { text: text ?? null, value: lost ? null : value, lost };
}

export function leave(path) {
  if (told.has(path)) return;
  told.add(path);
  console.warn(
    `SLICC can't read /${path}, so it leaves it as it is and looks again at the next check.`
  );
}

const UNCHANGED = (path) =>
  `SLICC can't read /${path}, so it changed nothing. Try again, or fix or move that file in the terminal.`;

const usable = (entry) =>
  record(entry) && typeof entry.spec === 'string' && FIELDS.includes(entry.field);

const named = (kind) => record(kind) && Object.values(kind).every(usable);

const isLayer = (value) => record(value) && named(value.add) && named(value.pin);

async function intended(root, project) {
  const { state } = project;
  const marker = parse(await strict(root, `${state}/${MARKER}`).catch(() => null));
  if (isLayer(marker?.layer)) return layerOf(marker.layer);
  const unread = () => Object.assign(new Error(UNREAD(project)), { plain: UNREAD(project) });
  const saved = await strict(root, `${state}/user.json`).catch(() => {
    throw unread();
  });
  if (saved === null) return layerOf({});
  const found = parse(saved);
  if (!isLayer(found)) throw unread();
  return layerOf(found);
}

async function relaxed(kernel, root, project, report, to, lock, certs) {
  const cwd = `/${project.folder}`;
  try {
    await pnpm(kernel, cwd, report, to, RELAXED);
  } catch (error) {
    return `Couldn't install your packages in ${cwd} (${firstLine(error.message)}). SLICC went back to its own versions; Retry, or remove the package.`;
  }
  const found = await untested(
    (await text(root, `${project.folder}/pnpm-lock.yaml`)) ?? '',
    lock,
    certs
  );
  if (!found.length) return null;
  return `Needs ${found.join(', ')}, which SLICC hasn't tested. SLICC went back to its own versions.`;
}

async function look(root, { folder, state }) {
  const receipt = await text(root, `${state}/pnpm-lock.yaml`);
  const manifest = await stored(root, `${folder}/package.json`);
  const user = await stored(root, `${state}/user.json`);
  const pending = await unfinished(root, { state });
  if (pending) return { receipt, manifest, user, pending };
  if (user.lost) leave(`${state}/user.json`);
  const stays = receipt !== null && !enforced();
  if (stays && manifest.lost) leave(`${folder}/package.json`);
  const left = stays && (manifest.lost || user.lost);
  return { receipt, manifest, user, pending, kept: user.lost, left };
}

async function inspect(root, project, force) {
  const { folder, state } = project;
  const lock = await source(project, 'pnpm-lock.yaml');
  const { receipt, manifest, user, pending, kept, left } = await look(root, project);
  if (left) return null;
  const currentText = manifest.text;
  const saved = sealed(layerOf(user.value ?? {}));
  const changed = lock !== receipt;
  const broken = receipt !== null && (await text(root, `${folder}/pnpm-lock.yaml`)) === null;
  const asked = changed || force || pending || broken || Boolean(saved.pending);
  if (!asked && seen.get(folder) === currentText) return null;
  const current = manifest.value;
  const recordedBase = await text(root, `${state}/package.json`);
  const baseText =
    changed || pending || recordedBase === null
      ? await source(project, 'package.json')
      : recordedBase;
  const base = JSON.parse(baseText);
  let before = parse(recordedBase);
  if (!before && receipt !== null) before = changed ? importers(receipt) : base;
  const observed = sealed(
    pending
      ? await intended(root, project)
      : before && current
        ? observe(before, current, saved)
        : saved
  );
  const provided = (await baseManifest(root)).dependencies ?? {};
  const { layer, refused } = settle(observed, base, provided);
  const due = asked || (!layer.error && !same(merge(base, layer), current));
  return {
    lock,
    changed: changed || pending,
    currentText,
    recordedBase,
    baseText,
    base,
    observed,
    layer,
    refused,
    due,
    kept,
  };
}

async function install(root, project, found, { start, report, certs }) {
  const { folder, state } = project;
  const { lock, changed, baseText, base, layer } = found;
  const plain = empty(layer);
  const wanted = plain ? baseText : json(merge(base, layer));
  const workspace =
    project.workspace && changed ? await source(project, 'pnpm-workspace.yaml') : null;
  await write(root, `${state}/${MARKER}`, json({ layer: found.observed }));
  await write(root, `${folder}/package.json`, wanted);
  if (changed || plain) await write(root, `${folder}/pnpm-lock.yaml`, lock);
  if (workspace !== null) await write(root, `${folder}/pnpm-workspace.yaml`, workspace);
  const to = base.dependencies?.[project.primary];
  const step = (progress) => report(to ? { ...progress, to } : progress);
  const kernel = await start();
  try {
    const error = plain ? null : await relaxed(kernel, root, project, step, to, lock, certs);
    if (!plain && !error) {
      await readable(kernel, `/${folder}`);
      return { wanted, error };
    }
    if (error) {
      await write(root, `${folder}/package.json`, baseText);
      await write(root, `${folder}/pnpm-lock.yaml`, lock);
    }
    await pnpm(kernel, `/${folder}`, step, to);
    await readable(kernel, `/${folder}`);
    return { wanted: error ? baseText : wanted, error };
  } finally {
    if (!start.shared) kernel.terminate();
  }
}

export async function normalize(root, project, start) {
  const { folder, state } = project;
  if ((await text(root, `${state}/pnpm-lock.yaml`)) === null) return false;
  if ((await text(root, `${state}/readable`)) !== null) return false;
  const kernel = await start();
  try {
    await readable(kernel, `/${folder}`);
  } finally {
    if (!start.shared) kernel.terminate();
  }
  await write(root, `${state}/readable`, '1\n');
  return true;
}

export async function apply(root, project, options = {}) {
  const { force = false, report = () => {} } = options;
  const { folder, state } = project;
  await normalize(root, project, options.start);
  const found = await inspect(root, project, force);
  if (!found) return false;
  const { layer, refused, baseText } = found;
  if (!found.due) {
    if (!found.kept) await write(root, `${state}/user.json`, json(layer));
    if (found.recordedBase === null) await write(root, `${state}/package.json`, baseText);
    seen.set(folder, found.currentText);
    return false;
  }
  const { wanted, error } = await install(root, project, found, { ...options, report });
  const kept = error ? { ...layer, error } : { add: layer.add, pin: layer.pin };
  if (!found.kept) await write(root, `${state}/user.json`, json(kept));
  await write(root, `${state}/package.json`, baseText);
  await write(root, `${state}/applied.json`, wanted);
  await write(root, `${state}/pnpm-lock.yaml`, found.lock);
  await write(root, `${state}/readable`, '1\n');
  await remove(root, `${state}/${MARKER}`);
  seen.set(folder, await text(root, `${folder}/package.json`));
  if (refused.length) options.refuse?.(refused, project);
  return true;
}

export async function edit(root, project, name = null) {
  const { folder, state } = project;
  const names = [name ?? []].flat();
  if (await unfinished(root, project)) {
    if (!names.length) return;
    throw Object.assign(new Error(PENDING(folder)), { plain: PENDING(folder), pending: true });
  }
  const paths = [`${state}/user.json`, `${state}/package.json`];
  const [user, recorded] = await Promise.all(paths.map((path) => stored(root, path)));
  if (user.lost || recorded.lost) {
    const plain = UNCHANGED(paths[user.lost ? 0 : 1]);
    throw Object.assign(new Error(plain), { plain, pending: true });
  }
  const layer = layerOf(user.value ?? {});
  const base = recorded.value ?? {};
  for (const one of names) {
    delete layer.add[one];
    delete layer.pin[one];
  }
  await write(root, `${state}/user.json`, json({ ...layer, pending: true }));
  await write(root, `${folder}/package.json`, json(merge(base, layer)));
}

export function change(project, name = null) {
  return navigator.locks.request(project.lock, async () =>
    edit(await navigator.storage.getDirectory(), project, name)
  );
}

export async function userRows(root, project) {
  const { id, folder, state } = project;
  const held = await unfinished(root, project);
  const saved = readLayer(await text(root, `${state}/user.json`));
  const layer = held ? { ...saved, error: PENDING(folder) } : saved;
  const offered = (undo) => (held ? ['retry'] : layer.error ? ['retry', undo] : [undo]);
  const base = entries(parse(await text(root, `${state}/package.json`)));
  const rows = [];
  const listed = (kind) => Object.entries(layer[kind]).filter(([, entry]) => usable(entry));
  for (const kind of ['pin', 'add']) {
    for (const [name, { spec }] of listed(kind)) {
      const installed = parse(await text(root, `${folder}/node_modules/${name}/package.json`));
      const undo = kind === 'pin' ? 'unpin' : 'remove';
      rows.push({
        id: `user:${id}:${name}`,
        package: name,
        label: name,
        description: installed?.description ?? `${kind === 'pin' ? 'Pinned' : 'Added'} with pnpm`,
        commands: [],
        origin: 'user',
        pin: {
          base: kind === 'pin' ? (base.get(name)?.spec ?? null) : null,
          range: spec,
          project: `/${folder}`,
        },
        state: layer.error ? 'failed' : 'installed',
        version: layer.error ? spec : (installed?.version ?? spec),
        offered: null,
        progress: null,
        error: layer.error ?? null,
        actions: offered(undo),
      });
    }
  }
  return rows;
}

export function forget() {
  seen.clear();
}
