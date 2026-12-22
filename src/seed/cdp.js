import { joined } from './bridge.js';
import { PREVIEW_ROUTE } from './bridge-cdp.js';
import { EXTENSION_UPDATE, extensionAutomationSupported } from './extension.js';
import {
  admits,
  guardProtected,
  NO_AUTO_ATTACH,
  PROTECTED,
  TAB_ONLY,
  TAB_PREFIX,
} from './guard.js';
import { isHeld, LINKED, MARK } from './held.js';
import { PAINT_WAIT } from './limits.js';
import { demand } from './rights.js';

const RUNTIMES = ['extension', 'devtools'];

export const MISSING = {
  any: 'no browser to drive: install slicc-extension, or link a computer with npx sliccy@next',
  extension: 'no browser to drive: install slicc-extension',
  devtools: 'no browser to drive: this browser offers SLICC no DevTools port',
};
export const PORT_CLOSED = "this browser's DevTools port didn't answer: it may have closed";
export const OPEN_WAIT = 10000;
const ANNOUNCED = -1;
const CAPTURE_IDS = 0x60000000;
const NOT_FOUND = -32601;

function command(text) {
  try {
    return JSON.parse(text) ?? {};
  } catch {
    return {};
  }
}

export function browserTargetEvent(event) {
  return (
    event?.sessionId === undefined &&
    typeof event?.method === 'string' &&
    event.method.startsWith('Target.')
  );
}

export function ordered(send) {
  let tail = Promise.resolve();
  return (text) => {
    const run = tail.then(() => send(text));
    tail = run.then(
      () => {},
      () => {}
    );
  };
}

export const SYNC_MS = 200;

const signIn = (info) =>
  isHeld(info.targetId) || isHeld(info.openerId) || (info.url ?? '').includes(`#${MARK}`);

function pageSessions(seen, refused, attached, ended) {
  const pages = new Map();
  const urls = new Map();
  const announcing = new Set();
  const dead = new Set();
  return {
    attaching(sessionId, targetId) {
      pages.set(sessionId, targetId);
      announcing.add(sessionId);
    },
    announcing(sessionId) {
      announcing.add(sessionId);
    },
    abandon(sessionId) {
      if (!announcing.has(sessionId)) return false;
      dead.add(sessionId);
      return true;
    },
    announced(sessionId, info) {
      announcing.delete(sessionId);
      if (!dead.delete(sessionId)) return true;
      if (info && refused.has(info.targetId)) refused.set(info.targetId, info.url ?? '');
      return false;
    },
    listed(info) {
      urls.set(info.targetId, info.url ?? '');
    },
    forget(live) {
      for (const id of urls.keys()) if (!live.has(id)) urls.delete(id);
    },
    detached(event) {
      const { sessionId } = event.params ?? {};
      if (event.method !== 'Target.detachedFromTarget' || !pages.has(sessionId)) return event;
      const targetId = pages.get(sessionId);
      if (event.params.targetId !== undefined && event.params.targetId !== targetId) return event;
      pages.delete(sessionId);
      seen.delete(targetId);
      refused.set(targetId, urls.get(targetId) ?? '');
      attached(sessionId, -1);
      ended(sessionId);
      if (!announcing.has(sessionId)) return event;
      dead.add(sessionId);
      return null;
    },
  };
}

function nestedDetached(event, { parents, tabs, attached, ended, deliver, pages }) {
  const sessionId = event.params?.sessionId;
  if (event.method !== 'Target.detachedFromTarget' || !parents.has(sessionId)) return event;
  const parent = parents.get(sessionId);
  parents.delete(sessionId);
  const tab = tabs.get(parent);
  if (tab?.page === sessionId) tab.page = undefined;
  attached(sessionId, -1);
  ended(sessionId);
  if (pages.abandon(sessionId)) return null;
  deliver({ ...event, sessionId: parent });
  return null;
}

const LINEAGE = 1024;

function lineage() {
  const ended = new Set();
  const parentOf = new Map();
  const targetOf = new Map();
  const end = (sessionId, gone) => {
    ended.add(sessionId);
    gone.push(sessionId);
    if (ended.size > LINEAGE) ended.delete(ended.values().next().value);
    for (const [child, parent] of parentOf)
      if (parent === sessionId) {
        parentOf.delete(child);
        end(child, gone);
      }
    return gone;
  };
  return {
    live: (sessionId) => !ended.has(sessionId),
    stale(sessionId, targetId) {
      const known = targetOf.get(sessionId);
      return Boolean(targetId && known && known !== targetId);
    },
    attached(sessionId, parent, targetId) {
      ended.delete(sessionId);
      if (parent) parentOf.set(sessionId, parent);
      if (targetId) targetOf.set(sessionId, targetId);
    },
    detached(sessionId) {
      if (typeof sessionId !== 'string') return [];
      targetOf.delete(sessionId);
      parentOf.delete(sessionId);
      return end(sessionId, []);
    },
  };
}

const tabInfo = (tab) => ({
  targetId: tab.tabId,
  type: 'tab',
  title: tab.info.title ?? '',
  url: tab.info.url ?? '',
  attached: true,
  canAccessOpener: false,
  ...(tab.info.browserContextId ? { browserContextId: tab.info.browserContextId } : {}),
});

function noteDeath(event, pending) {
  if (event?.method !== 'Target.detachedFromTarget') return;
  const { sessionId, targetId } = event.params ?? {};
  for (const attempt of pending)
    if (!targetId || attempt.targetId === targetId) attempt.dead.add(sessionId);
}

function pageAttacher({ cdp, deliver, attached, closed, tabs, parents, pages, pending }) {
  const quiet = (sessionId) => cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  return async (info, parent) => {
    const tab = parent ? tabs.get(parent) : undefined;
    const owned = () => !parent || tabs.get(parent) === tab;
    const attempt = { targetId: info.targetId, dead: new Set() };
    pending.add(attempt);
    const { sessionId } = await cdp
      .send('Target.attachToTarget', { targetId: info.targetId, flatten: true })
      .finally(() => pending.delete(attempt));
    if (attempt.dead.has(sessionId)) return undefined;
    if (closed() || !owned()) {
      await quiet(sessionId);
      return undefined;
    }
    attached(sessionId, 1);
    if (parent) parents.set(sessionId, parent);
    if (parent) pages.announcing(sessionId);
    else pages.attaching(sessionId, info.targetId);
    const fresh = await cdp.send('Target.getTargetInfo', { targetId: info.targetId }).then(
      ({ targetInfo }) => targetInfo,
      () => undefined
    );
    const read = fresh?.targetId === info.targetId ? fresh : undefined;
    if (read) pages.listed(read);
    if (!pages.announced(sessionId, read)) return undefined;
    if (!owned()) return undefined;
    if (tab) tab.page = sessionId;
    deliver({
      method: 'Target.attachedToTarget',
      ...(parent ? { sessionId: parent } : {}),
      params: {
        sessionId,
        targetInfo: { ...(read ?? info), attached: true },
        waitingForDebugger: false,
      },
    });
    return sessionId;
  };
}

export function syntheticAutoAttach(
  cdp,
  deliver,
  attached,
  closed,
  every = SYNC_MS,
  ended = () => {}
) {
  const state = { on: false, tabs: false, count: 0 };
  const seen = new Set();
  const refused = new Map();
  const tabs = new Map();
  const parents = new Map();
  const pending = new Set();
  const pages = pageSessions(seen, refused, attached, ended);
  let timer;
  let syncing;
  const answer = (envelope, result) => deliver({ ...envelope, result });
  const refuse = (envelope, message) => deliver({ ...envelope, error: { code: -32000, message } });
  const attachPage = pageAttacher({
    cdp,
    deliver,
    attached,
    closed,
    tabs,
    parents,
    pages,
    pending,
  });
  const adopt = async (info) => {
    seen.add(info.targetId);
    if (!state.tabs) {
      await attachPage(info).catch(() => {
        seen.delete(info.targetId);
        refused.set(info.targetId, info.url ?? '');
      });
      return;
    }
    state.count += 1;
    const sessionId = `slicc-tab-${state.count}-${crypto.randomUUID()}`;
    const tab = { tabId: `${TAB_PREFIX}${info.targetId}`, pageId: info.targetId, info };
    tabs.set(sessionId, tab);
    deliver({
      method: 'Target.attachedToTarget',
      params: { sessionId, targetInfo: tabInfo(tab), waitingForDebugger: false },
    });
  };
  const dropTab = (sessionId, tab) => {
    tabs.delete(sessionId);
    seen.delete(tab.pageId);
    const detaches = [];
    for (const [child, owner] of parents) {
      if (owner !== sessionId) continue;
      parents.delete(child);
      attached(child, -1);
      ended(child);
      if (child !== tab.closing)
        detaches.push(cdp.send('Target.detachFromTarget', { sessionId: child }).catch(() => {}));
    }
    deliver({
      method: 'Target.detachedFromTarget',
      params: { sessionId, targetId: tab.tabId },
    });
    return Promise.all(detaches);
  };
  const tabOf = (targetId, key = 'pageId') => [...tabs].find(([, tab]) => tab[key] === targetId);
  const fresh = (info) =>
    state.on && !seen.has(info.targetId) && refused.get(info.targetId) !== (info.url ?? '');
  const forget = (live) => {
    const drops = [];
    for (const id of refused.keys()) if (!live.has(id)) refused.delete(id);
    pages.forget(live);
    for (const id of [...seen]) {
      if (live.has(id)) continue;
      seen.delete(id);
      const [sessionId, tab] = tabOf(id) ?? [];
      if (tab) drops.push(dropTab(sessionId, tab));
    }
    return Promise.all(drops);
  };
  const refresh = async () => {
    const { targetInfos = [] } = await cdp.send('Target.getTargets', {});
    const live = new Set();
    for (const info of targetInfos) {
      if (info.type !== 'page') continue;
      live.add(info.targetId);
      pages.listed(info);
      const [, tab] = tabOf(info.targetId) ?? [];
      if (tab) tab.info = info;
      else if (fresh(info) && !signIn(info)) await adopt(info);
    }
    await forget(live);
  };
  const sync = () => {
    syncing ??= refresh()
      .catch(() => {})
      .finally(() => {
        syncing = undefined;
      });
    return syncing;
  };
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const browserAuto = async (envelope, params) => {
    state.on = params?.autoAttach === true;
    state.tabs = admits(params?.filter, 'tab');
    if (state.on && (state.tabs || admits(params?.filter, 'page'))) {
      if (timer === undefined) {
        timer = setInterval(sync, every);
        timer.unref?.();
      }
      await sync();
    } else {
      const refused = state.on;
      state.on = false;
      stop();
      if (refused) return refuse(envelope, NO_AUTO_ATTACH);
    }
    answer(envelope, {});
  };
  const tabCommand = async (envelope, sessionId, method, params) => {
    const tab = tabs.get(sessionId);
    if (method === 'Runtime.runIfWaitingForDebugger') return answer(envelope, {});
    if (method === 'Target.getTargetInfo') return answer(envelope, { targetInfo: tabInfo(tab) });
    if (method === 'Target.setAutoAttach') {
      if (params?.autoAttach === true && !tab.page && admits(params.filter, 'page')) {
        tab.attaching ??= attachPage(tab.info, sessionId).finally(() => {
          tab.attaching = undefined;
        });
        await tab.attaching;
      }
      return answer(envelope, {});
    }
    if (method === 'Target.detachFromTarget' && params?.sessionId === tab.page) {
      await cdp.send('Target.detachFromTarget', { sessionId: tab.page });
      return answer(envelope, {});
    }
    refuse(envelope, TAB_ONLY);
  };
  const browserCommand = async (envelope, method, params) => {
    if (method === 'Target.setAutoAttach') return browserAuto(envelope, params);
    if (method === 'Target.getTargetInfo')
      return answer(envelope, { targetInfo: tabInfo(tabOf(params.targetId, 'tabId')[1]) });
    const tab = tabs.get(params.sessionId);
    if (tab.page) {
      tab.closing = tab.page;
      await cdp.send('Target.detachFromTarget', { sessionId: tab.closing }).catch(() => {});
    }
    if (tabs.get(params.sessionId) === tab) {
      refused.set(tab.pageId, tab.info.url ?? '');
      await dropTab(params.sessionId, tab);
    }
    return answer(envelope, {});
  };
  const ownsBrowserCommand = (method, params) =>
    method === 'Target.setAutoAttach' ||
    (method === 'Target.detachFromTarget' && tabs.has(params?.sessionId)) ||
    (method === 'Target.getTargetInfo' && Boolean(tabOf(params?.targetId, 'tabId')));
  return {
    command(envelope, method, params, sessionId) {
      const run = tabs.has(sessionId)
        ? () => tabCommand(envelope, sessionId, method, params)
        : sessionId === undefined && ownsBrowserCommand(method, params)
          ? () => browserCommand(envelope, method, params)
          : null;
      if (!run) return false;
      void run().catch((error) => refuse(envelope, error.message));
      return true;
    },
    nudge() {
      if (state.on) void sync();
    },
    stop,
    event(raw) {
      noteDeath(raw, pending);
      const event = pages.detached(raw);
      return event && nestedDetached(event, { parents, tabs, attached, ended, deliver, pages });
    },
  };
}

function bufferAttach(event, attaching) {
  for (const entry of attaching)
    if (
      typeof entry.targetId === 'string' &&
      entry.targetId &&
      typeof event.params?.sessionId === 'string' &&
      event.params.targetInfo?.targetId === entry.targetId &&
      entry.events.size < 64
    )
      entry.events.set(event.params.sessionId, event);
}

function settleDetach(event, attaching, retire) {
  const { sessionId, targetId } = event.params ?? {};
  for (const entry of attaching)
    if (entry.events.delete(sessionId) || !targetId || entry.targetId === targetId)
      entry.dead.add(sessionId);
  retire(sessionId);
}

const placementWatchers = new WeakMap();

export function extensionConnection(host, every) {
  let retired = false;
  const endedPort = 'slicc-extension: relay disconnected';
  const cdp = {
    on: (listener) => host.on(listener),
    send: (...args) => (retired ? Promise.reject(new Error(endedPort)) : host.send(...args)),
  };
  const sessions = new Map();
  const attaching = new Set();
  let closed = false;
  let ingress;
  const deliver = (message, arrival, original) => {
    if (!closed) connection.onmessage?.(JSON.stringify(message), arrival, original);
  };
  const attached = (sessionId, by) => {
    const count = (sessions.get(sessionId) ?? 0) + by;
    if (count > 0) sessions.set(sessionId, count);
    else sessions.delete(sessionId);
  };
  const lines = lineage();
  const ended = (sessionId) => {
    for (const id of lines.detached(sessionId)) sessions.delete(id);
  };
  const synthetic = syntheticAutoAttach(cdp, deliver, attached, () => closed, every, ended);
  const retire = (sessionId) => {
    for (const descendant of lines.detached(sessionId).slice(1)) sessions.delete(descendant);
  };
  const admit = (attachment, sessionId) => {
    attached(sessionId, 1);
    lines.attached(sessionId, undefined, attachment.targetId);
    const event = attachment.events.get(sessionId);
    if (event) deliver(event);
  };
  const off = cdp.on((raw) => {
    const event = synthetic.event(raw);
    if (!event) return;
    const tracked = sessions.has(event.sessionId) && lines.live(event.sessionId);
    if (!tracked && !browserTargetEvent(event)) return;
    const detach =
      event.method === 'Target.detachedFromTarget' &&
      !lines.stale(event.params?.sessionId, event.params?.targetId);
    if (event.method === 'Target.detachedFromTarget' && !detach) return;
    if (detach) settleDetach(event, attaching, retire);
    if (
      !tracked &&
      event.method === 'Target.attachedToTarget' &&
      !sessions.has(event.params?.sessionId)
    )
      return bufferAttach(event, attaching);
    if (tracked && detach) sessions.delete(event.params?.sessionId);
    if (tracked && event.method === 'Target.attachedToTarget' && event.params?.sessionId) {
      attached(event.params.sessionId, 1);
      lines.attached(event.params.sessionId, event.sessionId, event.params.targetInfo?.targetId);
    }
    const arrival = event === raw && ingress ? host.arrival(raw) : undefined;
    deliver(event, arrival, arrival && raw);
  });
  let offRetired;
  const stop = () => {
    closed = true;
    ingress?.();
    offRetired?.();
    synthetic.stop();
    attaching.clear();
    off();
  };
  const connection = {
    onmessage: null,
    onclose: null,
    send(text) {
      if (closed) return;
      const { id, method, params, sessionId } = command(text);
      const envelope = { id, ...(sessionId !== undefined ? { sessionId } : {}) };
      if (typeof method !== 'string') {
        deliver({ ...envelope, error: { code: -32600, message: 'a command needs a method' } });
        return;
      }
      if (synthetic.command(envelope, method, params, sessionId)) return;
      const attachment =
        method === 'Target.attachToTarget'
          ? { targetId: params?.targetId, events: new Map(), dead: new Set() }
          : undefined;
      if (attachment) attaching.add(attachment);
      cdp.send(method, params, sessionId).then(
        (result) => {
          if (attachment) attaching.delete(attachment);
          if (method === 'Target.attachToTarget' && result.sessionId) {
            if (closed) {
              cdp.send('Target.detachFromTarget', { sessionId: result.sessionId }).catch(() => {});
              return;
            }
            if (attachment.dead.has(result.sessionId)) {
              deliver({ ...envelope, error: { code: -32000, message: PROTECTED } });
              return;
            }
            admit(attachment, result.sessionId);
          }
          if (method === 'Target.detachFromTarget' && sessions.has(params?.sessionId)) {
            attached(params.sessionId, -1);
            retire(params.sessionId);
          }
          deliver({ ...envelope, result });
          if (method === 'Target.createTarget') synthetic.nudge();
        },
        (error) => {
          if (attachment) attaching.delete(attachment);
          deliver({ ...envelope, error: { code: -32000, message: error.message } });
        }
      );
    },
    close() {
      if (closed) return;
      stop();
      for (const [sessionId, count] of sessions) {
        for (let n = 0; n < count; n++) {
          cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
        }
      }
      sessions.clear();
    },
  };
  if (
    host.arrivals === 1 &&
    ['enableArrivals', 'arrival', 'live', 'onMoved', 'onRetired', 'fence'].every(
      (key) => typeof host[key] === 'function'
    )
  ) {
    placementWatchers.set(connection, async (moved) => {
      offRetired = host.onRetired(() => {
        retired = true;
        stop();
        sessions.clear();
        connection.onclose?.(endedPort);
      });
      await host.enableArrivals();
      if (closed) return;
      ingress = host.onMoved(moved);
      return {
        live: (record) => !closed && host.live(record),
        fence: (tab, proof, since) => host.fence(tab, proof, since),
      };
    });
  }
  connection.send = ordered(connection.send.bind(connection));
  return connection;
}

function portCaptures(ws, timers, deliver) {
  const pending = new Map();
  let next = CAPTURE_IDS;
  return {
    send(text, message, mixed) {
      const { id, method, sessionId } = message;
      const shot = mixed && method === 'Page.captureScreenshot' && id !== undefined;
      if (!shot && !(id >= CAPTURE_IDS)) {
        ws.send(text);
        return id;
      }
      if (next > 0x7fffffff) throw new Error('DevTools port capture IDs exhausted');
      const wire = next++;
      ws.send(JSON.stringify({ ...message, id: wire }));
      const timer =
        shot &&
        timers.setTimeout(() => {
          pending.delete(wire);
          const error = {
            code: -32000,
            message: `slicc: refused: the browser did not return a screenshot within ${PAINT_WAIT / 1000} seconds`,
          };
          deliver(JSON.stringify({ id, sessionId, error }));
        }, PAINT_WAIT);
      pending.set(wire, { id, sessionId, timer });
      return wire;
    },
    restore(message) {
      const request = pending.get(message.id);
      if (!request) return false;
      if (message.sessionId === undefined && message.error?.code === -32001)
        message.sessionId = request.sessionId;
      if (message.sessionId !== request.sessionId) return false;
      pending.delete(message.id);
      timers.clearTimeout(request.timer);
      message.id = request.id;
      return true;
    },
    close() {
      for (const { timer } of pending.values()) timers.clearTimeout(timer);
      pending.clear();
    },
  };
}

export function devtoolsConnection(
  url,
  { socket = (at) => new WebSocket(at), timers = globalThis } = {}
) {
  return new Promise((resolve, reject) => {
    const ws = socket(url);
    const attaching = new Set();
    const captures = portCaptures(ws, timers, (text) => connection.onmessage?.(text));
    let open = false;
    const stop = () => {
      open = false;
      captures.close();
    };
    const refuse = () => {
      timers.clearTimeout(timer);
      ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null;
      ws.close();
      reject(new Error(PORT_CLOSED));
    };
    const timer = timers.setTimeout(refuse, OPEN_WAIT);
    const connection = {
      onmessage: null,
      onclose: null,
      send(text, mixed = false) {
        if (!open) return;
        const message = command(text);
        const wire = captures.send(text, message, mixed);
        if (message.method === 'Target.setAutoAttach') attaching.add(wire);
      },
      close() {
        if (!open) return;
        stop();
        ws.close();
      },
    };
    ws.onerror = () => {
      if (!open) refuse();
    };
    ws.onopen = () => {
      timers.clearTimeout(timer);
      open = true;
      ws.onclose = ({ reason }) => {
        if (!open) return;
        stop();
        connection.onclose?.(reason || PORT_CLOSED);
      };
      ws.onmessage = ({ data }) => {
        const message = command(data);
        if (message.id === ANNOUNCED) return;
        const wire = message.id;
        const remapped = wire >= CAPTURE_IDS;
        if (remapped && !captures.restore(message)) return;
        const refused = attaching.delete(wire) && message.error?.code === NOT_FOUND;
        if (refused) message.error.message = NO_AUTO_ATTACH;
        connection.onmessage?.(remapped || refused ? JSON.stringify(message) : data);
      };
      ws.send(JSON.stringify({ id: ANNOUNCED, method: 'Slicc.action', params: {} }));
      resolve(connection);
    };
    ws.onclose = () => {
      if (!open) refuse();
    };
  });
}

export function browserHosts(
  extension = globalThis.sliccExtension,
  devtools = globalThis.crestDevTools,
  links = panelLinks
) {
  const cdp = extensionAutomationSupported(extension) ? extension?.cdp : undefined;
  const url = devtools?.webSocketDebuggerUrl;
  const hosts = {
    extension: cdp && (() => extensionConnection(cdp)),
    devtools: url && (() => devtoolsConnection(url)),
  };
  for (const browser of linkedBrowsers(links))
    if (browser.seven && browser.local) hosts[`${LINKED}${browser.runtime}`] = browser.open;
  return hosts;
}

export function linkedBrowsers(links, placement = false) {
  return [...(links?.()?.links.values() ?? [])].flatMap((link) =>
    link.exit.browsers().map((browser) => ({
      runtime: `${link.label}/${browser.id}`,
      seven: browser.seven,
      local: link.mode === 'local',
      route: { kind: 'link', version: link.peer?.version },
      open: () => (placement ? link.exit.cdp(browser.id, true) : link.exit.cdp(browser.id)),
    }))
  );
}

export function browserVia(links) {
  const hosts = browserHosts();
  const via = RUNTIMES.find((runtime) => hosts[runtime]);
  return via ?? (linkedBrowsers(links).length ? 'link' : null);
}

function browserRoute(open, hosts, extension, fallback) {
  if (open === hosts.extension) return { kind: 'extension', version: extension.version };
  return open === hosts.devtools ? undefined : fallback?.route;
}

export function pickBrowserOpen(
  links,
  { runtime, here = false, extension = globalThis.sliccExtension } = {},
  placement = false
) {
  const linked = linkedBrowsers(links, placement);
  const hosts = browserHosts(extension);
  if (runtime && !RUNTIMES.includes(runtime)) {
    const found = linked.find((browser) => browser.runtime === runtime);
    if (!found) {
      const known = [...RUNTIMES, ...linked.map((browser) => browser.runtime)];
      throw new Error(`unknown runtime "${runtime}" (${known.join(', ')})`);
    }
    return {
      open: () => found.open(),
      route: found.route,
      host: undefined,
      frames: undefined,
    };
  }
  if (extension && !extensionAutomationSupported(extension)) throw new Error(EXTENSION_UPDATE);
  const fallback = here
    ? linked.find((browser) => browser.seven && browser.local)
    : (linked.find((browser) => browser.seven) ?? linked[0]);
  const open = runtime ? hosts[runtime] : hosts.extension || hosts.devtools || fallback?.open;
  if (!open) throw new Error(MISSING[runtime ?? 'any']);
  return {
    open,
    route: browserRoute(open, hosts, extension, fallback),
    host: open === hosts.extension ? extension.cdp : undefined,
    frames:
      open === hosts.extension && typeof extension.frames === 'function'
        ? (targetId) => extension.frames(Number(targetId))
        : undefined,
  };
}

let panelLinks = () => ({ links: new Map() });

export function browserOpener(links, options = {}) {
  return () => pickBrowserOpen(links ?? panelLinks, options).open();
}

export function callerOf(caller, stamp) {
  if (caller) return caller;
  return stamp && typeof stamp === 'object' ? { kind: 'kernel', stamp } : undefined;
}

export function browserHook(
  observe = (connection) => connection,
  links,
  own = [
    globalThis.location?.origin,
    globalThis.sliccExtension?.id && `chrome-extension://${globalThis.sliccExtension.id}`,
  ].filter(Boolean),
  before = async () => {},
  previews = () => null
) {
  const tabs = new WeakMap();
  const guarded = async (open, browser, route, privateFrames, caller) => {
    await before();
    if (browser && !tabs.has(browser)) {
      const records = new Map();
      browser.on((event) => {
        if (event.method === 'Target.targetDestroyed') records.delete(event.params?.targetId);
      });
      tabs.set(browser, records);
    }
    const connection = await open();
    return guardProtected(
      connection,
      own,
      browser ? tabs.get(browser) : undefined,
      route,
      privateFrames,
      caller,
      placementWatchers.get(connection)
    );
  };
  const visitors = (bridge, caller) =>
    guardProtected(bridge.connection(), own, new Map(), PREVIEW_ROUTE, undefined, caller);
  return async ({ runtime, caller, stamp, here = false } = {}) => {
    if (stamp !== undefined || caller?.kind !== 'device' || !caller.id) demand(stamp, 'browser');
    const who = callerOf(caller, stamp);
    const bridge = runtime ? null : previews();
    if (!bridge) {
      const picked = pickBrowserOpen(links, { runtime, here }, true);
      return observe(await guarded(picked.open, picked.host, picked.route, picked.frames, who), {
        caller: who,
      });
    }
    const browser = await Promise.resolve()
      .then(() => pickBrowserOpen(links, { runtime, here }))
      .then((picked) => guarded(picked.open, picked.host, picked.route, picked.frames, who))
      .catch((error) => {
        if (!Object.values(MISSING).includes(error.message))
          console.warn(`cdp: only the bridged preview's tabs, no browser: ${error.message}`);
        return null;
      });
    const visiting = visitors(bridge, who);
    return observe(browser ? joined(browser, visiting) : visiting, { caller: who });
  };
}

export function browserControl({ observe, links, before, previews } = {}) {
  if (links) panelLinks = links;
  return {
    hook: browserHook(observe, links, undefined, before, previews),
    status: () => ({ via: browserVia(links) }),
  };
}
