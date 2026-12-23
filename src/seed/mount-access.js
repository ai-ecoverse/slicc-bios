const GUEST = /^guest-/;
const OTHERS = 0o7;
const expected = new WeakMap();

export const takesNoOther = (kernel) => kernel.supports?.('mount-noother') === true;

export function foldersOf(path) {
  const parts = path.split('/').slice(1, -1);
  return ['/', ...parts.map((_, at) => `/${parts.slice(0, at + 1).join('/')}`)];
}

function expecting(kernel, spec) {
  const specs = expected.get(kernel) ?? new Set();
  expected.set(kernel, specs);
  specs.add(spec);
  return () => specs.delete(spec);
}

const hides = (mask) => (Number.parseInt(mask, 8) & OTHERS) === OTHERS;

function closed(kernel, { type, options = {} }, { uids, gids }) {
  const { uid = 0, gid = 0, umask, fmask = umask, dmask = umask, noother } = options;
  if (uids.includes(Number(uid)) || gids.includes(Number(gid))) return false;
  if (['', '1'].includes(noother) && takesNoOther(kernel)) return true;
  return type === 'fsa' && hides(fmask) && hides(dmask);
}

async function reachable(kernel, fs, folder, { mounts, uids, gids }) {
  if (closed(kernel, folder, { uids, gids })) return false;
  for (const path of foldersOf(folder.target)) {
    const outer = mounts.find(({ target }) => path === target || path.startsWith(`${target}/`));
    if (outer && closed(kernel, outer, { uids, gids })) return false;
    const stat = outer ? null : await fs.lstat(path).catch(() => null);
    if (!stat?.isDirectory || uids.includes(stat.uid)) continue;
    if ((stat.mode & (gids.includes(stat.gid) ? 0o011 : 0o001)) === 0) return false;
  }
  return true;
}

async function seen(kernel, isUser) {
  const mounts = (await kernel.mounts()).filter(
    ({ type, state }) => type !== 'tmpfs' && state !== 'failed'
  );
  const users = (await kernel.users.list()).filter(({ name }) => isUser(name));
  const gids = users.flatMap(({ gid, groups }) => [gid, ...groups]);
  return { mounts, uids: users.map(({ uid }) => uid), gids };
}

export async function openFolder(kernel, fs, user) {
  const coming = [...(expected.get(kernel) ?? [])];
  const found = await seen(kernel, (name) => name === user);
  for (const folder of [...coming, ...found.mounts])
    if (folder.type !== 'tmpfs' && (await reachable(kernel, fs, folder, found)))
      return folder.target;
  return null;
}

async function wouldOpen(kernel, fs, folder) {
  if (kernel.users?.mode !== 'enforce' || folder.type === 'tmpfs') return false;
  const found = await seen(kernel, (name) => GUEST.test(name));
  return found.uids.length > 0 && reachable(kernel, fs, folder, found);
}

export const openLine = (target) =>
  target.startsWith('/mnt/')
    ? `Every user could open the folder at ${target}, because /mnt is open to them. Run chgrp cone /mnt && chmod 750 /mnt first.`
    : `Every user could open the folder at ${target}. Mount it under /mnt, which only agents can open.`;

export function mountGate(state, refused) {
  const restoring = new Map();
  return {
    async admit(req) {
      const { kernel, fs } = state();
      if (req.op !== 'mount') return () => {};
      const arrived = expecting(kernel, req);
      if (!(await wouldOpen(kernel, fs, req))) return arrived;
      arrived();
      refused(req.target);
      return null;
    },
    async place(spec) {
      const { kernel, fs } = state();
      if (await wouldOpen(kernel, fs, spec)) throw new Error(openLine(spec.target));
      const arrived = expecting(kernel, spec);
      try {
        await kernel.mount(spec);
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
