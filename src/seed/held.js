import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { protectedOrigins } from '@ai-ecoverse/slicc-browsers/protected.mjs';

export const CHANNEL = 'slicc-held';
export const KEY = 'slicc-os.held-targets';
export const MARK = 'slicc-sign-in-';
export const LINKED = 'link:';
const baselined = (name) => name === 'extension' || name.startsWith(LINKED);
export const KEEP = 32;
export const WAIT = 5000;
export const FLIGHT = 11 * 60 * 1000;
export const UNSWEPT =
  "Seven couldn't check the browser for sign-in tabs before handing it over. Try again.";
export const UNHELD =
  "Seven couldn't keep the sign-in window out of reach of browser automation, so it didn't open the sign-in. Try again.";
const EVERY = 200;

const held = new Set();
const flightHolds = new Map();

export const flightHold = (targetId) => flightHolds.get(targetId);

export function flightTickets(linked = false, storage = globalThis.localStorage, now = Date.now) {
  return Object.entries(flights(storage, now)).filter(([, f]) => linked || !f.linked);
}

export function reserveFlight(
  targetId,
  openerId,
  loaderId,
  linked = false,
  storage = globalThis.localStorage,
  now = Date.now,
  tickets = flightTickets(linked, storage, now)
) {
  const prior = flightHold(targetId);
  if (prior) {
    if (prior.active && !prior.loaderId) prior.loaderId = loaderId;
    return prior.active;
  }
  if (!tickets.length) return false;
  const claim = {
    targetId,
    openerId,
    loaderId,
    released: false,
    get active() {
      if (!this.released) {
        const current = flights(storage, now);
        this.released = !tickets.some(([marker, f]) => current[marker]?.until === f.until);
      }
      return !this.released;
    },
  };
  if (!claim.active) return false;
  flightHolds.set(targetId, claim);
  return true;
}

export function flightDocument(openerId, loaderId) {
  for (const claim of flightHolds.values())
    if (
      claim.openerId === openerId &&
      (!loaderId || (claim.loaderId && claim.loaderId !== loaderId))
    )
      claim.released = true;
}

export function forgetFlight(targetId) {
  flightHolds.delete(targetId);
  flightDocument(targetId);
}

export function inheritHold(targetId, parentId, storage = globalThis.localStorage) {
  const claim = flightHold(parentId);
  if (explicitlyHeld(parentId, storage)) hold(targetId, storage);
  else if (claim?.active) flightHolds.set(targetId, claim);
}
export const FLIGHT_KEY = 'slicc-os.sign-in-flight';
const memory = new Map();
const kept = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
};
const where = (storage) => (typeof storage?.getItem === 'function' ? storage : kept);

function flights(storage, now) {
  let value;
  try {
    value = JSON.parse(where(storage).getItem(FLIGHT_KEY) ?? '{}');
  } catch {
    return {};
  }
  if (typeof value === 'number') value = { '': { until: value, linked: false } };
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    Object.entries(value)
      .map(([marker, entry]) => [
        marker,
        typeof entry === 'number' ? { until: entry, linked: true } : entry,
      ])
      .filter(([, entry]) => typeof entry?.until === 'number' && entry.until > now())
      .map(([marker, { until, linked }]) => [marker, { until, linked: linked !== false }])
  );
}

export function flying(
  now = Date.now,
  storage = globalThis.localStorage,
  marker = '',
  linked = false
) {
  const next = { ...flights(storage, now), [marker]: { until: now() + FLIGHT, linked } };
  try {
    where(storage).setItem(FLIGHT_KEY, JSON.stringify(next));
  } catch {}
}

export function landed(marker = '', storage = globalThis.localStorage, now = Date.now) {
  const rest = flights(storage, now);
  delete rest[marker];
  try {
    if (Object.keys(rest).length) where(storage).setItem(FLIGHT_KEY, JSON.stringify(rest));
    else where(storage).removeItem(FLIGHT_KEY);
  } catch {}
}

export function inFlight(now = Date.now, storage = globalThis.localStorage, linked = false) {
  return Object.values(flights(storage, now)).some((entry) => linked || !entry.linked);
}

export const guardOf = (own) =>
  protectedOrigins(catalog.protectedOrigins, own === undefined ? [] : [own]);
export const emptyNoAccess = (info) => info.url === '' && info.canAccessOpener === false;

export function crossOriginPage(info, openerUrl) {
  const page = info.type === 'page' && URL.parse(info.url);
  const opener = URL.parse(openerUrl);
  return Boolean(
    page &&
      ['http:', 'https:'].includes(page.protocol) &&
      opener &&
      page.origin !== 'null' &&
      opener.origin !== 'null' &&
      page.origin !== opener.origin
  );
}

function stored(storage) {
  try {
    const list = JSON.parse(storage?.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function isHeld(targetId, storage = globalThis.localStorage) {
  return flightHold(targetId)?.active === true || explicitlyHeld(targetId, storage);
}

export function explicitlyHeld(targetId, storage = globalThis.localStorage) {
  if (typeof targetId !== 'string') return false;
  return held.has(targetId) || stored(storage).includes(targetId);
}

export function hold(targetId, storage = globalThis.localStorage) {
  held.add(targetId);
  const now = stored(storage);
  if (now.at(-1) === targetId) return;
  const list = [...now.filter((id) => id !== targetId), targetId].slice(-KEEP);
  try {
    storage?.setItem(KEY, JSON.stringify(list));
  } catch {}
}

export function markerUrl(marker) {
  return `about:blank#${MARK}${marker}`;
}

export const ASK = 10000;

function ask(connection, method, params = {}, timers = globalThis, sessionId) {
  return new Promise((resolve) => {
    const id = 1;
    const timer = timers.setTimeout(() => resolve(null), ASK);
    connection.onmessage = (text) => {
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (message.id !== id) return;
      timers.clearTimeout(timer);
      resolve(message.result ?? null);
    };
    connection.onclose = () => {
      timers.clearTimeout(timer);
      resolve(null);
    };
    connection.send(JSON.stringify({ id, method, params, sessionId }));
  });
}

const BLANK = /^(?:about:blank)?$/;

function redactedPopup(info, infos, is) {
  if (!BLANK.test(info.url ?? '') || typeof info.openerId !== 'string') return false;
  const opener = infos.find((one) => one?.targetId === info.openerId);
  return opener?.type === 'page' && is.url(opener.url ?? '');
}

async function listing(open) {
  let connection;
  try {
    connection = await open();
  } catch {
    return null;
  }
  try {
    const result = await ask(connection, 'Target.getTargets');
    if (!Array.isArray(result?.targetInfos)) return null;
    return new Set(result.targetInfos.map((info) => info?.targetId));
  } finally {
    connection.close();
  }
}

const same = (a, b) => a.size === b.size && [...a].every((id) => b.has(id));

function counted(fresh, seen, last, expect) {
  for (const id of fresh) seen.add(id);
  if (seen.size > expect) return 'missing';
  if (last && seen.size === expect && same(fresh, seen) && same(fresh, last)) return 'held';
  return 'waiting';
}

function popups(infos, url, marked, before, redacted) {
  const pages = infos.filter((info) => info?.type === 'page' && typeof info.targetId === 'string');
  const exact = pages.filter((info) => info.url === url);
  if (marked || exact.length) return { marked: true, found: exact };
  const guessed = pages.filter(
    (info) => !before?.has(info.targetId) && redactedPopup(info, infos, redacted)
  );
  return { marked: false, found: guessed };
}

async function find(open, url, { deadline, now, sleep, storage, redacted, before, expect }) {
  if (before === null) return 'missing';
  let connection;
  try {
    connection = await open();
  } catch {
    return 'missing';
  }
  const seen = new Set();
  let last = null;
  let marked = !redacted;
  const answer = () => (marked ? 'held' : 'guessed');
  try {
    for (;;) {
      const result = await ask(connection, 'Target.getTargets');
      const infos = Array.isArray(result?.targetInfos) ? result.targetInfos : [];
      const listed = popups(infos, url, marked, before, redacted);
      if (listed.marked !== marked) {
        marked = true;
        seen.clear();
        last = null;
      }
      const { found } = listed;
      for (const info of found) hold(info.targetId, storage);
      if (!before && found.length) return answer();
      if (before) {
        const fresh = new Set(found.map((info) => info.targetId));
        const state = counted(fresh, seen, last, expect);
        if (state === 'missing') return state;
        if (result && state === 'held') return answer();
        last = fresh;
      }
      if (!result || now() >= deadline) return 'missing';
      await sleep(EVERY);
    }
  } finally {
    connection.close();
  }
}

export function watchSignIns({
  hosts,
  own = globalThis.location?.origin,
  is = guardOf(own),
  storage = globalThis.localStorage,
  listen = (name) => new BroadcastChannel(name),
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  wait = WAIT,
  asked = () => {},
}) {
  const channel = listen(CHANNEL);
  const bases = new Map();
  const queued = new Set();
  let turn = Promise.resolve();
  const openers = () =>
    Object.entries(hosts() ?? {}).filter(([, open]) => typeof open === 'function');
  const base = async (marker) => {
    const listed = openers().filter(([name]) => baselined(name));
    const lists = await Promise.all(
      listed.map(async ([name, open]) => [name, await listing(open)])
    );
    const entry = { lists: new Map(lists) };
    const done = new Promise((resolve) => {
      entry.release = resolve;
    });
    bases.set(marker, entry);
    channel.postMessage({ type: 'based', marker });
    void sleep(wait).then(() => {
      if (bases.get(marker) !== entry) return;
      bases.delete(marker);
      entry.release();
    });
    await done;
  };
  const claim = (marker) => {
    const entry = bases.get(marker) ?? { lists: new Map(), release() {} };
    bases.delete(marker);
    return entry;
  };
  channel.onmessage = async ({ data }) => {
    if (typeof data?.marker !== 'string' || !data.marker) return;
    if (data.type === 'base') {
      if (queued.has(data.marker)) return;
      queued.add(data.marker);
      turn = turn
        .then(() => base(data.marker))
        .catch(() => {})
        .then(() => queued.delete(data.marker));
      return;
    }
    if (data.type !== 'hold') return;
    asked();
    const url = markerUrl(data.marker);
    const deadline = now() + wait;
    const entry = data.based === true ? claim(data.marker) : undefined;
    const asking = openers();
    const found = await Promise.all(
      asking.map(([name, open]) => {
        const guessing = baselined(name);
        return find(open, url, {
          deadline,
          now,
          sleep,
          storage,
          redacted: guessing && is,
          before: guessing && entry ? (entry.lists.get(name) ?? null) : undefined,
          expect: Number.isInteger(data.expect) && data.expect > 0 ? data.expect : 1,
        });
      })
    );
    entry?.release();
    const type = !found.length
      ? 'none'
      : found.every((state) => state === 'held' || state === 'guessed')
        ? 'held'
        : 'unheld';
    if (type === 'none') flying(now, storage, data.marker);
    if (type === 'held' && found.includes('guessed')) flying(now, storage, data.marker, true);
    channel.postMessage({ type, marker: data.marker });
  };
  return () => channel.close();
}

const ANSWERS = new Set(['held', 'none', 'unheld']);

export function askBase(
  marker,
  {
    listen = (name) => new BroadcastChannel(name),
    wait = WAIT + 1000,
    signal,
    present = () => false,
  } = {}
) {
  return new Promise((resolve) => {
    const channel = listen(CHANNEL);
    const finish = (answer) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      channel.close();
      resolve(answer);
    };
    const stop = () => finish('aborted');
    const timer = setTimeout(() => finish(present() ? 'unheld' : 'none'), wait);
    signal?.addEventListener('abort', stop, { once: true });
    channel.onmessage = ({ data }) => {
      if (data?.marker === marker && data.type === 'based') finish('based');
    };
    channel.postMessage({ type: 'base', marker });
  });
}

export function askHold(
  marker,
  {
    listen = (name) => new BroadcastChannel(name),
    wait = WAIT + 1000,
    signal,
    present = () => false,
    now = Date.now,
    based = false,
  } = {}
) {
  return new Promise((resolve) => {
    const channel = listen(CHANNEL);
    const finish = (answer) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      channel.close();
      const sure = answer === 'none' && present() ? 'unheld' : answer;
      if (sure === 'none') flying(now, undefined, marker);
      resolve(sure);
    };
    const stop = () => finish('aborted');
    const timer = setTimeout(() => finish(present() ? 'unheld' : 'none'), wait);
    signal?.addEventListener('abort', stop, { once: true });
    channel.onmessage = ({ data }) => {
      if (data?.marker === marker && ANSWERS.has(data.type)) finish(data.type);
    };
    channel.postMessage({ type: 'hold', marker, ...(based ? { based, expect: 1 } : {}) });
  });
}

async function openerDocument(open, targetId) {
  let connection, session;
  try {
    connection = await open();
    const info = (await ask(connection, 'Target.getTargetInfo', { targetId }))?.targetInfo;
    if (!info || info.targetId !== targetId) return null;
    if (info.type !== 'page') return false;
    session = (await ask(connection, 'Target.attachToTarget', { targetId, flatten: true }))
      ?.sessionId;
    if (!session) return null;
    const frame = (await ask(connection, 'Page.getFrameTree', {}, globalThis, session))?.frameTree
      ?.frame;
    return frame?.loaderId && !frame.parentId ? frame : null;
  } catch {
    return null;
  } finally {
    try {
      if (session)
        await ask(connection, 'Target.detachFromTarget', { sessionId: session }).catch(() => null);
    } finally {
      connection?.close();
    }
  }
}

export function observeFlight(info, frame, is, linked, storage, now, tickets) {
  const claim = flightHold(info.targetId);
  if (claim && !claim.active) return false;
  if (frame === false) {
    flightDocument(info.openerId);
    return false;
  }
  if (frame) flightDocument(info.openerId, frame.loaderId);
  if (claim?.loaderId) return claim.active;
  let reserve = frame === null;
  if (frame) {
    try {
      reserve = ['seven', 'extra'].includes(is.frameClass(frame).role);
    } catch {
      reserve = true;
    }
  }
  if (!reserve) {
    if (claim) claim.released = true;
    return false;
  }
  return reserveFlight(
    info.targetId,
    info.openerId,
    frame?.loaderId,
    linked,
    storage,
    now,
    tickets
  );
}

function inheritKnown(infos, storage) {
  for (let added = true; added; ) {
    added = false;
    for (const info of infos) {
      const parents = [info.openerId, info.parentId];
      const explicit = parents.find((id) => explicitlyHeld(id, storage));
      const parent = explicit ?? parents.find((id) => isHeld(id, storage));
      if (
        !parent ||
        explicitlyHeld(info.targetId, storage) ||
        (!explicit && isHeld(info.targetId, storage))
      )
        continue;
      inheritHold(info.targetId, parent, storage);
      added = true;
    }
  }
}

function considering({ is, storage, now }) {
  const pending = new Map();
  return async (infos, linked, open) => {
    const known = infos.filter((info) => info?.targetId);
    inheritKnown(known, storage);
    const tickets = flightTickets(linked, storage, now);
    if (!tickets.length) return;
    const reads = new Map();
    for (const info of known) {
      if (info.type !== 'page' || !info.openerId || explicitlyHeld(info.targetId, storage))
        continue;
      const claim = flightHold(info.targetId);
      if (claim && (!claim.active || claim.openerId !== info.openerId)) continue;
      const opener = info.openerId;
      let reading = reads.get(opener) ?? pending.get(opener);
      if (!reading) {
        reading = openerDocument(open, opener).finally(() => pending.delete(opener));
        pending.set(opener, reading);
      }
      reads.set(opener, reading);
      observeFlight(info, await reading, is, linked, storage, now, tickets);
    }
    inheritKnown(known, storage);
  };
}

export async function sweep({ hosts, own, is = guardOf(own), storage, now = Date.now }) {
  for (const [name, open] of Object.entries(hosts() ?? {})) {
    if (typeof open !== 'function') continue;
    let connection;
    try {
      connection = await open();
    } catch {
      throw new Error(UNSWEPT);
    }
    try {
      const listed = await ask(connection, 'Target.getTargets');
      if (!Array.isArray(listed?.targetInfos)) throw new Error(UNSWEPT);
      await considering({ is, storage, now })(listed.targetInfos, baselined(name), open);
    } finally {
      connection.close();
    }
  }
}

function opened(connection, { is, storage, now, linked, open }) {
  const consider = considering({ is, storage, now });
  let next = 0;
  connection.onmessage = (text) => {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.method === 'Target.targetDestroyed') forgetFlight(message.params?.targetId);
    void consider(message.result?.targetInfos ?? [message.params?.targetInfo], linked, open);
  };
  const send = (method, params = {}) => {
    next += 1;
    connection.send(JSON.stringify({ id: next, method, params }));
  };
  send('Target.setDiscoverTargets', { discover: true });
  const poll = () => send('Target.getTargets');
  poll();
  return poll;
}

export function watchOpened({
  hosts,
  own,
  is = guardOf(own),
  storage = globalThis.localStorage,
  every = 250,
  timers = globalThis,
  now = Date.now,
}) {
  const live = new Map();
  const ended = new Set();
  let wanted = false;
  const look = async () => {
    for (const [name, open] of Object.entries(hosts() ?? {})) {
      if (typeof open !== 'function' || ended.has(name)) continue;
      if (!wanted) continue;
      if (live.has(name)) {
        live.get(name)?.poll();
        continue;
      }
      live.set(name, null);
      try {
        const connection = await open();
        const poll = opened(connection, {
          is,
          storage,
          now,
          linked: baselined(name),
          open,
        });
        live.set(name, { connection, poll });
        connection.onclose = () => {
          live.delete(name);
          ended.add(name);
        };
      } catch {
        live.delete(name);
      }
    }
  };
  void look();
  const timer = timers.setInterval(() => void look(), every);
  return {
    poke() {
      wanted = true;
      ended.clear();
      void look();
    },
    stop() {
      timers.clearInterval(timer);
      for (const entry of live.values()) entry?.connection.close();
      live.clear();
    },
  };
}
