const GUEST = /^(dream|guest)-/;
const OTHERS = 0o7;
const AGENTS_ONLY = 'mounts-agents-only';
const expected = new WeakMap();
const agentsOnly = new WeakSet();

export const supportOf = (kernel) => (name) =>
  name === AGENTS_ONLY ? agentsOnly.has(kernel) : kernel.supports?.(name) === true;

export const takesNoOther = (kernel) => supportOf(kernel)('mount-noother');

export function laidOut(kernel, said) {
  const [kind, uid, group, mode] = said.trim().split('|');
  const bits = Number.parseInt(mode, 8);
  const closed = (bits & OTHERS) === 0 && (group === 'cone' || (bits & 0o070) === 0);
  if (kernel.users.mode === 'enforce' && kind === 'directory' && uid === '0' && closed)
    agentsOnly.add(kernel);
}

export function foldersOf(path) {
  const parts = path.split('/').slice(1, -1);
  return ['/', ...parts.map((_, at) => `/${parts.slice(0, at + 1).join('/')}`)];
}

async function resolved(fs, path) {
  const [, above, name] = /^(.*)\/+([^/]+)\/*$/.exec(path) ?? [];
  if (name === undefined) return '/';
  try {
    return await fs.realpath(path);
  } catch {
    return `${(await resolved(fs, above)).replace(/\/$/, '')}/${name}`;
  }
}

function expecting(kernel, spec) {
  const specs = expected.get(kernel) ?? new Set();
  expected.set(kernel, specs);
  specs.add(spec);
  return () => specs.delete(spec);
}

export async function mountsOf(kernel) {
  const there = (await kernel.mounts()).filter(({ state }) => state !== 'failed');
  return [...(expected.get(kernel) ?? []), ...there];
}

const hides = (mask) => (Number.parseInt(mask, 8) & OTHERS) === OTHERS;

function closed(kernel, { type, options = {} }, { uids, gids }) {
  const { uid = 0, gid = 0, umask, fmask = umask, dmask = umask, noother } = options;
  if (uids.includes(Number(uid)) || gids.includes(Number(gid))) return false;
  if (['', '1'].includes(noother) && takesNoOther(kernel)) return true;
  return type === 'fsa' && hides(fmask) && hides(dmask);
}

function passMask(gid, { gids, shared }) {
  if (shared.includes(gid)) return 0o010;
  return gids.includes(gid) ? 0o011 : 0o001;
}

async function reachable(kernel, fs, folder, { mounts, uids, gids, shared }) {
  if (closed(kernel, folder, { uids, gids })) return false;
  for (const path of foldersOf(await resolved(fs, folder.target))) {
    const outer = mounts.find(({ target }) => path === target || path.startsWith(`${target}/`));
    if (outer && closed(kernel, outer, { uids, gids })) return false;
    const stat = outer ? null : await fs.lstat(path).catch(() => null);
    if (!stat?.isDirectory || uids.includes(stat.uid)) continue;
    if ((stat.mode & passMask(stat.gid, { gids, shared })) === 0) return false;
  }
  return true;
}

async function seen(kernel, isUser) {
  const mounts = (await kernel.mounts()).filter(
    ({ type, state }) => type !== 'tmpfs' && state !== 'failed'
  );
  const users = (await kernel.users.list()).filter(({ name }) => isUser(name));
  const groups = users.map((user) => [user.gid, ...user.groups]);
  const gids = groups.flat();
  const shared = gids.filter((gid) => groups.every((mine) => mine.includes(gid)));
  return { mounts, uids: users.map(({ uid }) => uid), gids, shared };
}

export async function openFolder(kernel, fs, user, near = null) {
  const coming = [...(expected.get(kernel) ?? [])];
  const found = await seen(kernel, (name) => name === user);
  for (const folder of [...coming, ...found.mounts])
    if (folder.type !== 'tmpfs' && (near?.(folder) ?? true))
      if (await reachable(kernel, fs, folder, found))
        return openLine(kernel, await resolved(fs, folder.target));
  if (near) return null;
  const mnt = await fs.exists('/mnt');
  return mnt && (await reachable(kernel, fs, { target: '/mnt/folder' }, found)) ? MNT_LINE : null;
}

async function wouldOpen(kernel, fs, folder) {
  if (kernel.users?.mode !== 'enforce' || folder.type === 'tmpfs') return false;
  const found = await seen(kernel, (name) => GUEST.test(name));
  return found.uids.length > 0 && reachable(kernel, fs, folder, found);
}

const CLOSE = 'chgrp cone /mnt && chmod 750 /mnt';
const MNT_LINE = `Every user can open /mnt. Run ${CLOSE} first.`;

function openLine(kernel, target) {
  const or = takesNoOther(kernel) ? ', or add -o noother' : '';
  return target.startsWith('/mnt/')
    ? `Every user could open the folder at ${target}, because /mnt is open to them. Run ${CLOSE} first${or}.`
    : `Every user could open the folder at ${target}. Mount it under /mnt, which only agents can open${or}.`;
}

export function mountGate(state, refused) {
  const restoring = new Map();
  return {
    async admit(req) {
      const { kernel, fs } = state();
      if (req.op !== 'mount') return () => {};
      const arrived = expecting(kernel, req);
      if (!(await wouldOpen(kernel, fs, req))) return arrived;
      arrived();
      refused(req.target, openLine(kernel, req.target));
      return null;
    },
    async place(spec) {
      const { kernel, fs } = state();
      const target = await resolved(fs, spec.target);
      if (await wouldOpen(kernel, fs, { ...spec, target }))
        throw new Error(openLine(kernel, target));
      const arrived = expecting(kernel, spec);
      try {
        await kernel.mount({ ...spec, target });
      } finally {
        arrived();
      }
    },
    expect(entries, specOf) {
      const { kernel } = state();
      for (const entry of entries)
        if (typeof entry.target === 'string')
          restoring.set(entry, expecting(kernel, specOf(entry)));
    },
    arrived(entries) {
      for (const entry of entries) restoring.get(entry)?.();
    },
  };
}
