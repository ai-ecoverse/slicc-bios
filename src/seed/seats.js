import { createKeeper } from './rule-keeper.js';
import { reviewed, SCOOP } from './sudo-rules.js';
import { fromGuest } from './tags.js';
import { SESSION_KEY } from './tray.js';
import { keepMounts } from './users.js';

export const SEATS_KEY = 'slicc-os.seats';
export const SETTLE_MS = 10_000;
export const LEFT_MS = 30_000;
const LONGEST_TIMER = 2 ** 31 - 1;
const CONE = /^cone(-[1-9]\d*)?$/;

const coneOf = (name) => (typeof name === 'string' && CONE.test(name) ? name : null);
const untilOf = (time) => (Number.isFinite(time) ? time : null);
const recordOf = (seat) => ({
  cone: coneOf(seat.cone),
  until: untilOf(seat.until),
  reviewed: seat.reviewed === true,
});

function stored(storage) {
  try {
    const text = storage.getItem(SEATS_KEY);
    if (text === null) return storage.getItem(SESSION_KEY) === null ? { seats: {} } : null;
    const record = JSON.parse(text);
    return Object.entries(record.seats) && record;
  } catch {
    return null;
  }
}

const once = (answer) => (['once', 'always'].includes(answer?.answer ?? answer) ? 'once' : answer);

const readable = (vault) =>
  vault?.needed === false || (vault?.port === 'ready' && vault.locked !== 'passkey');

function registry(now) {
  const seats = new Map();
  const opening = [];
  const fresh = new Set();
  const hosted = new Set();
  let listed = new Set();
  let names = new Map();
  let sure = false;
  const coneNames = () => [...names].filter(([user]) => CONE.test(user));
  const live = () => [...seats.values()].filter(({ until }) => until === null || until > now());
  const add = (id, seat) => {
    seats.set(id, seat);
    if (seat.cone) hosted.add(seat.cone);
  };
  return {
    seats,
    opening,
    fresh,
    live,
    add,
    hosted: (left = []) =>
      [...new Set([...hosted, ...left, ...live().flatMap(({ cone }) => cone ?? [])])].sort(),
    marked(cones) {
      for (const cone of cones) hosted.delete(cone);
    },
    sure: () => sure,
    seen: () => JSON.stringify([sure, [...seats], coneNames()]),
    names: () => Object.fromEntries(coneNames()),
    nameOf: (user) => names.get(user) ?? user,
    named(agents) {
      const now = agents.map(({ id, name }) => [id.replace(/^scoop:/, 'scoop-'), name]);
      names = new Map([...coneNames(), ...now]);
    },
    load(record) {
      sure = record !== null;
      names = new Map(Object.entries(record?.names ?? {}));
      for (const [id, seat] of Object.entries(record?.seats ?? {})) add(id, recordOf(seat));
      for (const cone of record?.hosted ?? []) if (coneOf(cone)) hosted.add(cone);
    },
    cones(left) {
      if (!sure) return null;
      const names = [...opening, ...live().map(({ cone }) => cone)];
      return names.includes(null) ? null : [...new Set([...names, ...left])].sort();
    },
    take(list, mine) {
      listed = new Set(list.map(({ id }) => id));
      for (const { id, agentId, expiresAt, gates, alwaysTools } of list) {
        mine.add(id);
        fresh.delete(id);
        add(id, {
          cone: coneOf(agentId) ?? seats.get(id)?.cone ?? null,
          until: untilOf(expiresAt),
          reviewed: reviewed(gates?.tools, alwaysTools),
        });
      }
      for (const id of [...mine]) if (!listed.has(id) && mine.delete(id)) seats.delete(id);
      sure ||= list.length > 0;
    },
    known() {
      sure = true;
      for (const id of seats.keys()) if (!listed.has(id) && !fresh.has(id)) seats.delete(id);
    },
    ended(id) {
      fresh.delete(id);
      if (!listed.has(id)) seats.delete(id);
    },
    unlisted: () => listed.clear(),
  };
}

function follow(connection, { reg, timers, changed }) {
  if (!connection.guests) return;
  const mine = new Set();
  let timer = null;
  const noting = (step) => {
    const before = reg.seen();
    step();
    if (before !== reg.seen()) changed();
  };
  const settled = () => {
    if (readable(connection.vault?.value)) noting(reg.known);
  };
  const rearm = () => {
    timers.clearTimeout(timer);
    timer = timers.setTimeout(settled, SETTLE_MS);
  };
  const take = () => {
    noting(() => reg.take(connection.guests.value ?? [], mine));
    rearm();
  };
  const name = () => noting(() => reg.named(connection.agents?.value?.agents ?? []));
  const offs = [
    connection.guests.subscribe(take),
    connection.vault?.subscribe(rearm),
    connection.agents?.subscribe(name),
  ];
  name();
  take();
  void connection.closed.then(() => {
    for (const off of offs) off?.();
    timers.clearTimeout(timer);
    reg.unlisted();
  });
}

export function createSeats({
  storage,
  rules,
  notices,
  ask,
  now = Date.now,
  timers = globalThis,
  warn = (message) => console.warn(message),
}) {
  let left = [];
  let owners = new Map();
  let broken = false;
  let saved = null;
  let queue = Promise.resolve();
  let links = null;
  let poll = null;
  const held = new Set();
  const reg = registry(now);
  const { seats } = reg;
  const again = (first) => settle(first);
  const keeper = createKeeper({ rules, notices, ask, again, nameOf: reg.nameOf });

  const guards = (user) => {
    const names = reg.cones(left);
    const cone = CONE.test(user) ? user : owners.get(user);
    if (cone) return keeper.covers(cone) || (names?.includes(cone) ?? true);
    return SCOOP.test(user) && (keeper.any() || names?.length !== 0);
  };
  const waits = (id) => {
    if (broken) return true;
    if (reg.sure() && !seats.has(id)) return false;
    return keeper.waits(seats.get(id)?.cone ?? null);
  };
  const save = () => {
    const record = {
      seats: Object.fromEntries(seats),
      names: reg.names(),
      hosted: reg.hosted(),
      ...keeper.record(),
    };
    const text = JSON.stringify(record);
    if (!reg.sure() || text === saved) return;
    saved = text;
    keepMounts(storage, SEATS_KEY, record);
  };
  const hold = () => {
    for (const id of new Set([...seats.keys(), ...held])) {
      if (!seats.has(id) || !waits(id)) held.delete(id);
      else if (!held.has(id)) {
        held.add(id);
        links?.hold?.(id);
      }
    }
  };
  const later = () => {
    timers.clearTimeout(poll);
    const ends = reg.live().flatMap(({ until }) => (until === null ? [] : [until - now()]));
    const delay = Math.min(LONGEST_TIMER, ...ends, ...(left.length ? [LEFT_MS] : []));
    if (delay < LONGEST_TIMER) poll = timers.setTimeout(changed, delay);
  };
  const reconcile = async (first) => {
    save();
    try {
      await first?.();
      left = await rules.left();
      owners = await rules.owners();
      for (const seat of reg.live()) if (seat.cone && !seat.reviewed) keeper.unreviewed(seat.cone);
      const hosted = reg.hosted(left);
      const states = await keeper.reconcile(reg.cones(left), hosted);
      reg.marked(hosted);
      broken = false;
      return states;
    } catch (error) {
      broken = true;
      throw error;
    } finally {
      hold();
      later();
      save();
    }
  };
  const settle = (first) => {
    const turn = queue.then(() => reconcile(first));
    queue = turn.catch(() => undefined);
    return turn;
  };
  const quietly = (task) => task.catch((error) => warn(`guest seats: ${error.message}`));
  const changed = () => void quietly(settle());

  const opened = async (guests, draft) => {
    const cone = coneOf(draft.agentId);
    const seat = {
      cone,
      until: untilOf(draft.expiresAt),
      reviewed: reviewed(draft.gates?.tools),
    };
    reg.opening.push(cone);
    try {
      if (cone && !seat.reviewed) keeper.unreviewed(cone);
      const state = (await settle(() => keeper.invite(cone))).get(cone);
      const minted = await guests.mint(draft);
      reg.fresh.add(minted.id);
      reg.add(minted.id, seat);
      save();
      return state ? { ...minted, notices: keeper.elsewhere(cone, state) } : minted;
    } finally {
      reg.opening.splice(reg.opening.indexOf(cone), 1);
      changed();
    }
  };

  return {
    nameOf: reg.nameOf,
    async start() {
      const record = stored(storage);
      reg.load(record);
      if (record) keeper.load(record);
      await quietly(rules.watch(changed));
      await quietly(settle());
    },
    asking: (sudo) => async (req, options) => {
      const guarded = () => guards(req.user) || fromGuest(req);
      const before = guarded();
      const { timestamp: _timestamp, ...plain } = req;
      const answer = await sudo(before ? { ...plain, always: false } : req, options);
      return before || guarded() ? once(answer) : answer;
    },
    async admit({ id }) {
      if (!broken && waits(id)) return false;
      await quietly(settle());
      return !waits(id);
    },
    watch: (connection) => follow(connection, { reg, timers, changed }),
    hub(guests) {
      links = guests;
      return {
        mint: (draft) => opened(guests, draft),
        async revoke(id) {
          try {
            return await guests.revoke(id);
          } finally {
            reg.ended(id);
            changed();
          }
        },
      };
    },
  };
}
