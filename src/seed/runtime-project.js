import { PNPM_IDLE } from './limits.js';
import { FOLDER } from './runtimes.js';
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

export async function listed(root) {
  const deps = parse(await text(root, MANIFEST))?.dependencies;
  return deps && typeof deps === 'object' ? deps : {};
}

export async function runtimeVersion(root, name) {
  if (!Object.hasOwn(await listed(root), name)) return null;
  const found = parse(await text(root, `${FOLDER}/node_modules/${name}/package.json`));
  return found?.name === name && typeof found.version === 'string' ? found.version : null;
}

async function put(root, path, body) {
  if (body === null) await remove(root, path);
  else await write(root, path, body);
}

export async function changeRuntimes({ root, kernel, report, set, gate }) {
  const before = [await text(root, MANIFEST), await text(root, LOCK)];
  const back = () => Promise.all([put(root, MANIFEST, before[0]), put(root, LOCK, before[1])]);
  const deps = { ...(await listed(root)) };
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
