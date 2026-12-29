export const PACKAGES = 'slicc-packages';

const TAB = 'slicc-tab:';
const ALIVE = 'slicc-installer-alive:';
const CLOSING = 5000;
const LOOK = 50;
const NOTE = 30000;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const minutes = (ms) => `${Math.max(1, Math.round(ms / 60000))} min`;

export class Busy extends Error {
  constructor(message, holder) {
    super(message);
    this.name = 'BusyError';
    this.plain = message;
    this.holder = holder;
  }
}

async function heldLocks(locks) {
  return (await locks.query()).held ?? [];
}

function takeAway(locks, name) {
  return locks.request(name, { steal: true }, () => {});
}

export async function supersede(own, { locks = navigator.locks, closing = CLOSING } = {}) {
  const kind = own.slice(0, own.lastIndexOf(':') + 1);
  const held = await heldLocks(locks);
  const others = held.filter(({ name }) => name.startsWith(kind) && name !== own);
  if (!others.length) return;
  for (const { name } of others) await takeAway(locks, name);
  const old = new Set(others.map(({ clientId }) => clientId));
  old.delete(held.find(({ name }) => name === own)?.clientId);
  const left = async () => (await heldLocks(locks)).filter(({ clientId }) => old.has(clientId));
  for (let waited = 0; (await left()).length; waited += LOOK) {
    if (waited < closing) await pause(LOOK);
    else if ((await left()).some(({ name }) => name === PACKAGES)) await takeAway(locks, PACKAGES);
    else return;
  }
}

async function holder(locks) {
  const held = await heldLocks(locks);
  const client = held.find(({ name }) => name === PACKAGES)?.clientId;
  if (client === undefined) return null;
  const tab = held.some(({ name, clientId }) => clientId === client && name.startsWith(TAB));
  return { client, tab };
}

function tooLong({ client, tab }, waited) {
  return tab
    ? new Busy(
        `Another SLICC window has been installing for ${minutes(waited)}. Close it, then try again.`,
        null
      )
    : new Busy(
        `An earlier install hasn't finished in ${minutes(waited)}. Try again to take over from it.`,
        client
      );
}

export async function alone(
  task,
  { limit, past = null, waits = () => {}, mine = () => null, locks = navigator.locks }
) {
  const now = await locks.request(PACKAGES, { ifAvailable: true }, async (lock) =>
    lock ? { result: await task() } : null
  );
  if (now) return now.result;
  const tell = async () => {
    try {
      await waits();
    } catch {}
  };
  await tell();
  let seen = await holder(locks);
  const every = Math.min(NOTE, limit / 4);
  let waited = 0;
  if (past !== null && seen?.client === past && !seen.tab) {
    for (const { name, clientId } of await heldLocks(locks))
      if (clientId === past && name.startsWith(ALIVE)) await takeAway(locks, name);
    await takeAway(locks, PACKAGES);
  }
  const over = new AbortController();
  const look = async () => {
    waited += every;
    await tell();
    const own = mine();
    if (own?.stuck) return over.abort(new Error(own.stuck));
    const found = await holder(locks);
    if (own || found?.client !== seen?.client) {
      seen = found;
      waited = 0;
    }
    if (seen && waited >= limit) over.abort(tooLong(seen, waited));
  };
  const timer = setInterval(() => void look().catch(() => {}), every);
  try {
    return await locks.request(PACKAGES, { signal: over.signal }, () => {
      clearInterval(timer);
      return task();
    });
  } finally {
    clearInterval(timer);
  }
}
