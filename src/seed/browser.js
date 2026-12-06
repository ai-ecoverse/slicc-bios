import { browserOpener } from './cdp.js';
import { protection } from './guard.js';
import { told } from './tabs.js';

export const HOLD = 10000;
export const FRESH = 2000;
export const SHOT_GAP = 1000;
export const SHOT_WIDTH = 960;
export const CALL_TIMEOUT = 10000;
export const PER_TAB = 500;
export const MAX_AGE = 24 * 60 * 60 * 1000;
export const TOTAL = 5000;
export const FRAME_GAP = 500;
export const SAMPLE_GAP = 1000;
export const QUALITIES = [60, 45, 30];
export const BIG = 120 * 1024;
export const SMALL_RUN = 10;
export const ICON_BYTES = 4096;
export const ICON_SIZE = 32;
const ICON_TYPES = new Set([
  'image/png',
  'image/gif',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/svg+xml',
]);
const SCREENCAST = new Set(['Page.screencastFrame', 'Page.screencastVisibilityChanged']);
const LOOKS = new Set(['Page.getFrameTree']);
export const STOPPED_WITHIN = 2000;
const KEY = 'slicc-os.browser.tabs';
const KINDS = new Set([
  'open',
  'goto',
  'back',
  'reload',
  'close',
  'select',
  'snapshot',
  'screenshot',
  'eval',
  'click',
  'fill',
  'type',
  'press',
  'scroll',
  'request',
]);
const LABELLED = new Set(['click', 'fill', 'type', 'press', 'screenshot', 'select', 'scroll']);
const CAP = 200;
const HIERARCHICAL = new Set([
  'http:',
  'https:',
  'ws:',
  'wss:',
  'ftp:',
  'file:',
  'chrome:',
  'chrome-extension:',
]);
const OPAQUE = new Set(['data:', 'javascript:', 'blob:', 'about:', 'view-source:']);
export const ERRORS = new Set([
  'element not found',
  'no snapshot',
  'unknown tab',
  'navigation failed',
  'timeout',
  'connection lost',
  'not allowed',
  'failed',
]);
const OPENABLE = /^(https?:\/\/|about:blank$)/i;
export const INTENT_CAP = 120;
const LINE_BREAKS = /[\n\r\v\f\u0085\u2028\u2029]/u;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Variation_Selector}]/gu;
const TAINT = 'slicc-taint:';
const TAGGING = new Set(['report', 'enforce']);

function parse(text) {
  try {
    return JSON.parse(text) ?? {};
  } catch {
    return {};
  }
}

function openable(url) {
  if (typeof url !== 'string' || !OPENABLE.test(url)) {
    throw new Error(`only http, https and about:blank can be opened here: ${url}`);
  }
  return url;
}

function text(value, cap = CAP) {
  if (typeof value !== 'string') return undefined;
  const line = value
    .split('\n')
    .find((part) => part.trim())
    ?.trim();
  return line ? line.slice(0, cap) : undefined;
}

function address(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.href.toLowerCase() === 'about:blank') return 'about:blank';
  if (OPAQUE.has(url.protocol)) return url.protocol;
  if (!HIERARCHICAL.has(url.protocol)) return undefined;
  url.username = '';
  url.password = '';
  url.hash = '';
  url.search = '';
  return text(url.href);
}

function valueOf(kind, params) {
  if (kind === 'open' || kind === 'goto') return address(params.url);
  if (kind === 'press') {
    return typeof params.key === 'string' && /^[\w+-]{1,32}$/.test(params.key)
      ? params.key
      : undefined;
  }
  if (kind === 'request') {
    const method = /^[A-Z]{1,10}$/.test(params.method ?? '') ? params.method : 'GET';
    const url = address(params.url);
    return url && `${method} ${url}`;
  }
  return undefined;
}

export function agentOf(value) {
  if (typeof value !== 'string') return null;
  if (/^cone:[\w.-]{1,64}$/.test(value)) return value.slice('cone:'.length);
  if (/^scoop:[\w.-]{1,64}$/.test(value)) return value;
  return null;
}

function visible(line) {
  return line
    .replace(HIDDEN, (char) => (char === '\t' ? ' ' : ''))
    .replace(/\s+/gu, ' ')
    .trim();
}

export function intentOf(value) {
  if (typeof value !== 'string') return undefined;
  const line = value.split(LINE_BREAKS).map(visible).find(Boolean);
  if (!line) return undefined;
  const chars = [...line];
  return chars.length > INTENT_CAP ? chars.slice(0, INTENT_CAP).join('').trimEnd() : line;
}

function tagsOf(stamp) {
  const { tag, tags } = stamp;
  if (tags === undefined) return tag === undefined ? [] : [tag];
  return Array.isArray(tags) && (tag === undefined || tags[0] === tag) ? tags : null;
}

export function trusted(caller) {
  if (caller?.kind !== 'kernel') return false;
  const stamp = caller.stamp;
  if (!stamp || typeof stamp !== 'object' || !TAGGING.has(stamp.users)) return false;
  const tags = tagsOf(stamp);
  return Boolean(tags) && tags.every((tag) => typeof tag === 'string' && !tag.startsWith(TAINT));
}

export function sanitize(params) {
  const kind = KINDS.has(params?.kind) ? params.kind : null;
  if (!kind) return null;
  const action = { kind };
  const target = LABELLED.has(kind) ? text(params.target) : undefined;
  if (target) action.target = target;
  const value = valueOf(kind, params);
  if (value) action.value = value;
  if ((kind === 'fill' || kind === 'type') && Number.isSafeInteger(params.length)) {
    action.length = Math.max(0, params.length);
  }
  const intent = intentOf(params.intent);
  if (intent) action.intent = intent;
  return action;
}

export function pageClient(opener, clock) {
  const pending = new Map();
  const listeners = new Set();
  let opening;
  let next = 0;

  const drop = (why) => {
    opening = undefined;
    for (const [, call] of pending) call.reject(new Error(why ?? 'the browser connection closed'));
    pending.clear();
  };

  const receive = (text) => {
    const message = parse(text);
    const call = pending.get(message.id);
    if (call) {
      pending.delete(message.id);
      if (message.error) call.reject(new Error(message.error.message ?? 'CDP error'));
      else call.resolve(message.result ?? {});
    } else if (message.method) {
      for (const listener of [...listeners]) told('browser', listener, message);
    }
  };

  const ensure = () => {
    opening ??= Promise.resolve()
      .then(opener)
      .then(
        (connection) => {
          connection.onmessage = receive;
          connection.onclose = drop;
          return connection;
        },
        (error) => {
          opening = undefined;
          throw error;
        }
      );
    return opening;
  };

  return {
    async call(method, params = {}, sessionId) {
      const connection = await ensure();
      const id = ++next;
      return new Promise((resolve, reject) => {
        const timer = clock.setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} timed out`));
        }, CALL_TIMEOUT);
        const done = (settle) => (value) => {
          clock.clearTimeout(timer);
          settle(value);
        };
        pending.set(id, { resolve: done(resolve), reject: done(reject) });
        connection.send(
          JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })
        );
      });
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function live({ client, clock, now, session, size, dpr, visible, frame, sample, check }) {
  const maxWidth = Math.min(1280, Math.round((size?.width ?? 960) * dpr));
  const maxHeight = Math.min(800, Math.round((size?.height ?? 600) * dpr));
  let stopped = false;
  let paused = false;
  let accepting = false;
  let epoch = 0;
  let stopping = Promise.resolve();
  let level = 0;
  let small = 0;
  let last = -Infinity;
  let sampler;
  let off;
  let sessionId;
  const invalidate = () => {
    epoch += 1;
    accepting = false;
  };
  const start = async (id) => {
    invalidate();
    await client
      .call(
        'Page.startScreencast',
        { format: 'jpeg', quality: QUALITIES[level], maxWidth, maxHeight, everyNthFrame: 1 },
        id
      )
      .catch(() => undefined);
    if (!stopped && !paused) accepting = true;
  };
  let restarting = false;
  const restart = (id) => {
    restarting = true;
    invalidate();
    return client
      .call('Page.stopScreencast', {}, id)
      .catch(() => undefined)
      .then(() => !stopped && !paused && start(id))
      .finally(() => {
        restarting = false;
      });
  };
  const adapt = (bytes, id) => {
    if (bytes > BIG) small = 0;
    if (restarting) return;
    if (bytes > BIG && level < QUALITIES.length - 1) {
      level += 1;
      void restart(id);
    } else if (bytes <= BIG && level > 0 && ++small >= SMALL_RUN) {
      level -= 1;
      small = 0;
      void restart(id);
    }
  };
  const pause = (id) => {
    if (paused || stopped) return stopping;
    paused = true;
    invalidate();
    stopping = client.call('Page.stopScreencast', {}, id).catch(() => undefined);
    return stopping;
  };
  const halt = () => {
    if (stopped) return;
    stopped = true;
    paused = false;
    invalidate();
    off?.();
    clock.clearTimeout(sampler);
    if (sessionId) void client.call('Page.stopScreencast', {}, sessionId).catch(() => undefined);
    else
      void session.then(
        (id) => id && client.call('Page.stopScreencast', {}, id).catch(() => undefined)
      );
  };
  const received = (id) => (event) => {
    if (
      stopped ||
      paused ||
      !accepting ||
      event.sessionId !== id ||
      event.method !== 'Page.screencastFrame'
    )
      return;
    const at = epoch;
    const data = event.params.data;
    const ack = event.params.sessionId;
    void (async () => {
      const allowed = check ? await check().catch(() => false) : true;
      if (stopped) return;
      if (!allowed) {
        void pause(id);
        return;
      }
      if (paused || !accepting || at !== epoch) return;
      last = now();
      frame(`data:image/jpeg;base64,${data}`);
      adapt(data.length * 0.75, id);
      clock.setTimeout(() => {
        if (stopped || paused || !accepting || at !== epoch) return;
        void client.call('Page.screencastFrameAck', { sessionId: ack }, id).catch(() => undefined);
      }, FRAME_GAP);
    })();
  };
  const resume = async () => {
    if (stopped || !paused || !sessionId) return;
    await stopping;
    if (stopped) return;
    paused = false;
    await start(sessionId);
  };
  const tick = () => {
    sampler = clock.setTimeout(() => {
      void (async () => {
        try {
          if (stopped) return;
          if (visible() && now() - last >= SAMPLE_GAP) {
            const ok = await sample()
              .then(() => true)
              .catch(() => false);
            if (ok) await resume();
          }
        } finally {
          if (!stopped) tick();
        }
      })();
    }, SAMPLE_GAP);
  };
  void session.then(async (id) => {
    if (!id || stopped) return;
    sessionId = id;
    off = client.on(received(id));
    await start(id);
    tick();
  });
  return halt;
}

function restore(storage) {
  try {
    const stored = JSON.parse(storage?.getItem(KEY) ?? '{}');
    return new Map(
      Object.entries(stored && typeof stored === 'object' ? stored : {}).map(([id, agentId]) => [
        id,
        typeof agentId === 'string' ? agentId : null,
      ])
    );
  } catch {
    return new Map();
  }
}

function iconSize(type, bytes) {
  const at = (i) => bytes.charCodeAt(i);
  if (type === 'image/png' && bytes.startsWith('\x89PNG\r\n\x1a\n'))
    return [
      at(16) * 2 ** 24 + at(17) * 2 ** 16 + at(18) * 256 + at(19),
      at(20) * 2 ** 24 + at(21) * 2 ** 16 + at(22) * 256 + at(23),
    ];
  if (type === 'image/gif' && bytes.startsWith('GIF8'))
    return [at(6) + at(7) * 256, at(8) + at(9) * 256];
  if (type.endsWith('icon') && bytes.startsWith('\0\0\x01\0')) {
    const count = at(4) + at(5) * 256;
    if (count === 0 || bytes.length < 6 + count * 16) return [0, 0];
    const sizes = Array.from({ length: count }, (_, i) => [
      at(6 + i * 16) || 256,
      at(7 + i * 16) || 256,
    ]);
    return [Math.max(...sizes.map(([w]) => w)), Math.max(...sizes.map(([, h]) => h))];
  }
  return type === 'image/svg+xml' ? [1, 1] : [0, 0];
}

export function favicon(href) {
  const match = /^data:([^;,]+)((?:;[^;,]*)*),(.*)$/s.exec(
    typeof href === 'string' ? href.trim() : ''
  );
  if (!match) return undefined;
  const type = match[1].toLowerCase();
  if (!ICON_TYPES.has(type)) return undefined;
  let bytes;
  try {
    bytes = /;base64$/i.test(match[2]) ? atob(match[3]) : decodeURIComponent(match[3]);
  } catch {
    return undefined;
  }
  if (bytes.length === 0 || bytes.length > ICON_BYTES) return undefined;
  const [width, height] = iconSize(type, bytes);
  return width > 0 && height > 0 && width <= ICON_SIZE && height <= ICON_SIZE
    ? href.trim()
    : undefined;
}

function lightDOMNode(node, names, parents, strings, shadowNodes) {
  const seen = new Set();
  let parent = node;
  while (Number.isInteger(parent) && parent >= 0 && !seen.has(parent)) {
    seen.add(parent);
    if (shadowNodes.has(parent) || strings[names[parent]] === '#document-fragment') return false;
    parent = parents[parent];
  }
  return !Number.isInteger(parent) || parent < 0;
}

function iconAttributes(values, strings) {
  const attrs = new Map();
  for (let index = 0; index + 1 < values.length; index += 2) {
    const name = strings[values[index]];
    const value = strings[values[index + 1]];
    if (typeof name === 'string' && typeof value === 'string') attrs.set(name.toLowerCase(), value);
  }
  return attrs;
}

function snapshotFavicon(document, strings) {
  const names = document?.nodes?.nodeName ?? [];
  const attributes = document?.nodes?.attributes ?? [];
  const parents = document?.nodes?.parentIndex ?? [];
  const shadowNodes = new Set(document?.nodes?.shadowRootType?.index ?? []);
  for (let node = 0; node < names.length; node += 1) {
    if (strings[names[node]]?.toLowerCase() !== 'link') continue;
    if (!lightDOMNode(node, names, parents, strings, shadowNodes)) continue;
    const attrs = iconAttributes(attributes[node] ?? [], strings);
    const rel = attrs.get('rel') ?? '';
    const href = attrs.get('href') ?? '';
    if (!rel.split(/\s+/).some((token) => token.toLowerCase() === 'icon')) continue;
    if (!/^data:/i.test(href)) continue;
    const src = favicon(href);
    if (src) return src;
  }
  return undefined;
}

function defaultOpener(links) {
  return browserOpener(links);
}

class Browser {
  #clock;
  #now;
  #storage;
  #client;
  #listeners = new Map();
  #owned;
  #infos = new Map();
  #opening = new Map();
  #frames = new Map();
  #use = new Map();
  #queue = new Set();
  #refreshed = -Infinity;
  #refreshing;
  #provisional = 0;
  #capturing = false;
  #activated = null;
  #actions = [];
  #counter = 0;
  #connections = new Set();
  #stops = new Map();
  #live = null;
  #dpr;
  #visible;
  #icons = new Map();
  #is;

  constructor(network, options) {
    this.#clock = options.clock ?? globalThis;
    this.#now = options.now ?? (() => Date.now());
    this.#storage = options.storage === undefined ? globalThis.sessionStorage : options.storage;
    this.#client = pageClient(options.opener ?? defaultOpener(options.links), this.#clock);
    this.#owned = restore(this.#storage);
    this.#dpr = options.dpr ?? (() => globalThis.devicePixelRatio ?? 1);
    this.#visible = options.visible ?? (() => globalThis.document?.visibilityState !== 'hidden');
    this.#is = protection(options.own ?? globalThis.location?.origin);
  }

  on(type, listener) {
    if (!this.#listeners.has(type)) this.#listeners.set(type, new Set());
    const set = this.#listeners.get(type);
    set.add(listener);
    return () => set.delete(listener);
  }

  #emit(type, detail) {
    for (const listener of [...(this.#listeners.get(type) ?? [])])
      told('browser', listener, detail);
  }

  #save() {
    try {
      this.#storage?.setItem(KEY, JSON.stringify(Object.fromEntries(this.#owned)));
    } catch {}
  }

  #controlled(id) {
    const state = this.#use.get(id);
    return Boolean(state && (state.sessions > 0 || state.timer));
  }

  #tab(id) {
    const info = this.#infos.get(id);
    const url = info.url ?? '';
    const icon = this.#icons.get(id);
    return {
      id,
      title: info.title ?? '',
      url,
      status: this.#loading(id) ? 'loading' : 'complete',
      agentId: this.#owned.get(id) ?? null,
      controlled: this.#controlled(id),
      ...(icon?.src && icon.url === url ? { favicon: icon.src } : {}),
    };
  }

  async #icon(id, sessionId) {
    const knownURL = this.#infos.get(id)?.url;
    if (this.#is.url(knownURL)) return;
    const known = this.#icons.get(id);
    if (known?.src && known.url === knownURL) return;
    const snapshot = await this.#client.call(
      'DOMSnapshot.captureSnapshot',
      { computedStyles: [] },
      sessionId
    );
    const strings = snapshot?.strings ?? [];
    const document = snapshot?.documents?.[0];
    const url = strings[document?.documentURL] ?? '';
    const src = this.#is.url(url) ? undefined : snapshotFavicon(document, strings);
    if (!this.#owned.has(id)) return;
    this.#icons.set(id, { url, src });
    if (src) this.changed();
  }

  #loading(id) {
    return this.#actions.some(
      (action) =>
        action.tabId === id &&
        action.status === 'running' &&
        (action.kind === 'open' || action.kind === 'goto')
    );
  }

  actions(tabId) {
    this.#trim();
    const all = tabId ? this.#actions.filter((action) => action.tabId === tabId) : this.#actions;
    return all.map((action) => ({ ...action }));
  }

  #trim() {
    const oldest = this.#now() - MAX_AGE;
    const finished = (action) => action.status !== 'running';
    const gone = (action) => action.tabId !== null && !this.#owned.has(action.tabId);
    const key = (action) => action.tabId ?? `agent:${action.agentId}`;
    let kept = this.#actions.filter(
      (action) => !finished(action) || (action.at >= oldest && !gone(action))
    );
    const counts = new Map();
    for (const action of kept) counts.set(key(action), (counts.get(key(action)) ?? 0) + 1);
    kept = kept.filter((action) => {
      const count = counts.get(key(action));
      if (count <= PER_TAB || !finished(action)) return true;
      counts.set(key(action), count - 1);
      return false;
    });
    let over = kept.length - TOTAL;
    if (over > 0)
      kept = kept.filter((action) => {
        if (over <= 0 || !finished(action)) return true;
        over -= 1;
        return false;
      });
    this.#actions = kept;
  }

  #record(action) {
    if (!this.#actions.includes(action)) this.#actions.push(action);
    this.#trim();
    this.#emit('action', { ...action });
  }

  begin(link, params) {
    const sanitized = sanitize(params);
    if (!sanitized) return;
    if (!link.trusted) delete sanitized.intent;
    const agentId = agentOf(params.agent);
    if (agentId) link.agent = agentId;
    const action = {
      id: `a${++this.#counter}`,
      tabId: link.tab(params.tab),
      agentId: link.agent ?? null,
      ...sanitized,
      status: 'running',
      at: this.#now(),
    };
    link.action = action;
    if (action.tabId) this.own(action.tabId, action.agentId);
    this.#record(action);
    if (action.tabId) this.changed();
  }

  finish(link, params) {
    const action = link.action;
    if (action?.status !== 'running') return;
    const placed = !action.tabId;
    action.tabId ??= link.tab(params.tab);
    if (placed && action.tabId) this.own(action.tabId, action.agentId);
    action.status = params.ok === false ? 'failed' : 'done';
    const error = action.kind === 'eval' ? undefined : ERRORS.has(params.error) && params.error;
    if (action.status === 'failed' && error) action.error = error;
    this.#record(action);
    if (action.tabId) this.changed();
    if (
      action.tabId &&
      action.status === 'done' &&
      (action.kind === 'open' || action.kind === 'goto' || action.kind === 'reload')
    ) {
      this.settled(action.tabId);
    }
  }

  interrupted(link) {
    const action = link.action;
    if (action?.status !== 'running') return;
    const at = this.#stops.get(action.agentId);
    action.status = 'failed';
    action.error =
      at !== undefined && this.#now() - at <= STOPPED_WITHIN ? 'Stopped' : 'Interrupted';
    this.#record(action);
    if (action.tabId) this.changed();
  }

  owns(id) {
    return this.#owned.has(id);
  }

  placed(link, target) {
    link.action.tabId = target;
    this.own(target, link.action.agentId);
    this.#record(link.action);
    this.changed();
  }

  link(link) {
    this.#connections.add(link);
    return () => this.#connections.delete(link);
  }

  stopped(agentId) {
    if (!agentId) return;
    this.#stops.set(agentId, this.#now());
    for (const link of [...this.#connections]) if (link.agent === agentId) link.kill('Stopped');
    for (const [id, entry] of this.#use) {
      if (this.#owned.get(id) === agentId && entry.sessions === 0) {
        this.#release(id);
      }
    }
    this.changed();
  }

  #page(id) {
    return this.#infos.get(id)?.type === 'page';
  }

  list() {
    if (this.#now() - this.#refreshed > FRESH) void this.refresh();
    const known = [...this.#owned.keys()].filter((id) => this.#page(id));
    return [...known.map((id) => this.#tab(id)), ...this.#opening.values()];
  }

  active() {
    const reported = [...this.#owned.keys()].find(
      (id) => this.#page(id) && this.#infos.get(id)?.active
    );
    if (reported) return reported;
    return this.#owned.has(this.#activated) && this.#page(this.#activated) ? this.#activated : null;
  }

  changed() {
    this.#emit('tabs', this.list());
    this.#emit('active', this.active());
  }

  forget(id) {
    if (!this.#owned.delete(id)) return;
    this.#trim();
    this.#infos.delete(id);
    this.#frames.delete(id);
    this.#icons.delete(id);
    this.#queue.delete(id);
    this.#release(id);
    this.#use.delete(id);
    this.#save();
  }

  refresh() {
    if (this.#owned.size === 0) {
      this.#refreshed = this.#now();
      return Promise.resolve();
    }
    this.#refreshing ??= this.#client
      .call('Target.getTargets')
      .then(
        ({ targetInfos = [] }) => {
          this.#infos.clear();
          for (const info of targetInfos)
            if (this.#owned.has(info.targetId)) this.#infos.set(info.targetId, info);
          for (const id of [...this.#owned.keys()]) if (!this.#infos.has(id)) this.forget(id);
        },
        () => this.#infos.clear()
      )
      .finally(() => {
        this.#refreshed = this.#now();
        this.#refreshing = undefined;
        this.changed();
      });
    return this.#refreshing;
  }

  own(id, agentId = null) {
    if (typeof id !== 'string' || !id) return;
    const known = this.#owned.has(id);
    this.#owned.set(id, agentId ?? this.#owned.get(id) ?? null);
    this.#save();
    if (!known) void this.refresh();
  }

  state(id) {
    if (!this.#use.has(id)) {
      this.#use.set(id, { sessions: 0, timer: undefined, hold: undefined, shot: 0 });
    }
    return this.#use.get(id);
  }

  #attach(id) {
    return this.#client
      .call('Target.attachToTarget', { targetId: id, flatten: true })
      .then(({ sessionId }) => sessionId);
  }

  #detach(sessionId) {
    return this.#client.call('Target.detachFromTarget', { sessionId }).then(
      () => undefined,
      () => undefined
    );
  }

  #release(id) {
    if (this.#live?.id === id) this.#live.stop();
    const entry = this.#use.get(id);
    if (!entry) return;
    this.#clock.clearTimeout(entry.timer);
    entry.timer = undefined;
    const hold = entry.hold;
    entry.hold = undefined;
    if (hold) void hold.then((sessionId) => sessionId && this.#detach(sessionId));
  }

  touch(id, sessions = 0) {
    const entry = this.state(id);
    const was = this.#controlled(id);
    entry.sessions += sessions;
    this.#clock.clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.hold ??= this.#attach(id).catch(() => undefined);
    if (!was) this.changed();
  }

  linger(id) {
    const entry = this.state(id);
    if (entry.sessions > 0) return;
    this.#clock.clearTimeout(entry.timer);
    entry.timer = this.#clock.setTimeout(() => {
      entry.timer = undefined;
      if (entry.sessions > 0) return;
      this.#release(id);
      this.changed();
    }, HOLD);
  }

  async #session(id, work) {
    const entry = this.state(id);
    const held = entry.hold ? await entry.hold : undefined;
    const sessionId = held ?? (await this.#attach(id));
    try {
      return await work(sessionId);
    } finally {
      if (!held) await this.#detach(sessionId);
    }
  }

  async #probe(id) {
    try {
      const result = await this.#client.call('Target.getTargetInfo', { targetId: id });
      return result?.targetInfo ?? null;
    } catch {
      return null;
    }
  }

  #barred(info) {
    return !info || this.#is.url(info.url);
  }

  #learn(id, info) {
    if (!info || !this.#owned.has(id)) return;
    const known = this.#infos.get(id);
    this.#infos.set(id, known ? { ...known, ...info } : { ...info, targetId: id });
  }

  #forgetFrame(id) {
    this.#frames.delete(id);
  }

  #capture(id) {
    return this.#session(id, async (sessionId) => {
      const info = await this.#probe(id);
      if (this.#barred(info)) {
        this.#forgetFrame(id);
        this.#learn(id, info);
        throw new Error(`not a tab SLICC is using: ${id}`);
      }
      this.#learn(id, info);
      await this.#icon(id, sessionId).catch(() => undefined);
      const metrics = await this.#client.call('Page.getLayoutMetrics', {}, sessionId);
      const view = metrics.cssVisualViewport ?? metrics.layoutViewport ?? {};
      const width = view.clientWidth ?? SHOT_WIDTH;
      const height = view.clientHeight ?? Math.round((SHOT_WIDTH * 10) / 16);
      const clip = {
        x: view.pageX ?? 0,
        y: view.pageY ?? 0,
        width,
        height,
        scale: Math.min(1, SHOT_WIDTH / width),
      };
      const { data } = await this.#client.call(
        'Page.captureScreenshot',
        { format: 'jpeg', quality: 70, clip },
        sessionId
      );
      const src = `data:image/jpeg;base64,${data}`;
      const again = await this.#probe(id);
      if (this.#barred(again)) {
        this.#forgetFrame(id);
        this.#learn(id, again);
        throw new Error(`not a tab SLICC is using: ${id}`);
      }
      this.#learn(id, again);
      if (this.#owned.has(id)) this.#framed(id, src);
      return src;
    });
  }

  async #drain() {
    if (this.#capturing) return;
    this.#capturing = true;
    try {
      while (this.#queue.size > 0) {
        const id = this.#queue.values().next().value;
        this.#queue.delete(id);
        if (!this.#owned.has(id)) continue;
        const entry = this.state(id);
        const wait = entry.shot + SHOT_GAP - this.#now();
        if (wait > 0) await new Promise((resolve) => this.#clock.setTimeout(resolve, wait));
        entry.shot = this.#now();
        await this.#capture(id).catch(() => undefined);
      }
    } finally {
      this.#capturing = false;
    }
  }

  settled(id) {
    this.#queue.add(id);
    void this.#drain();
  }

  activate(id) {
    if (!this.#owned.has(id)) return;
    void this.#client.call('Target.activateTarget', { targetId: id }).then(
      () => {
        this.#activated = id;
        this.#emit('active', this.active());
      },
      () => undefined
    );
  }

  open(url, agentId = null) {
    openable(url);
    const id = `opening-${++this.#provisional}`;
    const placeholder = { id, title: url, url, status: 'loading', agentId, controlled: false };
    this.#opening.set(id, placeholder);
    void this.#client
      .call('Target.createTarget', { url })
      .then(({ targetId }) => this.own(targetId, agentId))
      .catch(() => undefined)
      .finally(() => {
        this.#opening.delete(id);
        this.changed();
      });
    this.changed();
    return placeholder;
  }

  navigate(id, url) {
    if (!this.#owned.has(id)) return;
    openable(url);
    void this.#session(id, (sessionId) =>
      this.#client.call('Page.navigate', { url }, sessionId)
    ).then(
      () => this.settled(id),
      () => undefined
    );
  }

  close(id) {
    if (!this.#owned.has(id)) return;
    void this.#client
      .call('Target.closeTarget', { targetId: id })
      .then(() => {
        this.forget(id);
        this.changed();
      })
      .catch(() => undefined);
  }

  async screenshot(id) {
    if (!this.#owned.has(id)) throw new Error(`not a tab SLICC is using: ${id}`);
    const cached = this.#frames.get(id)?.src;
    if (cached) {
      const info = await this.#probe(id);
      if (this.#barred(info)) {
        this.#forgetFrame(id);
        this.#learn(id, info);
        throw new Error(`not a tab SLICC is using: ${id}`);
      }
      this.#learn(id, info);
      return cached;
    }
    return this.#capture(id);
  }

  #framed(id, src) {
    if (this.#is.url(this.#infos.get(id)?.url)) {
      this.#frames.delete(id);
      return;
    }
    const frame = { tabId: id, src, at: this.#now() };
    this.#frames.set(id, frame);
    this.#emit('frame', frame);
  }

  watch(id, size) {
    const entry = this.#use.get(id);
    if (!this.#owned.has(id) || !this.#controlled(id) || !entry?.hold) return () => {};
    this.#live?.stop();
    const stop = live({
      client: this.#client,
      clock: this.#clock,
      now: this.#now,
      session: entry.hold,
      size,
      dpr: this.#dpr(),
      visible: this.#visible,
      check: async () => {
        const info = await this.#probe(id);
        if (this.#barred(info)) {
          this.#learn(id, info);
          this.#forgetFrame(id);
          if (info) this.#framed(id, '');
          return false;
        }
        this.#learn(id, info);
        return true;
      },
      frame: (src) => this.#framed(id, src),
      sample: () => this.#capture(id),
    });
    const current = {
      id,
      stop: () => {
        stop();
        if (this.#live === current) this.#live = null;
      },
    };
    this.#live = current;
    return current.stop;
  }
}

const TRACKED = {
  'Target.createTarget': () => ({ created: true }),
  'Target.attachToTarget': (params) => ({ attach: params?.targetId }),
  'Target.detachFromTarget': (params) => ({ detached: params?.sessionId }),
  'Target.closeTarget': (params) => ({ closed: params?.targetId }),
};

function annotate(browser, link, message) {
  const params = message.params ?? {};
  if (message.method !== 'Slicc.action') return;
  if (params.phase === 'start') browser.begin(link, params);
  if (params.phase === 'end') browser.finish(link, params);
}

function observeConnection(browser, connection, { caller } = {}) {
  const sessions = new Map();
  const looking = new Map();
  const touched = new Set();
  const calls = new Map();
  let closed = false;
  let pending;
  let casting = false;
  const link = {
    agent: null,
    action: null,
    trusted: trusted(caller),
    tab(id) {
      if (typeof id !== 'string') return null;
      if (touched.has(id) || browser.owns(id)) return id;
      pending = id;
      return null;
    },
    kill(why) {
      if (closed) return;
      outer.close();
      outer.onclose?.(why);
    },
  };
  const unlink = browser.link(link);

  const gone = (sessionId) => {
    looking.delete(sessionId);
    const target = sessions.get(sessionId);
    if (!target) return;
    sessions.delete(sessionId);
    browser.state(target).sessions -= 1;
    browser.linger(target);
    browser.settled(target);
  };

  const end = () => {
    unlink();
    browser.interrupted(link);
    for (const sessionId of [...sessions.keys()]) gone(sessionId);
    void browser.refresh();
  };

  const reached = (target, created = false) => {
    touched.add(target);
    if (
      link.action?.status === 'running' &&
      !link.action.tabId &&
      (created || pending === target)
    ) {
      browser.placed(link, target);
    }
  };

  const drive = (sessionId) => {
    const target = looking.get(sessionId);
    looking.delete(sessionId);
    browser.own(target, link.agent);
    sessions.set(sessionId, target);
    browser.touch(target, 1);
    reached(target);
  };

  const answered = (call, message) => {
    const result = message.result ?? {};
    if (message.error) return;
    if (call.created && result.targetId) {
      browser.own(result.targetId, link.agent);
      reached(result.targetId, true);
    }
    if (call.attach && result.sessionId) looking.set(result.sessionId, call.attach);
    if (call.detached) gone(call.detached);
    if (call.closed) {
      browser.forget(call.closed);
      browser.changed();
    }
  };

  const outer = {
    onmessage: null,
    onclose: null,
    send(text) {
      if (closed) return;
      const message = parse(text);
      if (typeof message.method === 'string' && message.method.startsWith('Slicc.')) {
        annotate(browser, link, message);
        if (message.id === undefined) return;
        queueMicrotask(() => {
          const reply = { id: message.id, result: {} };
          if (message.sessionId) reply.sessionId = message.sessionId;
          if (!closed) outer.onmessage?.(JSON.stringify(reply));
        });
        return;
      }
      if (message.method === 'Page.startScreencast') casting = true;
      const track = TRACKED[message.method];
      if (track) calls.set(message.id, track(message.params));
      if (looking.has(message.sessionId) && !LOOKS.has(message.method)) drive(message.sessionId);
      const target = sessions.get(message.sessionId);
      if (target) browser.touch(target);
      connection.send(text);
    },
    close() {
      if (closed) return;
      closed = true;
      end();
      connection.close();
    },
  };

  connection.onmessage = (text) => {
    const message = parse(text);
    const call = calls.get(message.id);
    if (call) {
      calls.delete(message.id);
      answered(call, message);
    }
    if (message.method === 'Target.detachedFromTarget') gone(message.params?.sessionId);
    if (SCREENCAST.has(message.method) && !casting) return;
    if (!closed) outer.onmessage?.(text);
  };
  connection.onclose = (why) => {
    if (closed) return;
    closed = true;
    end();
    outer.onclose?.(why);
  };
  return outer;
}

export function withStop(agent, browser) {
  if (!agent || typeof agent.stop !== 'function') return agent;
  const stop = agent.stop.bind(agent);
  agent.stop = (agentId) => {
    const id = agentId ?? agent.active?.();
    stop(agentId);
    browser.stopped(id);
  };
  return agent;
}

export function createBrowser(network, options = {}) {
  const browser = new Browser(network, options);
  const port = {
    on: (type, listener) => browser.on(type, listener),
    list: () => browser.list(),
    active: () => browser.active(),
    activate: (id) => browser.activate(id),
    open: (url, agentId) => browser.open(url, agentId),
    navigate: (id, url) => browser.navigate(id, url),
    close: (id) => browser.close(id),
    screenshot: (id) => browser.screenshot(id),
    actions: (tabId) => browser.actions(tabId),
    watch: (id, size) => browser.watch(id, size),
  };
  return {
    port,
    observe: (connection, options) => observeConnection(browser, connection, options),
    stopping: (agent) => withStop(agent, browser),
  };
}
