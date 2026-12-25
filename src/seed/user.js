import { GUESTS_GID } from './guest-folders.js';
import { edit, entries, FIELDS, leave, readLayer, stored, unfinished } from './layer.js';
import { blamed, follow, outage, REPORTER } from './pnpm-events.js';
import { fence, makeDir, STORE, text, write } from './update.js';

export const folder = 'opt/user';
export const MODULES = `/${folder}/node_modules`;
export const LOCK = 'slicc-user-packages';
export const DROPPED =
  'SLICC now uses the versions it ships for the agent and its tools. To add your own packages, use /opt/user (Install / Update › Your packages).';
const UNINSTALLED = 'Not installed in /opt/user yet. Retry installs it.';
const HOME = '/var/lib/slicc/user/home';
const SYSTEM = '/usr/local/share/pnpm';
const HYGIENE = [
  '--ignore-scripts',
  '--ignore-pnpmfile',
  '--config.userconfig=/dev/null',
  `--config.store-dir=${SYSTEM}/store`,
];
const INSTALL = ['install', '--no-frozen-lockfile', '--config.optimistic-repeat-install=false'];
const OTHER_STORE = /ERR_PNPM_UNEXPECTED_STORE/;
const CLEAN = {
  HOME,
  XDG_CONFIG_HOME: `${HOME}/.config`,
  XDG_CACHE_HOME: `${HOME}/.cache`,
  PNPM_HOME: SYSTEM,
  PATH: `${SYSTEM}/bin:/usr/local/bin:/usr/bin:/bin`,
  NODE_OPTIONS: '',
  SLICC_WASM_BACKTRACE: '1',
};
const TOP = ['-path', `/${folder}`];
const CLOSED_TO_GUESTS = ['-gid', String(GUESTS_GID)];
const READABLE = [
  ...['find', `/${folder}`, '-maxdepth', '1'],
  ...['(', ...TOP, ...CLOSED_TO_GUESTS, '-exec', 'chmod', 'u=rwX,o=rX', '{}', ';', ')'],
  ...['-o', '(', ...TOP, '!', ...CLOSED_TO_GUESTS],
  ...['-exec', 'chmod', 'u=rwX,go=rX', '{}', ';', ')'],
  ...['-o', '(', '!', ...TOP, '!', '-type', 'l'],
  ...['-exec', 'chmod', '-R', 'u=rwX,go=rX', '{}', '+', ')'],
];
const REQUIRED = ['dependencies', 'devDependencies'];
const MANIFEST = {
  name: 'slicc-user-packages',
  private: true,
  description:
    'Your packages: skills, prompt templates, roles and commands for every user of SLICC. Root owns this project, and cones and scoops read it.',
  dependencies: {},
};

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const firstLine = (message) => message.split('\n')[0].trim();

const own = (name, { spec }) => spec === name || spec.startsWith(`${name}@`);

function reasonOf(failure, blame) {
  if (!blame?.absent) return firstLine(failure).replace(/^ERR_\w+ {2}/, '');
  return `the registry doesn't have ${blame.spec}${own(blame.name, blame) ? '' : ', which it needs'}`;
}

function unreached(failure) {
  const found = outage(failure);
  if (!found) return null;
  console.warn(`your packages: ${firstLine(failure)}`);
  const { status, code } = found;
  if (status) return `The package registry couldn't answer (${status}). Retry later.`;
  return `SLICC couldn't reach the package registry${code ? ` (${code})` : ''}. Retry, or check the network.`;
}

function explained(failure, names) {
  const away = unreached(failure);
  if (away) return { name: null, error: away, others: away };
  const blame = blamed(failure);
  if (blame && names.has(blame.name)) {
    const { name } = blame;
    const reason = reasonOf(failure, blame);
    return {
      name,
      reason,
      error: `SLICC couldn't install ${name}: ${reason}. Remove it, or Retry later.`,
      others: `Waits for ${name}, which SLICC couldn't install.`,
    };
  }
  const error = blame?.absent
    ? `The registry doesn't have ${blame.spec}, which one of your packages needs. Retry later.`
    : firstLine(failure);
  return { name: null, error, others: error };
}

const leftOut = (name, reason) =>
  reason === 'unsupported_platform'
    ? `pnpm left out ${name}, because it isn't made for SLICC's platform. It's optional, so your other packages don't need it.`
    : `pnpm left out ${name}, because it couldn't download it. It's optional, so your other packages don't need it. Retry later.`;

function parse(data) {
  try {
    return data === null ? null : JSON.parse(data);
  } catch {
    return null;
  }
}

export function droppedNotice() {
  return {
    id: 'pins-dropped',
    tone: 'info',
    title: 'Your pinned versions were removed',
    body: DROPPED,
    actions: [],
  };
}

const directory = (root, path) => makeDir(root, path);

export async function ensure(root) {
  const { text: manifest, lost } = await stored(root, `${folder}/package.json`);
  if (manifest === null && !lost) await write(root, `${folder}/package.json`, json(MANIFEST));
  await fence(root, `/${folder}`);
  await directory(root, HOME.slice(1));
}

export async function adopt(root, project, { move, strict }) {
  const nothing = { moved: [], pins: [], adds: [] };
  if (await unfinished(root, project)) return nothing;
  const paths = [`${project.state}/user.json`, `${folder}/package.json`];
  const [user, own] = await Promise.all(paths.map((path) => stored(root, path)));
  if (user.lost) leave(paths[0]);
  if (own.lost) leave(paths[1]);
  if (user.lost || own.lost) return nothing;
  const layer = readLayer(user.text);
  const added = Object.keys(layer.add);
  const moved = move ? added : [];
  const pins = strict ? Object.keys(layer.pin) : [];
  const adds = strict && !move ? added : [];
  if (moved.length) {
    const manifest = own.value ?? structuredClone(MANIFEST);
    const have = entries(manifest);
    for (const name of moved.filter((name) => !have.has(name))) {
      const { spec, field } = layer.add[name];
      const into = FIELDS.includes(field) ? field : 'dependencies';
      manifest[into] = { ...manifest[into], [name]: spec };
    }
    await write(root, `${folder}/package.json`, json(manifest));
  }
  const names = [...moved, ...pins, ...adds];
  if (names.length) await edit(root, project, names);
  return { moved, pins, adds };
}

export async function missing(root, fields = REQUIRED) {
  const manifest = parse(await text(root, `${folder}/package.json`)) ?? {};
  const out = [];
  for (const field of fields) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      if ((await text(root, `${folder}/node_modules/${name}/package.json`)) === null)
        out.push(name);
    }
  }
  return out;
}

function bins(manifest) {
  if (typeof manifest?.bin === 'string') return [manifest.name.split('/').pop()];
  return Object.keys(manifest?.bin ?? {});
}

export async function rows(
  root,
  { failure = null, unremoved = new Map(), skipped = new Map() } = {}
) {
  const manifest = parse(await text(root, `${folder}/package.json`));
  const out = [];
  for (const [name, { spec }] of entries(manifest)) {
    const installed = parse(await text(root, `${folder}/node_modules/${name}/package.json`));
    const shipped =
      (await text(root, `node_modules/${name}/package.json`)) !== null ||
      (await text(root, `opt/slicc/tools/node_modules/${name}/package.json`)) !== null;
    const failed = failure?.name === name;
    const error =
      unremoved.get(name) ??
      (failed
        ? failure.error
        : installed
          ? null
          : (skipped.get(name) ?? failure?.others ?? UNINSTALLED));
    out.push({
      id: `user:user:${name}`,
      package: name,
      label: name,
      description: installed?.description ?? 'Added with pnpm',
      commands: bins(installed),
      origin: 'user',
      pin: { base: null, range: spec, project: `/${folder}` },
      state: error ? 'failed' : 'installed',
      version: installed?.version ?? spec,
      offered: null,
      progress: null,
      error,
      actions: installed && !failed ? ['remove'] : ['retry', 'remove'],
      ...(shipped ? { warnings: [`SLICC ships its own ${name} and ignores this one.`] } : {}),
    });
  }
  return out;
}

export function createUserPackages({
  root,
  kernel,
  projects,
  strict,
  notices,
  locks = navigator.locks,
}) {
  let failure = null;
  const unremoved = new Map();
  const skipped = new Map();
  const blocked = new Set();
  const locked = (task) => locks.request(LOCK, task);
  const listed = async () =>
    new Set(entries(parse(await text(root, `${folder}/package.json`))).keys());
  const run = async (argv) => {
    const events = follow(`/${folder}`);
    const { status } = await kernel().run(argv, {
      cwd: `/${folder}`,
      env: CLEAN,
      collect: false,
      onStdout: events.stdout,
      onStderr: events.stderr,
    });
    const { failure, left } = events.end();
    if (status) throw new Error(failure || `${argv[0]} exited with ${status}`);
    for (const { name, reason } of left) skipped.set(name, leftOut(name, reason));
  };
  const pnpm = async (argv) => {
    await ensure(root);
    skipped.clear();
    await locks.request(STORE, () => run(['pnpm', ...argv, ...HYGIENE, REPORTER]));
    await run(READABLE);
  };
  const settled = () => {
    failure = null;
    unremoved.clear();
    blocked.clear();
  };
  async function install(fields = REQUIRED) {
    try {
      const kept = await locked(async () => {
        if ((await missing(root, fields)).length) await pnpm(INSTALL);
        else return (await missing(root, FIELDS)).includes(failure?.name);
      });
      if (!kept) settled();
    } catch (error) {
      failure = explained(error.message, await listed());
    }
  }
  async function remove(name) {
    try {
      await locked(async () => {
        const names = await listed();
        const also = [...blocked].filter((one) => one !== name && names.has(one));
        const argv = ['remove', name, ...also];
        await pnpm(argv).catch(async (error) => {
          if (!OTHER_STORE.test(error.message)) throw error;
          await pnpm(INSTALL);
          await pnpm(argv);
        });
      });
      settled();
    } catch (error) {
      const found = explained(error.message, await listed());
      if (found.name === null || found.name === name) {
        unremoved.set(name, found.error);
        return;
      }
      failure = found;
      blocked.add(name);
      unremoved.set(
        name,
        `Not removed yet, because SLICC couldn't install ${found.name}: ${found.reason}. Remove ${found.name}, and SLICC removes this too.`
      );
    }
  }
  return {
    rows: () => rows(root, { failure, unremoved, skipped }),
    async tidy() {
      await locked(() => ensure(root));
      const on = strict();
      let pins = 0;
      for (const [id, project] of Object.entries(projects)) {
        const found = await locks.request(project.lock, () =>
          locked(() => adopt(root, project, { move: id === 'agent', strict: on }))
        );
        pins += found.pins.length + found.adds.length;
      }
      if (pins) notices.show(droppedNotice(), () => {});
      await install();
    },
    async act(name, action) {
      if (action !== 'retry') return remove(name);
      unremoved.clear();
      blocked.clear();
      return install(FIELDS);
    },
  };
}
