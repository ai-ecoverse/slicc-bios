import { WEBHOOK } from './bridge-cdp.js';
import { leaseFollowers, requireLeaseBuild } from './lease-peer.js';
import { device, failure, offerLink } from './link.js';
import { ntfyHome } from './ntfy.js';

export const SESSION_KEY = 'slicc-os.tray';
export const TRAY_HUB_KEY = 'slicc-os.tray-hub';
export const DEVICES_KEY = 'slicc-os.devices';
export const UNLINKED_KEY = 'slicc-os.unlinked';
export const RUNTIME = 'slicc-seven/1';
export const FOLLOWER = 'slicc-link/1';
export const ACCESS = ['view', 'control', 'terminal', 'browser'];
const SEVEN_ACCESS = ['view', 'control', 'terminal'];
export const PING_MS = 30_000;
export const JOIN_MS = 5_000;
export const SEAT_LINKS = 4;
export const NOT_LEADING = 'SLICC isn’t connected to the tray hub yet.';
const UNSAVED = 'but couldn’t save it because this browser’s storage is full or blocked, so';
export const ACCESS_UNSAVED = `SLICC changed that device’s access in this tab, ${UNSAVED} a reload brings the old access back.`;
export const UNLINK_UNSAVED = `SLICC unlinked that device in this tab, ${UNSAVED} it can link again after a reload.`;
export const ROTATE_UNSAVED = `SLICC moved to a new join URL, ${UNSAVED} the old one can come back after a reload.`;
export const ROTATE_SUPERSEDED =
  'SLICC stopped linking devices, or made another new join URL, before this one was in use.';
export const DENIED_KEY = 'slicc-os.revoked-seats';
export const DENY_MS = 7 * 24 * 60 * 60 * 1000;
export const SEAT_STOP = 'guest-seat-stop';
export const SEAT_HELD = 'EHELD';
const BACKOFF = [1_000, 2_000, 5_000, 10_000, 30_000];

export function fingerprint(sdp) {
  const found = /^a=fingerprint:sha-256 ([0-9a-f:]+)\s*$/im.exec(sdp ?? '')?.[1];
  return found ? found.replaceAll(':', '').toLowerCase() : null;
}

const WEBHOOK_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SECRET_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie']);

export function webhookDelivery(message) {
  const name = message?.webhookId;
  if (typeof name !== 'string' || !WEBHOOK_NAME.test(name)) return null;
  const headers = Object.fromEntries(
    Object.entries(message.headers ?? {}).filter(
      ([key, value]) => typeof value === 'string' && !SECRET_HEADERS.has(key.toLowerCase())
    )
  );
  const { body } = message;
  const json = /json/i.test(headers['content-type'] ?? '');
  const raw =
    !json &&
    body &&
    typeof body === 'object' &&
    Object.keys(body).length === 1 &&
    typeof body.raw === 'string';
  return {
    name,
    delivery: {
      id: headers['idempotency-key'] ?? headers['x-github-delivery'] ?? null,
      headers,
      body: raw ? body.raw : JSON.stringify(body ?? null),
    },
  };
}

export function joinCommand(url) {
  return url ? `npx sliccy@next ${url} follow` : null;
}

export function followUrl(page, url) {
  return url && page ? `${page}/#follow=${encodeURIComponent(url)}` : null;
}

export function seatUrl(page, url) {
  return url && page ? `${page}/#seat=${encodeURIComponent(url)}` : null;
}

function read(storage, key, fallback) {
  try {
    return JSON.parse(storage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

const refused = (error) =>
  error instanceof DOMException && ['QuotaExceededError', 'SecurityError'].includes(error.name);

function persist(storage, key, value, { drop = false } = {}) {
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    if (!refused(error)) throw error;
  }
  if (!drop) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch (removal) {
    if (!refused(removal)) throw removal;
    return false;
  }
}

export function trayHub(origin, fetcher) {
  const here = (url, protocol) => {
    const at = new URL(url);
    const base = new URL(origin);
    const prefix = base.pathname.replace(/\/$/, '');
    return `${protocol ?? base.protocol}//${base.host}${prefix}${at.pathname}${at.search}`;
  };
  const post = async (url, body) => {
    const response = await fetcher(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const value = await response.json().catch(() => ({}));
    return { status: response.status, ok: response.ok, value };
  };

  async function create() {
    const created = await post(`${origin}/tray`, {});
    if (!created.ok) throw new Error(`the tray hub answered ${created.status}`);
    const { trayId, capabilities } = created.value;
    return {
      trayId,
      controllerId: crypto.randomUUID(),
      controllerUrl: capabilities.controller.url,
      joinUrl: capabilities.join.url,
      webhookUrl: capabilities.webhook?.url ?? null,
    };
  }

  async function claim(current) {
    const attach = await post(here(current.controllerUrl), {
      controllerId: current.controllerId,
      ...(current.leaderKey ? { leaderKey: current.leaderKey } : {}),
      runtime: RUNTIME,
    });
    if (!attach.ok)
      return { gone: attach.status >= 400 && attach.status < 500, status: attach.status };
    const { role, leaderKey, websocket } = attach.value;
    if (role !== 'leader' || !websocket?.url)
      throw new Error('the tray hub did not make this page the leader');
    return {
      session: { ...current, leaderKey },
      url: here(websocket.url, new URL(origin).protocol === 'https:' ? 'wss:' : 'ws:'),
    };
  }

  const api = (current, path, body, method = 'POST') =>
    fetcher(`${origin}/api/tray/${encodeURIComponent(current.trayId)}/${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        authorization: `Bearer ${new URL(current.controllerUrl).pathname.split('/').at(-1)}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  async function supersede(old, joinUrl) {
    const response = await api(old, 'supersede', { joinUrl }).catch(() => null);
    return Boolean(response && response.status < 500);
  }

  async function seat(current, path, body, method) {
    if (!current?.trayId || !current.controllerUrl) throw new Error(NOT_LEADING);
    const response = await api(current, path, body, method);
    const value = await response.json().catch(() => ({}));
    return {
      status: response.status,
      ok: response.ok,
      value: value ?? {},
      headers: response.headers,
    };
  }

  async function point(current) {
    const { origin: from } = current;
    if (!from || from.pointed === current.joinUrl) return current;
    if (!(await supersede(from, current.joinUrl))) return current;
    return { ...current, origin: { ...from, pointed: current.joinUrl } };
  }

  async function lead(session, fresh = false) {
    const upgrade = !fresh && session && !('webhookUrl' in session);
    let current = !fresh && !upgrade && session ? session : await create();
    if (upgrade)
      current.origin = {
        trayId: session.trayId,
        controllerUrl: session.controllerUrl,
        pointed: null,
      };
    current = await point(current);
    let claimed = await claim(current);
    if (claimed.gone && !fresh) {
      current = await point({ ...(await create()), origin: current.origin });
      claimed = await claim(current);
    }
    if (!claimed.session) throw new Error(`the tray hub answered ${claimed.status}`);
    return claimed;
  }

  return { lead, seat };
}

const refusal = (send) => (message, code, text) =>
  send({
    type: 'bootstrap.failed',
    controllerId: message.controllerId,
    bootstrapId: message.bootstrapId,
    code,
    message: text,
    retryable: false,
    retryAfterMs: null,
  });

const relay = (send, controllerId, bootstrapId) => (out) => {
  if (out.t === 'offer') {
    send({
      type: 'bootstrap.offer',
      controllerId,
      bootstrapId,
      offer: { type: 'offer', sdp: out.sdp },
    });
  } else if (out.t === 'candidate' && out.candidate) {
    send({
      type: 'bootstrap.ice_candidate',
      controllerId,
      bootstrapId,
      candidate: out.candidate,
    });
  }
};

function followers({ links, send, devices, unlinked, pinned }) {
  const refuse = refusal(send);

  function join(message) {
    const { controllerId, bootstrapId } = message;
    if (message.runtime !== FOLLOWER && message.runtime !== RUNTIME)
      return refuse(
        message,
        'UNSUPPORTED_RUNTIME',
        'SLICC links only to slicc CLIs and other SLICC instances'
      );
    if ((message.trust ?? 'full') !== 'full')
      return refuse(message, 'UNTRUSTED', 'a link needs a fully trusted follower');
    const link = links.start({
      key: controllerId,
      mode: 'remote',
      kind: message.runtime === RUNTIME ? 'seven' : 'cli',
      iceServers: message.iceServers ?? [],
      send: relay(send, controllerId, bootstrapId),
    });
    link.bootstrapId = bootstrapId;
  }

  function answer(message) {
    const link = links.links.get(message.controllerId);
    if (link?.bootstrapId !== message.bootstrapId) return;
    const id = fingerprint(message.answer?.sdp);
    if (!id || unlinked.has(id)) {
      refuse(
        message,
        id ? 'UNLINKED' : 'NO_FINGERPRINT',
        id
          ? 'this device was unlinked; run the join command again'
          : 'the answer has no SHA-256 fingerprint'
      );
      links.drop(message.controllerId, id ? 'unlinked' : 'no fingerprint');
      return;
    }
    link.fingerprint = id;
    links.identify(message.controllerId, id, devices()[id]?.address);
    pinned();
    void link.offer.receive({ t: 'answer', sdp: message.answer.sdp });
  }

  function candidate(message) {
    const link = links.links.get(message.controllerId);
    if (link?.bootstrapId !== message.bootstrapId) return;
    void link.offer.receive({ t: 'candidate', candidate: message.candidate });
  }

  return { join, answer, candidate };
}

export function seatDenials(storage, now = Date.now) {
  const held = new Set();
  const load = () => {
    const kept = read(storage, DENIED_KEY, {});
    const at = now();
    return Object.fromEntries(
      Object.entries(kept && typeof kept === 'object' ? kept : {}).filter(
        ([, until]) => Number.isFinite(until) && until > at
      )
    );
  };
  return {
    has: (id) => held.has(id) || Object.hasOwn(load(), id),
    add(id, until) {
      held.add(id);
      const all = load();
      const end = Number.isFinite(until) && until > now() ? until : now() + DENY_MS;
      all[id] = Math.max(all[id] ?? 0, end);
      return persist(storage, DENIED_KEY, all);
    },
  };
}

function guests({ send, makePeer, serve, admit, timers, denials, expiries }) {
  const refuse = refusal(send);
  const live = new Map();
  const close = (item, reason) => {
    if (live.get(item.controllerId) === item) live.delete(item.controllerId);
    item.offer.session.close(reason);
  };

  async function accept(item, meta) {
    if (meta.kind !== 'pi') throw failure('EOPNOTSUPP');
    if (item.open) throw failure('EBUSY');
    item.open = true;
    try {
      if (!(await admit(item.seat))) throw failure(SEAT_HELD);
      item.admitted = true;
    } catch (error) {
      item.open = false;
      throw error;
    }
    return {
      handle: async (stream) => {
        try {
          await serve(item.seat, stream);
        } catch (error) {
          stream.reset(`${error.code ?? 'EIO'}: ${error.message}`);
        } finally {
          item.open = false;
        }
      },
    };
  }

  function join(message) {
    const { controllerId, bootstrapId, biscotto } = message;
    if (message.runtime !== RUNTIME)
      return refuse(message, 'UNSUPPORTED_RUNTIME', 'a guest joins from a SLICC page');
    const id = typeof biscotto?.id === 'string' ? biscotto.id : '';
    const label = typeof biscotto?.label === 'string' ? biscotto.label : '';
    if (!id || !label) return refuse(message, 'UNTRUSTED', 'a guest link needs its seat');
    if (denials.has(id)) return refuse(message, 'UNTRUSTED', 'this guest seat was revoked');
    const expires = Date.parse(biscotto.expiresAt ?? '');
    if (Number.isFinite(expires)) expiries.set(id, expires);
    const before = live.get(controllerId);
    if (before) close(before, 'replaced');
    const same = [...live.values()].filter((item) => item.seat.id === id);
    for (const old of same.slice(0, Math.max(0, same.length - SEAT_LINKS + 1)))
      close(old, 'replaced');
    const item = { controllerId, bootstrapId, seat: { id, label }, open: false };
    item.offer = offerLink({
      pc: makePeer({ iceServers: message.iceServers ?? [] }),
      send: relay(send, controllerId, bootstrapId),
      hello: () => ({
        name: 'SLICC',
        mode: 'remote',
        caps: ['pi'],
        permissions: { view: true, control: false, terminal: false },
      }),
      accept: (meta) => accept(item, meta),
      timers,
      onClose: () => {
        if (live.get(controllerId) === item) live.delete(controllerId);
      },
    });
    live.set(controllerId, item);
  }

  const closeSeat = (id, reason, picks = () => true) => {
    for (const item of [...live.values()])
      if (item.seat.id === id && picks(item)) close(item, reason);
  };

  const mine = (message) => {
    const item = live.get(message.controllerId);
    return item?.bootstrapId === message.bootstrapId ? item : null;
  };

  return {
    join,
    has: (controllerId) => live.has(controllerId),
    answer(message) {
      if (message.answer?.sdp)
        void mine(message)?.offer.receive({ t: 'answer', sdp: message.answer.sdp });
    },
    candidate(message) {
      void mine(message)?.offer.receive({ t: 'candidate', candidate: message.candidate });
    },
    revoked(id) {
      try {
        denials.add(id, expiries.get(id));
      } finally {
        closeSeat(id, 'revoked');
      }
    },
    hold: (id) => closeSeat(id, 'waiting for the owner', (item) => item.admitted),
  };
}

function remember(links, devices, save) {
  let dirty = false;
  for (const link of links.links.values()) {
    if (link.mode !== 'remote' || !link.peer || !link.fingerprint) continue;
    const known = devices[link.id];
    const capable = Array.isArray(link.peer.caps) && link.peer.caps.length > 0;
    if (known && !capable) continue;
    const { name, offers, policy, exit } = device(link);
    const next = {
      name,
      ...(link.kind === 'seven' ? { kind: 'seven' } : {}),
      label: link.label,
      address: link.address,
      offers,
      policy,
      exit,
      ...Object.fromEntries(ACCESS.filter((key) => known?.[key]).map((key) => [key, true])),
    };
    if (JSON.stringify(known) !== JSON.stringify(next)) {
      devices[link.id] = next;
      dirty = true;
    }
  }
  if (dirty) save();
}

function awayDevices(devices, links) {
  const live = new Set(
    [...links.links.values()].filter((link) => link.peer).map((link) => link.id)
  );
  return Object.entries(devices)
    .filter(([id]) => !live.has(id))
    .map(([id, known]) => ({
      id,
      name: known.name,
      host: known.label ? `${known.label}.slicc.internal` : '',
      address: known.kind === 'seven' ? '' : known.address,
      mode: 'remote',
      offers: known.offers ?? [],
      ...(known.policy ? { policy: known.policy } : {}),
      exit: Boolean(known.exit),
      ...(known.kind === 'seven'
        ? { kind: 'seven', access: granted(known), ...(known.view ? {} : { asking: true }) }
        : {
            kind: 'cli',
            access: { control: known.control === true, browser: known.browser === true },
            control: { allowed: known.control === true },
          }),
      state: 'offline',
    }));
}

export function permit(known, name, allowed) {
  if (!known) throw new Error('That device isn’t linked.');
  if (!ACCESS.includes(name)) throw new Error(`There is no ${name} access.`);
  const wanted = { ...granted(known), browser: known.browser === true, [name]: Boolean(allowed) };
  if (SEVEN_ACCESS.includes(name) && name !== 'view' && allowed) wanted.view = true;
  if (name === 'view' && !allowed)
    Object.assign(wanted, { control: false, terminal: false, browser: false });
  for (const key of ACCESS) {
    if (wanted[key]) known[key] = true;
    else delete known[key];
  }
  return granted(known);
}

function described(state, error, session, page) {
  const joinUrl = state === 'ready' ? session.joinUrl : null;
  return {
    state,
    error,
    joinUrl,
    joinCommand: joinCommand(joinUrl),
    webhookUrl: state === 'ready' ? (session.webhookUrl ?? null) : null,
    followUrl: followUrl(page, joinUrl),
  };
}

export function granted(known) {
  return Object.fromEntries(SEVEN_ACCESS.map((key) => [key, known?.[key] === true]));
}

async function unlinkAll(links, id, notify) {
  const mine = [...links.links.values()].filter((item) => item.id === id);
  await Promise.all(
    mine.filter((item) => item.peer).map((item) => notify(item, { kind: 'unlink' }))
  );
  for (const item of mine) links.drop(item.key, 'unlinked');
}

function joins(follower, seats) {
  const pick = (message) => (seats?.has(message.controllerId) ? seats : follower);
  return {
    'follower.join_requested': (message) =>
      seats && message.trust === 'biscotto' ? seats.join(message) : follower.join(message),
    'bootstrap.answer': (message) => pick(message).answer(message),
    'bootstrap.ice_candidate': (message) => pick(message).candidate(message),
    'biscotto.revoked': (message) => seats?.revoked(message.biscottoId),
  };
}

const webhookHandler = (onWebhook) => (message) => {
  if (WEBHOOK.test(message?.webhookId ?? '')) return;
  const found = webhookDelivery(message);
  if (!found || !onWebhook) return;
  Promise.resolve()
    .then(() => onWebhook(found.name, found.delivery))
    .catch((failed) => console.warn(`webhook ${found.name}: ${failed.message}`));
};

const failed = (answered) =>
  new Error(answered.value.error ?? `the tray hub answered ${answered.status}`);

const UNREAD =
  'couldn’t read which tray it leads from this browser’s storage, so it can’t tell whether the tray hub revoked the link.';
const unread = (kept) =>
  new Error(
    `SLICC refuses this guest ${kept ? 'from now on' : 'until this tab closes'}, but ${UNREAD}`
  );

const unrevoked = (reason, kept) =>
  new Error(
    kept
      ? `SLICC refuses this guest from now on, but the tray hub didn’t revoke the link: ${reason}`
      : `SLICC refuses this guest until this tab closes, because this browser’s storage is full or blocked, and the tray hub didn’t revoke the link: ${reason}`
  );

function seatHub({ hub, session, stored, page, now, seats, denials, expiries }) {
  const issuers = new Map();
  const trays = (id) => {
    if (issuers.has(id)) return { from: [issuers.get(id)], known: true };
    const current = session();
    const kept = stored();
    if (!kept.read) return { from: [current], known: false };
    const other = kept.session?.trayId && kept.session.trayId !== current?.trayId;
    return { from: other ? [current, kept.session] : [current], known: true };
  };
  return {
    hold: (id) => seats?.hold(id),
    async mint({ label, expiresAt, agentId }) {
      const ttl = expiresAt == null ? {} : { ttlMs: Math.max(1, Math.round(expiresAt - now())) };
      const from = session();
      const minted = await hub.seat(from, 'biscotto', {
        label,
        unitJid: agentId,
        ...ttl,
      });
      const url = typeof minted.value.url === 'string' ? minted.value.url : null;
      if (!minted.ok || typeof minted.value.id !== 'string' || !url) throw failed(minted);
      issuers.set(minted.value.id, from);
      if (Number.isFinite(expiresAt)) expiries.set(minted.value.id, expiresAt);
      return { id: minted.value.id, url: seatUrl(page, url) };
    },
    async revoke(id) {
      let caught = false;
      let thrown;
      let kept = false;
      try {
        kept = denials.add(id, expiries.get(id));
      } catch (error) {
        caught = true;
        thrown = error;
      }
      try {
        seats?.revoked(id);
      } catch (error) {
        if (!caught) thrown = error;
        caught = true;
      }
      const asked = trays(id);
      const answers = await Promise.all(
        asked.from.map((from) =>
          hub
            .seat(from, 'biscotto/stop', { id })
            .catch((error) => ({ ok: false, reason: error?.message ?? String(error) }))
        )
      );
      if (caught) throw thrown;
      const missed = answers.find((answer) => !answer.ok && answer.status !== 404);
      if (missed) throw unrevoked(missed.reason ?? failed(missed).message, kept);
      if (!asked.known && answers.some((answer) => !answer.ok)) throw unread(kept);
    },
  };
}

const notifier =
  (timers) =>
  async (link, meta, cap = 'join') => {
    if (!link.offer.session.caps().includes(cap)) return false;
    const stream = await Promise.race([
      link.offer.session.open(meta, { shared: true }),
      new Promise((resolve) => timers.setTimeout(resolve, JOIN_MS, null)),
    ]).catch(() => null);
    stream?.closeWrite();
    return Boolean(stream);
  };

function guestSide({
  storage,
  session,
  now,
  send,
  makePeer,
  onGuest,
  admitGuest,
  timers,
  hub,
  page,
}) {
  const denials = seatDenials(storage, now);
  const expiries = new Map();
  const seats = onGuest
    ? guests({ send, makePeer, serve: onGuest, admit: admitGuest, timers, denials, expiries })
    : null;
  const stored = () => {
    let text;
    try {
      text = storage.getItem(SESSION_KEY);
    } catch {
      return { read: false };
    }
    try {
      return { read: true, session: JSON.parse(text) };
    } catch {
      return { read: true, session: null };
    }
  };
  return {
    seats,
    guestHub: seatHub({ hub, session, stored, page, now, seats, denials, expiries }),
  };
}

export function seatNotices(guests, notices, elsewhere = false) {
  const revoke = async (id) => {
    const notice = `${SEAT_STOP}:${id}`;
    try {
      await guests.revoke(id);
      notices.remove(notice);
    } catch (error) {
      notices.show(
        {
          id: notice,
          tone: 'warning',
          title: 'A revoked guest’s link is still on the tray hub',
          body:
            typeof error?.message === 'string'
              ? error.message
              : 'SLICC couldn’t confirm that the tray hub revoked the link.',
          actions: [{ id: 'retry', label: 'Try again' }],
        },
        () => revoke(id).catch(() => undefined)
      );
      throw error;
    }
  };
  return {
    async mint(draft) {
      const minted = await guests.mint(draft);
      if (elsewhere) for (const notice of minted.notices ?? []) notices.show(notice, () => {});
      return minted;
    },
    revoke,
    through: (network) =>
      seatNotices(
        { mint: (draft) => network.mintGuest(draft), revoke: (id) => network.revokeGuest(id) },
        notices,
        true
      ),
  };
}

export function createTray(options) {
  return leadTray(options);
}

export function createLeaseTray(config) {
  requireLeaseBuild();
  const { job, broker, certificate, ...options } = config;
  const hub = URL.parse(options.origin);
  if (
    !hub ||
    hub.username ||
    hub.password ||
    hub.search ||
    hub.hash ||
    (hub.protocol !== 'https:' &&
      !(hub.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(hub.hostname)))
  )
    throw new Error('Use a protected tray hub (HTTPS, or loopback for a local fixture).');
  const store = new Map();
  return leadTray(
    {
      ...options,
      links: null,
      onGuest: null,
      onWebhook: null,
      storage: { getItem: (key) => store.get(key), setItem: (key, value) => store.set(key, value) },
    },
    { job, broker, certificate }
  );
}

function trayPeers(lease, members, guest) {
  const { send, makePeer, timers } = guest;
  if (lease) {
    const restricted = leaseFollowers({
      ...lease,
      makePeer,
      timers,
      refuse: refusal(send),
      relay: (...ids) => relay(send, ...ids),
      runtime: FOLLOWER,
    });
    return { restricted, follower: restricted };
  }
  const { links, devices, unlinked, save } = members;
  const follower = followers({
    links,
    send,
    devices: () => devices,
    unlinked,
    pinned: () => remember(links, devices, save),
  });
  return { follower, ...guestSide(guest) };
}

function keptTray(storage, devices, unlinked) {
  for (const id of Object.keys(devices)) delete devices[id];
  Object.assign(devices, read(storage, DEVICES_KEY, {}));
  unlinked.clear();
  for (const id of read(storage, UNLINKED_KEY, [])) unlinked.add(id);
  for (const id of unlinked) delete devices[id];
  return read(storage, SESSION_KEY, null);
}

function deviceApi({ devices, unlinked, links, save, changed, notify }) {
  async function setAccess(id, name, allowed) {
    const now = permit(devices[id], name, allowed);
    const kept = save();
    changed();
    const live = [...links.links.values()].filter((link) => link.id === id && link.peer);
    await Promise.all(
      live.map((link) => notify(link, { kind: 'permissions', ...now }, 'permissions'))
    );
    if (!kept.devices) throw new Error(ACCESS_UNSAVED);
  }
  return {
    away: () => awayDevices(devices, links),
    known: (id) => !unlinked.has(id) && id in devices,
    controlAllowed: (id) => !unlinked.has(id) && devices[id]?.control === true,
    browserAllowed: (id) => !unlinked.has(id) && devices[id]?.browser === true,
    access: (id) => granted(unlinked.has(id) ? undefined : devices[id]),
    setControl: (id, allowed) => setAccess(id, 'control', allowed),
    setAccess,
    async forget(id) {
      delete devices[id];
      unlinked.add(id);
      const kept = save();
      changed();
      await unlinkAll(links, id, notify);
      changed();
      if (!kept.unlinked) throw new Error(UNLINK_UNSAVED);
    },
  };
}

async function rotation(tray) {
  const { runs, lead } = tray;
  runs.rotations += 1;
  const { stops, rotations } = runs;
  const current = () => tray.live() && stops === runs.stops && rotations === runs.rotations;
  const recover = (failure) => {
    if (current() && tray.idle()) tray.schedule();
    throw failure;
  };
  const fresh = await lead().catch(recover);
  const turn = runs.announcing.then(() => announce(tray, fresh, current, recover));
  runs.announcing = turn.catch(() => undefined);
  return turn;
}

async function announce({ tell, stage, led, report }, fresh, current, recover) {
  if (!current()) throw new Error(ROTATE_SUPERSEDED);
  let staged;
  try {
    staged = stage(fresh);
  } catch (failure) {
    recover(failure);
  }
  const back = async () => {
    staged.abort();
    const url = led()?.joinUrl;
    if (url) await tell(url).catch(() => undefined);
  };
  let told;
  try {
    told = await tell(fresh.session.joinUrl);
  } catch (failure) {
    await back();
    throw failure;
  }
  if (!current()) {
    await back();
    throw new Error(ROTATE_SUPERSEDED);
  }
  let committed;
  try {
    committed = staged.commit();
  } catch (failure) {
    await back();
    recover(failure);
  }
  if (committed.errors.length) report(committed.errors);
  if (!committed.kept) throw new Error(ROTATE_UNSAVED);
  return told.filter(Boolean).length;
}

const said = (failure) => {
  try {
    const message = failure?.message;
    if (typeof message === 'string') return message;
  } catch {}
  return 'the tray failed without a message';
};

const telling = (links, notify, url) =>
  Promise.all(
    [...links.links.values()]
      .filter((link) => link.mode === 'remote')
      .map((link) => notify(link, { kind: 'join', url }))
  );

const pinging = (timers, ping, send) => {
  timers.clearInterval(ping);
  return timers.setInterval(() => send({ type: 'ping' }), PING_MS);
};

const saving = (storage, devices, unlinked) => () => ({
  devices: persist(storage, DEVICES_KEY, devices, { drop: true }),
  unlinked: persist(storage, UNLINKED_KEY, [...unlinked]),
});

const warn = (message) => {
  try {
    console.warn(`tray: ${message}`);
  } catch {}
};

const fire = (listeners, report) => {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (failure) {
      report(said(failure));
    }
  }
};

function leaderSocket(Socket, url, { current, handle, closed }) {
  const next = new Socket(url);
  let staged = true;
  let dropped = false;
  const early = [];
  next.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (staged) early.push(message);
    else if (current(next)) handle(message);
  });
  next.addEventListener('close', () => {
    if (staged) dropped = true;
    else if (current(next)) closed();
  });
  return {
    socket: next,
    live() {
      staged = false;
      const errors = [];
      const run = (step) => {
        try {
          step();
        } catch (error) {
          errors.push(error);
        }
      };
      for (const message of early.splice(0)) run(() => current(next) && handle(message));
      if (dropped) run(() => current(next) && closed());
      return errors;
    },
    abort() {
      staged = false;
      early.length = 0;
      next.close();
    },
  };
}

function leadTray(
  {
    links,
    origin = location.origin,
    page = origin,
    fetch: fetcher = (...args) => fetch(...args),
    WebSocket: Socket = WebSocket,
    storage = localStorage,
    timers = globalThis,
    onWebhook = null,
    onGuest = null,
    admitGuest = async () => true,
    makePeer = (config) => new RTCPeerConnection(config),
    now = Date.now,
    vault = () => null,
  },
  lease
) {
  const listeners = new Set();
  const devices = {};
  const unlinked = new Set();
  let session = keptTray(storage, devices, unlinked);
  let acquired = false;
  let socket = null;
  let ping = null;
  let retry = null;
  let attempts = 0;
  let stopped = true;
  const runs = { claims: 0, stops: 0, rotations: 0, connecting: 0, announcing: Promise.resolve() };
  let state = 'idle';
  let error = null;
  const hub = trayHub(origin, fetcher);
  const changed = () =>
    fire(listeners, (message) => {
      error ??= message;
      warn(message);
    });
  const save = saving(storage, devices, unlinked);
  const send = (message) => {
    if (socket?.readyState !== 1) return false;
    socket.send(JSON.stringify(message));
    return true;
  };

  const { restricted, follower, seats, guestHub } = trayPeers(
    lease,
    { links, devices, unlinked, save },
    { storage, session: () => session, now, send, makePeer, onGuest, admitGuest, timers, hub, page }
  );
  const handlers = {
    'leader.connected': () => {
      state = 'ready';
      error = null;
      attempts = 0;
      changed();
    },
    ...joins(follower, seats),
    'webhook.event': webhookHandler(onWebhook),
  };

  function open(claimed) {
    return leaderSocket(Socket, claimed.url, {
      current: (next) => next === socket,
      handle: (message) => handlers[message.type]?.(message),
      closed() {
        socket = null;
        timers.clearInterval(ping);
        state = 'reconnecting';
        schedule();
        changed();
      },
    });
  }

  function stage(claimed) {
    const next = open(claimed);
    return {
      abort: next.abort,
      commit() {
        const kept = persist(storage, SESSION_KEY, claimed.session, { drop: true });
        runs.claims += 1;
        session = claimed.session;
        const old = socket;
        socket = next.socket;
        old?.close();
        timers.clearTimeout(retry);
        retry = null;
        ping = pinging(timers, ping, send);
        changed();
        return { kept, errors: next.live() };
      },
    };
  }

  function adopt(claimed) {
    const staged = stage(claimed);
    try {
      return staged.commit().kept;
    } catch (failure) {
      staged.abort();
      throw failure;
    }
  }

  function failed(failure) {
    state = 'failed';
    error = said(failure);
    schedule();
    changed();
  }

  async function connect() {
    retry = null;
    const { claims, stops } = runs;
    const stale = () => stopped || stops !== runs.stops || claims !== runs.claims;
    runs.connecting += 1;
    const claimed = await hub.lead(session).then(
      (value) => ({ value }),
      (failure) => ({ failure })
    );
    runs.connecting -= 1;
    if (stale()) return;
    if ('failure' in claimed) return failed(claimed.failure);
    try {
      adopt(claimed.value);
    } catch (failure) {
      failed(failure);
    }
  }

  function schedule() {
    timers.clearTimeout(retry);
    retry = timers.setTimeout(connect, BACKOFF[Math.min(attempts, BACKOFF.length - 1)]);
    attempts += 1;
  }

  if (!restricted) links.on(() => remember(links, devices, save));

  const signaling = {
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      if (!stopped) return;
      if (!acquired) session = keptTray(storage, devices, unlinked);
      acquired = true;
      stopped = false;
      state = 'connecting';
      changed();
      void connect();
    },
    stop() {
      stopped = true;
      runs.stops += 1;
      timers.clearTimeout(retry);
      timers.clearInterval(ping);
      const old = socket;
      socket = null;
      old?.close();
      restricted?.close();
      state = 'idle';
      changed();
    },
  };
  if (restricted)
    return {
      ...signaling,
      status: () => ({ state }),
      pairing: () => (state === 'ready' ? { joinUrl: session.joinUrl } : null),
    };
  return {
    ...signaling,
    guests: guestHub,
    ntfy: ntfyHome({ fetch: fetcher, storage, session: () => session, vault }),
    status: () => described(state, error, session, page),
    ...deviceApi({ devices, unlinked, links, save, changed, notify: notifier(timers) }),
    rotate: () =>
      rotation({
        runs,
        lead: () => hub.lead(session, true),
        live: () => !stopped,
        idle: () => !socket && !runs.connecting,
        tell: (url) => telling(links, notifier(timers), url),
        stage,
        led: () => session,
        schedule,
        report(errors) {
          const messages = errors.map(said);
          error = messages[0];
          for (const message of messages) warn(message);
          changed();
        },
      }),
  };
}

const CONNECTION = {
  idle: 'offline',
  connecting: 'connecting',
  ready: 'live',
  reconnecting: 'reconnecting',
  failed: 'error',
};

export const displayName = (name) => String(name ?? '').replace(/^slicc\b/i, 'SLICC');

export function trayPort(network, { name }) {
  const status = () => {
    const links = network.status().links ?? {};
    const tray = Boolean(links.sync) && links.sync !== 'idle';
    return {
      name,
      kind: 'hosted',
      connection: CONNECTION[links.sync] ?? 'offline',
      role: tray ? 'leader' : 'none',
      followers: (tray ? (links.devices ?? []) : [])
        .filter((item) => item.mode === 'remote' && item.state === 'connected')
        .map((item) => ({
          id: item.id,
          name: displayName(item.name),
          device: item.kind === 'seven' ? 'browser' : 'cli',
          since: 0,
        })),
      joinUrl: links.joinUrl ?? '',
    };
  };
  return {
    on(type, listener) {
      if (type !== 'status') return () => undefined;
      return network.on('network', () => listener(status()));
    },
    status,
    reconnect: () => void network.retryLinks?.(),
    disconnect: () => void network.stopLinks?.(),
  };
}
