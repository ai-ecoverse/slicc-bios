import { provenance, REGISTRY } from './beta.js';
import { RESERVED } from './guests.js';
import {
  folder,
  installProject,
  loadProject,
  movePth,
  normalizeProject,
  projectBehind,
  projectVersion,
  receipt,
  removeProject,
} from './projects.js';
import { changeRuntimes, runtimeVersion } from './runtime-project.js';
import { FOLDER as RUNTIMES, installed as runtimesIn } from './runtimes.js';
import { compare, satisfies } from './semver.js';
import { BIOS } from './site.js';
import { linkSkills, unlinkSkills } from './skills.js';
import { fetchText, pnpm, pnpmAs, text, write } from './update.js';

export { compare };

const deployed = new URL('packages/optional/', BIOS);
export const GLOBAL = 'home/.local/share/pnpm/global/v11';
const HOME = /^\/[^\0]*[^/]$/;
export const LISTING = 'etc/slicc/optional.json';
const RUNNING = { install: 'installing', update: 'updating', remove: 'removing' };
const LOCKED =
  /^ {2}'?((?:@[^/\s]+\/)?[^@'\s]+)@([^'(\s]+)'?:\n {4}resolution: \{integrity: ([^,}\s]+)/gm;

export const RETIRED = 'No longer offered. Remove it, or keep using it as it is.';
export const MOVED = 'var/lib/slicc/optional/moved';

const COMMAND = /^[A-Za-z0-9][\w.+-]*$/;
const UNSHADOW =
  'b=$1; o=$2; l=$3; shift 3; s=0; for n in "$@"; do f="$b/$n"; [ -e "$f" ] || [ -L "$f" ] || continue; [ "$(readlink "$f" 2>/dev/null)" = "/usr/bin/$n" ] && continue; case "$(readlink -f "$f" 2>/dev/null)" in *"$o"*) ;; *) grep -qsF -- "$o" "$f" || continue ;; esac; if [ "$l" = link ]; then t="$b/.$n.slicc"; rm -f -- "$t"; ln -s -- "/usr/bin/$n" "$t" && mv -f -- "$t" "$f"; if [ "$(readlink "$f" 2>/dev/null)" != "/usr/bin/$n" ]; then rm -f -- "$t"; s=1; continue; fi; : > "$b/.$n.slicc-link"; else rm -f -- "$f" || { s=1; continue; }; [ -e "$f" ] || [ -L "$f" ] && continue; fi; echo "$n"; done; exit $s';
const DANGLING =
  'b=$1; shift; for m in "$b"/.*.slicc-link; do [ -e "$m" ] || continue; n=${m##*/.}; n=${n%.slicc-link}; f="$b/$n"; case " $* " in *" $n "*) continue ;; esac; if [ -L "$f" ] && [ "$(readlink "$f")" = "/usr/bin/$n" ]; then [ -e "$f" ] && continue; rm -f -- "$f" || exit 1; echo "$n"; fi; rm -f -- "$m"; done';

export const MISMATCH =
  "This version doesn't match the tested build, so it was removed again. Retry later.";
export const kept = (user, version) =>
  `This version doesn't match the tested build, so ${user} keeps ${version}. Retry later.`;
export function foreign(entry, action, installed, owned) {
  if (action !== 'remove' || installed.has(entry.package) || !owned.has(entry.package)) return null;
  const users = owned.get(entry.package).map(({ user }) => user);
  return `${entry.label} is installed for ${users.join(' and ')} with pnpm. Remove it there with pnpm remove -g.`;
}
const LOGIN = /^[a-z_][a-z0-9_.-]*$/;
const OWN = /^\/home\/(?!\.\.?$)[^/]+$/;
const USER_FLAGS = [
  '--ignore-scripts',
  '--ignore-pnpmfile',
  '--config.verify-store-integrity=true',
  '--config.minimum-release-age=0',
];

const addGlobal = (name, version) => [
  'pnpm',
  'add',
  '-g',
  `${name}@${version}`,
  '--config.auto-install-peers=false',
  '--config.strict-peer-dependencies=false',
  '--config.minimum-release-age-exclude=@ai-ecoverse/*',
];

const PACKAGE = /^ {2}'?((?:@[^/\s]+\/)?[^@'\s]+)@([^'(\s]+?)(?:\([^\n]*\))?'?:$/gm;

export function installedLock(text) {
  const found = locked(text);
  const at = text.indexOf('\npackages:\n');
  const end = text.indexOf('\nsnapshots:\n', at);
  const block = at < 0 ? '' : text.slice(at, end < 0 ? text.length : end);
  for (const [, name, version] of block.matchAll(PACKAGE)) {
    const key = `${name}@${version}`;
    if (!found.has(key)) found.set(key, null);
  }
  return found;
}

export function locked(lock) {
  return new Map(
    [...lock.matchAll(LOCKED)].map(([, name, version, integrity]) => [
      `${name}@${version}`,
      integrity,
    ])
  );
}

export const CACHE = 'var/lib/slicc/optional/npm.json';
export const LIVE_EXCEPTIONS =
  'https://raw.githubusercontent.com/ai-ecoverse/homescoop/main/certification-exceptions.json';
export const HOMESCOOP = {
  repo: 'ai-ecoverse/homescoop',
  workflow: ['.github/workflows/ladder-build.yml', '.github/workflows/publish.yml'],
};
export const TIMEOUT = 15000;
const OURS = /^@ai-ecoverse\/[a-z0-9][\w.-]*$/;
const HOMESCOOPED = /^@ai-ecoverse\/(?:wasm|wasi|wasix|py)-/;
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const INTEGRITY = /^sha512-[A-Za-z0-9+/]+={0,2}$/;
const ABBREVIATED = 'application/vnd.npm.install-v1+json';
const MAIN = ['refs/heads/main'];
export const WALK = 5;
export const UNFIT = 20;
export const PLACEHOLDER = '0.0.0';
const ENTRY_KEYS = new Set([
  'package',
  'versions',
  'range',
  'verdict',
  'requires',
  'issue',
  'ruling',
  'security',
]);

const short = (name) => name.replace(/^@ai-ecoverse\//, '');
export const nameOf = (key) => key.slice(0, key.lastIndexOf('@'));
const versionOf = (key) => key.slice(key.lastIndexOf('@') + 1);
const no = (why, drift = false) => (drift ? { why, drift } : { why });

export function worded(range) {
  const at = String(range)
    .trim()
    .match(/^>=\s*v?(\S+)$/);
  return at ? `${at[1]} or newer` : String(range).trim();
}

export function within(version, range) {
  return EXACT.test(version) && satisfies(version.split('-')[0], range);
}

export function commandsOf(doc, helpers = []) {
  return Object.entries(doc?.slicc?.commands ?? {})
    .filter(([name, spec]) => COMMAND.test(name) && !spec?.helper && !helpers.includes(name))
    .map(([name]) => name);
}

export const RETRIES = [500, 1500];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const gaveUp = (error) => error?.name === 'TimeoutError' || error?.name === 'AbortError';

async function json(fetcher, url, init = {}, { waits = [], sleep = pause } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const again = attempt < waits.length;
    let response;
    try {
      response = await fetcher(url, {
        cache: 'no-cache',
        signal: AbortSignal.timeout(TIMEOUT),
        ...init,
      });
    } catch (error) {
      if (!again || gaveUp(error)) throw error;
      await sleep(waits[attempt]);
      continue;
    }
    if (response.status === 404) return null;
    if (response.ok) return response.json();
    if (response.status < 500 || !again) throw new Error(`${response.status} for ${url}`);
    await sleep(waits[attempt]);
  }
}

export function registry(
  fetcher = (url, init) => fetch(url, init),
  { waits = RETRIES, sleep = pause } = {}
) {
  const memo = new Map();
  const once = (url, init) => {
    if (!memo.has(url)) {
      const pending = json(fetcher, url, init, { waits, sleep });
      memo.set(url, pending);
      pending.catch(() => memo.delete(url));
    }
    return memo.get(url);
  };
  const at = (name, version) => `${REGISTRY}${name}/${encodeURIComponent(version)}`;
  const latest = async (name) => {
    const doc = await once(`${REGISTRY}${name}/latest`);
    if (typeof doc?.version === 'string' && !memo.has(at(name, doc.version)))
      memo.set(at(name, doc.version), Promise.resolve(doc));
    return doc;
  };
  return {
    version: (name, version) => once(at(name, version)),
    latest,
    packument: (name) => once(`${REGISTRY}${name}`, { headers: { accept: ABBREVIATED } }),
    attest: (url, init) => fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) }),
    retries: { sleep },
    exceptions: () => json(fetcher, LIVE_EXCEPTIONS),
  };
}

function invalidEntry(entry) {
  if (!entry || typeof entry !== 'object') return true;
  if (Object.keys(entry).some((key) => !ENTRY_KEYS.has(key))) return true;
  if (typeof entry.package !== 'string' || 'versions' in entry === 'range' in entry) return true;
  if ('versions' in entry && !entry.versions?.every?.((v) => typeof v === 'string')) return true;
  if ('range' in entry && typeof entry.range !== 'string') return true;
  if (!['fail', 'requires'].includes(entry.verdict)) return true;
  if ('security' in entry && (entry.verdict !== 'fail' || typeof entry.security !== 'string'))
    return true;
  if (entry.verdict !== 'requires') return false;
  return typeof entry.requires !== 'object' || !Object.keys(entry.requires ?? {}).length;
}

export function exceptionsOf(file) {
  if (file?.schema !== 1 || !Array.isArray(file.entries)) return null;
  if (Object.keys(file).some((key) => key !== 'schema' && key !== 'entries')) return null;
  return file.entries.some(invalidEntry) ? null : file.entries;
}

export async function loadExceptions(bundled, npm) {
  const own = exceptionsOf(bundled);
  if (!own) throw new Error("bios's copy of homescoop's certification exceptions isn't schema 1");
  const live = await npm
    .exceptions()
    .then(exceptionsOf)
    .catch(() => null);
  return [...own, ...(live ?? [])];
}

const covers = (entry, name, version) =>
  entry.package === name &&
  (entry.versions ? entry.versions.includes(version) : satisfies(version, entry.range));

export function ruled(exceptions, name, version, pins) {
  for (const entry of exceptions) {
    if (!covers(entry, name, version)) continue;
    const ref = entry.issue ? ` (${entry.issue})` : '';
    if (entry.security) return `${short(name)} ${version} has a known security problem${ref}`;
    if (entry.verdict === 'fail') return `${short(name)} ${version} was withdrawn${ref}`;
    for (const [dep, range] of Object.entries(entry.requires)) {
      const have = [...pins].filter((key) => nameOf(key) === dep).map(versionOf);
      if (!have.length || !have.every((at) => satisfies(at, range)))
        return `${short(name)} ${version} needs ${short(dep)} ${worded(range)}${ref}`;
    }
  }
  return null;
}

export function fits(doc, have) {
  const wants = { ...doc.peerDependencies };
  if (doc.engines?.['slicc-kernel']) wants[KERNEL] = doc.engines['slicc-kernel'];
  for (const [name, range] of Object.entries(wants)) {
    const at = Object.hasOwn(have, name) ? have[name] : null;
    if (at && !satisfies(at, range)) return `needs ${short(name)} ${worded(range)}`;
  }
  return null;
}

export function sourceOf(name, sources) {
  if (Object.hasOwn(sources, name)) return sources[name];
  return HOMESCOOPED.test(name) ? HOMESCOOP : null;
}

const OUTSIDE = (it) => `${it} didn't come from SLICC's own build`;
const PROVENANCE = {
  'no integrity': (it) => `npm lists no checksum for ${it}`,
  'no provenance': (it) => `npm has no record of where ${it} was built`,
  'its provenance doesn’t match this release': OUTSIDE,
  'built outside the release workflow': OUTSIDE,
};

export const deprecation = (name, version, doc) =>
  doc?.deprecated ? `${short(name)} ${version} is deprecated on npm: ${doc.deprecated}` : null;

async function withdrawn(name, version, ctx) {
  if (!OURS.test(name) || ctx.shipped?.has(`${name}@${version}`)) return null;
  const doc = await ctx.npm.version(name, version);
  if (!doc) return `npm doesn't have ${short(name)} ${version}`;
  return deprecation(name, version, doc);
}

async function published(name, version, doc, source, ctx) {
  const it = `${short(name)} ${version}`;
  const memo = `${name}@${version} ${doc.dist.integrity}`;
  if (ctx.verdicts?.has(memo)) return ctx.verdicts.get(memo);
  const repository = `https://github.com/${source.repo}`;
  const found = await provenance(
    doc,
    { name, repository, workflow: source.workflow, refs: MAIN },
    ctx.npm.attest,
    ctx.npm.retries
  );
  const subject = ctx.dep ? `its ${it}` : 'it';
  const why = found && (PROVENANCE[found]?.(subject) ?? `${it}: ${found}`);
  if (!why) ctx.verdicts?.set(memo, null);
  return why;
}

export async function judge(key, integrity, ctx) {
  const name = nameOf(key);
  const version = versionOf(key);
  if (!integrity) return no(`${key} isn't a registry tarball with an integrity`);
  if (ctx.base.get(key) === integrity) {
    const gone = await withdrawn(name, version, ctx);
    if (gone) return no(gone);
    const why = ruled(ctx.exceptions, name, version, ctx.pins ?? []);
    return why ? no(why) : null;
  }
  if (!OURS.test(name)) return no(`${key} isn't one of SLICC's own packages`);
  const doc = await ctx.npm.version(name, version);
  if (!doc) return no(`npm doesn't have ${short(name)} ${version}`);
  if (doc.dist?.integrity !== integrity)
    return no(`${short(name)} ${version} doesn't match npm's build`, true);
  const source = sourceOf(name, ctx.sources);
  if (!source) return no(`${short(name)} has no publisher SLICC knows`);
  const why =
    deprecation(name, version, doc) ??
    (await published(name, version, doc, source, ctx)) ??
    ruled(ctx.exceptions, name, version, ctx.pins ?? []) ??
    fits(doc, ctx.have);
  return why ? no(why) : null;
}

async function exactDeps(doc, ctx) {
  const deps = Object.entries(doc.dependencies ?? {}).filter(([, spec]) => EXACT.test(spec));
  const found = await Promise.all(
    deps.map(async ([dep, spec]) => {
      const key = `${dep}@${spec}`;
      const depDoc = await ctx.npm.version(dep, spec);
      if (!depDoc) return no(`npm doesn't have ${short(dep)} ${spec}`);
      return judge(key, depDoc.dist?.integrity, { ...ctx, dep: true });
    })
  );
  return found.find(Boolean) ?? null;
}

const LINUX = '@ai-ecoverse/slicc-linux';
const UNKERNEL = '@ai-ecoverse/wasm-unkernel';
const stamp = (built) => (built?.abi != null && built.base ? `${built.abi} ${built.base}` : null);
const NONE = { images: [] };
const apart = (image, kernel) => Boolean(image && kernel) && image !== kernel;

export async function linuxOf(root) {
  const found = await runtimesIn(root).catch(() => [{ name: LINUX }]);
  const at = (name) => found.find((one) => one.name === name);
  return {
    kernel: at(LINUX) ? stamp(at(UNKERNEL)?.unkernel) : undefined,
    images: found
      .filter(({ name, rootfs }) => rootfs && OURS.test(name))
      .map(({ name, version, rootfs }) => ({ name, version, built: stamp(rootfs) })),
  };
}

export function misfits({ kernel, images }) {
  const found = images.filter(({ built }) => apart(built, kernel)).map(({ name }) => name);
  return new Set(found.length ? [LINUX, ...found] : []);
}

async function pinnedKernel(linux, npm) {
  const pin = linux?.dependencies?.[UNKERNEL];
  if (!EXACT.test(pin ?? '')) return null;
  return stamp((await npm.version(UNKERNEL, pin))?.slicc?.unkernel);
}

async function offeredKernel(ctx) {
  const linux = await look({ package: LINUX }, ctx);
  if (!linux.version || linux.withheld) return null;
  return pinnedKernel(await ctx.npm.version(LINUX, linux.version), ctx.npm);
}

async function imagesFor(linux, ctx) {
  const kernel = await pinnedKernel(linux, ctx.npm);
  const images = {};
  if (!kernel) return { images };
  for (const { name, version, built } of ctx.linux.images) {
    const stays = !apart(built, kernel);
    const found = await look({ package: name }, { ...ctx, linux: { kernel, images: [] } });
    const offered = found.withheld ? null : found.version;
    if (offered && (!stays || compare(offered, version) > 0)) images[name] = offered;
    else if (!stays) return no(`no ${short(name)} release fits it yet`);
  }
  return { images };
}

async function unfit(entry, doc, ctx) {
  if (entry.package === LINUX) {
    const { why } = await imagesFor(doc, ctx);
    return why ? no(why) : null;
  }
  const image = stamp(doc.slicc?.rootfs);
  if (!image) return null;
  const missing = ctx.linux.kernel === undefined;
  const kernel = missing ? await offeredKernel(ctx).catch(() => null) : ctx.linux.kernel;
  if (!apart(image, kernel)) return null;
  if (Number.parseInt(image, 10) <= Number.parseInt(kernel, 10))
    return no("it's built for a different Linux kernel");
  return no(
    `it needs a newer Linux${missing ? ", which isn't offered yet" : ': update Linux first'}`
  );
}

async function chosen(entry, npm) {
  if (!entry.range) return npm.latest(entry.package);
  const all = await npm.packument(entry.package);
  const best = Object.entries(all?.versions ?? {})
    .filter(([version, doc]) => within(version, entry.range) && !doc?.deprecated)
    .map(([version]) => version)
    .sort(compare)
    .at(-1);
  if (!best) return { none: `npm has no ${entry.label} in ${entry.range}` };
  return npm.version(entry.package, best);
}

function checked(name, doc) {
  const integrity = doc?.dist?.integrity;
  if (doc?.name !== name || !EXACT.test(doc?.version ?? '') || !INTEGRITY.test(integrity ?? ''))
    throw new Error(`npm gave no version of ${name}`);
  return doc;
}

async function refusedFor(entry, doc, ctx) {
  const key = `${entry.package}@${doc.version}`;
  if (entry.abi && doc.slicc?.python?.abi !== entry.abi)
    return no(`${short(entry.package)} ${doc.version} isn't built for ${entry.abi}`);
  const pinned = { ...ctx, pins: [key, ...(ctx.shipped ?? ctx.base).keys()] };
  return (await judge(key, doc.dist.integrity, pinned)) ?? (await exactDeps(doc, pinned));
}

const unchecked = (key, error) => ({
  why: `couldn't check ${key} on npm (${error.message.split('\n')[0]})`,
  error,
});

async function older(entry, latest, ctx) {
  const all = await ctx.npm.packument(entry.package);
  const candidates = Object.entries(all?.versions ?? {})
    .filter(([version, doc]) => EXACT.test(version) && !doc?.deprecated)
    .filter(([version]) => compare(version, latest) < 0 && version.split('-')[0] !== PLACEHOLDER)
    .filter(([version]) => !entry.range || within(version, entry.range))
    .filter(([, doc]) => !fits(doc ?? {}, ctx.have))
    .map(([version]) => version)
    .sort(compare)
    .reverse();
  let left = WALK;
  let unfitting = UNFIT;
  for (const version of candidates) {
    if (!left || !unfitting) break;
    const doc = await ctx.npm.version(entry.package, version).catch(() => null);
    const valid = doc?.name === entry.package && INTEGRITY.test(doc?.dist?.integrity ?? '');
    if (valid && (await unfit(entry, doc, ctx))) {
      unfitting -= 1;
      continue;
    }
    left -= 1;
    if (valid && !(await refusedFor(entry, doc, ctx))) return doc;
  }
  return null;
}

function infoOf(entry, doc) {
  const size = doc.dist.unpackedSize;
  return {
    version: doc.version,
    integrity: doc.dist.integrity,
    description: typeof doc.description === 'string' ? doc.description : '',
    commands: commandsOf(doc, entry.helpers),
    ...(Number.isInteger(size) && size > 0 ? { size } : {}),
  };
}

export async function look(entry, ctx) {
  const found = await chosen(entry, ctx.npm);
  if (found?.none) return { version: null, withheld: found.none };
  const doc = checked(entry.package, found);
  if (doc.version === PLACEHOLDER) return { version: null, withheld: `npm has only a placeholder` };
  const info = async (one) => ({
    ...infoOf(entry, one),
    ...(entry.package === LINUX ? { images: (await imagesFor(one, ctx)).images } : {}),
  });
  const refused =
    (await refusedFor(entry, doc, ctx).catch((error) =>
      unchecked(`${short(entry.package)} ${doc.version}`, error)
    )) ?? (await unfit(entry, doc, ctx));
  if (!refused) return info(doc);
  const fallback = await older(entry, doc.version, ctx).catch(() => null);
  const newer = { version: doc.version, reason: refused.why };
  if (fallback) return { ...(await info(fallback)), newer };
  if (refused.error) throw refused.error;
  return { ...infoOf(entry, doc), withheld: refused.why };
}

export function collided(entries, infos) {
  const owners = new Map();
  const found = new Map();
  entries.forEach((entry, i) => {
    const info = infos[i];
    const taken = (info?.commands ?? []).find((command) => owners.has(command));
    for (const command of info?.commands ?? [])
      if (!owners.has(command)) owners.set(command, entry);
    const why = taken && `its ${taken} command is ${owners.get(taken).label}'s`;
    found.set(entry.package, why && !info.withheld ? { ...info, withheld: why } : info);
  });
  return found;
}

export function createNpm({ base, shipped = base, sources, bundled, have, fetcher, sleep }) {
  const context = async (verdicts = null, linux = NONE) => {
    const npm = registry(fetcher, sleep ? { sleep } : {});
    const exceptions = await loadExceptions(bundled, npm);
    return { npm, base, shipped, sources, have, verdicts, exceptions, linux };
  };

  async function lookAll(entries, verdicts, linux) {
    const ctx = await context(verdicts, linux);
    const looked = await Promise.allSettled(entries.map((entry) => look(entry, ctx)));
    return collided(
      entries,
      entries.map((_, i) => (looked[i].status === 'fulfilled' ? looked[i].value : null))
    );
  }

  async function gate(lock, key) {
    if (!lock.has(key)) return no(`pnpm didn't install ${short(nameOf(key))} ${versionOf(key)}`);
    const ctx = await context();
    ctx.pins = [...lock.keys(), ...shipped.keys()];
    const found = await Promise.all(
      [...lock].map(([one, integrity]) =>
        judge(one, integrity, one === key ? ctx : { ...ctx, dep: true }).catch((error) =>
          no(`couldn't check ${one} on npm (${error.message.split('\n')[0]})`)
        )
      )
    );
    return found.find(Boolean) ?? null;
  }

  async function judged(lock, tops = null) {
    const ctx = await context();
    ctx.pins = [...lock.keys(), ...shipped.keys()];
    const found = await Promise.all(
      [...lock].map(async ([one, integrity]) => [
        one,
        await judge(one, integrity, tops && !tops.has(one) ? { ...ctx, dep: true } : ctx).catch(
          (error) => no(`couldn't check ${one} on npm (${error.message.split('\n')[0]})`)
        ),
      ])
    );
    return new Map(found);
  }

  async function denied(keys, lock) {
    const ctx = await context();
    const pins = [...lock.keys(), ...shipped.keys()];
    const refused = await Promise.all(
      keys.map(
        async (key) =>
          (await withdrawn(nameOf(key), versionOf(key), ctx)) ??
          ruled(ctx.exceptions, nameOf(key), versionOf(key), pins)
      )
    );
    return keys.filter((_, i) => refused[i]);
  }

  async function admitted(left, lock, names) {
    const ctx = await context();
    ctx.pins = [...lock.keys(), ...shipped.keys()];
    const ok = new Set();
    for (const [key, integrity] of left) {
      if (!names.has(nameOf(key))) continue;
      if (await judge(key, integrity, ctx).catch(() => no('unreachable'))) continue;
      ok.add(key);
      const doc = await ctx.npm.version(nameOf(key), versionOf(key));
      for (const [dep, spec] of Object.entries(doc?.dependencies ?? {})) {
        const at = `${dep}@${spec}`;
        if (!lock.has(at) || ok.has(at)) continue;
        if (!(await judge(at, lock.get(at), ctx).catch(() => no('unreachable')))) ok.add(at);
      }
    }
    return ok;
  }

  async function offer(entry, verdicts = null, linux = undefined) {
    return look(entry, await context(verdicts, linux));
  }

  const unsafe = (exceptionsOf(bundled) ?? []).filter(({ security }) => security);
  const insecure = (name, version) =>
    unsafe.find((entry) => covers(entry, name, version))?.security ?? null;

  return { lookAll, gate, judged, admitted, denied, offer, insecure };
}

export async function readCache(root) {
  try {
    const found = JSON.parse((await text(root, CACHE)) ?? 'null');
    if (found?.schema !== 1) throw new Error('no cache');
    return new Map(Object.entries(found.entries ?? {}));
  } catch {
    return new Map();
  }
}

export function writeCache(root, entries) {
  const data = { schema: 1, entries: Object.fromEntries(entries) };
  return write(root, CACHE, `${JSON.stringify(data)}\n`);
}

const KERNEL = '@ai-ecoverse/slicc-kernel';

function lockKeys(lock) {
  const found = new Map();
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!path) continue;
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    found.set(`${name}@${entry.version}`, entry.integrity);
  }
  return found;
}

export async function loadCatalog(from = deployed, { fetcher, kernel } = {}) {
  const read = async (name) => JSON.parse(await fetchText(name, from));
  const [catalog, base, bundled, extra, certs] = await Promise.all([
    read('catalog.json'),
    read('../package-lock.json'),
    read('exceptions.json'),
    read('sources.json').catch(() => ({})),
    read('../certs.json').catch(() => ({})),
  ]);
  const shipped = lockKeys(base);
  const certified = new Map();
  for (const [key, { integrity }] of Object.entries(certs))
    if (typeof integrity === 'string') certified.set(key, integrity);
  for (const [key, integrity] of shipped) certified.set(key, integrity);
  const sources = { ...extra };
  for (const [name, entry] of Object.entries(catalog))
    if (entry.source && entry.kind !== 'project') sources[name] = entry.source;
  const entries = await Promise.all(
    Object.entries(catalog).map(async ([name, entry]) => {
      if (entry.kind !== 'project') {
        return { ...entry, package: name, requires: entry.requires ?? [], offered: null };
      }
      const project = await loadProject(entry.id, from);
      return {
        ...entry,
        package: project.name,
        requires: entry.requires ?? [],
        offered: project.version,
        project,
      };
    })
  );
  const gone = await fetchText('retired.json', from)
    .then(JSON.parse)
    .catch(() => ({}));
  const retired = Object.entries(gone).map(([name, entry]) => ({
    ...entry,
    package: name,
    description: RETIRED,
    requires: [],
    offered: null,
    retired: true,
  }));
  const have = { [KERNEL]: kernel ?? base.packages?.[`node_modules/${KERNEL}`]?.version ?? null };
  const npm = createNpm({ base: certified, shipped, sources, bundled, have, fetcher });
  return { entries, certified, retired, npm };
}

export function withNpm(entry, info, registry = 'checking') {
  if (entry.kind === 'project' || entry.retired) return entry;
  if (!info) return { ...entry, description: '', commands: [], offered: null, registry };
  return {
    ...entry,
    description: info.description ?? '',
    commands: info.commands ?? [],
    offered: info.withheld ? null : info.version,
    ...(info.withheld && info.version ? { latest: info.version } : {}),
    ...(info.size ? { size: info.size, unpacked: true } : {}),
    ...(info.withheld ? { withheld: info.withheld } : {}),
    ...(info.newer ? { newer: info.newer } : {}),
    ...(info.images ? { images: info.images } : {}),
  };
}

async function directories(dir, path) {
  try {
    for (const part of path.split('/')) dir = await dir.getDirectoryHandle(part);
  } catch {
    return [];
  }
  const found = [];
  for await (const handle of dir.values()) {
    if (handle.kind === 'directory') found.push(handle.name);
  }
  return found.sort();
}

export async function globalDir(kernel) {
  let out = '';
  const { status } = await kernel.run(['bash', '-c', 'printf %s "$PNPM_HOME"'], {
    cwd: '/',
    onStdout: (chunk) => {
      out += chunk;
    },
  });
  return status === 0 && HOME.test(out) ? `${out.slice(1)}/global/v11` : GLOBAL;
}

export async function globals(root, dir = GLOBAL) {
  const found = [];
  for (const name of await directories(root, dir)) {
    const at = `${dir}/${name}`;
    const manifest = JSON.parse((await text(root, `${at}/package.json`)) ?? '{}');
    const lock = installedLock((await text(root, `${at}/pnpm-lock.yaml`)) ?? '');
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      const installed = JSON.parse(
        (await text(root, `${at}/node_modules/${dependency}/package.json`)) ?? '{}'
      );
      if (installed.version)
        found.push({ name: dependency, version: installed.version, lock, dir: at });
    }
  }
  return found;
}

export function homes(passwd) {
  return (passwd ?? '')
    .split('\n')
    .map((line) => line.split(':'))
    .filter(
      ([name, , uid, , , home]) =>
        LOGIN.test(name) && !RESERVED.test(name) && Number(uid) > 0 && OWN.test(home ?? '')
    )
    .map(([name, , , , , home]) => ({ user: name, home }));
}

export async function userGlobals(root) {
  const found = [];
  for (const { user, home } of homes(await text(root, 'etc/passwd'))) {
    const where = `${home}/.local/share/pnpm`;
    for (const install of await globals(root, `${where.slice(1)}/global/v11`))
      found.push({ ...install, user, home, where });
  }
  return found;
}

export function byUser(found) {
  const owned = new Map();
  for (const install of found) {
    const list = owned.get(install.name) ?? [];
    const same = list.find(({ user }) => user === install.user);
    if (same && compare(install.version, same.version) <= 0) continue;
    owned.set(install.name, [...list.filter(({ user }) => user !== install.user), install]);
  }
  return owned;
}

const newest = (installs) =>
  installs.reduce(
    (best, { version }) => (best === null || compare(version, best) > 0 ? version : best),
    null
  );

export function shadowed(manifest) {
  const bin =
    typeof manifest?.bin === 'string'
      ? { [String(manifest.name).split('/').pop()]: manifest.bin }
      : (manifest?.bin ?? {});
  return Object.keys(manifest?.slicc?.commands ?? {}).filter(
    (name) => COMMAND.test(name) && Object.hasOwn(bin, name)
  );
}

export function binDir(global) {
  return `/${global.replace(/\/global\/v\d+$/, '')}/bin`;
}

const unshadowing = new Map();

function queued(bin, step) {
  const next = (unshadowing.get(bin) ?? Promise.resolve()).then(step);
  unshadowing.set(
    bin,
    next.catch(() => undefined)
  );
  return next;
}

export function unshadow(options) {
  return queued(binDir(options.global), () => unshadowOnce(options));
}

async function lines(kernel, argv, user, what) {
  let out = '';
  const { status, stderr } = await kernel.run(argv, {
    cwd: '/',
    user,
    onStdout: (chunk) => {
      out += chunk;
    },
  });
  if (status) throw new Error(stderr?.trim() || `${what} exited with ${status}`);
  return out.split('\n').filter(Boolean);
}

export function tidyBins({ kernel, bin, keep = [] }) {
  return queued(bin, () =>
    lines(kernel, ['bash', '-c', DANGLING, 'tidy', bin, ...keep], 'root', `tidying ${bin}`)
  );
}

async function unshadowOnce({ root, kernel, global, name, dir, user = 'root' }) {
  const manifest = JSON.parse(
    (await text(root, `${dir}/node_modules/${name}/package.json`)) ?? '{}'
  );
  const names = shadowed(manifest);
  if (!names.length) return [];
  const owner = `/node_modules/${name}/`;
  return lines(
    kernel,
    [
      'bash',
      '-c',
      UNSHADOW,
      'unshadow',
      binDir(global),
      owner,
      user === 'root' ? 'link' : 'remove',
      ...names,
    ],
    user,
    `unlinking ${names.join(', ')}`
  );
}

const PASSWD = '/etc/passwd';
const SHELL_HOME = /^\/home\/[^/]+\/\.local\/share\/pnpm(?=\/(?:bin|global)(?:\/|$))/;

export function pnpmHome(path, system) {
  if (path === `${system}/bin` || path.startsWith(`${system}/bin/`)) return system;
  if (path === `${system}/global` || path.startsWith(`${system}/global/`)) return system;
  return SHELL_HOME.exec(path)?.[0] ?? null;
}

export async function shellUnshadow({ root, kernel, global, home }) {
  const system = binDir(global).slice(0, -'/bin'.length);
  const owner =
    home === system
      ? { user: 'root', global }
      : homes(await text(root, 'etc/passwd'))
          .filter((found) => home === `${found.home}/.local/share/pnpm`)
          .map(({ user }) => ({ user, global: `${home.slice(1)}/global/v11` }))[0];
  if (!owner) return [];
  const removed = [];
  const keep = [];
  const stuck = [];
  for (const { name, dir } of await globals(root, owner.global)) {
    const manifest = (await text(root, `${dir}/node_modules/${name}/package.json`)) ?? '{}';
    keep.push(...shadowed(JSON.parse(manifest)));
    await unshadow({ root, kernel, name, dir, ...owner }).then(
      (names) => removed.push(...names),
      (error) => stuck.push(error.message)
    );
  }
  if (owner.user === 'root') await tidyBins({ kernel, bin: binDir(owner.global), keep });
  if (stuck.length) throw new Error(stuck.join('; '));
  return removed;
}

async function binEntry(client, at) {
  const { size, mtime, isSymbolicLink } = await client.fs.lstat(at);
  return [at, size, mtime, isSymbolicLink ? await client.fs.readlink(at) : null];
}

export async function pnpmState({ root, client, home, global }) {
  const bin = `${home}/bin`;
  const names = await client.fs.readdir(bin).catch(() => []);
  const entries = await Promise.all(
    names.sort().map((name) => binEntry(client, `${bin}/${name}`).catch(() => name))
  );
  const installs = await globals(root, global);
  return JSON.stringify([entries, installs.map(({ name, version, dir }) => [name, version, dir])]);
}

export function passPerHome({ look, pass, report }) {
  const states = new Map();
  const turn = async (home, state) => {
    do {
      state.again = false;
      const now = await look(home).catch(() => null);
      if (now === state.seen) continue;
      state.seen = now;
      await pass(home).then(
        () => {
          state.said = '';
        },
        (error) => {
          const line = `unshadow ${home}: ${error.message}`;
          if (line !== state.said) report(line);
          state.said = line;
        }
      );
    } while (state.again);
    state.running = false;
  };
  return (home) => {
    const state = states.get(home) ?? { running: false, again: false, seen: undefined, said: '' };
    states.set(home, state);
    if (state.running) {
      state.again = true;
      return;
    }
    state.running = true;
    void turn(home, state);
  };
}

export async function watchShadows({ root, kernel, attach, global, wait = 50, report, adopt }) {
  const system = binDir(global).slice(0, -'/bin'.length);
  const client = await attach(await kernel.connect());
  const timers = new Map();
  const run = passPerHome({
    look: (home) =>
      pnpmState({
        root,
        client,
        home,
        global: home === system ? global : `${home.slice(1)}/global/v11`,
      }),
    pass: (home) => {
      if (home === system && adopt)
        void adopt().catch((error) => report(`runtimes in ${home}: ${error.message}`));
      return shellUnshadow({ root, kernel, global, home });
    },
    report,
  });
  const pass = (home) => {
    timers.delete(home);
    run(home);
  };
  const all = async () => [
    system,
    ...homes(await text(root, 'etc/passwd')).map(({ home }) => `${home}/.local/share/pnpm`),
  ];
  const onChange = ({ paths, overflow }) => {
    if (overflow || paths.includes(PASSWD))
      void rewatch().catch((error) => report(`unshadow watch: ${error.message}`));
    const found = overflow ? all() : paths.map((path) => pnpmHome(path, system));
    void Promise.resolve(found).then((list) => {
      for (const home of new Set(list.filter(Boolean))) {
        clearTimeout(timers.get(home));
        timers.set(
          home,
          setTimeout(() => pass(home), wait)
        );
      }
    });
  };
  let watching = null;
  let watched = '';
  let chain = Promise.resolve();
  const known = new Set();
  const rewatch = () => {
    const next = chain.then(async () => {
      const found = await all();
      const paths = [PASSWD, ...found.flatMap((home) => [`${home}/bin`, `${home}/global`])];
      if (paths.join('\n') === watched) return;
      const before = watching;
      watching = await client.fs.watch(paths, { recursive: true }, onChange);
      watched = paths.join('\n');
      before?.close();
      for (const home of found.filter((home) => !known.has(home))) {
        known.add(home);
        pass(home);
      }
    });
    chain = next.catch(() => undefined);
    return next;
  };
  await rewatch();
  return {
    paths: () => watched.split('\n'),
    close: () => chain.then(() => watching.close()),
  };
}

export function refusal(refused, label, previous) {
  if (refused.drift && !previous) return MISMATCH;
  if (refused.drift)
    return `This version doesn't match the tested build, so ${label} ${previous} stays. Retry later.`;
  return `Not offered: ${refused.why}.${previous ? ` ${label} ${previous} stays.` : ''}`;
}

function refusedError(key, refused, label, previous) {
  return Object.assign(new Error(`${key} failed the gate: ${refused.why}`), {
    plain: refusal(refused, label, previous),
  });
}

export function writeListing(root, entries) {
  const listing = entries.map(
    ({ id, package: name, offered, label, description, commands, requires }) => ({
      id,
      package: name,
      ...(offered ? { version: offered } : {}),
      label,
      ...(description ? { description } : {}),
      commands,
      requires,
    })
  );
  return write(root, LISTING, `${JSON.stringify(listing, null, 2)}\n`);
}

function plain(action, label, error) {
  if (error.plain) return error.plain;
  const verb = action === 'remove' ? 'remove' : action === 'update' ? 'update' : 'install';
  return `Couldn't ${verb} ${label}: pnpm stopped with an error, shown in the install log. Retry.`;
}

const failedRow = (entry, action, error, log) => ({
  state: 'failed',
  action,
  error: plain(action, entry.label, error),
  log: [log, error.log, error.message].filter(Boolean).join('\n'),
});

const OPTIONAL = ['notes', 'unpacked', 'registry', 'withheld', 'newer'];

function fields(entry) {
  const found = {};
  for (const key of OPTIONAL) {
    const value = entry[key];
    if (Array.isArray(value) ? value.length : value) found[key] = value;
  }
  return found;
}

function availableActions(entry) {
  if (entry.offered) return ['install'];
  return entry.registry === 'unreachable' ? ['retry'] : [];
}

function held(entry, version) {
  if (version === null) return entry;
  if (entry.newer && entry.offered && compare(entry.offered, version) < 0)
    return { ...entry, offered: version };
  if (!entry.withheld) return entry;
  const { withheld, latest, ...rest } = entry;
  const order = latest ? compare(latest, version) : -1;
  return {
    ...rest,
    offered: version,
    ...(order > 0 ? { newer: { version: latest, reason: withheld } } : {}),
    ...(order === 0 ? { withheld } : {}),
  };
}

export function describe(listed, panel, running, installs = [], insecure = [], fit = {}) {
  const { misfit = false, behind: moved = null } = fit;
  const theirs = panel === null && installs.length > 0;
  const version = theirs ? newest(installs) : panel;
  const swap = misfit && !!listed.offered && listed.offered !== version;
  const entry = swap ? listed : held(listed, version);
  const behind = (offered, at) => !entry.retired && !!offered && compare(offered, at) > 0;
  const older =
    swap ||
    (version !== null && behind(entry.offered, version)) ||
    insecure.some((install) => behind(listed.offered, install.version));
  const outdated = moved ?? older;
  const base = {
    id: entry.id,
    package: entry.package,
    label: entry.label,
    description: entry.description,
    commands: entry.commands,
    requires: entry.requires,
    version,
    installs,
    offered: entry.offered,
    size: entry.size,
    ...fields(entry),
    progress: null,
    error: null,
  };
  if (running?.state === 'failed') {
    return {
      ...base,
      state: 'failed',
      error: running.error,
      log: running.log,
      actions: version === null || theirs ? ['retry'] : ['retry', 'remove'],
    };
  }
  if (running) return { ...base, ...running, actions: [] };
  if (version === null) return { ...base, state: 'available', actions: availableActions(entry) };
  if (theirs)
    return {
      ...base,
      state: outdated ? 'outdated' : 'installed',
      actions: outdated ? ['update'] : [],
    };
  if (entry.retired) return { ...base, state: 'installed', actions: ['remove'] };
  if (outdated) return { ...base, state: 'outdated', actions: ['update', 'remove'] };
  return { ...base, state: 'installed', actions: ['remove'] };
}

async function panelVersions({ root, kernel, entries, retired, found }) {
  const installed = new Map();
  const unknown = new Set();
  const late = new Map();
  const receipted = (entry) =>
    projectVersion(root, entry.id).catch(() => {
      unknown.add(entry.package);
      return null;
    });
  for (const { name, version } of found) {
    const before = installed.get(name);
    if (!before || compare(version, before) > 0) installed.set(name, version);
  }
  for (const entry of entries.filter((entry) => entry.kind === 'project')) {
    const version = await receipted(entry);
    if (version) installed.set(entry.package, version);
    if (version) await movePth(root, entry.id);
    if (version) await normalizeProject(root, kernel, entry.id);
    if (version) late.set(entry.package, await projectBehind(root, entry.id, entry.project));
  }
  for (const entry of retired.filter((entry) => entry.kind === 'project')) {
    const version = await receipted(entry);
    if (version) installed.set(entry.package, version);
  }
  for (const entry of [...entries, ...retired].filter((entry) => entry.kind === 'runtime')) {
    const version = await runtimeVersion(root, entry.package);
    if (version) installed.set(entry.package, version);
    else installed.delete(entry.package);
  }
  return { installed, unknown, late, linux: await linuxOf(root) };
}

export function installsOf(entry, { installed, owned, global }) {
  const where =
    entry.kind === 'project'
      ? `/${folder(entry.id)}`
      : entry.kind === 'runtime'
        ? `/${RUNTIMES}`
        : `/${global.replace(/\/global\/v\d+$/, '')}`;
  return [
    ...(installed.has(entry.package)
      ? [{ version: installed.get(entry.package), where, manager: 'panel' }]
      : []),
    ...(owned.get(entry.package) ?? []).map(({ version, where, user }) => ({
      version,
      where,
      user,
      manager: 'pnpm',
    })),
  ];
}

export function satisfied(entry, needed, installed, owned) {
  if (installed.has(needed.package)) return true;
  if (installed.has(entry.package)) return false;
  const theirs = new Set((owned.get(needed.package) ?? []).map(({ user }) => user));
  const users = (owned.get(entry.package) ?? []).map(({ user }) => user);
  return users.length > 0 && users.every((user) => theirs.has(user));
}

function needs(entry, needed, installed) {
  const version = installed.get(needed.package);
  if (version === undefined) return 'install';
  if (entry.kind === 'project' && !needed.retired && !needed.offered) return 'unknown';
  return entry.kind === 'project' &&
    !needed.retired &&
    needed.offered &&
    compare(needed.offered, version) > 0
    ? 'update'
    : null;
}

export async function updateFor({ kernel, entry, gate, owned, start, rescan }) {
  const key = `${entry.package}@${entry.offered}`;
  const stale = (owned.get(entry.package) ?? []).filter(
    ({ version }) => compare(entry.offered, version) > 0
  );
  for (const install of stale) {
    const report = start();
    const add = (to) =>
      pnpmAs(kernel, install, report, to, [...addGlobal(entry.package, to), ...USER_FLAGS]);
    await add(entry.offered);
    const now = ((await rescan()).get(entry.package) ?? []).find(
      ({ user }) => user === install.user
    );
    const refused =
      now?.version === entry.offered
        ? await gate(now.lock, key)
        : { why: `pnpm didn't install ${entry.label} ${entry.offered}` };
    if (!refused) continue;
    await add(install.version).catch(() => undefined);
    throw Object.assign(new Error(`${key} failed the gate for ${install.user}: ${refused.why}`), {
      plain: refused.drift
        ? kept(install.user, install.version)
        : `Not offered: ${refused.why}. ${install.user} keeps ${install.version}.`,
    });
  }
}

export const CHECK_EVERY = 10 * 60 * 1000;

async function judged(npm, mine, key) {
  if (!mine.length) return { why: `pnpm didn't install ${key}` };
  for (const { lock } of mine) {
    const refused = await npm.gate(lock, key);
    if (refused) return refused;
  }
  return null;
}

export async function offeredNow(npm, entry, linux) {
  const { withheld, newer, latest, registry, ...listed } = entry;
  const info = await npm.offer(listed, null, linux).catch(() => null);
  const live = withNpm(listed, info, 'unreachable');
  if (!live.offered) throw unoffered(live);
  return live;
}

const unreadReceipt = (entry) =>
  `SLICC can't read the install receipt for ${entry.label} at /${receipt(entry.id)}, so it can't tell which version is installed. Retry checks the receipt again without reinstalling the project.`;

function readReceipt(root, entry) {
  return projectVersion(root, entry.id).catch((error) => {
    throw Object.assign(new Error(`${receipt(entry.id)}: ${error.message}`), {
      plain: unreadReceipt(entry),
    });
  });
}

function shown(entry, running, unread) {
  if (!unread || (running && running.state !== 'failed')) return running;
  return { state: 'failed', error: unreadReceipt(entry) };
}

async function recheck({ live, refresh }, entry, requested) {
  if (requested !== 'retry') throw new Error(unreadReceipt(entry));
  if (live.get(entry.id)?.state === 'failed') live.delete(entry.id);
  await refresh();
}

async function freshFor(npm, listed, action, root) {
  if (listed.kind === 'project') await readReceipt(root, listed);
  if (listed.kind === 'project' || action === 'remove') return listed;
  if (!listed.offered) throw unoffered(listed);
  return offeredNow(npm, listed, await linuxOf(root));
}

function unoffered(entry) {
  return Object.assign(new Error(`${entry.package} is not offered`), {
    plain: entry.withheld
      ? `Not offered: ${entry.withheld}.`
      : `Couldn't reach npm for ${entry.label}'s version. Retry.`,
  });
}

function removable(entries, entry, present, ask) {
  const users = entries.filter(
    (other) => other.requires.includes(entry.id) && present(other.package)
  );
  if (!users.length) return true;
  const one = users.length === 1;
  return ask({
    title: `Remove ${entry.label}?`,
    body: `${users.map((other) => other.label).join(' and ')} ${one ? 'needs' : 'need'} it and ${one ? 'stops' : 'stop'} working until ${entry.label} is back.`,
    action: 'Remove',
    variant: 'confirmation',
  });
}

function npmListing({ catalog, root, changed }) {
  const { entries: listed, retired = [], npm } = catalog;
  let found = new Map();
  const verdicts = new Map();
  let reached = 'checking';
  let checked = 0;
  let checking = null;
  let again = null;
  const state = { entries: listed, byId: new Map(), linux: null };
  const merge = () => {
    state.entries = listed.map((entry) => withNpm(entry, found.get(entry.package), reached));
    state.byId = new Map([...retired, ...state.entries].map((entry) => [entry.id, entry]));
  };
  merge();

  async function load() {
    const cached = [...(await readCache(root))];
    found = new Map(cached.filter(([name, info]) => !npm.insecure(name, info?.version)));
    merge();
    await writeListing(root, state.entries);
  }

  async function fetchNpm() {
    reached = 'checking';
    merge();
    changed();
    const wanted = listed.filter((entry) => entry.kind !== 'project');
    const linux = await linuxOf(root);
    state.linux = JSON.stringify(linux);
    const looked = await npm.lookAll(wanted, verdicts, linux).catch(() => new Map());
    const next = new Map(found);
    for (const [name, info] of looked) if (info) next.set(name, info);
    found = next;
    reached = 'unreachable';
    checked = Date.now();
    merge();
    changed();
    await writeCache(root, found).catch(() => undefined);
    await writeListing(root, state.entries).catch(() => undefined);
  }

  function check({ force = false } = {}) {
    if (!force && checked && Date.now() - checked < CHECK_EVERY) return Promise.resolve();
    if (checking && force) {
      again ??= checking.then(() => {
        again = null;
        return check({ force: true });
      });
      return again;
    }
    checking ??= fetchNpm().finally(() => {
      checking = null;
    });
    return checking;
  }

  let loaded = null;
  let first = null;
  const ready = () => {
    loaded ??= load().catch(() => undefined);
    const later = loaded.then(() => check()).catch(() => undefined);
    first ??= later;
    return first;
  };

  const follow = (linux) => {
    if (state.linux !== JSON.stringify(linux)) void check({ force: true }).catch(() => undefined);
  };

  return { state, ready, check, follow };
}

function missingOf(entry, byId, installed, owned) {
  return entry.requires
    .map((id) => byId.get(id))
    .filter((needed) => needed && !satisfied(entry, needed, installed, owned))
    .map(
      (needed) =>
        `Needs ${needed.label}, which isn't installed. Install ${needed.label} again to use it.`
    );
}

function securityLine(label, insecure, why) {
  const copies = insecure.map(({ version, user }) => (user ? `${version} for ${user}` : version));
  const verb = copies.length === 1 ? 'has' : 'have';
  return `${label} ${copies.join(' and ')} ${verb} a known security problem: ${why}`;
}

function securityOf({ npm, installs, entries, notify, unnotify }) {
  const said = new Map();
  const insecure = (entry, list = installs(entry)) =>
    list.filter(({ version }) => npm.insecure(entry.package, version));
  const line = (entry) => {
    const found = insecure(entry);
    if (!found.length) return null;
    return securityLine(entry.label, found, npm.insecure(entry.package, found[0].version));
  };
  const warn = () => {
    for (const entry of entries()) {
      const id = `security:${entry.package}`;
      const body = line(entry);
      if (body === (said.get(id) ?? null)) continue;
      said.set(id, body);
      if (body === null) unnotify(id);
      else
        notify({
          id,
          tone: 'warning',
          title: `Update ${entry.label}`,
          body,
          actions: [{ id: 'show-updates', label: 'Open Install / Update' }],
          session: true,
        });
    }
  };
  return { insecure, line, warn };
}

export async function install(entry, byId, panel, { remove, add, restore }) {
  const gone = (entry.replaces ?? [])
    .map((name) => [...byId.values()].find((one) => one.package === name))
    .filter((old) => old && panel.has(old.package))
    .map((old) => ({ old, version: panel.get(old.package) }));
  for (const { old } of gone) await remove(old);
  try {
    await add();
  } catch (error) {
    for (const { old, version } of gone) await restore(old, version).catch(() => undefined);
    throw error;
  }
  return gone.map(({ old }) => old);
}

export function replacer(attempt, run, live, changed) {
  return {
    remove: (old) => attempt(old, 'remove'),
    restore: (old, version) =>
      run(old, 'install', addGlobal(old.package, version)).finally(() => {
        live.delete(old.id);
        changed();
      }),
  };
}

async function requirements(entry, byId, installed, attempt) {
  for (const id of entry.requires) {
    const needed = byId.get(id);
    if (!needed) continue;
    const step = needs(entry, needed, installed);
    if (!step) continue;
    if (step === 'unknown')
      throw Object.assign(new Error(`${needed.package} has no offer`), {
        plain: `Couldn't check ${needed.label}'s version on npm, which ${entry.label} needs. Retry.`,
      });
    await attempt(needed, step).catch((error) => {
      throw Object.assign(error, {
        plain: `Couldn't ${step} ${needed.label}, which ${entry.label} needs. Retry.`,
      });
    });
  }
}

export const ADOPTED = 'moved to /opt/slicc/runtimes';

function reporting(live, changed) {
  return (entry, action) =>
    ({ progress, log }) => {
      live.set(entry.id, {
        state: RUNNING[action],
        progress: progress && (progress.total > 1 || progress.bytes) ? progress : null,
        log: `${entry.package}@${entry.offered}\n${log}`,
      });
      changed();
    };
}

function adopter({ ready, refresh, runtime, live, moved, state, ...ctx }) {
  return async () => {
    await ready();
    const said = await navigator.locks.request('slicc-optional', async () => {
      await refresh();
      const step = (entry, action, version) =>
        runtime(entry, action, version).finally(() => live.delete(entry.id));
      return adoptRuntimes({ ...ctx, runtime: step, entries: state.entries });
    });
    for (const { entry, line } of said) moved.set(entry.id, line);
    if (said.length) await refresh();
  };
}

export async function adoptRuntimes({ root, global, kernel, entries, have, runtime, notify }) {
  const runtimes = new Map(
    entries.filter((entry) => entry.kind === 'runtime').map((entry) => [entry.package, entry])
  );
  const found = (await globals(root, global)).filter(({ name }) => runtimes.has(name));
  const said = [];
  for (const { name, version } of found) {
    const entry = runtimes.get(name);
    const was = have(name);
    let line = `${name}@${version} ${ADOPTED}`;
    let body = `${entry.label} ${version} is in /opt/slicc/runtimes now, where SLICC runs runtimes; pnpm add -g doesn't install them.`;
    try {
      if (version === PLACEHOLDER)
        throw Object.assign(new Error('placeholder'), {
          plain: `Not offered: ${version} is npm's placeholder, not a release.`,
        });
      if (!was || compare(version, was) > 0)
        await runtime(entry, was ? 'update' : 'install', version);
    } catch (error) {
      const why = error.plain ?? error.message;
      line = `${name}@${version} wasn't moved to /opt/slicc/runtimes: ${why}`;
      body = `SLICC removed ${entry.label} ${version} from pnpm's global packages and didn't install it: ${why}`;
    }
    await pnpm(kernel, '/home', () => {}, null, ['pnpm', 'remove', '-g', name], false).catch(
      (error) => console.warn(`optional packages: pnpm remove -g ${name}: ${error.message}`)
    );
    said.push({ entry, line });
    notify({
      id: `runtime-moved:${name}@${version}`,
      tone: 'info',
      title: `${entry.label} moved`,
      body,
      actions: [],
    });
  }
  return said;
}

export async function runtimeStep(ctx, entry, action, exact) {
  const version = exact ?? entry.offered;
  const images = exact || action === 'remove' ? {} : entry.images;
  const key = `${entry.package}@${version}`;
  const refused = await changeRuntimes({
    root: ctx.root,
    kernel: ctx.kernel,
    report: ctx.report,
    set: { ...images, [entry.package]: action === 'remove' ? null : version },
    gate: action === 'remove' ? null : async (lock) => ctx.npm.gate(installedLock(lock), key),
  });
  await ctx.onRuntimes();
  if (refused) throw refusedError(key, refused, entry.label, ctx.previous);
}

export function createPackages({ catalog, root, kernel, ask, emit, global = GLOBAL, ...hooks }) {
  const { onRuntimes = () => {}, notify = () => {}, unnotify = () => {} } = hooks;
  const { retired = [], npm } = catalog;
  const { state, ready, check, follow } = npmListing({ catalog, root, changed: () => changed() });
  const live = new Map();
  let [installed, owned, unknown, linux, late] = [new Map(), new Map(), new Set(), NONE, new Map()];
  const users = Boolean(kernel?.users) && kernel.users.mode !== 'off';
  const present = (name) => installed.has(name) || owned.has(name) || unknown.has(name);

  const missing = (entry) => missingOf(entry, state.byId, installed, owned);
  const moved = new Map();
  const installs = (entry) => installsOf(entry, { installed, owned, global });
  const all = () => [...state.entries, ...retired];
  const security = securityOf({ npm, installs, entries: all, notify, unnotify });
  const item = (entry) => {
    const described = describe(
      entry,
      installed.get(entry.package) ?? null,
      shown(entry, live.get(entry.id), unknown.has(entry.package)),
      installs(entry),
      security.insecure(entry),
      { misfit: misfits(linux).has(entry.package), behind: late.get(entry.package) }
    );
    const warnings =
      described.version === null ? [] : [security.line(entry), ...missing(entry)].filter(Boolean);
    const log = described.log ?? moved.get(entry.id);
    return { ...described, ...(warnings.length ? { warnings } : {}), ...(log ? { log } : {}) };
  };

  const list = () => [
    ...state.entries.map(item),
    ...retired.filter((entry) => present(entry.package) || live.has(entry.id)).map(item),
  ];
  const changed = () => {
    security.warn();
    emit(list());
  };

  async function refresh() {
    await ready();
    const found = await globals(root, global);
    owned = byUser(users ? await userGlobals(root) : []);
    const from = { root, kernel, entries: state.entries, retired, found };
    ({ installed, unknown, late, linux } = await panelVersions(from));
    follow(linux);
    changed();
    return found;
  }

  const reporter = reporting(live, () => changed());
  const begin = (entry, action) => {
    live.set(entry.id, { state: RUNNING[action], progress: null, log: '' });
    changed();
    return reporter(entry, action);
  };

  async function run(entry, action, argv) {
    await pnpm(kernel, '/home', begin(entry, action), entry.offered, argv, false);
  }

  async function project(entry, action) {
    const report = begin(entry, action);
    if (action === 'remove') return removeProject(root, entry.id);
    const { id, project: files, offered: to } = entry;
    await installProject({ root, kernel, id, project: files, report, to });
  }

  const runtime = (entry, action, version) => {
    const previous = installed.get(entry.package) ?? null;
    const ctx = { root, kernel, npm, report: begin(entry, action), previous, onRuntimes };
    return runtimeStep(ctx, entry, action, version);
  };

  async function add(entry, action) {
    const previous = action === 'update' ? (installed.get(entry.package) ?? null) : null;
    await run(entry, action, addGlobal(entry.package, entry.offered));
    const key = `${entry.package}@${entry.offered}`;
    const mine = (await refresh()).filter(
      ({ name, lock }) => name === entry.package && lock.has(key)
    );
    const refused = await judged(npm, mine, key);
    if (refused) {
      const removal = ['pnpm', 'remove', '-g', entry.package];
      const back = previous ? addGlobal(entry.package, previous) : removal;
      await run(entry, previous ? 'update' : 'remove', back).catch(() =>
        run(entry, 'remove', removal)
      );
      throw refusedError(key, refused, entry.label, previous);
    }
    await unshadow({ root, kernel, global, name: entry.package, dir: mine[0].dir });
    await linkSkills({ root, kernel, global, entry, dir: mine[0].dir });
  }

  const swap = (entry, next) =>
    install(entry, state.byId, installed, { ...replacer(attempt, run, live, changed), add: next });

  async function perform(listed, action) {
    const entry = await freshFor(npm, listed, action, root);
    const own = { project, runtime }[entry.kind];
    const start = () => begin(entry, 'update');
    const rescan = () => refresh().then(() => owned);
    const updateUsers = (theirs) =>
      updateFor({ kernel, entry, gate: npm.gate, owned: theirs, start, rescan });
    const at = installed.get(entry.package);
    if (action === 'update' && !own && !at) return swap(entry, () => updateUsers(owned));
    const theirs =
      action === 'update' && !own ? security.insecure(entry, owned.get(entry.package) ?? []) : [];
    if (own && action === 'remove') return own(entry, action);
    if (action === 'remove') {
      await run(entry, action, ['pnpm', 'remove', '-g', entry.package]);
      return unlinkSkills({ kernel, entry });
    }
    if (!theirs.length || compare(entry.offered, at) > 0) {
      await requirements(entry, state.byId, installed, attempt);
      if (own) return own(entry, action);
      await swap(entry, () => add(entry, action));
    }
    if (theirs.length) await updateUsers(new Map([[entry.package, theirs]]));
  }

  async function attempt(entry, action) {
    try {
      await perform(entry, action);
      live.delete(entry.id);
    } catch (error) {
      live.set(entry.id, failedRow(entry, action, error, live.get(entry.id)?.log));
      throw error;
    }
  }

  async function act(id, requested) {
    if (requested === 'refresh') return check({ force: true });
    if (state.entries.some((one) => one.registry === 'checking'))
      await check().catch(() => undefined);
    const entry = state.byId.get(id);
    if (!entry) throw new Error(`${id} is not an optional package`);
    if (unknown.has(entry.package)) return recheck({ live, refresh }, entry, requested);
    if (requested === 'retry' && entry.registry && !live.has(id)) return check({ force: true });
    const action = requested === 'retry' ? (live.get(id)?.action ?? 'install') : requested;
    if (entry.retired && action !== 'remove')
      throw new Error(`${entry.label} is no longer offered.`);
    const refused = foreign(entry, action, installed, owned);
    if (refused) throw new Error(refused);
    live.set(id, { state: 'queued', progress: null });
    changed();
    let failed = null;
    try {
      await navigator.locks.request('slicc-optional', async () => {
        if (action === 'remove') {
          await refresh();
          if (!(await removable(state.entries, entry, present, ask))) {
            live.delete(id);
            return;
          }
        }
        await attempt(entry, action);
      });
    } catch (error) {
      failed = error;
    }
    await refresh().catch(changed);
    if (failed) throw new Error(live.get(id).error);
  }

  const have = (name) => installed.get(name);
  const self = { root, global, kernel, notify, ready, refresh, runtime, live, moved, state, have };
  const adopt = adopter(self);

  const api = { list, refresh, act, check, adopt };
  const move = (legacy) =>
    check().then(() => moveFrom({ root, global, entries: state.entries, packages: api, legacy }));
  return { ...api, move };
}

export async function moveFrom({ root, global, entries, packages, legacy = GLOBAL }) {
  if (legacy === global || (await text(root, MOVED)) !== null) return [];
  const old = await globals(root, legacy);
  if (!old.length) return [];
  const present = new Set(
    packages
      .list()
      .filter(({ installs = [] }) => installs.some(({ manager }) => manager === 'panel'))
      .map(({ id }) => id)
  );
  const wanted = entries
    .filter((entry) => old.some(({ name }) => name === entry.package))
    .filter((entry) => !present.has(entry.id));
  if (wanted.some((entry) => entry.registry)) return [];
  const ids = wanted.map((entry) => entry.id);
  for (const id of ids) await packages.act(id, 'install').catch(() => undefined);
  await write(
    root,
    MOVED,
    `${JSON.stringify(old.map(({ name, version }) => `${name}@${version}`))}\n`
  );
  return ids;
}
