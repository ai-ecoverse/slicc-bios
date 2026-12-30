import { createKernel, fetchTransport } from '@ai-ecoverse/slicc-kernel';
import { followGuest, installAgent, loadChat } from './agent.js';
import { createFollow, hubClient, hubOrigin, hubs, joinUrl } from './follow.js';
import { withSecondKernel } from './second-kernel.js';
import { notSeven, refusesBoot, sevenHost } from './seven-host.js';
import { home, neverCached } from './site.js';
import { SEAT_HELD } from './tray.js';
import { writers } from './writers.js';

export const SEAT_KEY = 'slicc-os.seat';
export const REFUSED = 'This guest link isn’t valid any more.';
export const CONNECTING = 'Connecting to the host…';
export const WAITING = 'Waiting for the owner…';
export const TRYING = 'Couldn’t connect to the host. Trying again…';
export const LOST = 'Couldn’t connect to the host. SLICC there may be closed or offline.';
export const RETRY_MS = 2_000;
export const LATE_MS = 30_000;
export const PAUSES = [2, 4, 8, 15, 30, 30, 30, 30, 30, 30].map((seconds) => seconds * 1_000);
const NOWHERE = { setItem() {}, removeItem() {} };

export function takeSeat({
  location: at = location,
  history: past = history,
  storage = sessionStorage,
  allowed = hubs(localStorage),
} = {}) {
  const params = new URLSearchParams(at.hash.slice(1));
  if (params.has('seat')) {
    const url = joinUrl(params.get('seat'), allowed);
    params.delete('seat');
    const rest = params.toString();
    past.replaceState(past.state, '', `${at.pathname}${at.search}${rest ? `#${rest}` : ''}`);
    if (url) storage.setItem(SEAT_KEY, url);
    else storage.removeItem(SEAT_KEY);
  }
  const url = joinUrl(storage.getItem(SEAT_KEY), allowed);
  return url ? { hub: hubOrigin(url), url } : null;
}

export function unlabeled(model) {
  const { agent } = model;
  const messages = (...args) =>
    agent
      .messages(...args)
      .map((message) =>
        message.role === 'assistant' && message.model ? { ...message, model: undefined } : message
      );
  return {
    ...model,
    agent: new Proxy(agent, {
      get(target, key) {
        if (key === 'messages') return messages;
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
}

export function freshCertificate() {
  return RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
}

export function joinSeat({
  kept,
  show,
  say,
  onAgain = () => undefined,
  post,
  makePeer,
  following = createFollow,
  prepare = async () => undefined,
  connect = (open) => followGuest(open),
  create = async (connection) => unlabeled((await loadChat()).createAgentModel(connection, {})),
  storage = sessionStorage,
  cert = freshCertificate,
  timers = globalThis,
  tab = crypto.randomUUID(),
}) {
  const follow = following({
    kept,
    storage: NOWHERE,
    post,
    makePeer,
    cert,
    forget: async () => undefined,
    hello: () => ({ name: 'SLICC guest', mode: 'remote', kind: 'guest', caps: [], node: tab }),
    timers,
  });
  let connection = null;
  let busy = false;
  let again = false;
  let over = false;
  let waiting = false;
  let lost = false;
  let failures = 0;
  let retry = null;
  let late = null;
  const tell = () => {
    if (waiting) say(WAITING);
    else if (failures === 0) say(CONNECTING);
    else say(lost ? LOST : TRYING, true);
  };
  const drop = () => {
    const old = connection;
    connection = null;
    show(null);
    void old?.close().catch(() => undefined);
  };
  const calm = () => {
    timers.clearTimeout(retry);
    timers.clearTimeout(late);
    retry = null;
    late = null;
  };
  const refuse = (text) => {
    over = true;
    calm();
    storage.removeItem(SEAT_KEY);
    drop();
    say(text);
    void follow.leave();
  };
  const later = (ms) => {
    timers.clearTimeout(retry);
    retry = timers.setTimeout(() => {
      retry = null;
      void sync();
    }, ms);
  };
  const apart = () => {
    waiting = false;
    lost = false;
    failures = Math.min(failures, 1);
    late ??= timers.setTimeout(() => {
      late = null;
      failures ||= 1;
      tell();
    }, LATE_MS);
  };
  async function join() {
    await prepare();
    const joined = await connect((meta) => follow.open(meta));
    let model;
    try {
      model = await create(joined);
    } catch (error) {
      void joined.close().catch(() => undefined);
      throw error;
    }
    connection = joined;
    show(model);
    void joined.closed.then(() => {
      if (connection !== joined || over) return;
      drop();
      tell();
      later(RETRY_MS);
    });
  }
  const failed = (error) => {
    if (error?.code === 'EVERSION') return refuse(error.message);
    if (error?.code === 'EACCES') return refuse(REFUSED);
    waiting = error?.code === SEAT_HELD;
    if (waiting) later(RETRY_MS);
    else {
      lost = failures === PAUSES.length;
      if (!lost) later(PAUSES[failures++]);
    }
    tell();
  };
  async function sync() {
    if (busy) again = true;
    if (over || busy) return;
    if (follow.status().link === 'failed') return refuse(REFUSED);
    const session = follow.session();
    if (connection && !session) drop();
    if (connection) return;
    if (session) {
      timers.clearTimeout(late);
      late = null;
    } else apart();
    tell();
    if (!session || lost || retry !== null) return;
    busy = true;
    try {
      await join();
      waiting = false;
      failures = 0;
    } catch (error) {
      failed(error);
    } finally {
      busy = false;
    }
    if (again) {
      again = false;
      await sync();
    }
  }
  onAgain(() => {
    if (over || connection) return;
    calm();
    lost = false;
    failures = 0;
    tell();
    follow.wake();
    void sync();
  });
  follow.on(() => void sync());
  follow.start();
  void sync();
  return { follow, sync, connection: () => connection };
}

export function seatPage(
  doc = document,
  media = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
) {
  const theme = doc.querySelector('.swc-theme');
  const sp = doc.querySelector('sp-theme');
  const chat = doc.querySelector('slicc-chat');
  const state = doc.querySelector('[data-seat-state]');
  const again = doc.querySelector('[data-seat-again]');
  const color = () => {
    const name = media?.matches ? 'dark' : 'light';
    theme.className = `swc-theme swc-theme--sizeM swc-theme--${name}`;
    sp.setAttribute('color', name);
    doc.documentElement.style.colorScheme = name;
  };
  color();
  media?.addEventListener?.('change', color);
  return {
    show(model) {
      if (model) chat.model = model;
      chat.hidden = !model;
      state.hidden = Boolean(model);
      if (model) again.hidden = true;
    },
    onAgain: (run) => again.addEventListener('click', run),
    say(text, offered = false) {
      if (state.textContent !== text) state.textContent = text;
      state.hidden = false;
      again.hidden = !offered;
      chat.hidden = true;
    },
  };
}

export function preparing(root, { install = installAgent } = {}) {
  let prepared = null;
  return () => {
    prepared ??= withSecondKernel(install, () =>
      createKernel({
        root,
        holdFiles: true,
        users: 'off',
        network: { transport: fetchTransport() },
        media: false,
      })
    ).catch((error) => {
      prepared = null;
      throw error;
    });
    return prepared;
  };
}

export async function boot() {
  if (refusesBoot(location)) return notSeven(document, location.origin);
  await import('@ai-ecoverse/slicc-spectrum/ui');
  const kept = takeSeat();
  const page = seatPage();
  if (!kept) return page.say(REFUSED);
  await writers().take();
  return joinSeat({
    kept,
    ...page,
    post: hubClient({
      origin: sevenHost(location) ? home() : null,
      fetch: (...args) => fetch(...args),
    }),
    makePeer: (config) => new RTCPeerConnection(config),
    prepare: preparing(await navigator.storage.getDirectory()),
  });
}

neverCached();
await boot();
