import { closeFolders, GUESTS, ownTmp, temporary } from './guest-folders.js';
import { foldersOf, openFolder, supportOf } from './mount-access.js';
import { agentTag } from './tags.js';

const USER = /^guest-([0-9a-f]{10})$/;
const READS = /^guest:([0-9a-f]{10}):reads$/;
export const CONE = /^cone(-[1-9]\d*)?$/;
export const RESERVED = /^(dream|guest)-/;
export const SEATS = '/var/lib/slicc/agent/guests';
const ACCOUNT = { homeMode: 0o700, umask: 0o077 };
export const WORK = { sudo: false };
export const OFFLINE = 'connect-network-false';
const NO_RETRIES = { pnpm_config_fetch_retries: '0' };
export const READING = { readonly: true, spawn: false, sudo: false };
const QUOTA = 'user-quota';
export const MOST_STORED = 2 * 1024 ** 3;
export const LEAST_STORED = 100 * 1024 ** 2;
const FREE_SHARE = 1 / 4;
const PATIENCE = 3000;
const CHMOD_PATIENCE = 30_000;
const NEEDED = ['connect-sudo-false', 'connect-spawn-false', 'connect-readonly'];

const FIELDS = {
  fs: ['method', 'args'],
  spawn: ['argv', 'options'],
  kill: ['pid', 'signal'],
  ps: [],
  trace: ['tag', 'limit'],
  untrace: ['trace'],
  detach: ['kill'],
};
const PATHS = ['readFile', 'stat', 'lstat', 'realpath'];
export const CALLS = {
  work: {
    ops: Object.keys(FIELDS),
    files: [...PATHS, 'writeFile', 'mkdir', 'readdir', 'rm', 'rename', 'exists'],
  },
  reads: { ops: ['fs', 'detach'], files: PATHS },
};

export const failure = (code, message) => Object.assign(new Error(message), { code });

export const refused = (text) => failure('EPERM', `bios refuses ${text}`);

export function guestAgent(user) {
  const key = USER.exec(user)?.[1];
  return key ? `guest:${key}` : null;
}

export const asksForGuest = ({ user, agentId }) => /^guest-/.test(user) || /^guest:/.test(agentId);

export const given = (options) =>
  Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));

export function same(options, wanted) {
  const keys = Object.keys(options);
  return (
    keys.length === Object.keys(wanted).length && keys.every((key) => options[key] === wanted[key])
  );
}

const only = (from, keys) => given(Object.fromEntries(keys.map((key) => [key, from[key]])));

function passed(data, { ops, files }) {
  const { hello, traceAck, id, op, method, options } = data ?? {};
  if (hello) return { hello: only(hello, ['protocol', 'lock', 'capabilities']) };
  if (typeof traceAck === 'number' && ops.includes('trace')) return { traceAck };
  if (typeof id !== 'number' || !ops.includes(op)) return null;
  if (op === 'fs' && !files.includes(method)) return null;
  if (op === 'spawn' && options?.user !== undefined) return null;
  return { id, op, ...only(data, FIELDS[op]) };
}

function answerTo({ id, nid }, { message, code }) {
  return nid === undefined ? { id, error: message, code } : { net: 'error', nid, message, code };
}

export const launching =
  ({ offline, home, tmp }) =>
  (call) => {
    if (call?.op !== 'spawn') return call;
    const given = call.options?.env;
    const env = {
      ...(offline ? NO_RETRIES : {}),
      ...given,
      ...(home && temporary(given, { home, tmp })),
    };
    return { ...call, options: { ...call.options, env } };
  };

export function filtered(kernelPort, agentId, calls, { check, launch = (call) => call } = {}) {
  const { port1: near, port2: far } = new MessageChannel();
  const refuse = (data, error) => near.postMessage(answerTo(data, error));
  const close = () => {
    near.close();
    kernelPort.close();
  };
  let leaving = null;
  near.addEventListener('message', ({ data }) => {
    const call = launch(passed(data, calls));
    if (call?.op === 'detach') leaving = call.id;
    if (!call) {
      if (data?.id === undefined && data?.nid === undefined) return;
      const named = data.op === 'fs' ? data.method : (data.op ?? data.net);
      refuse(data, refused(`${agentId} the call ${named}`));
    } else if (check && call.method === 'readFile')
      check(call.args?.[0]).then(
        () => kernelPort.postMessage(call),
        (error) => refuse(call, error)
      );
    else kernelPort.postMessage(call);
  });
  kernelPort.addEventListener('message', ({ data }) => {
    near.postMessage(data);
    if (data?.bye !== undefined || (leaving !== null && data?.id === leaving)) close();
  });
  near.addEventListener('close', close);
  kernelPort.addEventListener('close', close);
  near.start();
  kernelPort.start();
  return far;
}

const rooted = (stat, kind, mode) =>
  stat[kind] === true && stat.uid === 0 && stat.gid === 0 && (stat.mode & 0o7777) === mode;

async function seatOf(fs, key, now) {
  const path = `${SEATS}/${key}.json`;
  if ((await fs.realpath(path)) !== path) return null;
  if (!rooted(await fs.lstat(SEATS), 'isDirectory', 0o700)) return null;
  if (!rooted(await fs.lstat(path), 'isFile', 0o600)) return null;
  const { v, cone, expiresAt } = JSON.parse(await fs.readText(path));
  const live = expiresAt === null || (Number.isFinite(expiresAt) && expiresAt > now);
  return v === 1 && live && CONE.test(cone) ? cone : null;
}

const closed = (path) => failure('EACCES', `${path}: a guest or a dream could change this folder`);

async function readable(kernel, fs, path) {
  if (typeof path !== 'string' || (await fs.realpath(path)) !== path)
    throw failure('EACCES', `${path}: not a resolved path`);
  const mounts = (await kernel.mounts()).filter(({ type }) => type !== 'tmpfs');
  if (mounts.some(({ target }) => path === target || path.startsWith(`${target}/`)))
    throw failure('ENOTSUP', `${path}: a mounted folder`);
  const guests = (await kernel.users.list()).filter(({ name }) => RESERVED.test(name));
  const uids = guests.map(({ uid }) => uid);
  const gids = guests.flatMap(({ gid, groups }) => [gid, ...groups]);
  for (const folder of foldersOf(path)) {
    const { uid, gid, mode } = await fs.lstat(folder);
    if (uids.includes(uid) || mode & 0o002 || (mode & 0o020 && gids.includes(gid)))
      throw closed(path);
  }
  if (!(await fs.lstat(path)).isFile) throw failure('EACCES', `${path}: not a regular file`);
}

export async function demote(kernel, privileged, names) {
  if (!names.length) return;
  for (const { name: group, members } of await kernel.groups.list())
    for (const user of members)
      if (names.includes(user) && (privileged(group) || RESERVED.test(group)))
        await kernel.groups.removeMember(group, user);
}

async function joinGuests(kernel, user, warn) {
  try {
    await kernel.groups.addMember(GUESTS, user);
  } catch (error) {
    warn(`${user} is not in the group ${GUESTS}: ${error.message}`);
  }
}

async function within(task, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([task, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function shareFor(used, estimate) {
  const { quota, usage } = await estimate().catch(() => ({}));
  const free = quota - usage;
  if (!Number.isFinite(free)) return MOST_STORED;
  return Math.min(MOST_STORED, Math.floor((Math.max(0, free) + used) * FREE_SHARE));
}

function storageLimits({ users, supported, estimate, least, patience, warn }) {
  const setting = new Map();
  let told = false;

  async function set(user, late) {
    if (late()) return;
    const known = await users.quota(user);
    if (late()) return;
    if (!known) await users.setQuota(user, MOST_STORED);
    const { limit, used } = known ?? (await users.quota(user));
    const wanted = Math.max(used, least, await shareFor(used, estimate));
    if (wanted !== limit && !late()) await users.setQuota(user, wanted);
  }

  return async (user) => {
    if (!supported) {
      if (!told) warn('guests have no storage limit: this kernel has no user-quota');
      told = true;
      return;
    }
    let late = false;
    let timer;
    const before = setting.get(user) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(() => set(user, () => late));
    setting.set(user, mine);
    const waited = new Promise((_, reject) => {
      timer = setTimeout(() => {
        late = true;
        reject(new Error(`the kernel took over ${patience} ms`));
      }, patience);
    });
    try {
      await Promise.race([mine, waited]);
    } catch (error) {
      warn(`the storage limit of ${user} was not set: ${error.message}`);
    } finally {
      clearTimeout(timer);
    }
  };
}

export function guestUsers({
  kernel,
  requests,
  attach,
  privileged,
  now = Date.now,
  estimate = async () => navigator.storage.estimate(),
  least = LEAST_STORED,
  patience = PATIENCE,
  warn = console.warn,
}) {
  const supports = supportOf(kernel);
  const limitStorage = storageLimits({
    users: kernel.users,
    supported: supports(QUOTA),
    estimate,
    least,
    patience,
    warn,
  });
  let root = null;
  const files = async () => {
    root ??= kernel.connect({ ...READING, tag: agentTag('root') }).then(attach);
    const mine = root;
    const forget = () => {
      if (root === mine) root = null;
    };
    const client = await mine.catch((error) => {
      forget();
      throw error;
    });
    void client.closed.then(forget);
    return client.fs;
  };
  const ready = (who, more = []) => {
    if (kernel.users?.mode !== 'enforce')
      throw refused(`${who}, because kernel users aren't 'enforce'`);
    const missing = [...NEEDED, ...more].filter((name) => !supports(name));
    if (missing.length) throw failure('ENOSYS', `${who}: this kernel has no ${missing.join(', ')}`);
  };
  const open = async (path) => readable(kernel, await files(), path);
  const seated = async (key) => {
    const cone = await files()
      .then((fs) => seatOf(fs, key, now()))
      .catch(() => null);
    if (cone === null) throw failure('ESTALE', `the seat of guest-${key} has ended`);
    return cone;
  };

  async function read(user, agentId, options) {
    const key = READS.exec(agentId)?.[1];
    if (!key || !CONE.test(user) || !same(options, READING))
      throw refused(`${agentId} as the kernel user ${user}`);
    ready(agentId);
    if ((await seated(key)) !== user) throw refused(`${agentId} the files of ${user}`);
    const port = await kernel.connect({ user, tag: agentTag(agentId), ...READING });
    return filtered(port, agentId, CALLS.reads, {
      check: open,
    });
  }

  async function work(user, agentId, options) {
    if (!guestAgent(user) || guestAgent(user) !== agentId || !same(options, WORK))
      throw refused(`${agentId ?? 'an agent'} as the kernel user ${user}`);
    ready(agentId);
    const key = USER.exec(user)[1];
    await seated(key);
    await limitStorage(user);
    await seated(key);
    await demote(kernel, privileged, [user]);
    const fs = await files();
    const guest = await closeFolders(kernel, fs, user);
    const folder = await openFolder(kernel, fs, user);
    if (folder) throw failure('ENOTSUP', folder);
    const offline = supports(OFFLINE);
    const own = {
      user,
      tag: agentTag(agentId),
      ...WORK,
      ...(offline ? { network: false } : {}),
    };
    const tmp = await ownTmp(fs, guest, async (task) => {
      const client = await attach(await kernel.connect(own));
      try {
        await within(task(client), CHMOD_PATIENCE, `making ${guest.home}/tmp`);
      } finally {
        await client.close({ kill: true }).catch(() => undefined);
      }
    });
    await seated(key);
    const port = await kernel.connect({ ...own, ...(requests ? { requests } : {}) });
    const launch = launching({ offline, home: guest.home, tmp });
    return filtered(port, agentId, CALLS.work, { launch });
  }

  return {
    supports,
    ready,
    files,
    readable: open,
    connect: async ({ user, agentId, ...options }) =>
      (guestAgent(user) ? work : read)(user, agentId, given(options)),
    ...(supports(QUOTA) && {
      async quota(name) {
        if (!guestAgent(name)) throw refused(`the storage limit of ${name}: only a guest has one`);
        return (await kernel.users.quota(name)) ?? null;
      },
    }),
    async add({ name, ...fields }) {
      if (!guestAgent(name) || !same(given(fields), ACCOUNT))
        throw refused(`the kernel user ${name}: a guest is guest-<10 hex digits>, home 0700`);
      ready(name);
      await kernel.users.add({ name, ...ACCOUNT });
      await demote(kernel, privileged, [name]);
      await joinGuests(kernel, name, warn);
      await limitStorage(name);
      return (await kernel.users.list()).find((user) => user.name === name);
    },
  };
}
