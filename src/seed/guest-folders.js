import { foldersOf, mountsOf } from './mount-access.js';

const GUEST = /^guest-[0-9a-f]{10}$/;
export const GUESTS = 'slicc-guests';
export const GUESTS_GID = 899;
const AGENT = '/var/lib/slicc/agent';
const STATE = ['/var/lib/slicc', AGENT];
const PASSED = ['/home', ...STATE];
const READ = [`${AGENT}/prompts`, `${AGENT}/skills`];
const PRIVATE = [`${AGENT}/copies`, `${AGENT}/guests`];
const CLOSED = [
  '/dev/shm',
  '/etc/fnox',
  '/etc/slicc',
  '/opt/user',
  '/run',
  '/srv',
  '/tmp',
  '/var/lib/bios',
  '/var/log',
  '/var/spool',
];
const SYSTEM = [
  '/bin',
  '/dev',
  '/etc',
  '/mnt',
  '/node_modules',
  '/opt',
  '/os',
  '/proc',
  '/sys',
  '/usr',
  '/var',
];
const LATER = { uid: null, gids: [GUESTS_GID] };
const TURNS = 2;
const SET_ID = 0o6000;
const TMP_MODE = 0o700;
const MISSING = ['ENOENT', 'ENOTDIR'];

const refusal = (message) => Object.assign(new Error(message), { code: 'ENOTSUP' });
const permissions = ({ mode }) => mode & 0o7777;
const shown = (path) => (/^[\w./@+-]+$/.test(path) ? path : JSON.stringify(path));

const unless = (value) => (error) => {
  if (MISSING.includes(error.code)) return value;
  throw error;
};
const statOf = (fs, path) => fs.lstat(path).catch(unless(null));
const listed = async (fs, folder) =>
  (await fs.readdir(folder).catch(unless([]))).map(
    (name) => `${folder.replace(/\/$/, '')}/${name}`
  );

async function guestsOf(kernel) {
  await kernel.groups.add(GUESTS, { gid: GUESTS_GID });
  const users = await kernel.users.list();
  const joined = ({ gid, groups }) => [gid, ...groups].includes(GUESTS_GID);
  const other = users.find((user) => !GUEST.test(user.name) && joined(user));
  if (other) throw new Error(`${other.name} is in the group ${GUESTS}, which is only for guests`);
  const guests = users.filter(({ name }) => GUEST.test(name));
  for (const user of guests) if (!joined(user)) await kernel.groups.addMember(GUESTS, user.name);
  return guests.map(({ name, uid, gid, groups, home }) => ({
    name,
    uid,
    home,
    gids: [gid, ...groups, GUESTS_GID],
  }));
}

function rightsOf({ uid, gid, mode }, guest) {
  if (uid === guest.uid) return 0o7;
  return (mode >> (guest.gids.includes(gid) ? 3 : 0)) & 0o7;
}

const kept = (path) => (PASSED.includes(path) ? 0o1 : 0);
const opens = ({ path, stat }, guest) => (rightsOf(stat, guest) & ~kept(path)) !== 0;

async function behind(fs, path) {
  const real = await fs.realpath(path).catch(unless(null));
  if (real === null) return null;
  const above = await Promise.all(foldersOf(real).map((folder) => fs.lstat(folder)));
  return { path, above, fixed: true, stat: await fs.lstat(real) };
}

async function look(fs, path, mounts) {
  const stat = await statOf(fs, path);
  const named = CLOSED.includes(path) || PASSED.includes(path);
  if (stat?.isSymbolicLink) return named ? behind(fs, path) : null;
  const file = stat?.isFile && STATE.some((folder) => path.startsWith(`${folder}/`));
  if (!stat?.isDirectory && !file) return null;
  const on = mounts.filter(({ target }) => path === target || path.startsWith(`${target}/`));
  if (on.some(({ type }) => type !== 'tmpfs')) return null;
  return { path, above: [], fixed: on.length > 0, stat };
}

async function openTo(kernel, fs, guests) {
  const mounts = await mountsOf(kernel);
  const tops = (await listed(fs, '/')).filter((path) => !SYSTEM.includes(path));
  const state = (await Promise.all(STATE.map((folder) => listed(fs, folder)))).flat();
  const paths = new Set([...CLOSED, ...PASSED, ...tops, ...state]);
  for (const path of READ) paths.delete(path);
  const found = await Promise.all([...paths].map((path) => look(fs, path, mounts)));
  return found.filter(
    (place) =>
      place &&
      guests.some(
        (guest) => place.above.every((stat) => rightsOf(stat, guest) & 0o1) && opens(place, guest)
      )
  );
}

const groupOf = (path) => (PRIVATE.includes(path) ? 0 : GUESTS_GID);

function closable({ path, fixed, stat: { uid, gid, mode } }) {
  const plain = !fixed && uid === 0 && (mode & SET_ID) === 0;
  return plain && [0, groupOf(path)].includes(gid) && ((mode >> 3) & 0o7) === (mode & 0o7);
}

function closedMode(path, mode) {
  if (PRIVATE.includes(path)) return mode & 0o7700;
  return (mode & 0o7707) | ((mode & kept(path)) << 3);
}

async function regroup(kernel, places) {
  const paths = places.filter(({ path, stat }) => stat.gid !== groupOf(path));
  if (!paths.length) return '';
  const argv = ['chgrp', '-h', '--', GUESTS, ...paths.map(({ path }) => path)];
  const { status, stderr } = await kernel.run(argv, { cwd: '/' });
  return status ? stderr.trim() || `chgrp exited with ${status}` : '';
}

async function close(kernel, fs, places) {
  const failed = (error) => error.message;
  let why = await regroup(kernel, places).catch(failed);
  for (const { path } of places) {
    const stat = await statOf(fs, path);
    if (!stat || stat.isSymbolicLink || stat.gid !== groupOf(path)) continue;
    const said = await kernel.chmod(path, closedMode(path, permissions(stat))).catch(failed);
    why ||= said ?? '';
  }
  return why;
}

function advice({ path, stat }, guest) {
  const rights = kept(path) ? 'rw' : 'rwx';
  if (PRIVATE.includes(path)) return 'chmod 700';
  if (stat.uid === guest.uid) return 'chown root';
  if (guest.gids.includes(stat.gid)) return `chmod g-${rights}`;
  return stat.gid === 0 ? `chgrp ${GUESTS} and then chmod g-${rights}` : `chmod o-${rights}`;
}

function openLine(place, guests, why) {
  const guest = guests.find((one) => opens(place, one));
  const because = why && closable(place) ? `, because SLICC couldn't close it (${why})` : '';
  return `Guests could open ${shown(place.path)}${because}. Run ${advice(place, guest)} on it first.`;
}

async function closeAll(kernel, fs, guests) {
  let why = '';
  for (let turn = 0; ; turn += 1) {
    const open = await openTo(kernel, fs, guests);
    const ours = turn < TURNS ? open.filter(closable) : [];
    if (ours.length) why = await close(kernel, fs, ours);
    else if (open.length) throw refusal(openLine(open[0], guests, why));
    else return;
  }
}

export async function closeFolders(kernel, fs, user = null) {
  const guests = await guestsOf(kernel).catch((error) => {
    throw refusal(`SLICC can't keep guests to their own folder: ${error.message}`);
  });
  if (user === null) return closeAll(kernel, fs, [...guests, LATER]);
  const guest = guests.find(({ name }) => name === user);
  if (!guest) throw Object.assign(new Error(`no user ${user}`), { code: 'ENOENT' });
  await closeAll(kernel, fs, [guest]);
  return guest;
}

export async function closeAtStart(kernel, attach, warn = console.warn) {
  if (kernel.users?.mode !== 'enforce') return;
  let client;
  try {
    client = await attach(await kernel.connect({ readonly: true, spawn: false, sudo: false }));
    await closeFolders(kernel, client.fs);
  } catch (error) {
    warn(`guests: ${error.message}`);
  } finally {
    await client?.close().catch(() => undefined);
  }
}

export async function ownTmp(fs, { uid, home }, asGuest) {
  const tmp = `${home}/tmp`;
  const look = async () => {
    const stat = await statOf(fs, tmp);
    if (stat && !(stat.isDirectory && stat.uid === uid))
      throw refusal(`${tmp} isn't a folder of the guest's own. Remove it first.`);
    return stat && permissions(stat);
  };
  let mode = await look();
  if (mode === TMP_MODE) return tmp;
  await asGuest(async (client) => {
    if (mode === null) await client.fs.mkdir(tmp);
    if ((await look()) !== TMP_MODE) await client.run(['chmod', '700', '--', tmp], { cwd: '/' });
  });
  mode = await look();
  if (mode !== TMP_MODE) throw refusal(`Others could open ${tmp}. Run chmod 700 on it first.`);
  return tmp;
}

const TEMPORARY = ['TMPDIR', 'TMP', 'TEMP'];

export function temporary(env, { home, tmp }) {
  const own = (value) =>
    typeof value === 'string' && value.startsWith(`${home}/`) && !value.split('/').includes('..');
  return Object.fromEntries(TEMPORARY.map((name) => [name, own(env?.[name]) ? env[name] : tmp]));
}
