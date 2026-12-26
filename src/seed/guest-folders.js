import { foldersOf, mountsOf } from './mount-access.js';

const GUEST = /^guest-[0-9a-f]{10}$/;
const AGENT_USER = /^(cone(-[1-9]\d*)?|scoop-[a-z0-9][a-z0-9._-]*)$/;
export const GUESTS = 'slicc-guests';
export const GUESTS_GID = 899;
export const LISTS = 'connect-folders';
export const MTAB = '/etc/mtab';
const AGENT = '/var/lib/slicc/agent';
const STATE = ['/var/lib/slicc', AGENT];
export const HOMES = '/var/guests';
const HOMES_MODE = 0o710;
const PASSED = [HOMES, ...STATE];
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
const LISTED = ['/', '/opt', '/var', '/var/lib', HOMES, ...STATE];
const WITH_FILES = ['/', HOMES, ...STATE];
const KEPT = [
  ...READ,
  '/bin',
  '/dev',
  '/etc',
  '/mnt',
  '/node_modules',
  '/opt',
  '/opt/agent',
  '/opt/slicc',
  '/os',
  '/proc',
  '/sys',
  '/usr',
  '/var',
  '/var/lib',
];
export const WATCHED = ['/etc', ...LISTED];
const LATER = { uid: null, gids: [GUESTS_GID] };
const TURNS = 2;
const SET_ID = 0o6000;
const TMP_MODE = 0o700;
const MISSING = ['ENOENT', 'ENOTDIR'];

const settled = new WeakSet();

export const refusal = (message) => Object.assign(new Error(message), { code: 'ENOTSUP' });
export const permissions = ({ mode }) => mode & 0o7777;
export const shown = (path) => (/^[\w./@+-]+$/.test(path) ? path : JSON.stringify(path));

const unless = (value) => (error) => {
  if (MISSING.includes(error.code)) return value;
  throw error;
};
export const statOf = (fs, path) => fs.lstat(path).catch(unless(null));
export const homeOf = (name) => `${HOMES}/${name}`;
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
  const owners = new Map([[0, [0]]]);
  for (const { name, uid, gid } of users) if (AGENT_USER.test(name)) owners.set(uid, [0, gid]);
  return {
    owners,
    homes: guests.map(({ name }) => homeOf(name)),
    guests: guests.map(({ name, uid, gid, groups, home }) => ({
      name,
      uid,
      home,
      gids: [gid, ...groups, GUESTS_GID],
    })),
  };
}

export const homesSettled = (kernel) => settled.has(kernel);

export const settleHomes = (kernel) => settled.add(kernel);

const passedOf = (kernel, guests, elsewhere) => {
  const needed = !elsewhere || (!homesSettled(kernel) && guests.some(({ home }) => inHome(home)));
  return needed ? ['/home', ...PASSED] : PASSED;
};

export const inHome = (home) => home.startsWith('/home/');

function rightsOf({ uid, gid, mode }, guest) {
  if (uid === guest.uid) return 0o7;
  return (mode >> (guest.gids.includes(gid) ? 3 : 0)) & 0o7;
}

const opens = ({ pass, stat }, guest) => (rightsOf(stat, guest) & ~pass) !== 0;

const blocks = ({ pass, stat: { gid, mode } }) =>
  gid === GUESTS_GID && (mode & pass) !== 0 && ((mode >> 3) & pass) === 0;

export const isHomes = ({ uid, gid, mode }) =>
  uid === 0 && gid === GUESTS_GID && permissions({ mode }) === HOMES_MODE;
const loose = ({ path, stat }) => path === HOMES && !isHomes(stat);

async function behind(fs, path, pass) {
  const real = await fs.realpath(path).catch(unless(null));
  if (real === null) return null;
  const above = await Promise.all(foldersOf(real).map((folder) => fs.lstat(folder)));
  return { path, pass, above, fixed: true, stat: await fs.lstat(real) };
}

async function look(fs, path, { mounts, passed }) {
  const stat = await statOf(fs, path);
  const pass = passed.includes(path) ? 0o1 : 0;
  const named = pass || path === '/home' || path === HOMES || CLOSED.includes(path);
  if (stat?.isSymbolicLink) return named ? behind(fs, path, pass) : null;
  const file = stat?.isFile && WITH_FILES.includes(foldersOf(path).at(-1));
  if (!stat?.isDirectory && !file) return null;
  const on = mounts.filter(({ target }) => path === target || path.startsWith(`${target}/`));
  if (on.some(({ type }) => type !== 'tmpfs')) return null;
  return { path, pass, above: [], fixed: on.length > 0, stat };
}

async function lookAll(kernel, fs, { homes, passed }) {
  const mounts = await mountsOf(kernel);
  const inside = (await Promise.all(LISTED.map((folder) => listed(fs, folder)))).flat();
  const paths = new Set([...CLOSED, '/home', ...PASSED, ...inside]);
  for (const path of [...KEPT, ...homes]) paths.delete(path);
  const found = await Promise.all([...paths].map((path) => look(fs, path, { mounts, passed })));
  return found.filter(Boolean);
}

const openTo = (guests) => (place) =>
  guests.some(
    (guest) => place.above.every((stat) => rightsOf(stat, guest) & 0o1) && opens(place, guest)
  );

const groupOf = (path) => (PRIVATE.includes(path) ? 0 : GUESTS_GID);

const closable =
  (owners) =>
  ({ path, fixed, stat: { uid, gid, mode } }) => {
    if (fixed || mode & SET_ID || (PRIVATE.includes(path) && uid !== 0)) return false;
    if (!owners.get(uid)?.concat(groupOf(path)).includes(gid)) return false;
    if (path === HOMES) return true;
    const group = (mode >> 3) & 0o7;
    return [0, mode & 0o7].includes(group) || (gid === GUESTS_GID && group === 0o1);
  };

function closedMode({ path, pass }, mode) {
  if (path === HOMES) return HOMES_MODE;
  if (PRIVATE.includes(path)) return mode & 0o7700;
  return (mode & 0o7707) | ((mode & pass) << 3);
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
  for (const place of places) {
    const { path } = place;
    const stat = await statOf(fs, path);
    if (!stat || stat.isSymbolicLink || stat.gid !== groupOf(path)) continue;
    const said = await kernel.chmod(path, closedMode(place, permissions(stat))).catch(failed);
    why ||= said ?? '';
  }
  return why;
}

function advice({ path, pass, stat }, guest) {
  const rights = pass ? 'rw' : 'rwx';
  if (PRIVATE.includes(path)) return 'chmod 700';
  if (stat.uid === guest.uid) return 'chown root';
  if (guest.gids.includes(stat.gid)) return `chmod g-${rights}`;
  if (stat.gid === 0) return `chgrp ${GUESTS} and then chmod g-${rights}`;
  return stat.mode & 0o070 ? `chmod o-${rights}` : 'chmod g=o,o=';
}

function openLine(place, guests, why) {
  const guest = guests.find((one) => opens(place, one));
  const because = why ? `, because SLICC couldn't close it (${why})` : '';
  return `Guests could open ${shown(place.path)}${because}. Run ${advice(place, guest)} on it first.`;
}

export async function closeHomes(kernel, fs) {
  await kernel.groups.add(GUESTS, { gid: GUESTS_GID });
  const place = await look(fs, HOMES, { mounts: await mountsOf(kernel), passed: [HOMES] });
  const mayClose = closable(new Map([[0, [0]]]));
  return place && loose(place) && mayClose(place) ? close(kernel, fs, [place]) : '';
}

async function closeAll(kernel, fs, { guests, owners, ...places }) {
  const isOpen = openTo(guests);
  const mayClose = closable(owners);
  let why = '';
  for (let turn = 0; ; turn += 1) {
    const found = await lookAll(kernel, fs, places);
    const open = found.filter(isOpen);
    const ours = found.filter(
      (place) => mayClose(place) && (isOpen(place) || blocks(place) || loose(place))
    );
    if (ours.length && turn < TURNS) why = await close(kernel, fs, ours);
    else if (open.length) throw refusal(openLine(open[0], guests, mayClose(open[0]) && why));
    else return;
  }
}

async function sought(kernel, { user = null, elsewhere = false }) {
  const { guests, ...known } = await guestsOf(kernel).catch((error) => {
    throw refusal(`SLICC can't keep guests to their own folder: ${error.message}`);
  });
  const passed = passedOf(kernel, guests, elsewhere);
  if (user === null) return { ...known, guests: [...guests, LATER], passed };
  const guest = guests.find(({ name }) => name === user);
  if (!guest) throw Object.assign(new Error(`no user ${user}`), { code: 'ENOENT' });
  return { ...known, guests: [guest], passed };
}

export async function closeFolders(kernel, fs, options = {}) {
  const found = await sought(kernel, options);
  await closeAll(kernel, fs, found);
  return { ...found.guests[0], homePassed: found.passed.includes('/home') };
}

export async function anyOpen(kernel, fs, options) {
  const found = await sought(kernel, options);
  return (await lookAll(kernel, fs, found)).some(openTo(found.guests));
}

export async function closeAtStart(kernel, attach, { elsewhere, warn = console.warn } = {}) {
  if (kernel.users?.mode !== 'enforce') return;
  let client;
  try {
    client = await attach(await kernel.connect({ readonly: true, spawn: false, sudo: false }));
    await closeFolders(kernel, client.fs, { elsewhere });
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
