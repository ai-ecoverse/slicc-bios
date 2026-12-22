import { production } from './site.js';
import { agentTag } from './tags.js';

const MODES = ['off', 'report', 'enforce'];
const KEY = 'slicc-os.users';
const CONE = /^cone(-[1-9]\d*)?$/;
const SCOOP = /^scoop-[a-z0-9][a-z0-9._-]*$/;
const DREAM = /^dream-[0-9a-f]{10}$/;
const READS = /^dream:[0-9a-f]{10}:reads$/;
const DREAM_FIELDS = ['name', 'homeMode', 'umask'];
const FILE_READS = ['readFile', 'stat', 'lstat', 'readdir', 'realpath', 'readlink', 'exists'];
export const DEVICE_GROUPS = { dialout: 20, plugdev: 46, bluetooth: 110, audio: 29 };
const DEVICES = Object.keys(DEVICE_GROUPS);
export const PRODUCTION_USERS = 'enforce';

export function usersMode({
  hash = location.hash,
  storage = localStorage,
  host = location.hostname,
  warn = console.warn,
} = {}) {
  const asked = new URLSearchParams(hash.slice(1)).get('users');
  if (production(host)) {
    if (asked !== null || storage.getItem(KEY) !== null) {
      storage.removeItem(KEY);
      warn(`SLICC runs kernel users '${PRODUCTION_USERS}' and ignores any other mode`);
    }
    return PRODUCTION_USERS;
  }
  if (MODES.includes(asked)) storage.setItem(KEY, asked);
  const mode = storage.getItem(KEY);
  return MODES.includes(mode) ? mode : PRODUCTION_USERS;
}

export function agentFor(user) {
  if (CONE.test(user)) return `cone:${user}`;
  if (SCOOP.test(user)) return `scoop:${user.slice('scoop-'.length)}`;
  return null;
}

function refused(text) {
  return Object.assign(new Error(`bios refuses ${text}`), { code: 'EPERM' });
}

function agentUser(name) {
  if (!agentFor(name))
    throw refused(`the kernel user ${name}: agents run as cone, cone-<n> or scoop-<folder>`);
  return name;
}

function cone(name) {
  if (!CONE.test(name)) throw refused(`the group ${name}: an agent's group is its cone's`);
  return name;
}

function spec({ name, home, groups: asked = [], umask, homeGroup, homeMode }) {
  agentUser(name);
  const scoop = SCOOP.test(name);
  const groups = scoop || asked.includes('sudo') ? asked : [...asked, 'sudo'];
  for (const group of groups)
    if (!DEVICES.includes(group) && (scoop || group !== 'sudo')) cone(group);
  if (scoop && groups.includes('sudo')) throw refused(`sudo for the scoop ${name}`);
  if (homeGroup !== undefined) cone(homeGroup);
  return {
    name,
    groups: [...groups, ...DEVICES.filter((group) => !groups.includes(group))],
    ...(home === undefined ? {} : { home }),
    ...(umask === undefined ? {} : { umask }),
    ...(homeGroup === undefined ? {} : { homeGroup }),
    ...(homeMode === undefined ? {} : { homeMode }),
  };
}

function dreams(user, agentId) {
  if (typeof agentId !== 'string') return false;
  return DREAM.test(user)
    ? agentId === user.replace('-', ':')
    : CONE.test(user) && READS.test(agentId);
}

function dreamSpec(asked) {
  const given = Object.entries(asked).filter(([, value]) => value !== undefined);
  for (const [field] of given)
    if (!DREAM_FIELDS.includes(field)) throw refused(`${field} for the dream ${asked.name}`);
  return Object.fromEntries(given);
}

function coneIn(group, user) {
  if (!CONE.test(user))
    throw refused(`${user} in the group ${group}: only cones join a dream's group`);
  return user;
}

const privileged = (group) =>
  ['sudo', ...DEVICES].includes(group) || [CONE, SCOOP, DREAM].some((kind) => kind.test(group));

async function demote(kernel, names) {
  for (const { name: group, members } of await kernel.groups.list())
    for (const user of members)
      if (names.includes(user) && privileged(group)) await kernel.groups.removeMember(group, user);
}

function fileRead({ hello, id, op, method, args }) {
  if (hello) return { hello };
  if (op === 'detach') return { id, op };
  return op === 'fs' && FILE_READS.includes(method) ? { id, op, method, args } : null;
}

function readsOnly(kernelPort, agentId) {
  const { port1: near, port2: far } = new MessageChannel();
  near.addEventListener('message', ({ data }) => {
    const read = fileRead(data);
    if (read) return kernelPort.postMessage(read);
    const { message, code } = refused(`${agentId} anything but reading files`);
    const { id, nid } = data;
    near.postMessage(
      nid === undefined ? { id, error: message, code } : { net: 'error', nid, message, code }
    );
  });
  kernelPort.addEventListener('message', ({ data }) => near.postMessage(data));
  near.addEventListener('close', () => kernelPort.close());
  kernelPort.addEventListener('close', () => near.close());
  near.start();
  kernelPort.start();
  return far;
}

async function connectDream(kernel, user, agentId) {
  if (kernel.users?.mode !== 'enforce')
    throw refused(`${agentId}: a dream needs kernel users to be 'enforce'`);
  if (DREAM.test(user)) await demote(kernel, [user]);
  const port = await kernel.connect({ user, tag: agentTag(agentId) });
  return DREAM.test(user) ? port : readsOnly(port, agentId);
}

export function kernelSource(kernel, requests) {
  const bound = requests ? { requests } : {};
  const connect = (options) => {
    if (options === undefined || options === null || !('user' in options))
      return kernel.connect({ tag: agentTag('root'), ...bound });
    const { user, agentId } = options;
    if (typeof user !== 'string')
      throw refused(`${agentId ?? 'an agent'} as a kernel user that isn't a name`);
    if (dreams(user, agentId)) return connectDream(kernel, user, agentId);
    if (!agentFor(user) || agentFor(user) !== agentId) {
      throw refused(`${agentId ?? 'an agent'} as the kernel user ${user}`);
    }
    return kernel.connect({ user, tag: agentTag(agentId), ...bound });
  };
  const users = kernel.users;
  if (!users || users.mode === 'off') return { connect };
  const shareMounts = async (name) => {
    if (name === 'cone' || !agentFor(name)) return;
    try {
      await kernel.groups.addMember('cone', name);
    } catch {}
  };
  return {
    connect,
    users: {
      mode: users.mode,
      add: async (asked) => {
        if (DREAM.test(asked.name)) {
          const dream = await users.add(dreamSpec(asked));
          await demote(kernel, [asked.name]);
          return dream;
        }
        const added = await users.add(spec(asked));
        await shareMounts(asked.name);
        return added;
      },
      remove: async (name, options) => users.remove(agentUser(name), options),
      list: () => users.list(),
    },
    groups: {
      list: () => kernel.groups.list(),
      addMember: async (group, user) =>
        DREAM.test(group)
          ? kernel.groups.addMember(group, coneIn(group, user))
          : kernel.groups.addMember(cone(group), agentUser(user)),
      removeMember: async (group, user) =>
        DREAM.test(group)
          ? kernel.groups.removeMember(group, coneIn(group, user))
          : kernel.groups.removeMember(cone(group), DREAM.test(user) ? user : agentUser(user)),
    },
  };
}

export async function deviceGroups(kernel) {
  if (!kernel.users || kernel.users.mode === 'off') return [];
  const users = await kernel.users.list();
  await demote(
    kernel,
    users.map((user) => user.name).filter((name) => DREAM.test(name))
  );
  for (const [group, gid] of Object.entries(DEVICE_GROUPS)) await kernel.groups.add(group, { gid });
  const agents = users.filter((user) => agentFor(user.name));
  for (const user of agents) {
    for (const group of DEVICES) await kernel.groups.addMember(group, user.name);
    if (user.name === 'cone') continue;
    try {
      await kernel.groups.addMember('cone', user.name);
    } catch {}
  }
  return agents.map((user) => user.name);
}

export async function addCone(kernel, name = 'cone') {
  if (!kernel.users || kernel.users.mode === 'off') return null;
  return kernel.users.add({ name, groups: ['sudo'], homeMode: 0o710, umask: 0o077 });
}

export const LEGACY = [
  '/home/.pi',
  '/home/.slicc',
  '/home/sprinkles',
  '/home/.gelatiere',
  '/home/.welcomed',
  '/home/.welcome.json',
  '/home/sessions',
  '/home/.local',
  '/scoops',
];
export const LOCKED = 'var/lib/slicc/legacy-locked';

export async function lockLegacy(kernel, { text, write, root }) {
  if (!kernel.users || kernel.users.mode === 'off') return false;
  if ((await text(root, LOCKED)) !== null) return false;
  const script = 'for p in "$@"; do [ -e "$p" ] && chmod -R go-rwx "$p"; done; true';
  const { status, stderr } = await kernel.run(['bash', '-c', script, 'lock', ...LEGACY], {
    cwd: '/',
  });
  if (status) throw new Error(stderr.trim() || `chmod exited with ${status}`);
  await write(root, LOCKED, `${new Date().toISOString()}\n`);
  return true;
}

export function kernelUsers(mode, hooks = {}) {
  return mode === 'off' ? { users: 'off' } : { users: mode, ...hooks };
}

export function homeSkips(passwd) {
  const homes = (passwd ?? '')
    .split('\n')
    .map((line) => line.split(':')[5])
    .filter((home) => home?.startsWith('/home/'));
  return homes.flatMap((home) => [`${home}/.local/share/pnpm`, `${home}/.cache`]);
}

export function underProtected(target, paths) {
  return paths.some(
    (path) =>
      target === path ||
      target.startsWith(`${path}/`) ||
      target === '/' ||
      path.startsWith(`${target.replace(/\/$/, '')}/`)
  );
}

function places(dropped, paths) {
  const tops = paths
    .filter((path) => dropped.some(({ target }) => underProtected(target, [path])))
    .map((path) => `/${path.split('/')[1]}`);
  return [...new Set(tops)].join(', ');
}

const full = (error) =>
  error instanceof DOMException && ['QuotaExceededError', 'SecurityError'].includes(error.name);

export function keepMounts(storage, key, list) {
  try {
    storage.setItem(key, JSON.stringify(list));
  } catch (error) {
    if (!full(error)) throw error;
    try {
      storage.removeItem(key);
    } catch (removal) {
      if (!full(removal)) throw removal;
    }
  }
}

export function dropProtectedMounts({ storage, key, paths, notices }) {
  let list;
  try {
    list = JSON.parse(storage.getItem(key) ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const dropped = list.filter(
    (entry) => typeof entry?.target === 'string' && underProtected(entry.target, paths)
  );
  if (!dropped.length) return [];
  keepMounts(
    storage,
    key,
    list.filter((entry) => !dropped.includes(entry))
  );
  const where = dropped.map(({ target }) => target).join(', ');
  const one = dropped.length === 1;
  notices.show(
    {
      id: `mounts-protected:${where}`,
      tone: 'warning',
      title: one ? 'A remembered folder wasn’t mounted' : 'Some remembered folders weren’t mounted',
      body: `SLICC keeps its own code in ${places(dropped, paths)}, so it no longer mounts folders there. Not mounted: ${where}. Mount ${one ? 'it' : 'them'} somewhere else, such as /mnt.`,
      actions: [],
    },
    () => {}
  );
  return dropped;
}
