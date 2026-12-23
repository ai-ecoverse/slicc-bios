import { PNPM_IDLE } from './limits.js';
import { compare, installedLock, refusal } from './packages.js';
import { BIOS } from './site.js';
import { executable, fetchText, installer, pnpm, readable, remove, text, write } from './update.js';

export const FOLDER = 'opt/slicc/tools';
export const MODULES = `/${FOLDER}/node_modules`;
export const PENDING = 'opt/slicc/pending';
export const PENDING_MODULES = `/${PENDING}/node_modules`;
const SHIMS = `${PENDING}/node_modules/slicc-pending-tools`;
const SHIMMED = /^[A-Za-z0-9][\w.+-]*$/;
export const CAP = 2 * 60 * 1000;
export const AGAIN = [30, 60, 120, 180, 210].map((seconds) => seconds * 1000);
export const idleLimit = () => PNPM_IDLE;
export const RETIRE = 30 * 1000;
export const NOTE = 'SLICC installs it after boot, at the newest version that passes its checks.';
const deployed = new URL('packages/', BIOS);
export const WORKSPACE =
  "autoInstallPeers: false\nminimumReleaseAgeExclude:\n  - '@ai-ecoverse/*'\n";
const SAFE = ['--ignore-scripts', '--ignore-pnpmfile'];
export const RESOLVE = ['pnpm', 'install', '--lockfile-only', ...SAFE];
export const INSTALL = ['pnpm', 'install', '--frozen-lockfile', ...SAFE];
export const TZDATA = '@ai-ecoverse/tzdata';
export const ZONES = `${MODULES}/${TZDATA}/share/zoneinfo`;
export const ZONEINFO = '/usr/share/zoneinfo';
export const LOCALTIME = '/etc/localtime';
export const LINK_ZONES = [
  'umask 022',
  'data=$1 z=$2 l=$3',
  'if [ -L "$z" ]; then',
  '  [ -e "$z" ] || [ "$(readlink "$z")" = "$data" ] || { rm -f -- "$z" && ln -s -- "$data" "$z"; } || exit',
  'elif [ ! -e "$z" ]; then',
  '  mkdir -p -- "${z%/*}" && ln -s -- "$data" "$z" || exit',
  'fi',
  'zone=${TZ#:}',
  'case "$zone" in ""|/*|*[!A-Za-z0-9/_+-]*) zone=UTC ;; esac',
  '[ -f "$z/$zone" ] || zone=UTC',
  'want=$z/$zone',
  'if [ -L "$l" ]; then',
  '  now=$(readlink "$l")',
  '  [ "$now" = "$want" ] && exit 0',
  '  case "$now" in "$z"/*) ;; *) [ -e "$l" ] && exit 0 ;; esac',
  'elif [ -e "$l" ]; then',
  '  exit 0',
  'fi',
  'mkdir -p -- "${l%/*}" && ln -sfn -- "$want" "$l"',
].join('\n');
const MANIFEST = `${FOLDER}/package.json`;
const LOCK = `${FOLDER}/pnpm-lock.yaml`;

export async function loadTools(from = deployed, scope = globalThis) {
  if (scope.sliccTools === false) return [];
  const listed = JSON.parse(await fetchText('tools.json', from));
  return Object.entries(listed).map(([name, entry]) => ({
    id: entry.id,
    label: entry.label,
    package: name,
    first: entry.first === true,
    commands: entry.commands ?? [],
    requires: [],
  }));
}

const parse = (data) => {
  try {
    return JSON.parse(data ?? 'null');
  } catch {
    return null;
  }
};

async function versionAt(root, path) {
  return parse(await text(root, `${path}/package.json`))?.version ?? null;
}

export async function present(root, entries) {
  const found = new Map();
  for (const entry of entries) {
    const tools = await versionAt(root, `${FOLDER}/node_modules/${entry.package}`);
    const old = await versionAt(root, `node_modules/${entry.package}`);
    found.set(entry.package, { tools, old });
  }
  return found;
}

export async function missing(root, entries) {
  const have = await present(root, entries);
  return entries.some((entry) => {
    const { tools, old } = have.get(entry.package);
    return !tools && !old;
  });
}

const INSTALLING = 'SLICC is still installing it; Install / Update shows its progress';
const MISSING = "SLICC couldn't get it yet; Install / Update shows why";

export function shim(name, why = INSTALLING) {
  return `#!/bin/sh\necho "${name}: ${why}" >&2\nexit 127\n`;
}

export function target(offer, { tools, old }) {
  const have = tools ?? old;
  const offered = offer && !offer.withheld ? offer.version : null;
  if (!offered) return tools;
  if (!have) return offered;
  return compare(offered, have) > 0 ? offered : have;
}

function manifest(dependencies) {
  const sorted = Object.fromEntries(
    Object.entries(dependencies).sort(([a], [b]) => (a < b ? -1 : 1))
  );
  return `${JSON.stringify({ name: 'slicc-tools', private: true, dependencies: sorted }, null, 2)}\n`;
}

export function row(entry, { version, offer, state, error, log }) {
  const offered = offer && !offer.withheld ? offer.version : null;
  const outdated = Boolean(version && offered && compare(offered, version) > 0);
  const idle = state === 'installed' || state === 'available';
  const settledState = version ? (outdated ? 'outdated' : 'installed') : 'available';
  const now = idle ? settledState : state;
  return {
    id: `tools:${entry.id}`,
    package: entry.package,
    label: entry.label,
    description: offer?.description ?? '',
    commands: offer?.commands ?? [],
    requires: [],
    notes: [NOTE],
    preinstalled: true,
    state: now,
    version,
    offered: offered ?? version,
    ...(offer?.size ? { size: offer.size, unpacked: true } : {}),
    ...(offer?.withheld ? { withheld: offer.withheld } : {}),
    ...(offer?.newer ? { newer: offer.newer } : {}),
    ...(offer === null ? { registry: 'unreachable' } : {}),
    progress: null,
    error: error ?? null,
    ...(log ? { log } : {}),
    actions: now === 'failed' ? ['retry'] : now === 'outdated' ? ['update'] : [],
  };
}

export function graph(lock) {
  const needs = new Map();
  const at = lock.indexOf('\nsnapshots:\n');
  if (at < 0) return needs;
  let current = null;
  for (const line of lock.slice(at + 12).split('\n')) {
    const top = /^ {2}'?([^'\s][^']*?)'?:(?: \{\})?$/.exec(line);
    if (top) {
      current = top[1].replace(/\(.*$/, '');
      needs.set(current, []);
      continue;
    }
    const dep = /^ {6}'?(@?[^'\s:]+)'?: '?([^'\s(]+)/.exec(line);
    if (dep && current) needs.get(current).push(`${dep[1]}@${dep[2]}`);
  }
  return needs;
}

export function reach(needs, key) {
  const seen = new Set([key]);
  const todo = [key];
  while (todo.length)
    for (const next of needs.get(todo.pop()) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        todo.push(next);
      }
  return seen;
}

async function put(root, path, body) {
  if (body === null) await remove(root, path);
  else await write(root, path, body);
}

async function installTools({ root, kernel, npm }, wanted, batch) {
  const before = [await text(root, MANIFEST), await text(root, LOCK)];
  const back = () => Promise.all([put(root, MANIFEST, before[0]), put(root, LOCK, before[1])]);
  await write(root, MANIFEST, manifest(wanted));
  if ((await text(root, `${FOLDER}/pnpm-workspace.yaml`)) !== WORKSPACE)
    await write(root, `${FOLDER}/pnpm-workspace.yaml`, WORKSPACE);
  let log = '';
  const run = (argv) =>
    pnpm(
      kernel,
      `/${FOLDER}`,
      (step) => {
        log = step.log ?? log;
      },
      null,
      argv,
      true,
      idleLimit()
    ).catch((error) => {
      throw Object.assign(error, { log: error.log ?? log });
    });
  try {
    await run(RESOLVE);
    const lockText = (await text(root, LOCK)) ?? '';
    const lock = installedLock(lockText);
    const tops = new Set(Object.entries(wanted).map(([name, version]) => `${name}@${version}`));
    const verdicts = await npm.judged(lock, tops);
    const bad = [...verdicts].filter(([, why]) => why);
    const needs = graph(lockText);
    const refused = new Map();
    const covered = new Set();
    for (const entry of batch) {
      if (!Object.hasOwn(wanted, entry.package)) continue;
      const key = `${entry.package}@${wanted[entry.package]}`;
      const tree = reach(needs, key);
      const hit = [...tree].find((one) => verdicts.get(one));
      if (!lock.has(key)) refused.set(entry.package, { why: `pnpm didn't resolve ${key}` });
      else if (hit) refused.set(entry.package, verdicts.get(hit));
      if (refused.has(entry.package)) for (const one of tree) covered.add(one);
    }
    const stray = bad.find(([one]) => !covered.has(one));
    if (stray) {
      await back();
      throw new Error(`${stray[0]} fails the checks: ${stray[1].why}`);
    }
    if (refused.size) {
      await back();
      return refused;
    }
    await run(INSTALL);
    return refused;
  } catch (error) {
    await back();
    throw error;
  }
}

function createPlaceholders({ root, kernel, lookup }) {
  let shown = new Map();

  const said = (missing, tried) =>
    new Map(
      missing.flatMap((entry) =>
        lookup
          .commands(entry)
          .map((name) => [name, tried.has(entry.package) ? MISSING : INSTALLING])
      )
    );

  async function clear() {
    shown = new Map();
    await remove(root, PENDING);
  }

  async function show(missing, tried) {
    const wanted = said(missing, tried);
    if (!wanted.size) return shown.size ? clear() : undefined;
    const changed = [...wanted].filter(([name, why]) => shown.get(name) !== why);
    const dropped = [...shown.keys()].filter((name) => !wanted.has(name));
    if (!changed.length && !dropped.length) return;
    for (const [name, why] of changed) await write(root, `${SHIMS}/bin/${name}`, shim(name, why));
    if (changed.length) await executable(kernel, `/${SHIMS}/bin`);
    const bin = Object.fromEntries([...wanted.keys()].map((name) => [name, `bin/${name}`]));
    const manifest = { name: 'slicc-pending-tools', version: '0.0.0', private: true, bin };
    await write(root, `${SHIMS}/package.json`, `${JSON.stringify(manifest, null, 2)}\n`);
    for (const name of dropped) await remove(root, `${SHIMS}/bin/${name}`);
    shown = new Map(wanted);
  }

  return { clear, show };
}

const warn = (error) => {
  console.warn(`tools: ${error.message}`);
};

export async function linkZones(kernel) {
  const argv = ['bash', '-c', LINK_ZONES, 'zoneinfo', ZONES, ZONEINFO, LOCALTIME];
  const { status, stderr } = await kernel.run(argv, { cwd: '/' });
  if (status) throw new Error(`time zones: ${stderr.trim() || `exited with ${status}`}`);
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const failure = (entry, error) => ({
  state: 'failed',
  error: `Couldn't install ${entry.label}: pnpm stopped with an error, shown in the install log. Retry.`,
  log: [error.log, error.message].filter(Boolean).join('\n'),
});

function signal() {
  let done;
  const promise = new Promise((resolve) => {
    done = resolve;
  });
  return { promise, done };
}

function capped(pending, ms) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve('late'), ms);
  });
  return Promise.race([pending.then(() => 'settled'), late]).finally(() => clearTimeout(timer));
}

async function answered(retiring, patience) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("the installer didn't answer retire")), patience);
  });
  await Promise.race([retiring, late])
    .catch(warn)
    .finally(() => clearTimeout(timer));
}

function createLookup(npm) {
  const verdicts = new Map();
  const offers = new Map();
  const primed = new Map();
  const troubles = new Map();

  async function ask(entry) {
    try {
      const offer = await npm.offer(entry, verdicts);
      troubles.delete(entry.package);
      return offer;
    } catch (error) {
      troubles.set(entry.package, error.message.split('\n')[0]);
      return null;
    }
  }

  const all = (batch, one, into) =>
    Promise.all(batch.map(one)).then((found) => {
      for (const [i, entry] of batch.entries()) into.set(entry.package, found[i]);
    });

  return {
    prime: (batch) => all(batch, ask, primed),
    look: (batch) =>
      all(
        batch,
        (entry) => {
          if (!primed.has(entry.package)) return ask(entry);
          const offer = primed.get(entry.package);
          primed.delete(entry.package);
          return offer;
        },
        offers
      ),
    offer: (entry) => offers.get(entry.package),
    offers(entry) {
      const offer = offers.get(entry.package);
      return Boolean(offer?.version && !offer.withheld);
    },
    commands(entry) {
      const offer = offers.get(entry.package) ?? primed.get(entry.package);
      const names = offer?.commands?.length ? offer.commands : (entry.commands ?? []);
      return names.filter((name) => SHIMMED.test(name));
    },
    why(entry) {
      const offer = offers.get(entry.package);
      if (offer?.withheld) return refusal({ why: offer.withheld }, entry.label, null);
      const trouble = troubles.get(entry.package);
      return `Couldn't reach npm for ${entry.label}'s version${trouble ? ` (${trouble})` : ''}. Retry.`;
    },
  };
}

function explain(missing, { states, lookup }) {
  for (const entry of missing.filter((one) => !lookup.offers(one)))
    states.set(entry.package, { state: 'failed', error: lookup.why(entry) });
  for (const entry of missing.filter((one) => states.has(one.package))) {
    const { error, log } = states.get(entry.package);
    const last = log?.trim().split('\n').at(-1);
    console.warn(`tools: ${entry.label} isn't installed: ${error}${last ? ` ${last}` : ''}`);
  }
}

function blamedLast(batch, states) {
  const rank = ({ package: name }) => {
    if (!states.has(name)) return 0;
    return states.get(name).log?.includes(`/${name}/-/`) ? 2 : 1;
  };
  return [...batch].sort((a, b) => rank(a) - rank(b));
}

async function lookAgain({ again, sleep, locks, left, round }) {
  for (const wait of again) {
    if (!(await left()).length) return;
    await sleep(wait);
    await locks
      .request('slicc-tools', async () => {
        const batch = await left();
        if (batch.length) await round(batch);
      })
      .catch(warn);
  }
}

function createRounds({
  root,
  kernel,
  npm,
  entries,
  retire,
  patience,
  states,
  lookup,
  have,
  changed,
}) {
  const tried = new Set();
  const broken = new Set();
  const placeholders = createPlaceholders({ root, kernel, lookup });
  const mark = (list, state) => {
    for (const entry of list) states.set(entry.package, state);
    changed();
  };

  const install = (wanted, batch) => installTools({ root, kernel, npm }, wanted, batch);

  const absent = (entry) => {
    const at = have.found.get(entry.package);
    return !at?.tools && !at?.old;
  };

  const placehold = () => placeholders.show(entries.filter(absent), tried);

  async function prime() {
    await placeholders.clear();
    have.found = await present(root, entries);
    const waiting = entries.filter(absent);
    await lookup.prime(waiting);
    await placehold();
  }

  async function plan(batch) {
    const current = parse(await text(root, `${FOLDER}/package.json`))?.dependencies ?? {};
    const wanted = { ...current };
    const moving = [];
    for (const entry of batch) {
      const at = have.found.get(entry.package);
      const to = target(lookup.offer(entry), at);
      if (!to || to === at.tools) continue;
      wanted[entry.package] = to;
      moving.push(entry);
    }
    return { current, wanted, moving };
  }

  async function attempt({ current, wanted, moving }) {
    const refused = await install(wanted, moving);
    if (!refused.size) return refused;
    for (const name of refused.keys()) {
      if (Object.hasOwn(current, name)) wanted[name] = current[name];
      else delete wanted[name];
    }
    const again = await install(
      wanted,
      moving.filter((entry) => !refused.has(entry.package))
    );
    if (again.size) throw new Error(`${[...again.keys()].join(', ')} still fail the checks`);
    return refused;
  }

  async function settleRows(moving, refused) {
    have.found = await present(root, entries);
    for (const entry of moving) {
      const why = refused.get(entry.package);
      const at = have.found.get(entry.package);
      const previous = at.tools ?? at.old;
      states.set(
        entry.package,
        why
          ? { state: 'failed', error: refusal(why, entry.label, previous) }
          : { state: 'installed' }
      );
    }
    const done = moving
      .filter((entry) => !refused.has(entry.package) && have.found.get(entry.package).old)
      .map((entry) => entry.package);
    if (!done.length) return;
    for (const name of done) await remove(root, `node_modules/${name}`);
    await answered(retire(done), patience);
    have.found = await present(root, entries);
  }

  async function move(batch) {
    const planned = await plan(batch);
    const { moving } = planned;
    if (!moving.length) {
      for (const entry of batch) states.set(entry.package, { state: 'installed' });
      return [];
    }
    mark(moving, { state: 'installing' });
    try {
      const refused = await attempt(planned);
      await readable(kernel, `/${FOLDER}`);
      await settleRows(moving, refused);
      for (const entry of moving) broken.delete(entry.package);
    } catch (error) {
      for (const entry of moving) {
        states.set(entry.package, failure(entry, error));
        broken.add(entry.package);
      }
      have.found = await present(root, entries);
    }
    return moving;
  }

  async function round(batch, until = 0) {
    try {
      have.found = await present(root, entries);
      await lookup.look(batch);
      const stuck = (entry) => broken.has(entry.package) && absent(entry);
      const alone = batch.filter(stuck);
      const together = batch.filter((entry) => !stuck(entry));
      const moving = together.length ? await move(together) : [];
      const again = moving.length > 1 ? moving.filter(stuck) : [];
      const queue = blamedLast([...alone, ...again], states);
      const late = (entry) => again.includes(entry) && Date.now() >= until;
      let failures = 0;
      while (queue.length && failures < 2 && !late(queue[0])) {
        const entry = queue.shift();
        moving.push(...(await move([entry])));
        failures = stuck(entry) ? failures + 1 : 0;
      }
      if (moving.length) await linkZones(kernel).catch(warn);
      explain(batch.filter(absent), { states, lookup });
      changed();
      return failures < 2 ? queue : [];
    } finally {
      for (const entry of batch) tried.add(entry.package);
      await placehold().catch(warn);
    }
  }

  return { absent, prime, round };
}

export function createTools({
  root,
  kernel,
  npm,
  entries,
  emit = () => {},
  retire = (names) => installer('retire', { names }),
  patience = RETIRE,
  locks = navigator.locks,
  cap = CAP,
  hold = Promise.resolve(),
  again = AGAIN,
  sleep = pause,
}) {
  const lookup = createLookup(npm);
  const states = new Map();
  const have = { found: new Map() };
  let running = null;
  let essentials = null;

  const rows = () =>
    entries.map((entry) => {
      const at = have.found.get(entry.package) ?? {};
      return row(entry, {
        version: at.tools ?? at.old ?? null,
        offer: lookup.offer(entry),
        ...(states.get(entry.package) ?? { state: 'installed' }),
      });
    });
  const changed = () => emit(rows());

  const { absent, prime, round } = createRounds({
    root,
    kernel,
    npm,
    entries,
    retire,
    patience,
    states,
    lookup,
    have,
    changed,
  });

  async function left() {
    have.found = await present(root, entries);
    return entries.filter(absent);
  }

  function settle() {
    if (running) return running;
    const opening = essentials === null;
    const half = signal();
    running = locks
      .request('slicc-tools', async () => {
        const until = opening ? Date.now() + cap : 0;
        if (opening) await linkZones(kernel).catch(warn);
        if (opening) await prime().catch(warn);
        const late = await round(
          entries.filter((entry) => entry.first),
          until
        );
        half.done();
        if (opening) await capped(hold, cap);
        await round(entries.filter((entry) => !entry.first || late.includes(entry)));
      })
      .finally(() => {
        half.done();
        running = null;
      });
    if (opening) {
      essentials = half.promise;
      const next = () => lookAgain({ again, sleep, locks, left, round });
      void running.then(next, next).catch(warn);
    }
    return running;
  }

  async function settled(ms = cap) {
    if (essentials === null) settle().catch(warn);
    if (!(await missing(root, entries))) return 'present';
    return capped(essentials, ms);
  }

  async function act(id, action) {
    const entry = entries.find((one) => `tools:${one.id}` === id);
    if (!entry) throw new Error(`${id} is not one of SLICC's tools`);
    if (!['retry', 'update'].includes(action)) throw new Error(`${entry.label} can't ${action}`);
    states.delete(entry.package);
    await settle();
    const state = states.get(entry.package);
    if (state?.state === 'failed') throw new Error(state.error);
  }

  async function refresh() {
    have.found = await present(root, entries);
    changed();
  }

  return { rows, settle, settled, act, refresh };
}
