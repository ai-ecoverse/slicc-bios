import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { badCookieURLs, cookieless, setsProtectedCookie, unsafeCookie } from './guard-cookies.js';
import { guardOf, never } from './guard-engine.js';
import { backgroundShot, planCommand, releaseFocus, wrongShot } from './guard-focus.js';
import { Inside } from './guard-inside.js';
import { Mixed } from './guard-mixed.js';
import { decodeOnce, signsIn } from './guard-sign-in.js';
import { isBindingEvent, Startup } from './guard-startup.js';
import { learn, objectContexts, remember, worlds } from './guard-worlds.js';
import { hold, isHeld } from './held.js';

export { signsIn };

export const PROTECTED = catalog.refusals['surface.protected'];
export const UNSEEN =
  'slicc: refused: this request wasn’t seen, so it could be seven’s or the vault’s';
export const FETCH = 'slicc: refused: Fetch needs a tab session; it can’t pause the whole browser';
export const STREAM =
  'slicc: refused: this stream wasn’t handed out by the guard, so it could be seven’s or the vault’s';
export const FAILED =
  'slicc: refused: the CDP guard couldn’t check this answer, so it held it back';
export const SCRIPTS =
  'slicc: refused: scripts and bindings for later documents could run in seven’s pages or the vault, so the guard doesn’t allow them; run a script in the page you see with Runtime.evaluate instead';
export const INHERITED =
  'slicc: refused: a browser-side navigation to about: gives the page the origin of whatever drives the browser, so the guard doesn’t send it; open a new tab on about:blank instead';
export const INTERCEPTION =
  'slicc: refused: the deprecated Network interception commands skip the guard’s request checks, so the guard doesn’t allow them; intercept requests through Fetch instead';
export const UNFLAT =
  'slicc: refused: the guard only hands out flattened sessions, so attach with flatten: true and send commands with a sessionId';
export const UNGUARDED =
  'slicc: refused: the guard couldn’t keep seven’s pages and the vault out of this tab, so it refuses commands there';
export const HEADERS =
  'slicc: refused: settings for a whole session (headers, user agent, locale, time zone, cache, network conditions, blocked URLs, emulation) could reach seven’s pages or the vault, so the guard doesn’t allow them; change a request through Fetch instead';
export const WORLD = 'slicc: refused: that execution context belongs to a browser extension';
export const PROFILED =
  'slicc: refused: a browser extension runs scripts in this page, and profiling it would expose them';
export const DEBUGGER =
  'slicc: refused: breakpoints could run in seven’s pages or the vault, so the guard doesn’t offer the Debugger domains';
export const STREAMING =
  'slicc: refused: a streamed body can’t be checked for seven’s or the vault’s URLs, so the guard doesn’t stream bodies; read the whole body instead';
export const NO_WORKERS =
  'slicc: refused: workers are out of reach of browser automation through slicc; auto-attach pages or frames instead';
export const TAB_ONLY =
  'slicc: refused: a tab session only takes Target.setAutoAttach, Runtime.runIfWaitingForDebugger and Target.getTargetInfo; send the rest on the page session under it';
export const NO_AUTO_ATTACH =
  'slicc: refused: Target.setAutoAttach is not supported: attach to each target';
const FRAMES = catalog.protectedOrigins.extensionFrames;
export const SHOWN_REFUSAL = FRAMES.shownRefusal;
export const PRESENT_REFUSAL = FRAMES.presentRefusal;
export const TAB_PREFIX = 'tab-';
export const ARM = [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }];
export const GUARD_IDS = 2 ** 30;
export const SETUP_MS = 5000;
export const WATCH_MS = 3000;

const words = (text) => new Set(text.trim().split(/\s+/));
const LATER = words('Page.addScriptToEvaluateOnLoad Page.setBypassCSP');
const STICKY = words(`
  Network.setExtraHTTPHeaders Network.setUserAgentOverride Network.setCacheDisabled
  Network.emulateNetworkConditions Network.emulateNetworkConditionsByRule
  Network.overrideNetworkState Network.setBlockedURLs`);
const DISPLAY = words(`
  Emulation.setFocusEmulationEnabled Emulation.setEmulatedMedia
  Emulation.setDeviceMetricsOverride Emulation.setTouchEmulationEnabled`);
const INTERCEPTS = words(`
  Network.setRequestInterception Network.continueInterceptedRequest
  Network.getResponseBodyForInterception Network.takeResponseBodyForInterceptionAsStream`);
const STREAMED = words('Network.streamResourceContent Fetch.takeResponseBodyAsStream');
const BODIES = words(`
  Network.getResponseBody Network.getRequestPostData Network.searchInResponseBody
  Network.replayXHR Audits.getEncodedResponse`);
const PAUSED = words(`
  Fetch.continueRequest Fetch.continueResponse Fetch.continueWithAuth Fetch.fulfillRequest
  Fetch.failRequest Fetch.getResponseBody`);
const URLED = words(`
  Target.createTarget Page.getResourceContent Page.searchInResource Fetch.continueRequest`);
const COOKIE_READS = words(`
  Network.getCookies Network.getAllCookies Storage.getCookies Page.getCookies`);
const COOKIE_WRITES = words(`
  Network.setCookie Network.setCookies Network.deleteCookies Storage.setCookies Page.deleteCookie`);
const STORAGE = /^(?:Storage|IndexedDB|CacheStorage|DOMStorage|FileSystem|ServiceWorker)\./;
const STORAGE_FREE = words(`
  Storage.getCookies Storage.setCookies Storage.getStorageKeyForFrame Storage.getStorageKey`);
const CONTEXT_SCOPED = words('Storage.clearCookies Browser.resetPermissions');
const SHOWN = new Set(FRAMES.whenShown);
const PRESENT = new Set([...FRAMES.whilePresent, 'Page.captureScreenshot']);
const TARGETED = words(`
  Target.attachToTarget Target.getTargetInfo Target.closeTarget Target.activateTarget
  Target.detachFromTarget Browser.getWindowForTarget`);
const TAB_COMMANDS = words(`
  Target.setAutoAttach Runtime.runIfWaitingForDebugger Target.getTargetInfo Target.detachFromTarget`);
const PERMISSIONS = words(`
  Browser.grantPermissions Browser.setPermission Browser.resetPermissions`);
const WORKERS = words('worker shared_worker service_worker worklet');
const GUARDED_TYPES = words('page iframe background_page webview other');
const ORIGIN_KEYS = words(`
  origin securityOrigin ownerOrigin topLevelOrigin embeddedOrigin requestingOrigin topLevelSite
  url urls documentURL scopeURL scriptURL firstPartyUrl thirdPartyUrls`);
const CONTEXT_KEYS = ['contextId', 'executionContextId'];
const UNIQUE_KEYS = ['uniqueContextId', 'executionContextUniqueId'];
const NO_CODE_LINE = /^[ \t]*(?:\/\/[^\r\u2028\u2029]*)?$/;
const DEFAULT_FILTER = [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}];
const URLS = /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+/gi;
const ENCODED_URLS = /[a-z][a-z0-9+.-]*%3a%2f%2f[^\s"'<>`&]+/gi;

const errorFrame = (frame) => /^chrome-error:/i.test(frame?.url ?? '');
const sticky = (method) =>
  STICKY.has(method) ||
  (/^Emulation\.(set|add|update|remove)[A-Z]/.test(method) && !DISPLAY.has(method));
const noCode = (source) =>
  typeof source === 'string' && source.split('\n').every((line) => NO_CODE_LINE.test(line));
const requestKey = ({ id, sessionId }) => JSON.stringify([sessionId ?? null, id]);
const answerOf = (message) => ({ error: { code: -32000, message } });
const scoped = (sessionId) => (sessionId === undefined ? {} : { sessionId });
const attempt = (run, fallback) => {
  try {
    return run();
  } catch {
    return fallback;
  }
};
const parse = (text) => {
  const message = attempt(() => JSON.parse(text), {});
  return message && typeof message === 'object' && !Array.isArray(message) ? message : {};
};
const header = (headers, name) =>
  Array.isArray(headers)
    ? headers.find((entry) => entry?.name?.toLowerCase() === name)?.value
    : Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];

function bounded(map, key, value, max = 256) {
  if (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, value);
  return value;
}

export function admits(filter, type) {
  for (const entry of Array.isArray(filter) ? filter : DEFAULT_FILTER)
    if (entry?.type === undefined || entry.type === type) return entry?.exclude !== true;
  return false;
}

export function protection(own, { cut = false } = {}) {
  const matcher = guardOf(own);
  const safe =
    (decide) =>
    (...args) =>
      attempt(() => decide(...args) !== false, true);
  const cache = new Map();
  const web = safe(matcher.url);
  const url = (text, options) => {
    if (typeof text !== 'string') return false;
    const key = `${options?.readOnly ? 1 : 0}${text}`;
    if (cache.has(key)) return cache.get(key);
    const verdict = web(text, options) || signsIn(text, { cut });
    return bounded(cache, key, verdict, 512);
  };
  const cookieDomain = safe(matcher.cookieDomain);
  const siteDomain = (text) =>
    typeof text === 'string' && cookieDomain(URL.parse(text)?.hostname ?? '');
  const hidden = (classify, facts, includeExtension = true) => {
    const verdict = facts && attempt(() => classify(facts), null);
    return (
      !verdict ||
      verdict.sealed ||
      (verdict.protected && (includeExtension || verdict.role !== 'extension'))
    );
  };
  const storageKey = (key) => typeof key !== 'string' || safe(matcher.storageKey)(key);
  return {
    ...matcher,
    url,
    target: (info) =>
      hidden(matcher.targetClass, info) || (!WORKERS.has(info.type) && signsIn(info.url, { cut })),
    frame: (facts, includeExtension) =>
      hidden(matcher.frameClass, facts, includeExtension) ||
      [
        facts.url,
        facts.unreachableURL ?? facts.unreachableUrl,
        facts.securityOrigin,
        facts.contextOrigin,
      ].some((value) => signsIn(value, { cut })),
    cookieDomain,
    storageKey,
    extensionFrame: safe(matcher.extensionFrame),
    site: (text, options) => url(text, options) || siteDomain(text),
    foreignWorld: safe(matcher.foreignWorld),
    unparseable: safe(matcher.unparseable),
    zoneHost: safe(matcher.zoneHost),
    inheriting: safe(matcher.inheriting),
  };
}

export const GONE = 'Session with given id not found.';
const NONE = new Set();

export function redacting(is, kept = () => NONE) {
  const seen = new Map();
  const hidden = (url) => {
    if (!seen.has(url))
      bounded(seen, url, is.url(url) || is.url(url.replace(/[.,;:!?)\]}]+$/, '')));
    return seen.get(url);
  };
  const origin = (url) => {
    const parsed = URL.parse(url);
    if (parsed && parsed.origin !== 'null') return parsed.origin;
    const start = url.indexOf('://') + 3;
    const end = url.slice(start).search(/[/?#\\]/);
    return end < 0 ? url : url.slice(0, start + end);
  };
  const encoded = (url) => {
    const plain = decodeOnce(url);
    return hidden(plain) ? encodeURIComponent(origin(plain)) : url;
  };
  const text = (value) => {
    const lower = value.toLowerCase();
    let out = value;
    if (lower.includes('://')) out = out.replace(URLS, (url) => (hidden(url) ? origin(url) : url));
    if (lower.includes('%3a%2f%2f')) out = out.replace(ENCODED_URLS, encoded);
    return out;
  };
  const walk = (value, own) => {
    if (typeof value === 'string') return own.has(value) ? value : text(value);
    if (Array.isArray(value)) return value.map((item) => walk(item, own));
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const [key, item] of Object.entries(value))
      if (!(/^unreachableUrl$/i.test(key) && hidden(String(item)))) out[key] = walk(item, own);
    return out;
  };
  return (value) => walk(value, kept());
}

function mentions(value, is, depth = 0) {
  const found = { named: false, protected: false };
  if (!value || typeof value !== 'object' || depth > 4) return found;
  for (const [key, item] of Object.entries(value)) {
    const values = [item].flat();
    const urls = ORIGIN_KEYS.has(key) && values.every((entry) => typeof entry === 'string');
    const inner =
      key === 'storageKey' && typeof item === 'string'
        ? { named: true, protected: is.storageKey(item) }
        : urls
          ? { named: true, protected: values.some((entry) => is.site(entry)) }
          : mentions(item, is, depth + 1);
    found.named ||= inner.named;
    found.protected ||= inner.protected;
  }
  return found;
}

function domainRefusal(method, params, root) {
  if (never(method)) return PROTECTED;
  if (INTERCEPTS.has(method)) return INTERCEPTION;
  if (/^(?:Debugger|DOMDebugger|EventBreakpoints)\./.test(method)) return DEBUGGER;
  if (/^(?:HeapProfiler|Profiler)\./.test(method)) return PROFILED;
  if (sticky(method)) return HEADERS;
  if (STREAMED.has(method)) return STREAMING;
  if (method.startsWith('Fetch.') && root) return FETCH;
  if (
    root &&
    [
      'Runtime.addBinding',
      'Runtime.removeBinding',
      'Page.addScriptToEvaluateOnNewDocument',
    ].includes(method)
  )
    return SCRIPTS;
  if (LATER.has(method)) return SCRIPTS;
  const flat = method === 'Target.attachToTarget' || method === 'Target.setAutoAttach';
  if (flat && params.flatten !== true && params.autoAttach !== false) return UNFLAT;
  return null;
}

function paramRefusal(is, method, params) {
  if (method === 'Page.navigate')
    return is.url(params.url)
      ? PROTECTED
      : is.inheriting(params.url) ||
          ['about:', 'javascript:'].includes(URL.parse(params.url)?.protocol)
        ? INHERITED
        : null;
  if (URLED.has(method) && is.url(params.url)) return PROTECTED;
  if (COOKIE_READS.has(method) && badCookieURLs(is, params.urls)) return PROTECTED;
  if (!COOKIE_WRITES.has(method)) return null;
  const batch = method === 'Network.setCookies' || method === 'Storage.setCookies';
  const cookies = !batch ? [params] : Array.isArray(params.cookies) ? params.cookies : [null];
  return cookies.some((cookie) => unsafeCookie(is, cookie)) ? PROTECTED : null;
}

class Guard {
  constructor(connection, own, route) {
    this.connection = connection;
    this.route = typeof route?.kind === 'string' && route.kind ? route.kind : 'devtools';
    this.is = protection(own, { cut: this.route === 'link' });
    this.redact = redacting(this.is, () => this.mixed.addresses());
    this.next = GUARD_IDS;
    const maps = 'internals calls targets sessions guardians privates attaching peeking lanes held';
    for (const name of maps.split(' ')) this[name] = new Map();
    for (const name of [
      'shown',
      'cut',
      'contexts',
      'moving',
      'peeks',
      'created',
      'retired',
      'unproved',
    ])
      this[name] = new Set();
    this.mixed = new Mixed(this, PROTECTED);
    this.inside = new Inside(this);
    this.startup = new Startup(this);
    this.creating = 0;
    this.events = Promise.resolve();
    this.closed = false;
    this.guarded = { onmessage: null, onclose: null };
  }

  start() {
    const { connection, guarded } = this;
    connection.captureGuard?.(this);
    connection.onmessage = (text) => this.received(text);
    connection.onclose = (why) => {
      this.finish();
      guarded.onclose?.(why);
    };
    guarded.send = (text) => this.send(text);
    guarded.close = () => {
      if (this.closed) return;
      const detach = (params) => ({ id: this.next++, method: 'Target.detachFromTarget', params });
      for (const sessionId of this.privates.keys())
        connection.send(JSON.stringify(detach({ sessionId })));
      this.finish();
      connection.close();
    };
    return guarded;
  }

  finish() {
    this.closed = true;
    for (const resolve of [...this.internals.values()]) resolve(answerOf('closed'));
    this.guarded.send = () => {};
  }

  internal(method, params = {}, sessionId = undefined, ms = SETUP_MS) {
    if (this.closed) return Promise.resolve(answerOf('closed'));
    const id = this.next++;
    const { promise, resolve } = Promise.withResolvers();
    const timer = setTimeout(() => this.internals.get(id)?.(answerOf('timeout')), ms);
    timer.unref?.();
    this.internals.set(id, (answer) => {
      if (wrongShot(method, answer, sessionId)) return;
      clearTimeout(timer);
      this.internals.delete(id);
      resolve(answer);
    });
    this.connection.send(JSON.stringify({ id, method, params, ...scoped(sessionId) }));
    return promise;
  }

  deliver(message) {
    if (!this.closed) this.guarded.onmessage?.(JSON.stringify(this.redact(message)));
  }

  refuse(message, error) {
    releaseFocus(message);
    this.deliver({ id: message.id, ...scoped(message.sessionId), ...answerOf(error) });
  }

  serial(task) {
    this.events = this.events.then(task).catch((error) => {
      console.warn(`the CDP guard dropped a message: ${error.message}`);
    });
  }

  send(text) {
    if (this.closed) return;
    const message = parse(text);
    if (typeof message.method !== 'string') return;
    if (message.params === null || typeof message.params !== 'object') message.params = {};
    if (message.id !== undefined) {
      if (message.id >= GUARD_IDS || this.calls.has(requestKey(message)))
        return this.refuse(message, FAILED);
      this.calls.set(requestKey(message), message);
    }
    const lane = message.sessionId ?? '';
    const next = (this.lanes.get(lane) ?? Promise.resolve())
      .then(() => this.command(message))
      .catch((error) => {
        console.warn(`the CDP guard refused a command: ${error.message}`);
        this.calls.delete(requestKey(message));
        this.refuse(message, FAILED);
      });
    this.lanes.set(lane, next);
  }

  async command(message) {
    const { method, params } = message;
    if (method === 'Target.createTarget') params.background ??= true;
    if (method === 'Page.createIsolatedWorld')
      for (const key of ['grantUniveralAccess', 'contentSecurityPolicy']) delete params[key];
    const session = this.sessions.get(message.sessionId);
    if (
      (method === 'Page.createIsolatedWorld' ||
        method === 'Page.addScriptToEvaluateOnNewDocument') &&
      this.startup.privateWorld(params.worldName)
    ) {
      this.calls.delete(requestKey(message));
      return this.refuse(message, WORLD);
    }
    if (this.startup.handles(method, params, noCode)) {
      const refusal = await this.check(message);
      const result = !refusal && (await this.startup.command(message, session));
      this.calls.delete(requestKey(message));
      if (typeof result === 'string') return this.refuse(message, result);
      return result
        ? this.deliver({ id: message.id, ...scoped(message.sessionId), result })
        : this.refuse(message, refusal || SCRIPTS);
    }
    const refusal = await planCommand(this, message, session);
    if (this.closed) return;
    if (!refusal) {
      this.mixed.drive(session, method);
      this.startup.dispatch(session, message);
      message.stamp = this.guardians.get(session?.targetId)?.revision;
      if (method === 'Target.createTarget') this.creating += 1;
      const { id, sessionId } = message;
      if (backgroundShot(this, message)) return;
      return this.connection.send(
        JSON.stringify({ id, method, params: message.params, ...scoped(sessionId) }),
        message.project?.before?.mixed === true
      );
    }
    this.calls.delete(requestKey(message));
    if (message.id !== undefined) this.refuse(message, refusal);
  }

  async check({ method, params, sessionId }) {
    const session = sessionId === undefined ? null : this.sessions.get(sessionId);
    if (sessionId !== undefined && !session) return this.retired.has(sessionId) ? GONE : UNGUARDED;
    if (session && this.cut.has(session.targetId)) return PROTECTED;
    if (session?.type === 'tab' && !TAB_COMMANDS.has(method)) return TAB_ONLY;
    const plain = domainRefusal(method, params, !session) ?? paramRefusal(this.is, method, params);
    const marks = { 'Fetch.continueRequest': this.moving, 'Page.navigate': session?.moving };
    if (plain || marks[method]?.has(`${params.url}`.split('#')[0])) return plain ?? PROTECTED;
    if (TARGETED.has(method)) return this.targetRefusal(method, params, session);
    if (STORAGE.test(method) || PERMISSIONS.has(method)) return this.storageRefusal(method, params);
    if (method === 'Target.disposeBrowserContext')
      return this.contexts.has(params.browserContextId) ? null : PROTECTED;
    return session ? this.sessionRefusal(method, params, session, sessionId) : null;
  }

  async targetRefusal(method, params, session) {
    const inside = this.inside.targeted(method, params, session);
    if (inside) return inside;
    if (method === 'Target.detachFromTarget' && params.sessionId !== undefined)
      return this.sessions.has(params.sessionId) ? null : UNGUARDED;
    if (params.targetId === undefined) return null;
    const info = await this.known(params.targetId);
    if (!info) return PROTECTED;
    const attach = method === 'Target.attachToTarget';
    if (attach && WORKERS.has(info.type)) return this.is.target(info) ? PROTECTED : NO_WORKERS;
    if (this.hidden(info, session)) return PROTECTED;
    if (!attach || !GUARDED_TYPES.has(info.type) || (await this.guardian(info.targetId)))
      return null;
    return this.cut.has(info.targetId) ? PROTECTED : UNGUARDED;
  }

  storageRefusal(method, params) {
    if (CONTEXT_SCOPED.has(method))
      return this.contexts.has(params.browserContextId) ? null : PROTECTED;
    if (/\.(?:enable|disable)$/.test(method) || STORAGE_FREE.has(method)) return null;
    const found = mentions(params, this.is);
    if (PERMISSIONS.has(method) && !found.named && this.contexts.has(params.browserContextId))
      return null;
    return !found.named || found.protected ? PROTECTED : null;
  }

  async sessionRefusal(method, params, session, sessionId) {
    const inside = this.inside.refusal(method, params, session);
    if (inside) return inside;
    const shown = method.startsWith('Input.') || SHOWN.has(method);
    if ((shown || PRESENT.has(method)) && (await this.extensionFramed(session.targetId)))
      return shown ? SHOWN_REFUSAL : PRESENT_REFUSAL;
    const world = this.worldRefusal(method, params, session);
    if (world) return world;
    const seen = session.requests.has(params.requestId) ? null : UNSEEN;
    if (BODIES.has(method)) return session.unread.has(params.requestId) ? PROTECTED : seen;
    if (PAUSED.has(method)) return this.pauseRefusal(method, params, session);
    if (method === 'IO.read' || method === 'IO.close')
      return session.streams.has(params.handle) ? null : STREAM;
    if (method !== 'Page.navigateToHistoryEntry') return null;
    const history = await this.internal('Page.getNavigationHistory', {}, sessionId);
    const entry = history.result?.entries?.find((item) => item.id === params.entryId);
    return !entry || this.is.url(entry.url) ? PROTECTED : null;
  }

  pauseRefusal(method, params, session) {
    const unread = method === 'Fetch.getResponseBody' && session.unread.has(params.requestId);
    if (unread || !session.paused.has(params.requestId)) return unread ? PROTECTED : UNSEEN;
    const write = method === 'Fetch.fulfillRequest' || method === 'Fetch.continueResponse';
    if (write && setsProtectedCookie(this.is, params)) return PROTECTED;
    if (method !== 'Fetch.getResponseBody') session.paused.delete(params.requestId);
    return null;
  }

  worldRefusal(method, params, session) {
    const guardian = this.guardians.get(session.targetId);
    const any = (set, key) =>
      key !== undefined && [session, guardian].some((owner) => owner?.w[set].has(key));
    const keys = [...CONTEXT_KEYS, ...UNIQUE_KEYS].map((key) => params[key]);
    const ids = [...keys, ...objectContexts(params)].filter((id) => id !== undefined);
    if (ids.some((id) => Number.isNaN(id) || any('foreign', id))) return WORLD;
    if (guardian && ids.some((id) => !any('contexts', id))) return WORLD;
    const name = method === 'Page.createIsolatedWorld' ? params.worldName : undefined;
    if (any('names', name ?? params.executionContextName)) return WORLD;
    return null;
  }

  extensionFrame(frame) {
    const extension = this.is.extensionFrame;
    return extension(frame?.url ?? '') || extension(frame?.securityOrigin ?? '');
  }

  async extensionFramed(targetId) {
    const guardian = this.guardians.get(targetId);
    if ([...(guardian?.frames.values() ?? [])].some((f) => this.extensionFrame(f))) return true;
    const { targetInfos = [] } = (await this.internal('Target.getTargets')).result ?? {};
    if (targetInfos.some((i) => i.parentId === targetId && this.extensionFrame(i))) return true;
    if (this.route !== 'link' || !guardian) return false;
    const pierced = { depth: -1, pierce: true };
    const tree = await this.internal('DOM.getDocument', pierced, guardian.sessionId);
    const kids = (n) => [n.children ?? [], n.shadowRoots ?? [], n.contentDocument ?? []].flat();
    const walk = (n) => n.attributes?.some((v) => this.is.extensionFrame(v)) || kids(n).some(walk);
    return !tree.result?.root || walk(tree.result.root);
  }

  protectedFrame(frame) {
    if (frame?.parentId && errorFrame(frame)) return false;
    return Boolean(frame) && this.is.frame(frame, false);
  }

  async known(targetId) {
    const asked = () => this.internal('Target.getTargetInfo', { targetId });
    const info = this.targets.get(targetId) ?? (await asked()).result?.targetInfo;
    if (info) await this.vet(info);
    return info ?? null;
  }

  async vet(info) {
    if (!info?.targetId) return;
    const { openerId } = info;
    if (openerId && !this.targets.has(openerId) && !this.targets.has(info.targetId)) {
      const answer = await this.internal('Target.getTargetInfo', { targetId: openerId });
      if (answer.result?.targetInfo) this.note(answer.result.targetInfo);
    }
    this.note(info);
    await this.inside.prove(info);
  }

  drove(targetId) {
    remember(this.created, targetId);
    const guardian = this.guardians.get(targetId);
    if (guardian) guardian.driven = guardian.drove = true;
  }

  note(info) {
    if (!info?.targetId) return;
    const first = !this.targets.has(info.targetId);
    this.targets.set(info.targetId, info);
    if (!first || info.type !== 'page' || !info.openerId) return;
    const opener = this.targets.get(info.openerId);
    const noopener = info.canAccessOpener === false;
    const protectedOpener = opener && (this.is.target(opener) || this.mixed.opener(info));
    if (this.heldLine(info) || (protectedOpener && !noopener)) hold(info.targetId);
  }

  heldLine(info, depth = 0) {
    const id = info?.openerId;
    if (!id || depth > 16) return depth > 16;
    if (isHeld(id) || this.cut.has(id)) return true;
    return this.heldLine(this.targets.get(id), depth + 1);
  }

  hidden(info, parent) {
    if (this.heldLine(info)) hold(info.targetId);
    if (this.cut.has(info.targetId) || isHeld(info.targetId) || this.is.target(info)) return true;
    if (info.type === 'browser') return true;
    if (info.type === 'tab') return this.twinHidden(info);
    if (info.type === 'iframe' && !parent) {
      const owner = this.inside.owner(info);
      if (!owner || owner.targetId === info.targetId) return true;
      return this.hidden(owner, null) && !this.inside.shows(info, owner);
    }
    return WORKERS.has(info.type) && !(parent && parent.type !== 'tab');
  }

  twinHidden(tab) {
    if (this.is.inheriting(tab.url)) return false;
    for (const other of this.targets.values())
      if (other.type === 'page' && other.url === tab.url && this.hidden(other, null)) return true;
    return false;
  }

  guardian(targetId, mode = undefined) {
    let guardian = this.guardians.get(targetId);
    if (!guardian) {
      const driven = this.creating > 0 || this.created.has(targetId);
      guardian = {
        sessionId: null,
        frames: new Map(),
        early: [],
        revision: 0,
        driven,
        drove: driven,
        ...worlds(),
      };
      ({ promise: guardian.attached, resolve: guardian.armed } = Promise.withResolvers());
      guardian.checked = this.arm(targetId, guardian, mode);
      guardian.ready = mode === 'paused' ? guardian.attached : guardian.checked;
      this.guardians.set(targetId, guardian);
    }
    return guardian.ready;
  }

  async arm(targetId, guardian, mode) {
    const attaching = this.internal('Target.attachToTarget', { targetId, flatten: true });
    this.attaching.set(targetId, attaching);
    const sessionId = (await attaching).result?.sessionId;
    if (sessionId) this.privates.set(sessionId, targetId);
    this.attaching.delete(targetId);
    if (!sessionId) return guardian.armed(this.lose(targetId, false));
    guardian.sessionId = sessionId;
    const current = () => this.guardians.get(targetId) === guardian;
    if (mode === 'watch') {
      const { promise: committed, resolve } = Promise.withResolvers();
      guardian.committed = resolve;
      setTimeout(resolve, WATCH_MS).unref?.();
      await this.internal('Page.enable', {}, sessionId);
      await committed;
      if (!current()) return false;
    }
    const fetching = this.internal('Fetch.enable', { patterns: ARM }, sessionId);
    guardian.armed(current());
    const steps = await Promise.all([
      fetching,
      this.internal('Page.enable', {}, sessionId),
      this.internal('Page.getFrameTree', {}, sessionId),
      this.internal('Runtime.enable', {}, sessionId),
    ]);
    if (this.route === 'link' && steps[2].error) this.unproved.add(targetId);
    if (steps.some((step) => step.error) || this.guardians.get(targetId) !== guardian)
      return this.lose(targetId, false);
    void this.internal('Network.enable', {}, sessionId);
    const nodes = [steps[2].result?.frameTree];
    while (nodes.length) {
      const node = nodes.pop();
      if (node?.frame) guardian.frames.set(node.frame.id, node.frame);
      nodes.push(...(node?.childFrames ?? []));
    }
    const early = guardian.early;
    guardian.early = null;
    for (const { method, params } of early)
      if (current()) this.runtime(guardian, targetId, method, params);
    if (!current()) return false;
    guardian.revision += 1;
    if (this.mixed.cut(guardian, targetId)) return this.lose(targetId, true);
    return !this.cut.has(targetId);
  }

  lose(targetId, protectedNow) {
    const guardian = this.guardians.get(targetId);
    this.guardians.delete(targetId);
    if (guardian?.sessionId && !(protectedNow && guardian.startupRegistered)) {
      this.privates.delete(guardian.sessionId);
      void this.internal('Target.detachFromTarget', { sessionId: guardian.sessionId });
    }
    if (protectedNow || [...this.sessions.values()].some((entry) => entry.targetId === targetId))
      this.cutTarget(targetId);
    return false;
  }

  async ended(targetId) {
    const dropped = [...this.sessions].filter(([, entry]) => entry.targetId === targetId);
    const { result, error } = await this.internal('Target.getTargetInfo', { targetId });
    if (error || result?.targetInfo?.targetId !== targetId)
      for (const [sessionId] of dropped) remember(this.retired, sessionId);
  }

  cutTarget(targetId) {
    this.cut.add(targetId);
    this.serial(() => {
      for (const [sessionId, entry] of this.sessions) {
        if (entry.targetId !== targetId) continue;
        this.sessions.delete(sessionId);
        void this.internal('Target.detachFromTarget', { sessionId }, entry.parent);
        const params = { sessionId, targetId };
        this.deliver({ method: 'Target.detachedFromTarget', params, ...scoped(entry.parent) });
      }
      if (this.shown.delete(targetId))
        this.deliver({ method: 'Target.targetDestroyed', params: { targetId } });
    });
  }

  received(text) {
    const message = parse(text);
    if (this.internals.has(message.id)) return this.internals.get(message.id)(message);
    if (message.id !== undefined) return this.serial(() => this.reply(message));
    if (this.peeks.has(message.sessionId)) return;
    if (this.privates.has(message.sessionId)) return this.guardianEvent(message);
    const session = this.sessions.get(message.sessionId);
    const binding =
      isBindingEvent(message.method) && this.startup.observed(session, message.params);
    this.startup.retired(session, message.method, message.params);
    this.serial(() => this.event(message, binding));
  }

  guardianEvent({ method, params = {}, sessionId }) {
    const targetId = this.privates.get(sessionId);
    const guardian = this.guardians.get(targetId);
    if (!guardian) return this.startup.interceptCut(method, params, sessionId);
    this.startup.moved(guardian, method, params);
    if (method === 'Fetch.requestPaused') {
      const { requestId } = params;
      if (!this.is.url(params.request?.url) || this.mixed.admits(guardian, targetId, params))
        return void this.internal('Fetch.continueRequest', { requestId }, sessionId);
      const hop =
        !guardian.startupRegistered &&
        !guardian.frames.get(params.frameId)?.parentId &&
        params.redirectedRequestId;
      const [answer, how] = hop
        ? ['Fetch.fulfillRequest', { responseCode: 204 }]
        : ['Fetch.failRequest', { errorReason: 'BlockedByClient' }];
      return void this.internal(answer, { requestId, ...how }, sessionId);
    }
    if (method.startsWith('Runtime.'))
      return guardian.early
        ? void guardian.early.push({ method, params })
        : this.runtime(guardian, targetId, method, params);
    this.mixed.moved(guardian, targetId, method, params);
    if (method === 'Page.frameAttached')
      guardian.frames.set(params.frameId, { id: params.frameId, parentId: params.parentFrameId });
    if (method === 'Page.frameDetached') guardian.frames.delete(params.frameId);
    if (method === 'Page.frameNavigated' && params.frame?.id) {
      guardian.frames.set(params.frame.id, params.frame);
      if (this.mixed.cut(guardian, targetId)) this.lose(targetId, true);
      if (params.frame.parentId) return;
      guardian.committed?.();
      for (const e of this.sessions.values()) if (e.targetId === targetId) e.moving.clear();
    }
    if (/^Inspector\.(?:detached|targetCrashed)$/.test(method)) this.lose(targetId, false);
  }

  runtime(guardian, targetId, method, params) {
    this.mixed.evidence(guardian, method, params);
    this.startup.runtime(guardian, targetId, method, params);
    const cut = (frameId) => this.mixed.rooted(targetId, frameId) && this.lose(targetId, true);
    return learn(guardian, this.is, method, params, cut);
  }

  async reply(message) {
    const lost = message.sessionId === undefined && message.error?.code === -32001;
    const owners = [...this.calls.values()].filter((c) => lost && c.id === message.id);
    const call = this.calls.get(requestKey(message)) ?? (owners.length === 1 && owners[0]);
    if (!call) return;
    releaseFocus(call);
    this.calls.delete(requestKey(call));
    const session = call.sessionId === undefined ? null : this.sessions.get(call.sessionId);
    if (lost && session && this.sessions.delete(call.sessionId)) {
      this.lanes.delete(call.sessionId);
      remember(this.retired, call.sessionId);
    }
    if (call.sessionId !== undefined && (!session || this.cut.has(session.targetId)))
      return this.refuse(call, PROTECTED);
    const emulated = call.method === 'Target.setAutoAttach' && session?.type !== 'tab';
    if (session && emulated && message.error?.message === NO_AUTO_ATTACH)
      return this.deliver({ id: message.id, ...scoped(call.sessionId), result: {} });
    if (call.method === 'Target.createTarget') this.creating = Math.max(0, this.creating - 1);
    if (call.method === 'Target.getTargets') await this.inside.vet(message.result?.targetInfos);
    if (call.project) return this.mixed.reply(call, message, session);
    if (this.mixed.stale(call, session))
      return this.refuse(call, this.mixed.refusal('reply.unprojectable'));
    if (message.error) return this.deliver({ ...message, ...scoped(call.sessionId) });
    const result = this.post(call, message.result ?? {}, session);
    if (typeof result === 'string') return this.refuse(call, result);
    if (call.method === 'Target.createTarget') this.drove(result.targetId);
    const attached = [...this.sessions.values()].some((e) => e.targetId === result.targetId);
    const created = call.method === 'Target.createTarget' && !attached;
    if (!created || !this.autoAttach) return this.deliver({ ...message, result });
    const release = () => this.held.delete(result.targetId) && this.deliver({ ...message, result });
    this.held.set(result.targetId, release);
    setTimeout(release, SETUP_MS).unref?.();
  }

  post(call, result, session) {
    const { method, params } = call;
    if (method === 'Browser.getVersion') return { ...result, slicc: { route: this.route } };
    if (method === 'Target.setAutoAttach' && !session) this.autoAttach = params.autoAttach === true;
    if (method === 'Target.getTargets') {
      for (const info of result.targetInfos ?? []) this.note(info);
      const targetInfos = (result.targetInfos ?? []).filter((info) => !this.hidden(info, null));
      for (const info of targetInfos) this.shown.add(info.targetId);
      return { ...result, targetInfos };
    }
    if (method === 'Target.getTargetInfo' && params.targetId !== undefined && result.targetInfo) {
      this.note(result.targetInfo);
      return this.hidden(result.targetInfo, session) ? PROTECTED : result;
    }
    if (method === 'Target.attachToTarget' && result.sessionId)
      this.adopt(result.sessionId, params.targetId);
    if (method === 'Target.createBrowserContext') remember(this.contexts, result.browserContextId);
    this.startup.world(session, call, result);
    if (method === 'Page.createIsolatedWorld' && session)
      for (const set of ['contexts', 'isolated'])
        remember(session.w[set], result.executionContextId);
    if (typeof result.stream === 'string' && session) remember(session.streams, result.stream);
    if (!COOKIE_READS.has(method) || !Array.isArray(result.cookies)) return result;
    const kept = (c) =>
      !this.is.cookieDomain(c?.domain ?? '') &&
      !this.is.url(c?.url) &&
      !this.is.site(c?.partitionKey?.topLevelSite ?? c?.partitionKey);
    return { ...result, cookies: result.cookies.filter(kept) };
  }

  adopt(sessionId, targetId, parent = undefined, type = this.targets.get(targetId)?.type) {
    if (this.sessions.has(sessionId)) return;
    const entry = { targetId, parent, type, ...worlds() };
    for (const name of 'requests extras hops realms realmIds receipts'.split(' '))
      entry[name] = new Map();
    for (const name of words('hiddenRequests unread paused streams moving handles'))
      entry[name] = new Set();
    this.sessions.set(sessionId, entry);
  }

  async event(message, binding) {
    const { method = '', params = {}, sessionId } = message;
    if (method.startsWith('Target.')) return this.targetEvent(message);
    if (STORAGE.test(method) && mentions(params, this.is).protected) return;
    if (sessionId === undefined) return isBindingEvent(method) ? undefined : this.deliver(message);
    const session = this.sessions.get(sessionId);
    if (isBindingEvent(method))
      return session && this.startup.event(session, message, binding) && this.deliver(message);
    if (!session || this.cut.has(session.targetId)) return;
    const seen = await this.mixed.event(message, session);
    if (seen) this.sessionEvent(session, seen);
  }

  sessionEvent(session, message) {
    const { method, params = {} } = message;
    const { targetId } = session;
    const cut = (frameId) => this.mixed.rooted(targetId, frameId) && this.lose(targetId, true);
    if (method.startsWith('Runtime.') && learn(session, this.is, method, params, cut)) return;
    if (/^(?:Network|Fetch)\./.test(method)) return this.networkEvent(session, message);
    if (method === 'Page.frameNavigated' && this.protectedFrame(params.frame))
      return params.frame.id === session.targetId ? this.cutTarget(session.targetId) : undefined;
    if (method.startsWith('Page.') && this.is.url(params.url)) return;
    this.startup.published(session, message);
    this.deliver(message);
  }

  networkEvent(session, message) {
    const { method, params = {} } = message;
    const { requestId, networkId } = params;
    const direct = params.request?.url ?? params.response?.url ?? params.url;
    const url = direct ?? session.requests.get(requestId);
    const headers = params.responseHeaders ?? params.headers ?? params.response?.headers;
    const moved = header(headers, 'location');
    const hops = [url, params.documentURL, params.redirectResponse?.url];
    const ids = [requestId, networkId].filter((id) => id !== undefined);
    const hop = method === 'Network.responseReceivedExtraInfo' && session.hops.get(requestId);
    const to = (href) => URL.parse(href ?? '', hop?.from)?.href.split('#')[0];
    if (hop?.from && to(moved) === to(hop.to)) {
      session.hops.set(requestId, {});
      const clean = cookieless(params, this.is, this.cookieSafe(hop.from));
      return this.deliver({ ...message, params: clean });
    }
    if (hops.some((hop) => this.is.url(hop)) || ids.some((id) => session.hiddenRequests.has(id)))
      return this.hideRequest(session, message, ids, direct);
    if (this.is.url(URL.parse(moved, url)?.href)) {
      for (const marks of [this.moving, session.moving]) remember(marks, url?.split('#')[0]);
      for (const id of ids) remember(session.unread, id);
    }
    if (/^Fetch\.(?:requestPaused|authRequired)$/.test(method)) {
      remember(session.paused, requestId);
      return this.deliver(message);
    }
    const extra = method.endsWith('ExtraInfo');
    if (extra && url === undefined) {
      const early = session.extras.get(requestId) ?? [];
      return bounded(session.extras, requestId, [...early, message]);
    }
    if (direct !== undefined) bounded(session.requests, requestId, direct, 4096);
    const safe = extra && this.cookieSafe(url);
    this.deliver(extra ? { ...message, params: cookieless(params, this.is, safe) } : message);
    const waiting = direct !== undefined && session.extras.get(requestId);
    session.extras.delete(requestId);
    for (const held of waiting || []) this.networkEvent(session, held);
  }

  hideRequest(session, { method, params, sessionId }, ids, to) {
    const paused = /^Fetch\.(?:requestPaused|authRequired)$/.test(method);
    const { timestamp, type = 'Other', requestId, networkId } = params;
    const key = networkId ?? requestId;
    const back = params.redirectedRequestId !== undefined && session.requests.get(key);
    const from = params.redirectResponse?.url ?? back;
    if (to && from && !this.is.url(from) && !session.hops.has(key))
      bounded(session.hops, key, { from, to });
    const errorText = 'net::ERR_BLOCKED_BY_CLIENT';
    for (const id of ids) {
      const failed = { requestId: id, timestamp, type, errorText, canceled: false };
      if (session.requests.delete(id) && (id === networkId || !paused))
        this.deliver({ method: 'Network.loadingFailed', sessionId, params: failed });
      session.paused.delete(id);
      session.extras.delete(id);
      remember(session.hiddenRequests, id);
    }
    if (paused) void this.internal('Fetch.continueRequest', { requestId }, sessionId);
  }

  cookieSafe(url) {
    const host = URL.parse(url ?? '')?.hostname;
    if (!host || this.is.url(url)) return false;
    const labels = host.split('.');
    return !labels.some((_, i) => this.is.cookieDomain(`.${labels.slice(i).join('.')}`));
  }

  async targetEvent(message) {
    const { method, params = {}, sessionId } = message;
    if (method === 'Target.attachedToTarget') return this.attachedEvent(message);
    if (method === 'Target.detachedFromTarget') {
      if (this.peeks.delete(params.sessionId)) return;
      const lost = this.privates.get(params.sessionId);
      if (lost) {
        this.privates.delete(params.sessionId);
        void this.ended(lost);
        return this.lose(lost, false);
      }
      if (!this.sessions.delete(params.sessionId)) return;
      remember(this.retired, params.sessionId);
      this.lanes.delete(params.sessionId);
      return this.deliver(message);
    }
    if (sessionId !== undefined && !this.sessions.has(sessionId)) return;
    const info = params.targetInfo;
    if (info) {
      await this.vet(info);
      if (!this.hidden(info, this.sessions.get(sessionId)))
        return this.shown.add(info.targetId) && this.deliver(message);
      if (this.shown.has(info.targetId) || this.guardians.has(info.targetId))
        this.lose(info.targetId, true);
      return;
    }
    const { targetId } = params;
    if (method === 'Target.targetDestroyed') {
      this.destroyed(targetId);
      if (!this.shown.delete(targetId)) return;
    } else if (targetId !== undefined && !this.shown.has(targetId)) return;
    this.deliver(message);
  }

  destroyed(id) {
    for (const collection of [this.targets, this.guardians, this.unproved]) collection.delete(id);
    for (const [sid, owner] of this.privates) if (owner === id) this.privates.delete(sid);
  }

  async attachedEvent(message) {
    const { params = {}, sessionId: parentId } = message;
    const { sessionId, targetInfo: info = {}, waitingForDebugger } = params;
    await this.attaching.get(info.targetId);
    await this.peeking.get(info.targetId);
    if (this.privates.has(sessionId) || this.peeks.has(sessionId)) return;
    if (this.sessions.has(sessionId)) return this.deliver(message);
    const parent = parentId === undefined ? null : this.sessions.get(parentId);
    if (parentId !== undefined && !parent) return;
    await this.vet(info);
    const blank = ['', 'about:blank'].includes(info.url);
    const watch = waitingForDebugger && blank && (info.type === 'iframe' || info.openerId);
    if (!watch) return this.admit(message, parent, waitingForDebugger && 'paused');
    void this.internal('Runtime.runIfWaitingForDebugger', {}, sessionId);
    void this.admit(message, parent, 'watch');
  }

  async admit(message, parent, mode) {
    const { params, sessionId: parentId } = message;
    const { sessionId, targetInfo: info, waitingForDebugger } = params;
    let targetInfo = info;
    let admitted = !this.hidden(info, parent);
    if (admitted && GUARDED_TYPES.has(info.type))
      admitted = await this.guardian(info.targetId, mode);
    if (admitted && mode === 'watch') {
      const { targetId } = info;
      targetInfo = (await this.internal('Target.getTargetInfo', { targetId })).result?.targetInfo;
      this.note(targetInfo);
      admitted = Boolean(targetInfo) && !this.hidden(targetInfo, parent);
    }
    if (!admitted && parent?.type === 'tab') this.cutTarget(parent.targetId);
    if (!admitted || this.cut.has(info.targetId)) {
      if (mode === 'paused') void this.internal('Runtime.runIfWaitingForDebugger', {}, sessionId);
      return void this.internal('Target.detachFromTarget', { sessionId }, parentId);
    }
    this.adopt(sessionId, info.targetId, parentId, info.type);
    this.shown.add(info.targetId);
    const waiting = waitingForDebugger && mode !== 'watch';
    this.deliver({ ...message, params: { ...params, targetInfo, waitingForDebugger: waiting } });
    this.held.get(info.targetId)?.();
  }
}

export function guardProtected(connection, own, tabs, route) {
  return new Guard(connection, own, route).start();
}
