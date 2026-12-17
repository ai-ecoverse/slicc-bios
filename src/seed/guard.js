import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { protectedOrigins } from '@ai-ecoverse/slicc-browsers/protected.mjs';
import { RELAY, SIGN_IN_CLIENTS } from './adobe.js';
import { hold, isHeld } from './held.js';
import { wellFormedHost } from './idna.js';

export const PROTECTED =
  'slicc: refused: seven’s own pages and the vault are out of reach of browser automation';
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
export const NEVER = words(`
  BackgroundService.* Cast.* Extensions.* Memory.* PWA.* SystemInfo.* Tethering.* Tracing.*
  Browser.addMockCamera Browser.addPrivacySandboxEnrollmentOverride Browser.cancelDownload
  Browser.close Browser.crash Browser.crashGpuProcess Browser.executeBrowserCommand
  Browser.getBrowserCommandLine Browser.getGlobalPrivacyControl Browser.getHistogram
  Browser.getHistograms Browser.setContentsSize Browser.setDockTile Browser.setGlobalPrivacyControl
  Emulation.addScreen Emulation.removeScreen Emulation.setPrimaryScreen Emulation.updateScreen
  Network.clearBrowserCache Network.clearBrowserCookies Network.deleteDeviceBoundSession
  Network.enableDeviceBoundSessions Network.loadNetworkResource Page.setDownloadBehavior
  Security.setIgnoreCertificateErrors Security.setOverrideCertificateErrors
  ServiceWorker.stopAllWorkers Storage.getPrivateVerificationTokens Storage.getTrustTokens
  Target.attachToBrowserTarget Target.exposeDevToolsProtocol Target.getDevToolsTarget
  Target.openDevTools Target.sendMessageToTarget Target.setRemoteLocations`);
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
const OBJECT_ID = /^-?\d+\.(\d+)\.\d+$/;
const EXTENSIONS =
  /^(?:chrome-extension|moz-extension|safari-web-extension|ms-browser-extension):/i;
const NO_CODE_LINE = /^[ \t]*(?:\/\/[^\r\u2028\u2029]*)?$/;
const COOKIE_HEADER = /^(?:set-)?cookie2?$/i;
const COOKIE_LINE = /^(?:set-)?cookie2?\s*:/i;
const COOKIE_DOMAIN = /(?:^|;)\s*domain\s*=\s*"?([^;"]*)/gi;
const LINES = /\r\n|[\r\n\0]/;
const DEFAULT_FILTER = [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}];
const URLS = /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+/gi;
const ENCODED_URLS = /[a-z][a-z0-9+.-]*%3a%2f%2f[^\s"'<>`&]+/gi;

const owned = (own) => [own ?? []].flat().filter(Boolean);
const errorFrame = (frame) => /^chrome-error:/i.test(frame?.url ?? '');
const never = (method) => NEVER.has(method) || NEVER.has(`${method.split('.')[0]}.*`);
const sticky = (method) =>
  STICKY.has(method) ||
  (/^Emulation\.(set|add|update|remove)[A-Z]/.test(method) && !DISPLAY.has(method));
const noCode = (source) =>
  typeof source === 'string' && source.split('\n').every((line) => NO_CODE_LINE.test(line));
const inherits = (url) => {
  const parsed = URL.parse(url);
  return !parsed || parsed.protocol === 'about:' || parsed.protocol === 'javascript:';
};
const opaque = (origin) => [undefined, '', 'null', '://', 'about://'].includes(origin);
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
const decoded = (text) => attempt(() => atob(text), '');
const header = (headers, name) =>
  Array.isArray(headers)
    ? headers.find((entry) => entry?.name?.toLowerCase() === name)?.value
    : Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];

function bounded(map, key, value, max = 256) {
  if (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, value);
  return value;
}

function remember(set, value, max = 4096) {
  if (value !== undefined && set.add(value).size > max) set.delete(set.values().next().value);
}

export function admits(filter, type) {
  for (const entry of Array.isArray(filter) ? filter : DEFAULT_FILTER)
    if (entry?.type === undefined || entry.type === type) return entry?.exclude !== true;
  return false;
}

const CALLBACK_NAMED = RELAY.replace(/^https?:\/\//, '').toLowerCase();
const CALLBACK_ORIGIN = new URL(RELAY).origin;
const CALLBACK_CUT = new RegExp(
  `(?:^|[^a-z0-9.-])${new URL(RELAY).host.toLowerCase().replaceAll('.', '\\.')}(?::443)?/?(?:[?&#;\\s]|$)`
);
const callbackOrigin = (uri) => {
  const parsed = URL.parse(uri);
  if (!parsed) return false;
  parsed.hostname = parsed.hostname.replace(/\.$/, '');
  return parsed.origin === CALLBACK_ORIGIN;
};
const byte = (_, hex) => String.fromCharCode(Number.parseInt(hex, 16));
const decodeOnce = (text) =>
  text
    .replace(/\+/g, ' ')
    .replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
      attempt(() => decodeURIComponent(run), run.replace(/%([0-9a-f]{2})/gi, byte))
    );
const named = (lower, key, test) =>
  [...lower.matchAll(new RegExp(`[?&#]${key}=([^&#\\s]*)`, 'g'))].some(([, value]) => test(value));
const signInClient = (id) => [...SIGN_IN_CLIENTS].some((client) => client.toLowerCase() === id);

export function signsIn(url, { cut = false } = {}) {
  if (typeof url !== 'string' || !/^https?:/i.test(url)) return false;
  let text = url;
  for (let i = 0; i < 5; i += 1) {
    const lower = text.toLowerCase();
    if (lower.includes(CALLBACK_NAMED) || (cut && CALLBACK_CUT.test(lower))) return true;
    if (named(lower, 'redirect_uri', callbackOrigin) || named(lower, 'client_id', signInClient))
      return true;
    const next = decodeOnce(text);
    if (next === text) return false;
    text = next;
  }
  return true;
}

export function protection(own, { cut = false } = {}) {
  const matcher = protectedOrigins(catalog.protectedOrigins, owned(own));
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
    const verdict = web(text.replace(/^ws(s?):/i, 'http$1:'), options) || signsIn(text, { cut });
    return bounded(cache, key, verdict, 512);
  };
  const cookieDomain = safe(matcher.cookieDomain);
  const siteDomain = (text) =>
    typeof text === 'string' && cookieDomain(URL.parse(text)?.hostname ?? '');
  const contextOrigin = (origin) =>
    !opaque(origin) &&
    (typeof origin !== 'string' || origin.toLowerCase().startsWith('about:') || url(origin));
  const storageKey = (key) => typeof key !== 'string' || safe(matcher.storageKey)(key);
  return {
    ...matcher,
    url,
    target: (info) =>
      safe(matcher.target)(info) || (!WORKERS.has(info?.type) && signsIn(info?.url, { cut })),
    frame: (facts) =>
      url(facts?.url) || url(facts?.unreachableUrl) || contextOrigin(facts?.securityOrigin),
    contextOrigin,
    cookieDomain,
    storageKey,
    extensionFrame: safe(matcher.extensionFrame),
    site: (text, options) => url(text, options) || siteDomain(text),
    foreignWorld: (origin) => typeof origin === 'string' && EXTENSIONS.test(origin),
  };
}

export function redacting(is) {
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
  const walk = (value) => {
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const [key, item] of Object.entries(value))
      if (!(/^unreachableUrl$/i.test(key) && hidden(String(item)))) out[key] = walk(item);
    return out;
  };
  return walk;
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

function objectContexts(value, found = []) {
  if (!value || typeof value !== 'object') return found;
  for (const [key, item] of Object.entries(value)) {
    if ((key === 'objectId' || key.endsWith('ObjectId')) && typeof item === 'string')
      found.push(Number(item.match(OBJECT_ID)?.[1] ?? Number.NaN));
    else if (item && typeof item === 'object') objectContexts(item, found);
  }
  return found;
}

const worlds = () => ({
  w: { contexts: new Set(), isolated: new Set(), foreign: new Set(), names: new Set() },
});

function learn({ w }, is, method, params) {
  if (method === 'Runtime.executionContextsCleared')
    for (const set of Object.values(w)) set.clear();
  if (method !== 'Runtime.executionContextCreated') {
    const context = params.executionContextId ?? params.exceptionDetails?.executionContextId;
    return w.foreign.has(context) || w.foreign.has(params.executionContextUniqueId);
  }
  const { id, uniqueId, origin, name, auxData } = params.context ?? {};
  const foreign = auxData?.type === 'isolated' && is.foreignWorld(origin);
  for (const key of [id, uniqueId]) remember(foreign ? w.foreign : w.contexts, key);
  if (foreign) remember(w.names, name);
  else if (auxData?.isDefault === false) remember(w.isolated, id);
  return foreign;
}

function setsProtectedCookie(is, { responseHeaders, binaryResponseHeaders }) {
  const lines = [];
  for (const entry of Array.isArray(responseHeaders) ? responseHeaders : [])
    if (COOKIE_HEADER.test(entry?.name ?? ''))
      lines.push(...String(entry.value ?? '').split(LINES));
  if (typeof binaryResponseHeaders === 'string')
    for (const line of decoded(binaryResponseHeaders).split(LINES))
      if (COOKIE_LINE.test(line)) lines.push(line.slice(line.indexOf(':') + 1));
  return lines.some((line) => setsProtected(is, line));
}

function cookieless(params, is, safe) {
  const clean = { ...params };
  const hidden = new Set();
  for (const key of ['associatedCookies', 'blockedCookies', 'exemptedCookies'])
    if (Array.isArray(clean[key]))
      clean[key] = clean[key].filter(({ cookie, cookieLine } = {}) => {
        const line = !cookie && (typeof cookieLine !== 'string' || setsProtected(is, cookieLine));
        if (line || is.cookieDomain(cookie?.domain ?? '')) return !hidden.add(cookie?.name);
        return true;
      });
    else delete clean[key];
  const named = safe || Array.isArray(params.associatedCookies);
  const scrub = (name, value) => {
    if (!COOKIE_HEADER.test(name)) return value;
    const sent = /^cookie2?$/i.test(name);
    const parts = `${value}`.trim().split(sent ? /;\s*/ : LINES);
    const kept = sent
      ? named && parts.filter((pair) => !hidden.has(pair.split('=')[0].trim())).join('; ')
      : parts.filter((line) => !setsProtected(is, line)).join('\n');
    return kept || undefined;
  };
  const entries = Object.entries(Object(clean.headers)).map(([n, v]) => [n, scrub(n, v)]);
  if (clean.headers) clean.headers = Object.fromEntries(entries.filter(([, v]) => v !== undefined));
  const line = (l) => (safe ? !setsProtected(is, l) : !COOKIE_LINE.test(l));
  if (typeof params.headersText === 'string')
    clean.headersText = params.headersText.split('\n').filter(line).join('\n');
  if (!safe) delete clean.cookiePartitionKey;
  return clean;
}

const setsProtected = (is, line) =>
  [...line.matchAll(COOKIE_DOMAIN)].some(([, domain]) => is.cookieDomain(domain.trim()));

function unsafeCookie(is, cookie) {
  if (!cookie || typeof cookie !== 'object') return true;
  if (cookie.url !== undefined && is.url(cookie.url)) return true;
  if (cookie.domain !== undefined && is.cookieDomain(cookie.domain)) return true;
  return cookie.url === undefined && cookie.domain === undefined;
}

function domainRefusal(method, params, root) {
  if (never(method)) return PROTECTED;
  if (INTERCEPTS.has(method)) return INTERCEPTION;
  if (/^(?:Debugger|DOMDebugger|EventBreakpoints)\./.test(method)) return DEBUGGER;
  if (/^(?:HeapProfiler|Profiler)\./.test(method)) return PROFILED;
  if (sticky(method)) return HEADERS;
  if (STREAMED.has(method)) return STREAMING;
  if (method.startsWith('Fetch.') && root) return FETCH;
  if (method === 'Page.addScriptToEvaluateOnNewDocument')
    return !root && noCode(params.source) ? null : SCRIPTS;
  if (method === 'Runtime.addBinding')
    return params.executionContextName || params.executionContextId !== undefined ? null : SCRIPTS;
  if (LATER.has(method)) return SCRIPTS;
  const flat = method === 'Target.attachToTarget' || method === 'Target.setAutoAttach';
  if (flat && params.flatten !== true && params.autoAttach !== false) return UNFLAT;
  return null;
}

function paramRefusal(is, method, params) {
  if (method === 'Page.navigate')
    return is.url(params.url) ? PROTECTED : inherits(params.url) ? INHERITED : null;
  if (URLED.has(method) && is.url(params.url)) return PROTECTED;
  const odd = (u, h = URL.parse(u)?.hostname) =>
    !h || ((/%/.test(h) || !wellFormedHost(h)) && is.site(u));
  if (COOKIE_READS.has(method) && [params.urls ?? []].flat().some((u) => odd(u))) return PROTECTED;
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
    this.redact = redacting(this.is);
    this.next = GUARD_IDS;
    const maps = 'internals calls targets sessions guardians privates attaching lanes held';
    for (const name of maps.split(' ')) this[name] = new Map();
    for (const name of ['shown', 'cut', 'contexts', 'moving']) this[name] = new Set();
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
      for (const { sessionId } of this.guardians.values())
        if (sessionId) connection.send(JSON.stringify(detach({ sessionId })));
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
    const refusal = await this.check(message);
    if (this.closed) return;
    if (!refusal) return this.connection.send(JSON.stringify(message));
    this.calls.delete(requestKey(message));
    if (message.id !== undefined) this.refuse(message, refusal);
  }

  async check({ method, params, sessionId }) {
    const session = sessionId === undefined ? null : this.sessions.get(sessionId);
    if (sessionId !== undefined && !session) return UNGUARDED;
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
    const main = method === 'Runtime.addBinding' && params.executionContextId !== undefined;
    return main && !any('isolated', params.executionContextId) ? SCRIPTS : null;
  }

  extensionFrame(frame) {
    return this.is.extensionFrame(frame?.url ?? '') || EXTENSIONS.test(frame?.securityOrigin ?? '');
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

  framesProtected(guardian) {
    return [...guardian.frames.values()].some((frame) => this.protectedFrame(frame));
  }

  protectedFrame(frame) {
    if (errorFrame(frame)) return !frame.parentId && this.is.url(frame.unreachableUrl);
    return Boolean(frame) && !this.extensionFrame(frame) && this.is.frame(frame);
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
  }

  note(info) {
    if (!info?.targetId) return;
    const first = !this.targets.has(info.targetId);
    this.targets.set(info.targetId, info);
    if (!first || info.type !== 'page' || !info.openerId) return;
    const opener = this.targets.get(info.openerId);
    const noopener = info.canAccessOpener === false;
    if (this.heldLine(info) || (opener && this.is.target(opener) && !noopener)) hold(info.targetId);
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
      const owner = this.targets.get(info.parentId ?? info.parentFrameId);
      return !owner || owner.targetId === info.targetId || this.hidden(owner, null);
    }
    return WORKERS.has(info.type) && !(parent && parent.type !== 'tab');
  }

  twinHidden(tab) {
    if (inherits(tab.url)) return false;
    for (const other of this.targets.values())
      if (other.type === 'page' && other.url === tab.url && this.hidden(other, null)) return true;
    return false;
  }

  guardian(targetId, mode = undefined) {
    let guardian = this.guardians.get(targetId);
    if (!guardian) {
      guardian = { sessionId: null, frames: new Map(), ...worlds() };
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
    void this.internal('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
    const fetching = this.internal('Fetch.enable', { patterns: ARM }, sessionId);
    guardian.armed(current());
    const steps = await Promise.all([
      fetching,
      this.internal('Page.enable', {}, sessionId),
      this.internal('Page.getFrameTree', {}, sessionId),
      this.internal('Runtime.enable', {}, sessionId),
    ]);
    if (steps.some((step) => step.error) || this.guardians.get(targetId) !== guardian)
      return this.lose(targetId, false);
    const nodes = [steps[2].result?.frameTree];
    while (nodes.length) {
      const node = nodes.pop();
      if (node?.frame) guardian.frames.set(node.frame.id, node.frame);
      nodes.push(...(node?.childFrames ?? []));
    }
    if (this.framesProtected(guardian)) return this.lose(targetId, true);
    return !this.cut.has(targetId);
  }

  lose(targetId, protectedNow) {
    const guardian = this.guardians.get(targetId);
    this.guardians.delete(targetId);
    if (guardian?.sessionId) {
      this.privates.delete(guardian.sessionId);
      void this.internal('Target.detachFromTarget', { sessionId: guardian.sessionId });
    }
    if (protectedNow || [...this.sessions.values()].some((entry) => entry.targetId === targetId))
      this.cutTarget(targetId);
    return false;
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
    if (this.privates.has(message.sessionId)) return this.guardianEvent(message);
    this.serial(() => this.event(message));
  }

  guardianEvent({ method, params = {}, sessionId }) {
    const targetId = this.privates.get(sessionId);
    const guardian = this.guardians.get(targetId);
    if (!guardian) return;
    if (method === 'Fetch.requestPaused') {
      const { requestId } = params;
      if (!this.is.url(params.request?.url))
        return void this.internal('Fetch.continueRequest', { requestId }, sessionId);
      const hop = !guardian.frames.get(params.frameId)?.parentId && params.redirectedRequestId;
      const [answer, how] = hop
        ? ['Fetch.fulfillRequest', { responseCode: 204 }]
        : ['Fetch.failRequest', { errorReason: 'BlockedByClient' }];
      return void this.internal(answer, { requestId, ...how }, sessionId);
    }
    if (method.startsWith('Runtime.')) return learn(guardian, this.is, method, params);
    if (method === 'Page.frameAttached')
      guardian.frames.set(params.frameId, { id: params.frameId, parentId: params.parentFrameId });
    if (method === 'Page.frameDetached') guardian.frames.delete(params.frameId);
    if (method === 'Page.frameNavigated' && params.frame?.id) {
      guardian.frames.set(params.frame.id, params.frame);
      if (this.framesProtected(guardian)) this.lose(targetId, true);
      if (params.frame.parentId) return;
      guardian.committed?.();
      for (const e of this.sessions.values()) if (e.targetId === targetId) e.moving.clear();
    }
    if (/^Inspector\.(?:detached|targetCrashed)$/.test(method)) this.lose(targetId, false);
  }

  reply(message) {
    const lost = message.sessionId === undefined && message.error?.code === -32001;
    const owners = [...this.calls.values()].filter((c) => lost && c.id === message.id);
    const call = this.calls.get(requestKey(message)) ?? (owners.length === 1 && owners[0]);
    if (!call) return;
    this.calls.delete(requestKey(call));
    const session = call.sessionId === undefined ? null : this.sessions.get(call.sessionId);
    if (lost && session) this.sessions.delete(call.sessionId) && this.lanes.delete(call.sessionId);
    if (call.sessionId !== undefined && (!session || this.cut.has(session.targetId)))
      return this.refuse(call, PROTECTED);
    const emulated = call.method === 'Target.setAutoAttach' && session?.type !== 'tab';
    if (session && emulated && message.error?.message === NO_AUTO_ATTACH)
      return this.deliver({ id: message.id, ...scoped(call.sessionId), result: {} });
    if (message.error) return this.deliver({ ...message, ...scoped(call.sessionId) });
    const result = this.post(call, message.result ?? {}, session);
    if (typeof result === 'string') return this.refuse(call, result);
    const attached = [...this.sessions.values()].some((e) => e.targetId === result.targetId);
    const created = call.method === 'Target.createTarget' && !attached;
    if (!created || !this.autoAttach) return this.deliver({ ...message, result });
    const release = () => this.held.delete(result.targetId) && this.deliver({ ...message, result });
    this.held.set(result.targetId, release);
    setTimeout(release, SETUP_MS).unref?.();
  }

  post({ method, params }, result, session) {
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
    for (const name of 'requests extras hops'.split(' ')) entry[name] = new Map();
    for (const name of words('hiddenRequests unread paused streams moving'))
      entry[name] = new Set();
    this.sessions.set(sessionId, entry);
  }

  async event(message) {
    const { method = '', params = {}, sessionId } = message;
    if (method.startsWith('Target.')) return this.targetEvent(message);
    if (STORAGE.test(method) && mentions(params, this.is).protected) return;
    if (sessionId === undefined) return this.deliver(message);
    const session = this.sessions.get(sessionId);
    if (!session || this.cut.has(session.targetId)) return;
    if (method.startsWith('Runtime.') && learn(session, this.is, method, params)) return;
    if (/^(?:Network|Fetch)\./.test(method)) return this.networkEvent(session, message);
    if (method === 'Page.frameNavigated' && this.protectedFrame(params.frame))
      return this.cutTarget(session.targetId);
    if (method.startsWith('Page.') && this.is.url(params.url)) return;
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
      if (this.privates.has(params.sessionId))
        return this.lose(this.privates.get(params.sessionId), false);
      if (!this.sessions.delete(params.sessionId)) return;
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
      this.targets.delete(targetId);
      this.guardians.delete(targetId);
      if (!this.shown.delete(targetId)) return;
    } else if (targetId !== undefined && !this.shown.has(targetId)) return;
    this.deliver(message);
  }

  async attachedEvent(message) {
    const { params = {}, sessionId: parentId } = message;
    const { sessionId, targetInfo: info = {}, waitingForDebugger } = params;
    await this.attaching.get(info.targetId);
    if (this.privates.has(sessionId)) return;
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
