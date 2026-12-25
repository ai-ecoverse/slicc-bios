import { importers, stored } from './layer.js';
import { PNPM_IDLE } from './limits.js';
import { FOLDER, packages } from './runtimes.js';
import { pnpm, readable, remove, text, write } from './update.js';

export const WORKSPACE =
  "nodeLinker: hoisted\nautoInstallPeers: false\nminimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n";
const SAFE = ['--ignore-scripts', '--ignore-pnpmfile'];
export const RESOLVE = ['pnpm', 'install', '--lockfile-only', ...SAFE];
export const INSTALL = ['pnpm', 'install', '--frozen-lockfile', ...SAFE];
export const LIMIT = PNPM_IDLE;
const MANIFEST = `${FOLDER}/package.json`;
const LOCK = `${FOLDER}/pnpm-lock.yaml`;

const parse = (data) => {
  try {
    return JSON.parse(data ?? 'null');
  } catch {
    return null;
  }
};

export function manifest(dependencies) {
  const sorted = Object.fromEntries(
    Object.entries(dependencies).sort(([a], [b]) => (a < b ? -1 : 1))
  );
  return `${JSON.stringify({ name: 'slicc-runtimes', private: true, dependencies: sorted }, null, 2)}\n`;
}

const LOST = `SLICC can't read /${MANIFEST}, its list of installed runtimes, or tell from the runtimes themselves which are installed. So it changed nothing. Retry later.`;

const lost = () => Object.assign(new Error(LOST), { plain: LOST });

function locked(lock) {
  if (lock.includes('\0')) return null;
  if (/^importers:\n\n {2}\.: \{\}$/m.test(lock)) return {};
  return /^snapshots:$/m.test(lock) ? (importers(lock).dependencies ?? null) : null;
}

async function present(root) {
  const found = {};
  const needed = new Set();
  for (const name of await packages(root)) {
    const { value } = await stored(root, `${FOLDER}/node_modules/${name}/package.json`);
    if (value?.name !== name || typeof value.version !== 'string') throw lost();
    found[name] = value.version;
    for (const dependency of Object.keys(value.dependencies ?? {})) needed.add(dependency);
  }
  if (!Object.keys(found).length) throw lost();
  return Object.fromEntries(Object.entries(found).filter(([name]) => !needed.has(name)));
}

async function listed(root) {
  const list = await stored(root, MANIFEST);
  const deps = list.value?.dependencies;
  if (deps && typeof deps === 'object') return { deps, body: list.text };
  if (!list.lost && !list.value) return { deps: {}, body: null };
  const lock = await stored(root, LOCK);
  const rebuilt = locked(lock.text ?? '') ?? (await present(root));
  return { deps: rebuilt, body: manifest(rebuilt) };
}

export async function runtimeVersion(root, name) {
  const { deps } = await listed(root).catch(() => ({ deps: {} }));
  if (!Object.hasOwn(deps, name)) return null;
  const found = parse(await text(root, `${FOLDER}/node_modules/${name}/package.json`));
  return found?.name === name && typeof found.version === 'string' ? found.version : null;
}

async function put(root, path, body) {
  if (body === null) await remove(root, path);
  else await write(root, path, body);
}

export async function changeRuntimes({ root, kernel, report, set, gate }) {
  const list = await listed(root);
  const before = [list.body, await text(root, LOCK)];
  const back = () => Promise.all([put(root, MANIFEST, before[0]), put(root, LOCK, before[1])]);
  const deps = { ...list.deps };
  for (const [name, version] of Object.entries(set)) {
    if (version === null) delete deps[name];
    else deps[name] = version;
  }
  const run = (argv) => pnpm(kernel, `/${FOLDER}`, report, null, argv, true, LIMIT);
  let installing = false;
  try {
    await write(root, MANIFEST, manifest(deps));
    if ((await text(root, `${FOLDER}/pnpm-workspace.yaml`)) !== WORKSPACE)
      await write(root, `${FOLDER}/pnpm-workspace.yaml`, WORKSPACE);
    await run(RESOLVE);
    const refused = gate ? await gate((await text(root, LOCK)) ?? '') : null;
    if (refused) {
      await back();
      return refused;
    }
    installing = true;
    await run(INSTALL);
    await readable(kernel, `/${FOLDER}`);
    return null;
  } catch (error) {
    await back();
    if (installing && before[1] !== null) await run(INSTALL).catch(() => undefined);
    throw error;
  }
}
