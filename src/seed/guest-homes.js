import {
  closeAtStart,
  closeHomes,
  GUESTS,
  HOMES,
  homeOf,
  homesSettled,
  inHome,
  isHomes,
  LISTS,
  MTAB,
  permissions,
  refusal,
  settleHomes,
  shown,
  statOf,
} from './guest-folders.js';
import { mountsOf } from './mount-access.js';
import { compare } from './semver.js';

const GUEST = /^guest-[0-9a-f]{10}$/;
export const READS_HOMES = '10.16.8';
const NEEDED = ['users-home', 'users-set-home'];
const OTHERS_WRITE = 0o022;
const HOME_MODE = 0o700;
const EMPTY = ['/run', '/srv'];
const STILL_MOVING = "SLICC is still moving the guests' folders. Try again in a moment.";
const failures = new WeakMap();
const moving = new WeakSet();
const holds = new WeakMap();

const placesOf = (name) => ({ before: `/home/${name}`, now: homeOf(name) });
const markOf = (name) => `/var/lib/slicc/moving-${name}`;

export function homesElsewhere(kernel, agent) {
  const reads = typeof agent === 'string' && compare(agent, READS_HOMES) >= 0;
  return reads && NEEDED.every((name) => kernel.supports?.(name) === true);
}

async function lookAt(fs, name) {
  const { before, now } = placesOf(name);
  const [was, is] = await Promise.all([statOf(fs, before), statOf(fs, now)]);
  return { before, now, was, is };
}

export function oddHome({ name, home }) {
  if (Object.values(placesOf(name)).includes(home)) return null;
  return `${name} has its home in ${shown(home)}, where SLICC keeps no guest's folder.`;
}

function conflictOf(guest, { before, now, was, is }) {
  const { name, uid } = guest;
  const odd = oddHome(guest);
  if (odd) return odd;
  if (was && is)
    return `The files of ${name} are in ${before} and in ${now}. Look into both, keep the folder with the newer files, remove the other one and reload SLICC.`;
  if (!was && !is)
    return `The folder of ${name} is gone. Put it back as ${now} and reload SLICC, or invite the guest again.`;
  const stat = was ?? is;
  const path = was ? before : now;
  if (!stat.isDirectory || stat.isSymbolicLink)
    return `${path} isn't a folder. Move it away, then reload SLICC.`;
  if (stat.uid !== uid)
    return `${path} doesn't belong to ${name}. If the files in it are the guest's, run chown -R ${name}:${name} on it; otherwise move it away. Then reload SLICC.`;
  return null;
}

async function checkParents(fs) {
  for (const path of ['/var', HOMES]) {
    const stat = await statOf(fs, path);
    if (!stat?.isDirectory || stat.uid !== 0 || stat.mode & OTHERS_WRITE)
      throw refusal(
        `SLICC keeps guests' folders in ${HOMES}, but ${path} isn't a folder that only root can change. Make it one, then reload SLICC.`
      );
  }
}

async function checkMounts(kernel, { before, now }) {
  const holds = ({ target }) => [before, now].some((path) => `${path}/`.startsWith(`${target}/`));
  const found = (await mountsOf(kernel)).find(holds);
  if (found)
    throw refusal(
      `SLICC can't move ${before} while ${shown(found.target)} is mounted. Unmount it, then reload SLICC.`
    );
}

async function move(fs, name, seen) {
  await fs.writeFile(markOf(name), `${seen.before} ${seen.now}\n`);
  await fs.rename(seen.before, seen.now);
}

const leave = ({ before, now }) =>
  `If the browser's storage is full, make room, then reload SLICC. Don't change ${before} or ${now} until then.`;
const unfinished = (name, seen) =>
  `SLICC hasn't finished moving the folder of ${name}. ${leave(seen)}`;
const olderAgent = (name) =>
  `This agent doesn't find the folder of ${name} in ${HOMES}. Update the agent.`;
const isMarked = async (fs, name) => (await statOf(fs, markOf(name))) !== null;
const forAll = (message) => Object.assign(refusal(message), { everybody: true });

function halfMoved({ uid }, { was, is }) {
  const stat = was ?? is;
  return Boolean(stat) && (Boolean(was && is) || !stat.isDirectory || stat.uid !== uid);
}

async function tryMove(fs, guest, seen) {
  try {
    await move(fs, guest.name, seen);
  } catch ({ message }) {
    const why = `SLICC couldn't move the folder of ${guest.name} (${message}). ${leave(seen)}`;
    throw halfMoved(guest, await lookAt(fs, guest.name)) ? forAll(why) : refusal(why);
  }
}

async function settle(kernel, fs, guest) {
  const { name, home } = guest;
  const marked = await isMarked(fs, name);
  const seen = await lookAt(fs, name);
  const { now, was } = seen;
  if (was || home !== now) await checkMounts(kernel, seen);
  if (marked && halfMoved(guest, seen)) throw forAll(unfinished(name, seen));
  const conflict = conflictOf(guest, seen);
  if (conflict) throw Object.assign(refusal(conflict), { gone: !was && !seen.is });
  if (was) await tryMove(fs, guest, seen);
  const after = await lookAt(fs, name);
  if (after.was || !after.is || halfMoved(guest, after)) throw forAll(unfinished(name, seen));
  if (permissions(after.is) !== HOME_MODE) await kernel.chmod(now, HOME_MODE);
  if (home !== now) await kernel.users.setHome(name, now);
  if (was || marked) await fs.rm(markOf(name));
}

async function lookForMoved(_kernel, fs, guest) {
  const { name } = guest;
  if (!(await isMarked(fs, name))) return;
  const seen = await lookAt(fs, name);
  if (halfMoved(guest, seen)) throw forAll(unfinished(name, seen));
  if (seen.is) throw refusal(olderAgent(name));
}

async function asRoot(kernel, attach, task) {
  const client = await attach(await kernel.connect());
  try {
    return await task(client.fs);
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function makeParent(kernel, fs) {
  if ((await mountsOf(kernel)).some(({ target }) => `${HOMES}/`.startsWith(`${target}/`)))
    throw refusal(
      `SLICC can't keep guests' folders in ${HOMES} while it is mounted. Unmount it, then reload SLICC.`
    );
  await fs.mkdir(HOMES);
  await checkParents(fs);
  const why = await closeHomes(kernel, fs);
  if (!isHomes(await fs.lstat(HOMES)))
    throw refusal(
      `SLICC couldn't close ${HOMES} to others${why && ` (${why})`}. Run chgrp ${GUESTS} and then chmod 00710 on it, and reload SLICC.`
    );
}

async function eachGuest(kernel, fs, warn, task) {
  const failed = new Map();
  failures.set(kernel, failed);
  for (const guest of (await kernel.users.list()).filter(({ name }) => GUEST.test(name)))
    await task(kernel, fs, guest).catch(({ message, gone, everybody }) => {
      failed.set(guest.name, message);
      if (everybody) holds.set(kernel, message);
      if (!gone) warn(`guests: ${message}`);
    });
}

const settleAll = (kernel, attach, { elsewhere, warn }) =>
  asRoot(kernel, attach, async (fs) => {
    if (elsewhere) await makeParent(kernel, fs);
    await eachGuest(kernel, fs, warn, elsewhere ? settle : lookForMoved);
  }).catch(({ code, message }) => {
    const why =
      code === 'ENOTSUP'
        ? message
        : `SLICC couldn't check the guests' folders (${message}). Reload SLICC to try again.`;
    holds.set(kernel, why);
    warn(`guests: ${why}`);
  });

async function linkMounts(kernel, fs) {
  if (kernel.supports?.(LISTS) !== true || (await statOf(fs, MTAB))) return;
  await fs.symlink('/proc/mounts', MTAB);
}

async function makeEmpty(kernel, attach, warn) {
  const make = async (fs) => {
    await Promise.all(EMPTY.map((path) => fs.mkdir(path)));
    await linkMounts(kernel, fs);
  };
  await asRoot(kernel, attach, make).catch(({ message }) =>
    warn(`guests: SLICC couldn't make ${EMPTY.join(', ')} and ${MTAB}: ${message}`)
  );
}

export async function guestsAtStart(kernel, attach, { agent = null, warn = console.warn } = {}) {
  const enforced = kernel.users?.mode === 'enforce';
  const elsewhere = enforced && homesElsewhere(kernel, agent);
  if (enforced) await makeEmpty(kernel, attach, warn);
  await closeAtStart(kernel, attach, { elsewhere: elsewhere || agent === null, warn });
  if (!enforced) return { moved: Promise.resolve() };
  holds.delete(kernel);
  moving.add(kernel);
  const moved = settleAll(kernel, attach, { elsewhere, warn }).then(async () => {
    moving.delete(kernel);
    if (!elsewhere) return;
    settleHomes(kernel);
    await closeAtStart(kernel, attach, { elsewhere, warn });
  });
  return { moved };
}

export async function untilMoved(moved, composer, { shown, most, line }) {
  const before = composer.held();
  let limit;
  const late = new Promise((resolve) => {
    limit = setTimeout(resolve, most);
  });
  const telling = setTimeout(() => composer.hold(line), shown);
  try {
    await Promise.race([moved, late]);
  } finally {
    clearTimeout(telling);
    clearTimeout(limit);
    if (composer.held() === line) composer.hold(before);
  }
}

export function checkMoved(kernel) {
  if (moving.has(kernel)) throw refusal(STILL_MOVING);
  if (holds.has(kernel)) throw refusal(holds.get(kernel));
}

export function checkRecord(kernel, { name, home }, elsewhere) {
  const failed = failures.get(kernel)?.get(name);
  if (failed) throw refusal(failed);
  if (!elsewhere && home.startsWith(`${HOMES}/`)) throw refusal(olderAgent(name));
}

export async function checkHome(kernel, fs, guest, elsewhere) {
  const { name, home } = guest;
  checkRecord(kernel, guest, elsewhere);
  if (!elsewhere || (inHome(home) && !homesSettled(kernel))) return;
  await checkParents(fs);
  const seen = await lookAt(fs, name);
  const why = conflictOf(guest, seen);
  if (why) throw refusal(why);
  if (seen.was || home !== seen.now)
    throw refusal(`The folder of ${name} isn't in ${HOMES} yet. Reload SLICC to move it.`);
}

export function newHome(kernel, attach, name) {
  return asRoot(kernel, attach, async (fs) => {
    await makeParent(kernel, fs);
    const { before, now, was, is } = await lookAt(fs, name);
    if (was || is)
      throw refusal(
        `${was ? before : now} is there already, but ${name} is new. Move it away first.`
      );
    return now;
  });
}
