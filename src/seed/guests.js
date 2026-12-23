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

const offlineSpawn = (call) =>
  call?.op === 'spawn'
    ? { ...call, options: { ...call.options, env: { ...NO_RETRIES, ...call.options?.env } } }
    : call;

export function filtered(kernelPort, agentId, calls, { check, offline } = {}) {
  const { port1: near, port2: far } = new MessageChannel();
  const refuse = (data, error) => near.postMessage(answerTo(data, error));
  const close = () => {
    near.close();
    kernelPort.close();
  };
  let leaving = null;
  near.addEventListener('message', ({ data }) => {
    const asked = passed(data, calls);
    const call = offline ? offlineSpawn(asked) : asked;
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

export function guestUsers({ kernel, requests, attach, privileged, now = Date.now }) {
  const supports = supportOf(kernel);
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
    await seated(USER.exec(user)[1]);
    await demote(kernel, privileged, [user]);
    const folder = await openFolder(kernel, await files(), user);
    if (folder) throw failure('ENOTSUP', folder);
    const offline = supports(OFFLINE);
    const port = await kernel.connect({
      user,
      tag: agentTag(agentId),
      ...WORK,
      ...(offline ? { network: false } : {}),
      ...(requests ? { requests } : {}),
    });
    return filtered(port, agentId, CALLS.work, { offline });
  }

  return {
    supports,
    ready,
    files,
    readable: open,
    connect: async ({ user, agentId, ...options }) =>
      (guestAgent(user) ? work : read)(user, agentId, given(options)),
    async add({ name, ...fields }) {
      if (!guestAgent(name) || !same(given(fields), ACCOUNT))
        throw refused(`the kernel user ${name}: a guest is guest-<10 hex digits>, home 0700`);
      ready(name);
      await kernel.users.add({ name, ...ACCOUNT });
      await demote(kernel, privileged, [name]);
      return (await kernel.users.list()).find((user) => user.name === name);
    },
  };
}
