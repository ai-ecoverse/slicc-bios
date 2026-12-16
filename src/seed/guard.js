import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { engine, protectedOrigins } from '@ai-ecoverse/slicc-browsers/protected.mjs';
import { RELAY, SIGN_IN_CLIENTS } from './adobe.js';
import { DEBUGGER_ROUTE_UPDATE, debuggerAdmitted, debuggerRouteSupported } from './debugger.js';
import {
  explicitlyHeld,
  flightDocument,
  flightHold,
  flightTickets,
  forgetFlight,
  inFlight,
  inheritHold,
  isHeld,
  observeFlight,
} from './held.js';
import { nativeSubscriptions } from './link-child-proof.js';

const { refusal, foreignWorld } = engine();
export const PROTECTED = refusal('surface.protected');
export const SIGNIN_HELD = refusal('signin.held');
export const INVALID_URL = refusal('url.invalid');
const ENGINE_FAILURE = refusal('engine.failure');
export const UNSEEN = refusal('request.unseen');
export const FETCH = refusal('session.pageOnly');
export const STREAM = refusal('stream.unissued');
export const FAILED = refusal('reply.unprojectable');
export const SCRIPTS = refusal('capability.persistence');
export const INHERITED = refusal('url.navigation');
export const INTERCEPTION = refusal('request.legacy');
export const REDIRECT = refusal('request.redirect');
export const UNFLAT = refusal('session.flatten');
export const UNGUARDED = refusal('session.unguarded');
export const UNANSWERED = refusal('session.unguarded');
const EXTENSION_UNANSWERED =
  "slicc: refused: this tab's page isn't answering, so the guard couldn't check its frames; a dialog may be waiting in the tab";
export const DIALOG_GONE = refusal('dialog.unavailable');
export const DIALOG_UNSEEN = refusal('dialog.unavailable');
export const TURN_MS = 5000;
export const TURNS_KEPT = 1024;
const DIALOG_OWNER = /^(?:https?:|data:|blob:|about:(?:blank|srcdoc)(?:[?#]|$))/i;
const MOVES = new Set(['Page.navigate', 'Page.reload', 'Page.navigateToHistoryEntry']);
const MAIN_STARTS = new Set(['Page.frameStartedNavigating', 'Page.frameRequestedNavigation']);
const SAME_DOCUMENT = new Set(['sameDocument', 'historySameDocument']);
const turns = new Map();
let serial = 0;
export const RELOAD_MS = 30000;
export const RELOADED = 'slicc: refused: a reload of this tab was already requested';
const REVIVES = new Set(['targetId', 'ignoreCache']);
const ANSWERABLE = /^https?:/i;
const SRCDOC = /^about:srcdoc(?:[?#]|$)/i;
const opaqueSrcdoc = (frame) =>
  SRCDOC.test(frame.url) && ['null', '://', ''].includes(frame.securityOrigin);
const TIMEOUTS = new WeakSet();
export const RELOADS_FULL =
  'slicc: refused: the guard is reloading too many tabs at once; wait a few seconds before another reload';
const reloads = new Map();
const refusedRead = () => true;
const reviving = ({ method, sessionId }) => sessionId === undefined && method === 'Page.reload';

function sweep(map, gone) {
  for (const [id, entry] of map) if (gone(entry)) map.delete(id);
}

export function reserveReload(targetId, now = Date.now()) {
  sweep(reloads, (until) => until <= now);
  if (reloads.has(targetId)) return RELOADED;
  if (reloads.size >= TURNS_KEPT) return RELOADS_FULL;
  reloads.set(targetId, now + RELOAD_MS);
  return null;
}

export const DOCUMENT_MS = 3600000;
const documents = new Map();

export function recordedDocument(targetId, now = Date.now()) {
  const record = documents.get(targetId);
  return record && now - record.at < DOCUMENT_MS ? record : undefined;
}

function sweepDocuments(now = Date.now()) {
  sweep(documents, (old) => now - old.at >= DOCUMENT_MS);
}

export function keepDocument(targetId, record, now = Date.now()) {
  sweepDocuments(now);
  if (!record) return void documents.delete(targetId);
  if (!documents.has(targetId) && documents.size >= TURNS_KEPT) return;
  documents.set(targetId, { ...record, at: now });
}

export const turnCount = () => turns.size;

function trim(keep) {
  for (const [id, kept] of turns) {
    if (turns.size <= TURNS_KEPT) return;
    if (id !== keep && !kept.flying.size) turns.delete(id);
  }
}

export function tabTurn(targetId) {
  let turn = turns.get(targetId);
  if (!turn) {
    turn = { serial, landed: 0, landedAt: 0, flying: new Set() };
    turns.set(targetId, turn);
    trim(targetId);
  }
  return turn;
}

export function forgetTurn(targetId) {
  const turn = turns.get(targetId);
  if (!turn) return;
  turns.delete(targetId);
  for (const flight of [...turn.flying]) flight.land();
}

export function fly(targetId, kind, ms = TURN_MS) {
  const turn = tabTurn(targetId);
  let land;
  turn.serial = ++serial;
  const flight = {
    kind,
    serial: turn.serial,
    landed: new Promise((resolve) => (land = resolve)),
  };
  const timer = setTimeout(() => flight.land(), ms);
  timer.unref?.();
  flight.land = (ok = true) => {
    if (!turn.flying.delete(flight)) return;
    clearTimeout(timer);
    if (ok) {
      turn.landed = Math.max(turn.landed, flight.serial);
      turn.landedAt = Date.now();
    }
    trim();
    land();
  };
  turn.flying.add(flight);
  return flight;
}

const others = (turn, except) => [...turn.flying].filter((flight) => !except?.has(flight));

export async function quietTurn(targetId, ms = TURN_MS, except) {
  const turn = tabTurn(targetId);
  const deadline = Date.now() + ms;
  while (others(turn, except).length) {
    const left = deadline - Date.now();
    if (left <= 0) return false;
    let timer;
    await Promise.race([
      Promise.all(others(turn, except).map((flight) => flight.landed)),
      new Promise((resolve) => {
        timer = setTimeout(resolve, left);
      }),
    ]);
    clearTimeout(timer);
  }
  return true;
}

export const HEADERS = refusal('capability.persistence');
export const WORLD = refusal('world.foreign');
export const UNSEEN_CONTEXT = refusal('world.unavailable');
export const PROFILED = refusal('world.profile');
export const DEBUGGER = refusal('capability.debugger');
export const EXTENSION_FRAME = refusal('extension.transport');
export const TRANSPORT_FOREIGN_FRAME =
  "slicc: refused: another browser extension has a frame in this tab, and Chrome doesn't let one extension debug another's frames; reload the tab, which clears that frame until the extension adds it again, or drive the tab through the linked slicc CLI";
const FOREIGN_FRAME = /chrome-extension:\/\/ URL of different extension/i;
const foreignFrame = (message) =>
  message === EXTENSION_FRAME ||
  message === TRANSPORT_FOREIGN_FRAME ||
  FOREIGN_FRAME.test(typeof message === 'string' ? message : '');
const KEPT_CAUSES = new Set([
  PROTECTED,
  INVALID_URL,
  catalog.protectedOrigins.refusal,
  catalog.protectedOrigins.unparseableRefusal,
]);

const EXTENSION_FRAMES = catalog.protectedOrigins.extensionFrames;
export const SHOWN_REFUSAL = refusal('extension.shown');
export const PRESENT_REFUSAL = refusal('extension.present');
const WHEN_SHOWN = new Set(EXTENSION_FRAMES.whenShown);
const WHILE_PRESENT = new Set(EXTENSION_FRAMES.whilePresent);
const EXTENSION_WORLD = 'slicc-extension-frames';
const EXTENSION_PROBE =
  'function(){if(!this.isConnected||this.checkVisibility({visibilityProperty:true}))return true;let node=this;for(let depth=0;depth<64;depth++){const root=node.getRootNode();if(root.activeElement!==node)return false;if(!root.host)return true;node=root.host;}return true;}';
const EXTENSION_CHECK_MS = 1000;
const EXTENSION_MARKER_KIND = 'extensionFrame';

const GUARD_IDS = 2 ** 30;
const HOLD_MS = 2000;
const BLANK_MS = 10000;
const ERROR_PAGE = catalog.protectedOrigins.errorPage.url;
const bare = (url) => url.split('#')[0];
const SCRUB_MS = 5000;
const CLOSE_MS = 5000;
export const BLANKED = 'data:text/html,%3Ctitle%3Eblocked%3C%2Ftitle%3E';
const HISTORY = new Set(['Page.getNavigationHistory']);
const TREES = new Set(['Page.getFrameTree', 'Page.getResourceTree']);
const OBSERVED = new Set([...TREES, ...HISTORY]);
const NAV_MS = 10000;
const NAV_TYPES = new Set(['page', 'iframe', 'background_page', 'webview']);
const UNWAITED = new Set([
  'Target.getTargetInfo',
  'Target.detachFromTarget',
  'Runtime.runIfWaitingForDebugger',
]);
const POLL_MS = 100;
const REMEMBERED = 10000;
const HISTORY_WAIT = 5000;
const HISTORY_POLL = 40;
const FRAME_MS = 300;
const TREE_WAIT = 2000;
const PROBE_WAIT = 2000;
const PLACE_RETRIES = 2;
const PROBE_TRIES = 3;
const PROBE_BUDGET = 1000;
const ANSWER_MS = 1000;
const HINT_MS = 5000;
export const DROP_LOG_MS = 60_000;
export const DROP_LOG_CAP = 20;
const LISTED_CHECKS = 8;
const LISTED_FRESH_MS = 100;
const SKIPPABLE_TARGET_INFO = new Set(['title']);
const SHARE_MS = 100;
const QUIET = new Set([
  'DOM.describeNode',
  'DOM.getBoxModel',
  'DOM.getContentQuads',
  'DOM.resolveNode',
  'Page.getFrameTree',
  'Page.getNavigationHistory',
  'Runtime.getProperties',
  'Runtime.releaseObject',
  'Runtime.releaseObjectGroup',
  'Target.getTargetInfo',
  'Target.getTargets',
]);
const WORKER_TYPES = new Set(['service_worker', 'shared_worker', 'worker']);
const HISTORY_NAV = new Set([
  'restore',
  'restoreWithPost',
  'historySameDocument',
  'historyDifferentDocument',
  'backForward',
  'back_forward',
]);
const RUNTIME_META = new Set([
  'Runtime.enable',
  'Runtime.disable',
  'Runtime.discardConsoleEntries',
  'Runtime.runIfWaitingForDebugger',
  'Runtime.terminateExecution',
]);
const NAVIGATES = new Set(['Page.navigate', 'Page.reload', 'Page.stopLoading']);
const RECOVERS = new Set([
  ...NAVIGATES,
  ...HISTORY,
  'Page.navigateToHistoryEntry',
  'Page.enable',
  'Page.disable',
]);
const STRANDED = new Set([
  'Target.getTargetInfo',
  'Target.attachToTarget',
  'Target.closeTarget',
  'Target.activateTarget',
]);
const PAGE_CONTENT = new Set([
  'Page.createIsolatedWorld',
  'Page.captureScreenshot',
  'Page.captureSnapshot',
  'Page.printToPDF',
  'Page.getLayoutMetrics',
  'Page.getResourceContent',
  'Page.searchInResource',
  'Page.getAppManifest',
  'Page.getCookies',
  'Page.setDocumentContent',
  'Page.startScreencast',
  'Page.stopScreencast',
  'Page.screencastFrameAck',
  'Page.handleJavaScriptDialog',
  'Page.navigate',
  'Page.navigateToHistoryEntry',
  'Page.reload',
  'Page.stopLoading',
]);
const REACHES = /^(?:DOMSnapshot|Input|Accessibility|IO)\./;
const DOCUMENT_STYLE_READS = new Set([
  'CSS.collectClassNames',
  'CSS.getAnimatedStylesForNode',
  'CSS.getBackgroundColors',
  'CSS.getComputedStyleForNode',
  'CSS.getInlineStylesForNode',
  'CSS.getLayersForNode',
  'CSS.getLocationForSelector',
  'CSS.getLonghandProperties',
  'CSS.getMatchedStylesForNode',
  'CSS.getMediaQueries',
  'CSS.getPlatformFontsForNode',
  'CSS.getStyleSheetText',
  'CSS.resolveValues',
  'CSS.stopRuleUsageTracking',
  'CSS.takeComputedStyleUpdates',
  'CSS.takeCoverageDelta',
  'LayerTree.compositingReasons',
  'LayerTree.loadSnapshot',
  'LayerTree.makeSnapshot',
  'LayerTree.profileSnapshot',
  'LayerTree.replaySnapshot',
  'LayerTree.snapshotCommandLog',
]);
const PENDING_STYLE_HOLDS = new Set([
  'CSS.stopRuleUsageTracking',
  'CSS.takeComputedStyleUpdates',
  'CSS.takeCoverageDelta',
]);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const NEVER_FORWARD_1_72_2 = Object.freeze([
  'BackgroundService.clearEvents',
  'Emulation.addScreen',
  'Emulation.getScreenInfos',
  'Emulation.removeScreen',
  'Emulation.setPrimaryScreen',
  'Emulation.updateScreen',
  'Network.deleteDeviceBoundSession',
  'Network.enableDeviceBoundSessions',
  'ServiceWorker.stopAllWorkers',
  'Storage.getPrivateVerificationTokens',
  'Storage.getTrustTokens',
  'Browser.addMockCamera',
  'Browser.addPrivacySandboxEnrollmentOverride',
  'Browser.close',
  'Browser.crash',
  'Browser.crashGpuProcess',
  'Browser.executeBrowserCommand',
  'Browser.getBrowserCommandLine',
  'Browser.setDockTile',
  'Browser.setGlobalPrivacyControl',
  'Cast.*',
  'Extensions.*',
  'Memory.forciblyPurgeJavaScriptMemory',
  'Memory.getAllTimeSamplingProfile',
  'Memory.getDOMCountersForLeakDetection',
  'Memory.getBrowserSamplingProfile',
  'Memory.getSamplingProfile',
  'Memory.prepareForLeakDetection',
  'Memory.setPressureNotificationsSuppressed',
  'Memory.simulatePressureNotification',
  'Memory.startSampling',
  'Memory.stopSampling',
  'Network.clearBrowserCache',
  'PWA.changeAppUserSettings',
  'PWA.install',
  'PWA.launch',
  'PWA.launchFilesInApp',
  'PWA.openCurrentPageInApp',
  'PWA.uninstall',
  'Page.setDownloadBehavior',
  'Security.setIgnoreCertificateErrors',
  'Security.setOverrideCertificateErrors',
  'SystemInfo.getInfo',
  'SystemInfo.getProcessInfo',
  'Target.exposeDevToolsProtocol',
  'Target.getDevToolsTarget',
  'Target.openDevTools',
  'Target.sendMessageToTarget',
  'Target.setRemoteLocations',
  'Tethering.*',
  'Tracing.*',
]);
const NEVER_FORWARD = new Set(NEVER_FORWARD_1_72_2);
NEVER_FORWARD.delete('Emulation.getScreenInfos');
function neverForward(method) {
  if (typeof method !== 'string') return false;
  const dot = method.indexOf('.');
  return NEVER_FORWARD.has(method) || (dot >= 0 && NEVER_FORWARD.has(`${method.slice(0, dot)}.*`));
}

const UNSAFE = new Set([
  'Target.attachToBrowserTarget',
  'Browser.getGlobalPrivacyControl',
  'Browser.getHistograms',
  'Browser.getHistogram',
  'Browser.setContentsSize',
  'Browser.cancelDownload',
  'Network.clearBrowserCookies',
  'Storage.clearCookies',
  'Network.loadNetworkResource',
]);
const WINDOW_COMMANDS = new Set([
  'Browser.getWindowForTarget',
  'Browser.getWindowBounds',
  'Browser.setWindowBounds',
]);
const FLAT = new Set(['Target.attachToTarget', 'Target.setAutoAttach']);
const LATER = new Set([
  'Page.addScriptToEvaluateOnNewDocument',
  'Page.addScriptToEvaluateOnLoad',
  'Runtime.addBinding',
  'Page.setBypassCSP',
]);
const STICKY = new Set([
  'Network.setExtraHTTPHeaders',
  'Network.setUserAgentOverride',
  'Emulation.setUserAgentOverride',
  'Emulation.setLocaleOverride',
  'Emulation.setTimezoneOverride',
  'Network.setCacheDisabled',
  'Network.emulateNetworkConditions',
  'Network.emulateNetworkConditionsByRule',
  'Network.overrideNetworkState',
  'Network.setBlockedURLs',
]);
const INTERCEPTS = new Set([
  'Network.setRequestInterception',
  'Network.continueInterceptedRequest',
  'Network.getResponseBodyForInterception',
  'Network.takeResponseBodyForInterceptionAsStream',
]);
const DEBUGGERS = ['Debugger.', 'DOMDebugger.', 'EventBreakpoints.'];
const EMULATION = /^Emulation\.(set|add|update|remove)[A-Z]/;
const DISPLAY = new Set([
  'Emulation.setFocusEmulationEnabled',
  'Emulation.setEmulatedMedia',
  'Emulation.setDeviceMetricsOverride',
  'Emulation.setTouchEmulationEnabled',
]);
const sticky = (method) => STICKY.has(method) || (EMULATION.test(method) && !DISPLAY.has(method));
const NO_CODE_LINE = /^[ \t]*(?:\/\/[^\r\u2028\u2029]*)?$/;
const noCode = (source) =>
  typeof source === 'string' && source.split('\n').every((line) => NO_CODE_LINE.test(line));
const TAB_COMMANDS = new Set([
  'Target.setAutoAttach',
  'Runtime.runIfWaitingForDebugger',
  'Target.getTargetInfo',
]);
const TAB_FILTER = [{ type: 'tab' }];
const PAGE_FILTER = [{ type: 'page' }];
const FRAME_FILTER = [{ type: 'page' }, { type: 'iframe' }];
const WORKER_FAMILY = ['worker', 'shared_worker', 'service_worker'];
const DEFAULT_FILTER = [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}];

export function admits(filter, type) {
  for (const entry of Array.isArray(filter) ? filter : DEFAULT_FILTER)
    if (entry?.type === undefined || entry.type === type) return entry?.exclude !== true;
  return false;
}

const OTHER_TYPES = [
  'page',
  'iframe',
  'browser',
  'other',
  'background_page',
  'webview',
  'browser_ui',
];
const othersIn = (filter) => [
  ...OTHER_TYPES,
  ...filter.map((entry) => entry?.type).filter((type) => type && !WORKER_FAMILY.includes(type)),
  'slicc-any-other-type',
];
const wide = (params, device) =>
  Array.isArray(params?.filter) &&
  (admits(params.filter, 'tab') ||
    (device &&
      WORKER_FAMILY.some((type) => admits(params.filter, type)) &&
      othersIn(params.filter).some((type) => admits(params.filter, type))));
export const NO_WORKERS = refusal('session.unsupported');
const WORKERLESS_DEFAULT = [
  ...WORKER_FAMILY.map((type) => ({ type, exclude: true })),
  ...DEFAULT_FILTER,
];
const DISCOVERY_EVENTS = new Set([
  'Target.targetCreated',
  'Target.targetInfoChanged',
  'Target.targetDestroyed',
]);
const omitted = (params) =>
  params?.filter === undefined ||
  JSON.stringify(params.filter) === JSON.stringify(WORKERLESS_DEFAULT);
export const TAB_PREFIX = 'tab-';
const TAB_ACQUISITION = Symbol();
export const TAB_FOREIGN = refusal('session.pageOnly');
export const TAB_ONLY = refusal('session.pageOnly');
const NAVIGATED = new Set([
  'Page.frameStartedNavigating',
  'Page.frameRequestedNavigation',
  'Page.frameScheduledNavigation',
  'Page.navigatedWithinDocument',
  'Page.frameNavigated',
  'Page.frameStartedLoading',
]);
const BODIES = new Set([
  'Network.getResponseBody',
  'Network.getRequestPostData',
  'Network.searchInResponseBody',
  'Network.replayXHR',
  'Network.getResponseBodyForInterception',
  'Network.takeResponseBodyForInterceptionAsStream',
  'Fetch.getResponseBody',
  'Fetch.takeResponseBodyAsStream',
  'Audits.getEncodedResponse',
]);
const CLEARS = new Set(['Network.clearBrowserCookies', 'Storage.clearCookies']);
const REQUESTS = new Set([
  'Fetch.continueRequest',
  'Fetch.continueResponse',
  'Fetch.continueWithAuth',
  'Fetch.fulfillRequest',
  'Fetch.failRequest',
]);
const COOKIES = new Set([
  'Network.getCookies',
  'Network.getAllCookies',
  'Storage.getCookies',
  'Page.getCookies',
]);
const AFFECTED = 'Storage.getAffectedUrlsForThirdPartyCookieMetadata';
const STORAGE_DOMAINS = ['Storage.', 'IndexedDB.', 'CacheStorage.', 'DOMStorage.', 'FileSystem.'];
const COOKIE_WRITES = new Set([
  'Network.setCookie',
  'Network.setCookies',
  'Network.deleteCookies',
  'Page.deleteCookie',
]);
const SITES = new Set(['topLevelSite', 'ownerSite', 'partitionKey']);
const storageDomain = (method) => STORAGE_DOMAINS.some((domain) => method.startsWith(domain));
const hostlessSite = (text) =>
  typeof text === 'string' &&
  text !== '' &&
  text !== 'null' &&
  !(URL.canParse(text) && new URL(text).hostname);
const partitionSite = (key) => (typeof key === 'string' ? key : key?.topLevelSite);
const COOKIE_HEADERS = new Set(['cookie', 'set-cookie', 'cookie2', 'set-cookie2']);
const HEADER_MAPS = new Set(['headers', 'requestHeaders', 'responseHeaders']);
const HEADER_TEXTS = new Set(['headersText', 'requestHeadersText']);
const COOKIE_LISTS = new Set(['associatedCookies', 'blockedCookies', 'exemptedCookies']);
const COOKIE_LINE = /^(?:set-)?cookie2?\s*:/i;
const cookieHeader = (name) => typeof name === 'string' && COOKIE_HEADERS.has(name.toLowerCase());
const withoutCookies = (headers) => {
  if (Array.isArray(headers)) return headers.filter((entry) => !cookieHeader(entry?.name));
  if (!headers || typeof headers !== 'object') return headers;
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !cookieHeader(name)));
};
const cookieless = (text) => {
  let dropping = false;
  return text
    .split('\n')
    .filter((line) => {
      dropping = COOKIE_LINE.test(line.trimStart()) || (dropping && /^[ \t]/.test(line));
      return !dropping;
    })
    .join('\n');
};
const WRITES = new Set(['Fetch.fulfillRequest', 'Fetch.continueResponse']);
const SETS_COOKIE = new Set(['set-cookie', 'set-cookie2']);
const COOKIE_DOMAIN = /(?:^|;)\s*domain\s*=([^;]*)/gi;
const DOMAIN_VALUE = /^\.?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?$/i;
const attributeDomain = (text) =>
  text
    .trim()
    .replace(/^(["'])(.*)\1$/, '$2')
    .trim();
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/i;
const BASE64 = /^(?:[a-z0-9+/]{4})*(?:[a-z0-9+/]{2}==|[a-z0-9+/]{3}=)?$/i;
const LINES = /\r\n|[\r\n\0]/;
const headerLines = (name, value) => {
  if (typeof name !== 'string' || typeof value !== 'string' || !HEADER_NAME.test(name)) return null;
  const lines = value.split(LINES);
  if (SETS_COOKIE.has(name.toLowerCase())) return lines;
  return lines.length === 1 ? [] : null;
};
const responseLines = (headers) => {
  if (headers === undefined) return [];
  if (!headers || typeof headers !== 'object') return null;
  const entries = Array.isArray(headers)
    ? headers.map((entry) => [entry?.name, entry?.value])
    : Object.entries(headers);
  const lines = entries.map(([name, value]) => headerLines(name, value));
  return lines.includes(null) ? null : lines.flat();
};
const binaryLines = (text) => {
  if (text === undefined) return [];
  if (typeof text !== 'string' || !BASE64.test(text)) return null;
  const lines = atob(text)
    .split(LINES)
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf(':');
      return at < 0 ? null : headerLines(line.slice(0, at), line.slice(at + 1));
    });
  return lines.includes(null) ? null : lines.flat();
};
const phraseLines = (text) => {
  if (text === undefined) return [];
  if (typeof text !== 'string' || /[\r\n\0]/.test(text)) return null;
  return text.includes(':') ? [text] : [];
};
const cookieLines = ({ responseCode, responsePhrase, responseHeaders, binaryResponseHeaders }) => {
  if (responseCode !== undefined && !Number.isInteger(responseCode)) return null;
  const parts = [
    phraseLines(responsePhrase),
    responseLines(responseHeaders),
    binaryLines(binaryResponseHeaders),
  ];
  return parts.includes(null) ? null : parts.flat();
};
const ORIGINS = new Set([
  'origin',
  'securityOrigin',
  'ownerOrigin',
  'issuerOrigin',
  'topLevelOrigin',
  'embeddedOrigin',
  'requestingOrigin',
  'scopeURL',
  'scriptURL',
  'manifestId',
  'url',
  'documentURL',
  'unreachableUrl',
]);
const CONTENTS = new Set([
  'Page.captureSnapshot',
  'Page.getResourceContent',
  'Page.searchInResource',
  'Network.getResponseBody',
  'Network.searchInResponseBody',
  'Fetch.getResponseBody',
  'IO.read',
  'CSS.getStyleSheetText',
  'Audits.getEncodedResponse',
  'Network.getResponseBodyForInterception',
  'Network.getRequestPostData',
  'DOM.getDocument',
  'DOM.getFlattenedDocument',
  'DOM.getOuterHTML',
  'DOM.describeNode',
  'DOMSnapshot.captureSnapshot',
  'DOMSnapshot.getSnapshot',
]);
const TREED = new Set([
  'Accessibility.getFullAXTree',
  'Accessibility.getPartialAXTree',
  'Accessibility.getChildAXNodes',
  'Accessibility.queryAXTree',
]);
const ERROR_METADATA = new Set([
  'Target.targetCreated',
  'Target.targetInfoChanged',
  'Target.targetDestroyed',
  'Target.attachedToTarget',
  'Target.detachedFromTarget',
  'Page.frameAttached',
  'Page.frameDetached',
  'Page.frameNavigated',
  'Page.frameStartedLoading',
  'Page.frameStoppedLoading',
  'Page.windowOpen',
  'Page.javascriptDialogOpening',
  'Page.javascriptDialogClosed',
  'Page.downloadWillBegin',
]);
const requestKey = ({ id, sessionId }) => JSON.stringify([sessionId ?? null, id]);
const LOAD_SIGNALS = new Set([
  'Page.lifecycleEvent',
  'Page.loadEventFired',
  'Page.domContentEventFired',
]);
const LOAD_NAMES = new Set([
  'init',
  'DOMContentLoaded',
  'load',
  'networkIdle',
  'networkAlmostIdle',
]);
const RENDERED = new Set([
  'Page.printToPDF',
  'Page.startScreencast',
  'Page.screencastFrame',
  'HeadlessExperimental.beginFrame',
]);
const PLACEHOLDER = {
  loaderId: '',
  domainAndRegistry: '',
  mimeType: 'text/html',
  secureContextType: 'InsecureScheme',
  crossOriginIsolatedContextType: 'NotIsolated',
  gatedAPIFeatures: [],
};

const placeholder = (frame) => ({
  id: frame.id,
  parentId: frame.parentId,
  ...Object.fromEntries(Object.entries(PLACEHOLDER).filter(([key]) => key in frame)),
  url: ERROR_PAGE,
  securityOrigin: '://',
});

const AGGREGATE_EDGE = Symbol();
const aggregateMethods = new Set([
  ...RENDERED,
  'Page.captureSnapshot',
  'Page.captureScreenshot',
  'LayerTree.makeSnapshot',
  'LayerTree.replaySnapshot',
  'LayerTree.profileSnapshot',
  'LayerTree.snapshotCommandLog',
]);
const LEASE_LOST = 'slicc.framesLeaseLost';
const aggregateEvents = new Set([
  'Page.screencastFrame',
  'LayerTree.layerTreeDidChange',
  'LayerTree.layerPainted',
]);

const painted = (method = '') =>
  RENDERED.has(method) ||
  method.startsWith('Input.') ||
  method === 'Page.captureScreenshot' ||
  method === 'Page.captureSnapshot';
const contentRead = (method = '') =>
  debuggerAdmitted(method) ||
  method.startsWith('Debugger.') ||
  CONTENTS.has(method) ||
  TREED.has(method) ||
  RENDERED.has(method) ||
  /^(?:Runtime|DOM|DOMSnapshot|Accessibility|CSS|LayerTree)\.|^Page\.capture/.test(method);
const sealedAllowed = new Set(catalog.protectedOrigins.sealedAllowed);
const sealable = (method = '') =>
  Boolean(method) && !sealedAllowed.has(method) && method !== 'Page.stopScreencast';
const subscriptionAck = (method = '') =>
  sealedAllowed.has(method) &&
  ((method.endsWith('.enable') && method !== 'Fetch.enable') ||
    DISPLAY.has(method) ||
    method === 'Runtime.runIfWaitingForDebugger' ||
    method === 'Target.setAutoAttach');
const invalidAck = (result) =>
  !result ||
  typeof result !== 'object' ||
  Array.isArray(result) ||
  Object.keys(result).length !== 0;
const STREAMED = new Set([
  'Network.streamResourceContent',
  'Fetch.takeResponseBodyAsStream',
  'Network.takeResponseBodyForInterceptionAsStream',
]);
const SEARCHES = {
  'Network.searchInResponseBody': ({ requestId }) => ['Network.getResponseBody', { requestId }],
  'Page.searchInResource': ({ frameId, url }) => ['Page.getResourceContent', { frameId, url }],
};
export const STREAMING = refusal('stream.unsupported');
const CLOSED = new Set(['url', 'scopeURL', 'scriptURL']);
const FREE = new Set([
  'expression',
  'arguments',
  'functionDeclaration',
  'value',
  'values',
  'headers',
  'responseHeaders',
  'postData',
  'body',
  'source',
  'html',
  'text',
  'data',
  'message',
]);
const STORED = [
  'Storage.',
  'DOMStorage.',
  'IndexedDB.',
  'CacheStorage.',
  'ServiceWorker.',
  'BackgroundService.',
];
const WORKERS = ['registrationId', 'versionId'];
const PAUSES = new Set(['Fetch.requestPaused', 'Fetch.authRequired']);
const CONTEXT_KEYS = new Set(['contextId', 'executionContextId']);
const UNIQUE_KEYS = new Set(['uniqueContextId', 'executionContextUniqueId']);
const objectKey = (key) => key === 'objectId' || key.endsWith('ObjectId');
const PROBE =
  "typeof chrome === 'object' && chrome !== null && Boolean(chrome.runtime && chrome.runtime.id)";
const OBJECT_ID = /^-?\d+\.(\d+)\.\d+$/;
const PROFILERS = ['HeapProfiler.', 'Profiler.'];
const PAGE_PAINT = new Set([
  'Page.captureScreenshot',
  'Page.startScreencast',
  'Page.captureSnapshot',
  'Page.printToPDF',
  'Page.getResourceContent',
  'Page.searchInResource',
]);
const PAGE_DOMAINS = [
  'DOM.',
  'DOMSnapshot.',
  'CSS.',
  'Accessibility.',
  'Input.',
  'LayerTree.',
  'HeadlessExperimental.',
  'Cast.',
];
const pageScoped = (method = '') =>
  debuggerAdmitted(method) ||
  PAGE_PAINT.has(method) ||
  PAGE_DOMAINS.some((domain) => method.startsWith(domain));
const readReach = (method) => {
  if (typeof method !== 'string' || method === 'Page.captureSnapshot') return undefined;
  if (
    RENDERED.has(method) ||
    aggregateEvents.has(method) ||
    method === 'Page.captureScreenshot' ||
    /^(?:Input|LayerTree|Cast)\./.test(method)
  )
    return 'painted';
  return pageScoped(method) ? 'local' : undefined;
};
const FRAME_CHILDREN = [{ type: 'iframe', exclude: false }, { exclude: true }];
export const NO_AUTO_ATTACH = refusal('session.unsupported');
export const TRANSPORT_NO_AUTO_ATTACH =
  'slicc: refused: Target.setAutoAttach is not supported: attach to each target';
const STRUCTURE = new Set([
  'Page.navigatedWithinDocument',
  'Page.frameAttached',
  'Page.frameDetached',
  'Page.frameNavigated',
  'Target.attachedToTarget',
  'Target.detachedFromTarget',
  'Target.targetDestroyed',
  'Target.targetInfoChanged',
  'Runtime.executionContextCreated',
]);

function objectIds(value, found) {
  if (typeof value !== 'string') return;
  const [, context] = value.match(OBJECT_ID) ?? [];
  found.push(context === undefined ? ['unreadable', value] : ['ids', Number(context)]);
}

function selected(method, params) {
  const found = [];
  if (params === null || typeof params !== 'object') return found;
  for (const [key, item] of Object.entries(params)) if (objectKey(key)) objectIds(item, found);
  if (method.startsWith('Runtime.') || method.startsWith('DOM.')) {
    for (const key of CONTEXT_KEYS) {
      if (params[key] !== undefined && (key !== 'contextId' || method.startsWith('Runtime.')))
        found.push(['ids', params[key]]);
    }
    for (const key of UNIQUE_KEYS)
      if (params[key] !== undefined) found.push(['uniques', params[key]]);
  }
  if (Array.isArray(params.arguments))
    for (const item of params.arguments) objectIds(item?.objectId, found);
  return found;
}

function sameWorldDocument(a, b) {
  return (
    a && b && a.targetId === b.targetId && a.frameId === b.frameId && a.loaderId === b.loaderId
  );
}

function forgetWorld(world, id) {
  const entry = world.ids.get(id);
  world.ids.delete(id);
  world.isolated.delete(id);
  if (entry?.uniqueId !== undefined) {
    world.uniques.delete(entry.uniqueId);
    if (world.main === entry.uniqueId) delete world.main;
  }
}

function rememberWorld(world, context, doc, hidden) {
  const { id, uniqueId } = context;
  const prior = world.ids.get(id);
  if (sameWorldDocument(prior, doc) && prior.uniqueId === uniqueId && prior.hidden === hidden)
    return;
  forgetWorld(world, id);
  const entry = {
    ...doc,
    uniqueId,
    hidden,
    unplaced: !doc.loaderId && context.auxData ? context : undefined,
  };
  world.ids.set(id, entry);
  if (uniqueId !== undefined) world.uniques.set(uniqueId, entry);
}

function mentioned(value, found = []) {
  if (value === null || typeof value !== 'object') return found;
  if (Array.isArray(value)) {
    for (const item of value) mentioned(item, found);
    return found;
  }
  for (const [key, item] of Object.entries(value)) {
    if (key === 'value') continue;
    if (CONTEXT_KEYS.has(key)) found.push(['ids', item]);
    else if (UNIQUE_KEYS.has(key)) found.push(['uniques', item]);
    else if (objectKey(key)) objectIds(item, found);
    else mentioned(item, found);
  }
  return found;
}

function parse(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return {};
  }
  if (!message || typeof message !== 'object') return {};
  if (message.params === null || typeof message.params !== 'object') delete message.params;
  return message;
}

const header = (headers, name) =>
  Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];

const inherits = (url) => {
  try {
    return new URL(url).protocol === 'about:';
  } catch {
    return true;
  }
};

const owned = (own) => (own === undefined ? [] : Array.isArray(own) ? own : [own]);

const STARTS = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\//gi;
const STOPS = /[\s"'<>`]/g;
const AUTHORITY = 4096;
const SPOKEN = /^(?:Network|Fetch|Log|Audits|Page|CSS|Console|DOM)\./;
const CONSOLE = new Set(['Runtime.exceptionThrown', 'Runtime.consoleAPICalled']);
const ANSWERED = new Set([
  'headers',
  'headersText',
  'responseHeaders',
  'redirectResponse',
  'response',
]);
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const { domains, hosts, zones = [] } = catalog.protectedOrigins;
const hostCandidates = [...domains, ...hosts, ...zones.map((zone) => zone.domain)];
const HOSTS = new RegExp(
  `((?:${hostCandidates.map(escaped).join('|')}))(\\.?(?::\\d+|%3a\\d+)?)(?:[/?#\\\\][^\\s"'<>\`]*|(?:%2f|%3f|%23|%5c)[^\\s"'<>\`&]*)`,
  'giu'
);
const AUTHORITIES =
  /(?<![\p{L}\p{N}._-])(?:\[[0-9a-f:.]+\]|[\p{L}\p{N}._-]+)(?::\d+)?(?=[/?#\\])/giu;
const CANDIDATES =
  /(?<![\p{L}\p{N}._-])(?:\[[0-9a-f:.]+\]|[\p{L}\p{N}._-]+)(?::\d+)?(?=$|[\s\u0000-\u001f\u007f"'<>`/?#\\])/giu;
const DELIMITERS = /[\s\u0000-\u001f\u007f"'<>`]/g;

const ENTITIES = { colon: ':', sol: '/', amp: '&', quest: '?', num: '#', equals: '=', period: '.' };

function unescaped(text) {
  return text
    .replace(
      /\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|\\(\/)/gi,
      (found, unicode, hex, slash) =>
        slash ?? String.fromCharCode(Number.parseInt(unicode ?? hex, 16))
    )
    .replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));?/gi, (found, hex, dec, name) => {
      if (hex || dec) {
        const code = hex ? Number.parseInt(hex, 16) : Number(dec);
        return code <= 0x10ffff ? String.fromCodePoint(code) : found;
      }
      return ENTITIES[name.toLowerCase()] ?? found;
    });
}

function decodedBytes(text) {
  try {
    return atob(text);
  } catch {
    return '';
  }
}

function decoded(text) {
  let out = text;
  for (let i = 0; i < 5 && /%[0-9a-f]{2}/i.test(out); i += 1) {
    out = out.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run.replace(/%([0-9a-f]{2})/gi, (found, hex) =>
          String.fromCharCode(Number.parseInt(hex, 16))
        );
      }
    });
  }
  return { text: out, changing: /%[0-9a-f]{2}/i.test(out) };
}

function authority(text) {
  const start = text.indexOf('://') + 3;
  const rest = text.slice(start, start + AUTHORITY + 1);
  const end = rest.search(/[/?#\\]/);
  const whole = end < 0 ? rest : rest.slice(0, end);
  if (whole.length > AUTHORITY) return null;
  return `${text.slice(0, start)}${whole.slice(whole.lastIndexOf('@') + 1)}`;
}

function scanned(value, starts, stops, swap) {
  let out = '';
  let last = 0;
  let stop = -1;
  starts.lastIndex = 0;
  for (let found = starts.exec(value); found; found = starts.exec(value)) {
    if (found.index >= stop) {
      stops.lastIndex = found.index;
      stop = stops.exec(value)?.index ?? value.length;
    }
    const swapped = swap(value.slice(found.index, stop), found.index);
    if (swapped === null) continue;
    out += value.slice(last, found.index) + swapped;
    last = stop;
    starts.lastIndex = stop;
  }
  return out + value.slice(last);
}

const PUBLIC = {
  'www.sliccy.ai': /^\/(?:7\/?|install\.sh|docs(?:\/[a-z0-9-]+)*\/?|blog(?:\/[a-z0-9-]+)*\/?)?$/,
  'sliccy.ai': /^\/?$/,
  'ntfy.sliccy.ai': /^\/github\/?$/,
};

const normalHost = (host) => host.toLowerCase().replace(/\.$/, '');

const PROSE = /[.,;:!?)\]}'"]+$/;

function readable(text) {
  const url = text.replace(PROSE, '');
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  const rest = url.slice(url.indexOf('://') + 3);
  const raw = /[/\\?#]/.test(rest) ? rest.slice(rest.search(/[/\\?#]/)) : '';
  if (raw !== parsed.pathname && !(raw === '' && parsed.pathname === '/')) return false;
  if (parsed.pathname === '/') return true;
  return PUBLIC[normalHost(parsed.hostname)]?.test(parsed.pathname) === true;
}

const HOST_CHAR = /[a-z0-9-]/i;

function labelsBefore(text, end) {
  let start = end;
  for (let count = 0; count < 8 && text[start - 1] === '.'; count += 1) {
    let at = start - 1;
    while (at > 0 && start - 1 - at < 63 && HOST_CHAR.test(text[at - 1])) at -= 1;
    if (at === start - 1) break;
    start = at;
  }
  return text.slice(start, end);
}

const hopKey = (url) => {
  if (!URL.canParse(url)) return bare(url).split('?')[0];
  const parsed = new URL(url);
  return `${parsed.protocol}//${normalHost(parsed.hostname)}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname}`;
};

function boundedEntry(cache, key, value, max) {
  if (cache.size >= max) cache.delete(cache.keys().next().value);
  cache.set(key, value);
  return value;
}

export function redacting(is) {
  let webs = 0;
  const checked = [new Map(), new Map()];
  const check = (url, readOnly = false) => {
    const cache = checked[readOnly ? 1 : 0];
    return cache.has(url)
      ? cache.get(url)
      : boundedEntry(cache, url, is.url(url, { readOnly }), 128);
  };
  const past = (text, shown) => {
    if (/^(?:https?|wss?):/i.test(text) && text.length > shown.length && !readable(text)) {
      webs += 1;
    }
  };
  const origin = (text) => {
    const shown = authority(text);
    if (shown === null) return text.slice(0, text.indexOf('://') + 3);
    if (!check(`${shown}/`)) return null;
    if (URL.canParse(`${shown}/`)) past(text, shown);
    return shown;
  };
  const protectedAuthority = (token) => {
    if (token.length > AUTHORITY) return false;
    const http = `http://${token}/`;
    const https = `https://${token}/`;
    return check(http, true) || check(https, true);
  };
  const scrub = (value) => {
    const raw = scanned(value, STARTS, STOPS, origin);
    const known = raw.replace(HOSTS, (found, host, port, offset) => {
      const labels = labelsBefore(raw, offset);
      const candidate = decoded(`${labels}${host}${port}`).text;
      if (!check(`http://${candidate}/`) && !check(`https://${candidate}/`)) return found;
      if (!readable(`http://${labels}${found}`)) webs += 1;
      return `${host}${port}`;
    });
    return scanned(known, AUTHORITIES, STOPS, (candidate) => {
      const token = candidate.slice(0, candidate.search(/[/?#\\]/));
      if (!protectedAuthority(token)) return null;
      if (!readable(`http://${candidate}`)) webs += 1;
      return token;
    });
  };
  const namesProtected = (value) => {
    for (const candidate of value.matchAll(CANDIDATES)) {
      if (protectedAuthority(candidate[0])) return true;
    }
    const compact = value.replace(DELIMITERS, '');
    return scrub(compact) !== compact;
  };
  const closed = (value) => {
    let cut = null;
    scanned(value, STARTS, STOPS, (candidate, offset) => {
      if (cut !== null) return null;
      const shown = origin(candidate);
      if (shown !== null) cut = { prefix: value.slice(0, offset), shown };
      return shown;
    });
    if (
      cut === null ||
      !URL.canParse(cut.shown) ||
      new URL(cut.shown).origin !== cut.shown ||
      !/^\s*\d*\s*;?\s*url\s*=\s*$/i.test(cut.prefix)
    )
      return null;
    return cut.prefix + cut.shown;
  };
  const text = (value) => {
    if (!value.includes('://') && !/[%&\\/?#]/.test(value)) {
      return value;
    }
    const plain = decoded(unescaped(value));
    if (plain.changing) {
      webs += 1;
      const shown = URL.canParse(plain.text) ? new URL(plain.text).origin : '';
      return shown === 'null' ? '' : shown;
    }
    if (plain.text === value) return scrub(value);
    return value.replace(/[^\s"'<>`]+/g, (run) => {
      const normalized = decoded(unescaped(run)).text;
      scrub(run);
      const out = scrub(normalized);
      if (normalized.search(DELIMITERS) >= 0 && namesProtected(normalized)) {
        webs += 1;
        const span = closed(normalized);
        if (span !== null) return span;
        const shown = URL.canParse(normalized) ? new URL(normalized).origin : '';
        return shown === 'null' ? '' : shown;
      }
      if (out === normalized) return run;
      return out;
    });
  };
  const walk = (value, path, changed) => {
    if (typeof value === 'string') {
      const out = text(value);
      if (out !== value) changed.push(path);
      return out;
    }
    if (Array.isArray(value)) return value.map((item) => walk(item, path, changed));
    if (!value || typeof value !== 'object') return value;
    const out = {};
    const before = changed.length;
    for (const [key, item] of Object.entries(value)) {
      out[text(key)] = walk(item, ANSWERED.has(key) ? [...path, key] : path, changed);
    }
    const sibling = Object.entries(value).some(
      ([key, item]) => typeof item === 'string' && out[text(key)] !== item
    );
    if (sibling && changed.length > before && typeof out.urlFragment === 'string') {
      out.urlFragment = '';
    }
    return out;
  };
  return (params) => {
    const changed = [];
    webs = 0;
    try {
      const out = walk(params, [], changed);
      return {
        params: out,
        changed,
        named: webs > 0,
        answered: changed.some((path) => path.length > 0),
      };
    } finally {
      for (const cache of checked) cache.clear();
    }
  };
}

const kept = (set, value) => {
  set.add(value);
  if (set.size > REMEMBERED) set.delete(set.values().next().value);
};

const ORDINARY = /^(?:https?|data):/i;

export const ARM = [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }];

const CALLBACK_NAMED = RELAY.replace(/^https?:\/\//, '').toLowerCase();
const CALLBACK_ORIGIN = new URL(RELAY).origin;
const callbackOrigin = (uri) => {
  const parsed = URL.parse(uri);
  if (!parsed) return false;
  parsed.hostname = parsed.hostname.replace(/\.$/, '');
  return parsed.origin === CALLBACK_ORIGIN;
};
const CALLBACK_CUT = new RegExp(
  `(?:^|[^a-z0-9.-])${new URL(RELAY).host.toLowerCase().replaceAll('.', '\\.')}(?::443)?/?(?:[?&#;\\s]|$)`
);

export function signsIn(url, { cut = false } = {}) {
  if (typeof url !== 'string' || !/^https?:/i.test(url)) return false;
  let text = url;
  for (let i = 0; i < 5; i += 1) {
    const lower = text.toLowerCase();
    if (lower.includes(CALLBACK_NAMED)) return true;
    if (cut && CALLBACK_CUT.test(lower)) return true;
    for (const [, uri] of lower.matchAll(/[?&#]redirect_uri=([^&#\s]*)/g)) {
      if (callbackOrigin(uri)) return true;
    }
    for (const [, id] of lower.matchAll(/[?&#]client_id=([^&#\s]*)/g)) {
      if ([...SIGN_IN_CLIENTS].some((client) => client.toLowerCase() === id)) return true;
    }
    const next = text.replace(/\+/g, ' ').replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run.replace(/%([0-9a-f]{2})/gi, (found, hex) =>
          String.fromCharCode(Number.parseInt(hex, 16))
        );
      }
    });
    if (next === text) return false;
    text = next;
  }
  return true;
}

const SIMPLE_AUTHORITY = /^(https?:\/\/[a-z0-9.-]+(?::[0-9]+)?)(?:[/?#]|$)/;

const bindings = new WeakMap();
function createBinding(rules, origins) {
  return { matcher: protectedOrigins(rules, origins), url: [new Map(), new Map()] };
}

function sharedBinding(rules, origins) {
  if (origins.length > 32 || origins.some((s) => typeof s !== 'string' || s.length > AUTHORITY))
    return createBinding(rules, origins);
  let configs = bindings.get(rules);
  if (!configs) {
    configs = new Map();
    bindings.set(rules, configs);
  }
  const key = JSON.stringify(origins);
  if (configs.has(key)) return configs.get(key);
  return boundedEntry(configs, key, createBinding(rules, origins), 8);
}

function sharedOrigin(text, cache) {
  const origin = SIMPLE_AUTHORITY.exec(text)?.[1];
  if (!origin || origin.length > AUTHORITY || origin.includes('xn--')) return null;
  if (cache?.has(origin)) return origin;
  const canonical = URL.parse(origin)?.origin;
  return canonical === origin ? canonical : null;
}

function memoizedProtection(classify, revision) {
  const cache = new Map();
  let previous;
  return (facts) => {
    const current = revision?.(facts);
    if (previous !== current) {
      cache.clear();
      previous = current;
    }
    const { url, type, documentURL, securityOrigin, contextOrigin, id, targetId, loaderId } =
      facts ?? {};
    if (
      current === undefined ||
      (!id && !targetId) ||
      facts.sealed !== undefined ||
      typeof url !== 'string' ||
      !(url.startsWith('https://') || url.startsWith('http://')) ||
      (type !== undefined && type !== 'page') ||
      (documentURL !== undefined && documentURL !== url) ||
      facts.originRead !== undefined ||
      facts.unreachableUrl !== undefined ||
      facts.unreachableURL !== undefined
    )
      return classify(facts).protected;
    const fields = [id, targetId, loaderId, url, type, documentURL, securityOrigin, contextOrigin];
    if (
      fields.some(
        (field) => field !== undefined && (typeof field !== 'string' || field.length > 512)
      )
    )
      return classify(facts).protected;
    const key = JSON.stringify(fields);
    if (cache.has(key)) return cache.get(key);
    const verdict = classify({ url, type, documentURL, securityOrigin, contextOrigin }).protected;
    return boundedEntry(cache, key, verdict, 32);
  };
}

export function protection(own, { cut = false, onError, documentRevision } = {}) {
  const shared = sharedBinding(catalog.protectedOrigins, owned(own));
  let matcher = { ...shared.matcher, foreignWorld };
  if (onError) {
    matcher = Object.fromEntries(
      Object.entries(matcher).map(([name, decide]) => [
        name,
        (...facts) => {
          try {
            return decide(...facts);
          } catch (error) {
            onError();
            throw error;
          }
        },
      ])
    );
  }
  const web = (url, options) => {
    if (typeof url !== 'string') return false;
    const cache = url.length <= AUTHORITY ? shared.url[options?.readOnly ? 1 : 0] : undefined;
    const origin = sharedOrigin(url, cache);
    const verdict =
      origin && cache
        ? cache.has(origin)
          ? cache.get(origin)
          : boundedEntry(cache, origin, matcher.url(origin, options), 128)
        : matcher.url(origin ?? url, options);
    return verdict || signsIn(url, { cut });
  };
  const targetProtected = memoizedProtection(matcher.targetClass, documentRevision);
  const frameProtected = memoizedProtection(matcher.frameClass, documentRevision);
  const target = (facts) =>
    targetProtected(facts) || (!WORKER_TYPES.has(facts?.type) && signsIn(facts?.url, { cut }));
  const frame = (facts) =>
    frameProtected(facts) || signsIn(facts.url, { cut }) || signsIn(facts.securityOrigin, { cut });
  const contextOrigin = (origin) =>
    matcher.frameClass({ contextOrigin: origin }).protected || signsIn(origin, { cut });
  const siteDomain = (text) =>
    typeof text === 'string' && matcher.cookieDomain(URL.parse(text)?.hostname ?? '');
  const site = (text, options) => web(text, options) || siteDomain(text);
  const storageKey = (key) =>
    matcher.storageKey(key) ||
    key
      .split('^')
      .slice(1)
      .some((part) => part.startsWith('0') && siteDomain(part.slice(1)));
  return { ...matcher, url: web, target, frame, contextOrigin, site, storageKey };
}

const documentHosts = new WeakMap();
export function forgetHostTarget(host, targetId) {
  documentHosts.get(host)?.delete(targetId);
}

function documentStore(host) {
  if (!documentHosts.has(host)) documentHosts.set(host, new Map());
  return documentHosts.get(host);
}

class Guard {
  worldDocuments = new WeakMap();
  selectedWorlds = new WeakMap();
  treeReads = new WeakMap();
  inventoryNotices = new WeakMap();
  dedicatedOwners = new Map();
  workerSlots = new Map();
  workerReceipts = new WeakMap();
  hiddenTargetRemovals = new WeakSet();
  srcdocOwners = new Map();
  srcdocReleases = new Map();
  srcdocInspections = new WeakMap();
  closingPages = new Map();
  pendingCloseChecks = new WeakMap();
  readiness = new Map();
  readinessReplies = new WeakMap();
  readinessEvents = new WeakMap();
  replacementReads = new WeakMap();
  blockedBlankReads = new WeakMap();
  documentVersion = 0;
  bindingEvents = new WeakMap();
  bindingProofs = new WeakMap();
  contextOwners = new WeakMap();
  subscriptionArrivals = new WeakMap();
  fencedPauses = new WeakSet();
  noticeDocuments = new WeakMap();
  subscriptionProof = new Map();
  pendingLocations = new Set();
  shotLocations = new WeakMap();
  pendingCompositeReplies = new WeakMap();
  privateCompositeReads = new WeakMap();
  privateCompositeCasts = new Map();
  leasedComposites = new WeakMap();
  leasedCasts = new Map();

  get framesLease() {
    return this.extensionFrames && this.leaseMarker && typeof this.privateFrames === 'function';
  }

  constructor(connection, own, tabs, route, privateFrames, caller, documentHost = tabs) {
    this.device = caller?.kind === 'device';
    this.privateFrames = route?.kind === 'extension' ? privateFrames : undefined;
    this.extensionFrames = route?.kind === 'extension';
    this.leaseMarker = route?.framesLease === true;
    if (route?.kind === 'devtools') this.removalKeys = new Map();
    this.route = typeof route?.kind === 'string' && route.kind ? route.kind : 'devtools';
    this.debuggerLeases = new Map();
    this.debuggerSupported = debuggerRouteSupported(route);
    this.connection = connection;
    this.tabs = tabs;
    this.hostDocuments = documentStore(documentHost);
    this.issuedDocuments = new WeakMap();
    this.closing = false;
    this.closed = false;
    this.initProtection(connection, own);
    this.cookieUrls = new Set();
    this.redirected = new Set();
    this.continued = new Set();
    this.delivered = new Set();
    this.extras = new Set();
    this.hops = new Set();
    this.sheets = new Set();
    this.navs = new Map();
    this.navSessions = new Map();
    this.pendingAttachments = new Set();
    this.attachmentChecks = new WeakMap();
    this.attachments = new Map();
    this.wireAttaches = new Map();
    this.reloadCandidates = new Map();
    this.refusedSetups = new Map();
    this.privateSessions = new Set();
    this.retiredTargets = new Set();
    this.aggregateParents = new Map();
    this.aggregateBranches = new Map();
    this.aggregateByChild = new Map();
    this.aggregateTaint = new WeakSet();
    this.aggregateArrivals = new WeakMap();
    this.failedProof = new Map();
    this.proofNeeded = new Set();
    this.dropLogSeen = new Set();
    this.dropLogAt = 0;
    this.dropLogLines = 0;
    this.dropLogHeld = 0;
    this.contextChecks = new Map();
    this.proofCommits = new Map();
    this.proofEpoch = new Map();
    this.errored = new Map();
    this.contexts = new Set();
    this.worlds = new Map();
    this.probeContexts = new Map();
    this.frameLoaders = new Map();
    this.runtimes = new Set();
    this.primed = new Set();
    this.targets = new Map();
    this.sessions = new Map();
    this.shown = new Set();
    this.published = new Set();
    this.publishedTabs = new Set();
    this.clientAttached = new Set();
    this.pendingClientAttaches = new Map();
    this.blocked = new Set();
    this.quarantined = new Map();
    this.hints = new Map();
    this.publishedInfo = new Map();
    this.infoOrder = new WeakMap();
    this.infoClock = 0;
    this.mixedEvents = new WeakSet();
    this.shots = new Set();
    this.gone = new Set();
    this.detachedSessions = new Set();
    this.pages = new Set();
    this.frames = new Map();
    this.errorFrames = new Set();
    this.blankErrors = new Set();
    this.contentErrors = new Map();
    this.historyEntries = new Map();
    this.failedOriginReads = new Map();
    this.errorUrls = new Map();
    this.errorUrlLoaders = new Map();
    this.frameRoots = new Map();
    this.ownOrigins = new Map();
    this.documentRoots = new Map();
    this.replacedLoaders = new Map();
    this.treeVersions = new WeakMap();
    this.unsafe = new WeakSet();
    this.blankReads = new Set();
    this.pendingContent = new Set();
    this.callerIds = new Map();
    this.parents = new Map();
    this.scopes = new Map();
    this.placements = new Map();
    this.placing = new Map();
    this.placementsPending = new Map();
    this.autoAttachments = new Map();
    this.tabSessions = new Set();
    this.tabTargets = new Map();
    this.pausedSessions = new Set();
    this.workerCreators = new Map();
    this.workerHosts = new Map();
    this.workerBindings = new Map();
    this.workerOrigins = new Set();
    this.workerOwnerOrigins = new Map();
    this.workerOwnerFrames = new Map();
    this.workerSubjects = new Map();
    this.workerVerdicts = new Map();
    this.workerStates = new Map();
    this.freshReads = new WeakSet();
    this.tabPages = new Map();
    this.initScripts = new Map();
    this.pageAutoAttach = false;
    this.decided = new Set();
    this.backgrounded = new Set();
    this.deciding = new Map();
    this.casts = new Set();
    this.requests = new Map();
    this.held = new Map();
    this.internal = new Map();
    this.evidence = new Set();
    this.asked = new Map();
    this.commands = new Map();
    this.answering = new Set();
    this.finished = new WeakSet();
    this.watching = new Map();
    this.proofSignals = new Map();
    this.queues = new Map();
    this.clock = 0;
    this.changes = 0;
    this.arrivals = new WeakMap();
    this.probes = new Map();
    this.streams = new Set();
    this.allowed = new Set();
    this.blockedWorkers = new Set();
    this.pendingHistory = new Set();
    this.pendingCommit = new Set();
    this.settled = new Map();
    this.uncommitted = new Set();
    this.moved = new Set();
    this.mains = new Map();
    this.opening = new Map();
    this.loading = new Map();
    this.revisions = new Map();
    this.recoveries = new WeakMap();
    this.next = GUARD_IDS;
    this.listedEvents = 0;
    this.targetMoves = new Map();
    this.moveClock = 0;
    this.guarded = { onmessage: null, onclose: null };
    this.turnFlights = new Map();
    this.documentHolds = new Map();
  }

  initProtection(connection, own) {
    try {
      this.is = protection(own, {
        cut: this.route === 'link',
        documentRevision: (facts) => this.classificationRevision(facts),
        onError: () => this.disconnect(ENGINE_FAILURE, true),
      });
    } catch (cause) {
      connection.close();
      throw new Error(ENGINE_FAILURE, { cause });
    }
    this.redact = redacting(this.is);
  }

  redacted(message, source = message) {
    const { method, params } = message;
    if (!params || !(SPOKEN.test(method ?? '') || CONSOLE.has(method)))
      return this.deliver(message, true, source);
    if (
      method === 'Network.responseReceivedExtraInfo' &&
      params.statusCode >= 300 &&
      params.statusCode < 400
    ) {
      kept(this.extras, params.requestId);
    }
    if (method === 'CSS.styleSheetAdded' && this.is.url(params.header?.sourceURL)) {
      kept(this.sheets, params.header.styleSheetId);
    }
    const { params: redacted, changed, answered } = this.redact(params);
    if (!changed.length) return this.deliver(message, true, source);
    if (answered && /^(?:Network|Fetch)\./.test(method)) {
      for (const id of [params.requestId, params.networkId])
        if (id !== undefined) kept(this.redirected, id);
      for (const url of [params.request?.url, params.response?.url])
        if (typeof url === 'string') kept(this.hops, hopKey(url));
    }
    return this.deliver({ ...message, params: redacted }, true, source);
  }

  discardEvent(message) {
    if (PAUSES.has(message.method)) {
      this.sessions.get(message.sessionId)?.offered?.delete(message.params?.requestId);
      this.release(message);
    }
  }

  eventFields(value = {}) {
    if (value.type === 'tab') {
      const { openerId, openerFrameId, url, title, ...bare } = value;
      return { ...this.eventFields({ ...bare, type: 'other' }), type: 'tab', url: '', title: '' };
    }
    const safe = {};
    for (const key of [
      'id',
      'frameId',
      'parentId',
      'parentFrameId',
      'loaderId',
      'targetId',
      'sessionId',
      'openerId',
      'browserContextId',
      'guid',
    ])
      if (typeof value[key] === 'string' && /^[\w-]{1,256}$/.test(value[key]))
        safe[key] = value[key];
    for (const key of ['url', 'unreachableUrl', 'securityOrigin']) {
      if (value[key] === undefined) continue;
      safe[key] =
        typeof value[key] === 'string' &&
        URL.canParse(value[key]) &&
        !this.is.url(value[key]) &&
        new URL(value[key]).origin !== 'null'
          ? new URL(value[key]).origin
          : ERROR_PAGE;
    }
    if (value.title !== undefined) safe.title = safe.url ?? ERROR_PAGE;
    for (const key of ['windowName', 'suggestedFilename', 'message', 'defaultPrompt', 'userInput'])
      if (Object.hasOwn(value, key) && typeof value[key] === 'string') safe[key] = '';
    if (Array.isArray(value.windowFeatures)) safe.windowFeatures = value.windowFeatures;
    for (const key of [
      'attached',
      'waitingForDebugger',
      'canAccessOpener',
      'userGesture',
      'hasBrowserHandler',
      'result',
    ])
      if (typeof value[key] === 'boolean') safe[key] = value[key];
    if (
      /^(?:page|iframe|worker|service_worker|shared_worker|background_page|webview|browser|browser_ui|other|Navigation|BackForwardCacheRestore|alert|confirm|prompt|beforeunload)$/.test(
        value.type ?? ''
      )
    )
      safe.type = value.type;
    if (value.reason === 'remove' || value.reason === 'swap') safe.reason = value.reason;
    return safe;
  }

  metadataEvent(message, proof, source) {
    const { method, sessionId, params = {} } = message;
    const notice = method === 'Target.targetCreated' || method === 'Target.targetInfoChanged';
    const metadata = {
      method,
      ...(sessionId ? { sessionId } : {}),
      params: {
        ...this.eventFields(params),
        ...(params.frame ? { frame: this.eventFields(params.frame) } : {}),
        ...(params.targetInfo
          ? {
              targetInfo: {
                ...this.eventFields(params.targetInfo),
                ...(this.sealedTargetFields(params.targetInfo, notice ? source : undefined) ??
                  (method === 'Target.attachedToTarget' &&
                  params.targetInfo.type !== 'tab' &&
                  this.fresh(proof) &&
                  this.is.url(params.targetInfo.url)
                    ? {
                        url: new URL(params.targetInfo.url).origin,
                        title: new URL(params.targetInfo.url).origin,
                      }
                    : {})),
              },
            }
          : {}),
      },
    };
    if (method === 'Page.frameNavigated' && params.frame && !params.frame.parentId) {
      const targetId = this.sessions.get(sessionId)?.targetId;
      const nav = this.navs.get(targetId);
      const owned = this.proofCommits.get(targetId);
      if (
        owned?.accepted &&
        params.frame.unreachableUrl === undefined &&
        !this.is.url(owned.url) &&
        /^https?:/.test(owned.url) &&
        nav?.admitted &&
        !nav.failed &&
        !nav.retired &&
        this.navSessions.get(nav.session) === nav &&
        owned.epoch === this.proofEpoch.get(targetId) &&
        owned.id === params.frame.id &&
        owned.loader === params.frame.loaderId &&
        owned.url === this.framed(params.frame) &&
        this.tabs.get(targetId)?.admitted &&
        this.shown.has(sessionId) &&
        !this.blocked.has(sessionId) &&
        !this.gone.has(sessionId)
      ) {
        const safe = this.redact({ url: owned.url }).params.url;
        if (safe === owned.url) metadata.params.frame.url = safe;
      }
    }
    return metadata;
  }

  deferCompositeReply(caller, message, release, source, proof) {
    const pending = this.pendingCompositeReplies.get(caller);
    if (!pending || message.error || pending.confirmed) return false;
    if (this.checkPendingComposite(caller, false)) {
      this.refuse(caller);
      return true;
    }
    if (!pending.check) return false;
    pending.check.then((ok) => {
      if (ok && this.owns(caller) && !this.finished.has(caller))
        this.deliver(message, release, source, proof);
    });
    return true;
  }

  deliver(message, release = true, source = message, proof) {
    if (
      message.id === undefined &&
      /^(?:Network|Fetch)\./.test(message.method) &&
      !this.fencedPauses.delete(source) &&
      this.subscriptionWithheld(message.sessionId, source) &&
      !(message.method === 'Network.loadingFailed' && source !== message)
    )
      return this.discardEvent(message);
    const caller = this.callerIds.get(requestKey(message));
    if (caller && !message.error && this.finished.has(caller)) return;
    if (this.deferCompositeReply(caller, message, release, source, proof)) return;
    if (caller && !message.error && this.replyLocked(caller)) return this.refuse(caller);
    if (!message.error && subscriptionAck(caller?.method) && invalidAck(message.result))
      return this.refuse(caller, FAILED);
    if (
      message.id !== undefined &&
      !message.error &&
      caller &&
      this.unsafeContent(caller) &&
      !this.blankReads.has(requestKey(caller))
    )
      message = {
        id: message.id,
        sessionId: message.sessionId,
        error: { code: -32000, message: PROTECTED },
      };
    if (message.id === undefined) {
      const event = this.deliveryEvent(message, source, proof);
      if (!event) return this.discardEvent(message);
      message = event;
    }
    message = this.workerless(message);
    if (message === null) return;
    message = this.uncookied(message);
    if (message === null) return;
    if (!this.device) {
      message = this.workerGate(message);
      if (message === null) return;
    }
    if (message.method === 'Target.attachedToTarget') this.firstWorkerPlacement(message, source);
    if (release && message.id !== undefined) {
      const key = requestKey(message);
      const command = this.commands.get(key);
      if (command) {
        this.finished.add(command);
        this.commands.delete(key);
        this.pendingContent.delete(command);
      }
      this.callerIds.delete(key);
      this.moved.delete(key);
      this.shots.delete(key);
    }
    return this.publish(message, caller, source);
  }

  deliveryEvent(message, source, proof) {
    const tag = this.readinessEvents.get(source);
    if (tag && !this.readyEvent(tag)) return null;
    if (tag && LOAD_SIGNALS.has(message.method)) {
      const { method, sessionId, params = {} } = message;
      if (!this.pages.has(sessionId) || !Number.isFinite(params.timestamp)) return null;
      const signal = { timestamp: params.timestamp };
      if (method === 'Page.lifecycleEvent') {
        if (
          !LOAD_NAMES.has(params.name) ||
          params.frameId !== tag.frame ||
          params.loaderId !== tag.loader
        )
          return null;
        Object.assign(signal, { name: params.name, frameId: tag.frame, loaderId: tag.loader });
      }
      return { method, sessionId, params: signal };
    }
    if (this.privateFrameNavigation(source)) return null;
    const binding = this.bindingProofs.get(source);
    if (binding && (!binding.confirmed || !this.currentBindingProof(source, binding))) return null;
    if (!this.unsafe.has(source) && !this.eventError(source)) return message;
    return ERROR_METADATA.has(message.method) ? this.metadataEvent(message, proof, source) : null;
  }

  replyLocked(caller) {
    const recovery = this.readinessReplies.get(caller);
    if (recovery && !this.readyToPublish(recovery)) return true;
    return (
      this.staleReplacementRead(caller) ||
      this.srcdocCommandHidden(caller) ||
      this.heldCommand(caller) ||
      this.pendingReplyDenied(caller) ||
      this.pendingSurface(caller) ||
      (caller.method === 'Page.captureScreenshot' && this.lostShotLocation(caller)) ||
      this.issuedProtected(caller) ||
      (this.worldDocuments.has(caller) &&
        !this.sameWorldDocument(caller.sessionId, this.worldDocuments.get(caller))) ||
      this.staleSelectors(caller) ||
      this.hostLive(this.scopeTarget(caller.sessionId)) ||
      this.sealedErrorContent(caller.sessionId, caller.method) ||
      this.mixedRead(caller) ||
      this.lockedWorld(caller.sessionId, caller.method) ||
      caller.locked ||
      this.debuggerReplyLocked(caller)
    );
  }

  historyPublication(message, caller) {
    if (this.route !== 'link') return;
    const session =
      message.method === 'Target.attachedToTarget'
        ? message.params?.sessionId
        : caller?.method === 'Target.attachToTarget' && message.result?.sessionId;
    const entry = session && this.sessions.get(session);
    const nav = entry?.historyGuardian;
    if (!nav) return;
    return () => {
      if (!this.publishing(session, nav.targetId, entry)) return false;
      if (!this.linkSetupRefusalBlocks(nav.targetId, nav)) return true;
      this.cut(session, entry.parent, false);
      return false;
    };
  }

  publish(message, caller, source, history = this.historyPublication(message, caller)) {
    const owner = this.finished.has(caller) && this.attachments.get(caller);
    if (owner) {
      this.attachments.delete(caller);
      const release = this.finishAttach(owner, message);
      if (release) {
        void release.then(() => this.publish(message, caller, source, history));
        return;
      }
    }
    if (
      !this.guarded.onmessage ||
      this.withheldCast(message) ||
      this.aggregateEventLost(message, source)
    )
      return;
    if (
      (message.method ?? caller?.method)?.startsWith('Target.') &&
      (this.workerReceipts.has(caller) || this.workerReceipts.has(source))
    ) {
      message = this.ownerPublication(message, caller, source);
      if (!message) return;
    }
    if ((history && !history()) || this.hiddenSrcdocAttach(message, caller)) {
      if (message.id === undefined) return;
      message = {
        id: message.id,
        sessionId: message.sessionId,
        error: { code: -32000, message: UNGUARDED },
      };
    }
    this.publishAdmitted(message, caller, source);
  }

  publishAdmitted(message, caller, source) {
    if (message.method === 'Target.attachedToTarget' && !this.inventoryAllowed(source)) return;
    if (message.id === undefined) {
      if (message.method === 'Target.detachedFromTarget') {
        if (!this.published.delete(message.params.sessionId)) return;
        if (this.concealed(message.sessionId))
          message = { method: message.method, params: message.params };
      } else if (this.concealed(message.sessionId)) return this.discardEvent(message);
      if (message.method === 'Target.attachedToTarget') {
        this.published.add(message.params.sessionId);
        this.finishWatch(message.params.sessionId, true);
      }
    } else if (caller?.method === 'Target.attachToTarget' && message.result?.sessionId) {
      this.published.add(message.result.sessionId);
    }
    if (!this.notePublicInfo(message, source)) return;
    this.notePublishedTabs(message);
    if (message.error?.message === TRANSPORT_NO_AUTO_ATTACH)
      message = { ...message, error: { ...message.error, message: NO_AUTO_ATTACH } };
    this.publishToClient(message, caller, source);
  }

  publishToClient(message, caller, source) {
    if (message.method?.startsWith('Runtime.executionContext')) {
      const owner = this.contextOwners.get(source);
      if (owner?.location && !this.currentContextLocation(owner.location)) {
        delete owner.location;
        return;
      }
      if (
        !owner ||
        this.contextOwner(source)?.entry !== owner.entry ||
        (owner.current && !owner.current())
      )
        return;
    }
    const notification = message.method === 'Target.attachedToTarget';
    if (notification || (caller?.method === 'Target.attachToTarget' && message.result?.sessionId))
      this.notePublishedAttachment(message, caller, source, notification);
    try {
      this.guarded.onmessage(JSON.stringify(message));
    } catch (error) {
      console.warn(`a CDP client failed on a message: ${error.message}`);
    }
  }

  notePublishedAttachment(message, caller, source, notification) {
    const entry = this.sessions.get(
      notification ? message.params.sessionId : message.result.sessionId
    );
    const targetId = notification ? message.params.targetInfo?.targetId : caller.params.targetId;
    if (!entry || entry.targetId !== targetId) return;
    if (!notification) {
      entry.blankContextLoader = entry.provedBlankLoader;
      this.rememberOrdinaryAdmission(entry);
    } else {
      this.bindSyntheticPage(entry, message.params.targetInfo, source);
      const edge = source?.[AGGREGATE_EDGE];
      if (!entry.published && edge && !edge.retired && entry.acceptedAggregate === edge)
        entry.publishedAggregate = edge;
    }
    if (
      !entry.published &&
      this.removalKeys &&
      !entry.publishedAggregate &&
      this.targets.get(targetId)?.type === 'iframe'
    ) {
      this.removalKey('frame:' + targetId);
      this.removalKey(
        'session:' + (notification ? message.params.sessionId : message.result.sessionId)
      );
    }
    if (entry.acceptedAggregate) delete entry.acceptedAggregate;
    if (!entry.published) entry.admittedAt = ++this.clock;
    entry.published = true;
    if (!notification && entry.popupNotice) {
      this.shown.add(message.result.sessionId);
      entry.popupNotice.wake?.(true);
    }
    entry.onPublished?.(true);
  }

  bindSyntheticPage(entry, info, source) {
    if (
      !entry.published &&
      this.route === 'extension' &&
      info?.type === 'page' &&
      this.tabSessions.has(entry.parent)
    )
      entry.syntheticTab = {
        tab: this.sessions.get(entry.parent),
        child: this.tabPages.get(entry.parent),
        receipt: source[TAB_ACQUISITION],
      };
  }

  latestPublicInfo(info, source) {
    const order = this.infoOrder.get(source);
    const last = this.publishedInfo.get(info.targetId);
    return last && last.order > order && last.info.type === info.type
      ? { ...last.info, attached: info.attached ?? last.info.attached }
      : info;
  }

  notePublicInfo(message, source) {
    const order = this.infoOrder.get(source);
    if (order === undefined) return true;
    const info = message.params?.targetInfo ?? message.result?.targetInfo;
    const infos = info ? [info] : message.result?.targetInfos;
    if (!Array.isArray(infos)) return true;
    for (const item of infos) {
      const last = this.publishedInfo.get(item.targetId);
      if (last && last.order > order) {
        if (
          message.method === 'Target.targetInfoChanged' ||
          message.method === 'Target.targetCreated'
        )
          return false;
        continue;
      }
      this.publishedInfo.set(item.targetId, { order, info: item });
    }
    return true;
  }

  notePublishedTabs(message) {
    const info = message.params?.targetInfo ?? message.result?.targetInfo;
    if (info?.type === 'tab') this.publishedTabs.add(info.targetId);
    if (Array.isArray(message.result?.targetInfos))
      for (const item of message.result.targetInfos)
        if (item?.type === 'tab') this.publishedTabs.add(item.targetId);
    if (message.method === 'Target.targetDestroyed')
      this.publishedTabs.delete(message.params.targetId);
  }

  call(
    method,
    params,
    sessionId,
    deadline,
    tabRetirement,
    { current, unplacedTree, observe = true } = {}
  ) {
    if (this.closed || this.gone.has(sessionId))
      return Promise.resolve({ error: { code: -32000, message: UNGUARDED } });
    const placement = this.placements.get(sessionId);
    const placementRevision = this.revisions.get(placement);
    const nav = this.navSessions.get(sessionId);
    if (method === 'Page.disable') this.forgetPageSubscription(nav);
    const blankProof =
      observe && method === 'Page.getFrameTree' && this.blockedBlankProof(nav, deadline);
    const documentVersion = this.documentVersion;
    const work = new Promise((resolve) => {
      const id = ++this.next;
      let timer;
      const answer = async (message) => {
        clearTimeout(timer);
        if (!observe || (current && !current())) return resolve(message);
        if (!this.closed && method === 'Page.getFrameTree' && !message.error) {
          const tree = message.result?.frameTree;
          if (!this.observeDocuments(this.scopeTarget(sessionId), tree, documentVersion)) {
            unplacedTree?.(tree, message.sessionId);
            return resolve({ error: { code: -32000, message: PROTECTED } });
          }
          if (nav?.session === sessionId) this.recordDocument(nav.targetId, tree?.frame);
          this.observeBlockedBlankProof(blankProof, message);
        }
        const owner = this.scopes.get(placement)?.sessionId;
        if (
          (deadline === undefined ||
            (Date.now() < deadline && this.revisions.get(placement) === placementRevision)) &&
          (placement === undefined || owner === undefined || owner === sessionId)
        )
          this.recordPlacement(placement, method, message.result);
        resolve(message);
      };
      answer.sessionId = sessionId;
      timer = setTimeout(
        () => {
          this.internal.delete(id);
          const late = { id, sessionId, error: { code: -32000, message: UNGUARDED } };
          TIMEOUTS.add(late);
          void answer(late);
        },
        deadline === undefined ? NAV_MS : Math.max(0, Math.min(NAV_MS, deadline - Date.now()))
      );
      timer.unref?.();
      this.internal.set(id, answer);
      try {
        this.connection.send(
          JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }),
          tabRetirement
        );
      } catch (error) {
        this.internal.delete(id);
        clearTimeout(timer);
        throw error;
      }
    });
    const evidenceNav = nav ?? this.navs.get(this.sessions.get(sessionId)?.targetId);
    if (method === 'Page.getFrameTree' && evidenceNav?.admitted) {
      this.evidence.add(work);
      void Promise.allSettled([work]).then(() => this.evidence.delete(work));
    }
    return work;
  }

  refuse(command, message = PROTECTED, release = true, windowFlag = 'guard') {
    if (this.finished.has(command)) return;
    if (command.method === 'Browser.setWindowBounds' && message === PROTECTED)
      this.logResizeRefusal(command, windowFlag);
    this.finished.add(command);
    if (message === PROTECTED && this.heldCommand(command)) message = SIGNIN_HELD;
    const key = requestKey(command);
    this.blankReads.delete(key);
    if (release && this.commands.get(key) === command) this.commands.delete(key);
    this.pendingContent.delete(command);
    const { id, sessionId } = command;
    this.deliver(
      { id, ...(sessionId ? { sessionId } : {}), error: { code: -32000, message } },
      release && this.asked.get(key) !== command && !this.answering.has(command)
    );
  }

  commandFlight({ sessionId, params = {} }) {
    return [this.scopeTarget(sessionId), params.targetId, params.frameId]
      .map(flightHold)
      .find((claim) => claim?.active);
  }

  cutReserved(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (!entry || !this.shown.has(sessionId) || !this.relatedHeld(entry.targetId)) return false;
    this.cut(sessionId, entry.parent, false);
    return true;
  }

  refuseHeld(message) {
    this.cutReserved(message.sessionId);
    return this.refuse(message, SIGNIN_HELD);
  }

  heldCommand({ sessionId, params = {} }) {
    return (
      this.relatedHeld(this.scopeTarget(sessionId)) ||
      this.relatedHeld(params.targetId) ||
      this.relatedHeld(params.frameId)
    );
  }

  learn(info) {
    if (!info?.targetId) return;
    this.noteWorkerOwner(info);
    const known = this.targets.get(info.targetId);
    const openerId =
      typeof info.openerId === 'string' && info.openerId.length > 0
        ? info.openerId
        : known?.openerId;
    this.targets.set(info.targetId, {
      url: info.url ?? '',
      securityOrigin: info.securityOrigin,
      contextOrigin: info.contextOrigin,
      documentURL: info.documentURL,
      unreachableURL: info.unreachableURL ?? info.unreachableUrl,
      type: info.type ?? known?.type,
      openerId,
      parentId: info.parentId ?? known?.parentId,
      parentFrameId: info.parentFrameId ?? known?.parentFrameId,
      guarded: this.privateTarget(info),
      context: info.browserContextId ?? known?.context,
      reported: info.url ?? known?.reported,
      at: Date.now(),
      info,
    });
  }

  async lookup(targetId) {
    if (!this.targets.has(targetId)) {
      this.learn((await this.call('Target.getTargetInfo', { targetId })).result?.targetInfo);
    }
    return this.targets.get(targetId);
  }

  async openerInfo(targetId, limit = ANSWER_MS) {
    const answer = await this.within(this.call('Target.getTargetInfo', { targetId }), limit);
    const info = answer?.result?.targetInfo;
    return !answer?.error &&
      info?.targetId === targetId &&
      typeof info.type === 'string' &&
      typeof info.url === 'string'
      ? info
      : null;
  }

  onlySkippableTargetChange(before, after) {
    if (!before || !after) return false;
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (SKIPPABLE_TARGET_INFO.has(key)) continue;
      if (before[key] !== after[key]) return false;
    }
    return true;
  }

  knownUrl(url) {
    return this.is.url(url, { readOnly: true });
  }

  async target(targetId) {
    const found = await this.lookup(targetId);
    return Boolean(
      isHeld(targetId) ||
        this.ownOrigin(targetId) ||
        (found && this.heldPopup(found.info)) ||
        (found &&
          (this.privateTarget({ ...found, targetId }) ||
            this.inheritedWorkerOrigin(targetId, found)))
    );
  }

  async flightFrame(openerId) {
    const opener = await this.openerInfo(openerId);
    if (!opener) return null;
    if (opener.type !== 'page') return false;
    const deadline = Date.now() + ANSWER_MS;
    const read = (session) => this.replacementTree(session, deadline);
    const session = this.navs.get(openerId)?.session;
    const observation = session
      ? await read(session)
      : await this.withPrivate(openerId, undefined, read, deadline);
    const frame = observation?.tree.frame;
    if (
      !frame?.loaderId ||
      frame.parentId ||
      this.documentOrder([openerId], frame, observation.version, false) !== 'current' ||
      this.retiredTargets.has(openerId)
    )
      return null;
    flightDocument(openerId, frame.loaderId);
    return frame;
  }

  async flightPopup(info, active) {
    const claim = flightHold(info?.targetId);
    if (claim && !claim.active) return false;
    if (!claim && (!active || info?.type !== 'page' || !info.openerId)) return false;
    const openerId = claim?.openerId ?? info.openerId;
    const linked = ['link', 'extension'].includes(this.route);
    const tickets = flightTickets(linked);
    const frame = await this.flightFrame(openerId);
    return observeFlight(
      { ...info, openerId },
      frame,
      this.is,
      linked,
      globalThis.localStorage,
      Date.now,
      tickets
    );
  }

  placedParent(info) {
    if (info?.type !== 'iframe') return;
    const root = this.documentRoots.get(info.targetId);
    const seen = new Set([root]);
    for (
      let frame = this.parents.get(root);
      frame && !seen.has(frame);
      frame = this.parents.get(frame)
    ) {
      seen.add(frame);
      const target = this.frameTarget(frame);
      if (target && target !== info.targetId) return target;
    }
  }

  needsEmbeddingOwner(info) {
    if (!info) return false;
    const known = this.targets.get(info.targetId);
    if ((info.type ?? known?.type) !== 'iframe') return false;
    const root =
      this.documentRoots.get(info.targetId) ?? this.frameRoots.get(info.targetId) ?? info.targetId;
    return (
      !info.url ||
      (known?.reported === '' && !this.placedIframeAddress(info, root)) ||
      SRCDOC.test(info.url) ||
      SRCDOC.test(known?.reported) ||
      SRCDOC.test(this.frames.get(root))
    );
  }

  placedIframeAddress(info, root) {
    const doc = this.ownOrigins.get(root);
    return (
      httpLocation(info.url) &&
      this.sameDocumentOrdinary(info.url) &&
      this.documentRoots.get(info.targetId) === root &&
      this.frames.get(root) === info.url &&
      doc?.frame === root &&
      !!doc.loader &&
      !doc.positive &&
      !doc.errorPage &&
      doc.origin === URL.parse(info.url)?.origin
    );
  }

  embeddingFrameTarget(frame) {
    const seen = new Set();
    while (frame && !seen.has(frame) && seen.size < 64) {
      if (
        this.ownOrigin(frame) ||
        this.errorFrames.has(frame) ||
        this.contentErrors.has(frame) ||
        this.failedOriginReads.has(frame) ||
        this.is.url(this.frames.get(frame))
      )
        return false;
      const owner = this.frameTarget(frame);
      if (owner) return owner;
      seen.add(frame);
      frame = this.parents.get(frame);
    }
    if (frame) return false;
  }

  async attachmentPlacement(session, entry, notice, deadline) {
    const { read, root, childGuardian, aggregate: edge } = notice ?? {};
    if (
      !entry ||
      !edge ||
      edge.session !== session ||
      edge.target !== entry.targetId ||
      notice.entry !== entry ||
      read?.targetId !== entry.targetId ||
      read.type !== 'iframe' ||
      !ANSWERABLE.test(read.url) ||
      !this.sameDocumentOrdinary(read.url) ||
      !root?.loaderId ||
      !childGuardian?.root
    )
      return;
    const { targetId, url, parentId } = read;
    const outer = entry.parent;
    const parent = this.sessions.get(outer);
    if (
      !parent?.published ||
      !parent.frameId ||
      parent.targetId !== parentId ||
      entry.frameId !== root.id ||
      childGuardian.session === session ||
      !this.privateSessions.has(childGuardian.session) ||
      this.targets.get(parentId)?.type !== 'page'
    )
      return;
    const ownerDoc = { targetId: edge.owner, frameId: edge.frame, loaderId: edge.loader };
    if (!ownerDoc.loaderId || edge.parent !== parent || edge.outer !== outer) return;
    const matches = (frame) =>
      frame.id === root.id &&
      frame.loaderId === root.loaderId &&
      documentLocation(frame) === url &&
      frame.securityOrigin === URL.parse(url)?.origin &&
      frame.unreachableUrl === undefined &&
      frame.unreachableURL === undefined;
    if (root.parentId !== ownerDoc.frameId || !matches(root) || !matches(childGuardian.root))
      return;
    const doc = { targetId, frameId: root.id, loaderId: root.loaderId };
    const live = () =>
      parent.frameId === ownerDoc.frameId &&
      !edge.retired &&
      edge.group?.edges.get(edge.key) === edge &&
      this.sameWorldDocument(outer, ownerDoc) &&
      this.embeddingFrameTarget(ownerDoc.frameId) === parentId &&
      this.targets.get(targetId)?.reported === url &&
      this.frames.get(root.id) === url &&
      this.publishing(session, targetId, entry) &&
      entry.parent === outer &&
      this.published.has(outer) &&
      this.shown.has(outer) &&
      this.publishing(outer, parentId, parent) &&
      this.sameWorldDocument(session, doc) &&
      this.navs.get(targetId) === childGuardian.nav &&
      this.navSessions.get(childGuardian.session) === childGuardian.nav &&
      childGuardian.nav.session === childGuardian.session &&
      !childGuardian.nav.failed &&
      !childGuardian.nav.retired;
    const reported = childGuardian.root.parentId;
    const disputed = reported !== ownerDoc.frameId;
    const ownerRevision = this.revisions.get(parentId);
    const current = () =>
      live() &&
      (!disputed ||
        (!this.published.has(session) &&
          this.revisions.get(parentId) === ownerRevision &&
          this.revisions.get(targetId) === notice.revision &&
          this.parents.get(root.id) === reported &&
          !this.frames.has(reported) &&
          !this.parents.has(reported) &&
          this.embeddingFrameTarget(reported) === undefined));
    if (
      disputed &&
      (typeof reported !== 'string' ||
        !reported ||
        edge.parentFrame !== ownerDoc.frameId ||
        read.parentFrameId !== ownerDoc.frameId ||
        !current() ||
        !(await this.parentConfirmsAttachment(
          outer,
          ownerDoc,
          reported,
          matches,
          deadline,
          current
        )))
    )
      return;
    return (info, id, frame, cached) =>
      !info.url &&
      info.targetId === targetId &&
      info.parentId === parentId &&
      id === doc.frameId &&
      (disputed
        ? info.parentFrameId === ownerDoc.frameId && frame === reported && cached === reported
        : frame !== cached && cached === ownerDoc.frameId) &&
      current() &&
      parentId;
  }

  async parentConfirmsAttachment(session, doc, disputed, matches, deadline, current) {
    const reply = await this.call('Page.getFrameTree', {}, session, deadline, undefined, {
      current,
    });
    const frames = this.documentFrames(reply.result?.frameTree);
    const host = frames?.[0];
    return (
      !reply.error &&
      reply.sessionId === session &&
      current() &&
      host?.id === doc.frameId &&
      host.loaderId === doc.loaderId &&
      host.parentId === undefined &&
      this.sameDocumentOrdinary(host.url) &&
      host.url === this.frames.get(host.id) &&
      host.securityOrigin === URL.parse(host.url)?.origin &&
      !this.protectedFrame(host) &&
      host.unreachableUrl === undefined &&
      host.unreachableURL === undefined &&
      !frames.some((f) => f.id === disputed) &&
      frames.some((f) => f.parentId === host.id && matches(f) && !this.protectedFrame(f))
    );
  }

  srcdocParent(info, placement) {
    const { targetId } = info;
    const known = this.targets.get(targetId)?.info;
    const root = this.documentRoots.get(targetId) ?? this.frameRoots.get(targetId) ?? targetId;
    const owners = new Set([info.parentId, known?.parentId].filter(Boolean));
    const parentFrame = this.parents.get(root);
    for (const frame of new Set([info.parentFrameId, known?.parentFrameId, parentFrame])) {
      if (!frame) continue;
      const owner = this.embeddingFrameTarget(frame) ?? placement?.(info, root, frame, parentFrame);
      if (!owner) return;
      owners.add(owner);
    }
    if (!owners.size) return;
    for (const entry of this.sessions.values()) {
      if (entry.targetId !== targetId || entry.parent === undefined) continue;
      const owner = this.sessionTarget(entry.parent);
      if (!owner) return;
      owners.add(owner);
    }
    if (owners.size === 1) return owners.values().next().value;
  }

  ordinaryFrameTarget(info) {
    return (
      info &&
      (info.type === 'iframe' || info.type === 'page') &&
      URL.canParse(info.url) &&
      !this.privateTarget(info) &&
      !this.ownOrigin(info.targetId) &&
      !this.relatedHeld(info.targetId) &&
      !this.errorRecord(info.targetId) &&
      !this.failedTargetOrigin(info.targetId) &&
      !this.pendingTarget(info.targetId) &&
      !this.retiredTargets.has(info.targetId)
    );
  }

  async readOpaqueSrcdoc(info, receipt, deadline, issued, attaching) {
    const { targetId, url } = info;
    if (!SRCDOC.test(url) || Date.now() >= deadline) return false;
    const generation = this.revisions.get(targetId)?.srcdoc;
    const eligible = () =>
      this.srcdocOwners.get(targetId) === receipt &&
      !this.closed &&
      !this.closing &&
      !this.retiredTargets.has(targetId) &&
      this.revisions.get(targetId)?.srcdoc === generation &&
      this.sameAttachedTargetInfo(this.targets.get(targetId)?.info, info);
    if (!eligible()) return false;
    const nav = this.navs.get(targetId);
    const witness = issued ?? (this.liveGuardian(nav, nav?.session) ? nav.session : undefined);
    let adopted;
    const bound = () =>
      (!adopted ||
        (this.navs.get(targetId) === adopted &&
          !adopted.retired &&
          !adopted.detached &&
          !adopted.failed)) &&
      (!witness ||
        (this.scopeTarget(witness) === targetId &&
          !this.gone.has(witness) &&
          !this.detachedSessions.has(witness) &&
          (issued ? !this.blocked.has(issued) : this.liveGuardian(nav, witness))));
    const read = async (session) => {
      const current = () =>
        eligible() &&
        bound() &&
        !this.gone.has(session) &&
        !this.detachedSessions.has(session) &&
        Date.now() < deadline;
      if (!current()) return;
      const observation = await this.replacementTree(session, deadline, current);
      const root = observation?.tree.frame;
      if (
        observation?.session !== session ||
        !current() ||
        !root ||
        root.id !== targetId ||
        documentLocation(root) !== url ||
        typeof root.loaderId !== 'string' ||
        !root.loaderId ||
        typeof root.parentId !== 'string' ||
        !root.parentId ||
        root.parentId === root.id ||
        (info.parentFrameId && root.parentId !== info.parentFrameId) ||
        !this.confirmReplacement(targetId, observation) ||
        root.unreachableUrl !== undefined ||
        root.unreachableURL !== undefined ||
        !opaqueSrcdoc(root)
      )
        return;
      const doc = this.ownOrigins.get(targetId);
      if (!doc?.opaqueSrcdoc || doc.loader !== root.loaderId || doc.frame !== root.id) return;
      const prior = receipt.opaqueDocument;
      if (prior && (prior.loader !== doc.loader || prior.parent !== root.parentId)) return;
      const currentDocument = (subject) =>
        eligible() &&
        bound() &&
        this.sameAttachedTargetInfo(subject, info) &&
        this.documentRoots.get(targetId) === root.id &&
        this.ownOrigins.get(root.id) === doc &&
        this.ordinaryFrameTarget(subject);
      return {
        currentDocument,
        loader: doc.loader,
        parent: root.parentId,
        generation,
        url,
        token: Symbol(),
      };
    };
    const adopt =
      !nav &&
      this.route === 'link' &&
      attaching?.message?.method === 'Target.attachToTarget' &&
      attaching.message.params?.targetId === targetId &&
      attaching.message.sessionId === undefined;
    const release = !witness && receipt.metadata ? { targetId } : undefined;
    const inspect = release
      ? (session) => this.inspectListedSrcdoc(release, read, session, deadline)
      : read;
    const transfer =
      adopt &&
      ((result, session) => {
        adopted = this.adoptSrcdocSession(info, attaching, result, session, deadline);
        return Boolean(adopted);
      });
    const proof = witness
      ? await read(witness)
      : await this.withPrivate(targetId, adopt ? attaching : undefined, inspect, deadline, {
          transfer,
          release,
        });
    if (!proof?.currentDocument(info) || release?.changed) return false;
    if (Date.now() >= deadline) {
      if (
        !release?.confirmed ||
        !release.watched ||
        release.detachedAt === undefined ||
        release.started >= deadline
      )
        return false;
      const expires = release.detachedAt + (deadline - release.started);
      if (Date.now() >= expires) return false;
      receipt.metadataOnly = receipt.metadata;
      receipt.current = (subject) => Date.now() < expires && proof.currentDocument(subject);
      return true;
    }
    receipt.opaqueDocument = proof;
    receipt.current = proof.currentDocument;
    return true;
  }

  srcdocMetadataCommand(caller) {
    return this.route === 'link' &&
      caller?.sessionId === undefined &&
      (caller?.method === 'Target.getTargets' || caller?.method === 'Target.getTargetInfo')
      ? this.arrivals.get(caller)
      : undefined;
  }

  async inspectListedSrcdoc(release, read, session, deadline) {
    if (!this.unownedInspectionSession(session)) {
      this.fatalClose();
      return;
    }
    release.session = session;
    this.srcdocReleases.set(session, release);
    let subscribed = false;
    void this.call('Page.enable', {}, session, deadline).then(
      (ack) => {
        subscribed = !ack.error && ack.sessionId === session && !invalidAck(ack.result);
      },
      () => {}
    );
    const first = await read(session);
    if (!first || !subscribed || release.changed) return first;
    const proof = await read(session);
    if (!proof || proof.loader !== first.loader || proof.parent !== first.parent) return;
    release.watched = true;
    return proof;
  }

  noteSrcdocRelease({ method, params, sessionId, id }) {
    if (id !== undefined || !this.srcdocReleases.size) return;
    const watch = this.srcdocReleases.get(sessionId);
    if (
      watch &&
      (NAVIGATED.has(method) ||
        STRUCTURE.has(method) ||
        method === 'Page.documentOpened' ||
        method?.startsWith('Inspector.'))
    )
      watch.changed = true;
    if (method !== 'Target.detachedFromTarget') return;
    const release = this.srcdocReleases.get(params?.sessionId);
    if (!release) return;
    if (
      release.started !== undefined &&
      sessionId === undefined &&
      release.detachedAt === undefined &&
      (params.targetId === undefined || params.targetId === release.targetId)
    )
      release.detachedAt = Date.now();
    else release.changed = true;
  }

  unownedInspectionSession(session) {
    return (
      !this.srcdocReleases.has(session) &&
      !this.gone.has(session) &&
      !this.detachedSessions.has(session) &&
      !this.blocked.has(session) &&
      !this.privateSessions.has(session) &&
      this.scopeTarget(session) === undefined &&
      !this.published.has(session)
    );
  }

  adoptSrcdocSession(info, owner, proof, session, deadline) {
    const { targetId } = info;
    if (
      Date.now() >= deadline ||
      !this.attachLive(owner) ||
      !proof?.currentDocument(info) ||
      this.navs.has(targetId) ||
      this.refusedSetups.has(targetId) ||
      !this.unownedInspectionSession(session)
    )
      return false;
    return this.touch(targetId, false, owner, session);
  }

  async verifySrcdocOwners(
    info,
    limit = ANSWER_MS,
    { placement, session, inspection, attaching, metadata } = {}
  ) {
    const { targetId } = info;
    if (
      info.type !== 'iframe' ||
      (!this.srcdocOwners.has(targetId) && this.srcdocOwners.size >= REMEMBERED)
    )
      return false;
    if (inspection) {
      return (
        (await this.within(inspection.work, limit)) === true &&
        inspection.receipt.metadataOnly === undefined &&
        inspection.receipt.current?.(info) === true
      );
    }
    const receipt = { placement, info, metadata };
    this.srcdocOwners.set(targetId, receipt);
    const deadline = Date.now() + limit;
    const owner = this.targets.get(info.parentId)?.info;
    const unlistedParent =
      this.route === 'link' &&
      (metadata ||
        (attaching?.message?.method === 'Target.attachToTarget' &&
          attaching.message.sessionId === undefined)) &&
      typeof info.parentId === 'string' &&
      info.parentId.length > 0 &&
      !owner;
    const childFirst =
      SRCDOC.test(info.url) && (unlistedParent || (owner && this.privateTarget(owner)));
    try {
      if (!childFirst && (await this.readSrcdocOwners(info, receipt, deadline))) return true;
      receipt.opaque = this.readOpaqueSrcdoc(
        info,
        receipt,
        deadline,
        session,
        childFirst ? attaching : undefined
      );
      if (await receipt.opaque) return true;
      delete receipt.opaque;
      return Boolean(childFirst) && (await this.readSrcdocOwners(info, receipt, deadline));
    } finally {
      delete receipt.opaque;
      if (!receipt.current && this.srcdocOwners.get(targetId) === receipt)
        this.srcdocOwners.delete(targetId);
    }
  }

  async readSrcdocOwners(info, receipt, deadline) {
    const { targetId } = info;
    const childRevision = this.revisions.get(targetId);
    const seen = new Set([targetId]);
    const path = [];
    let child = info;
    while (child.type === 'iframe') {
      const id = this.srcdocParent(child, receipt.placement);
      const left = deadline - Date.now();
      if (!id || seen.has(id) || seen.size >= 64 || left <= 0) return false;
      seen.add(id);
      const revision = this.revisions.get(id);
      const owner = await this.openerInfo(id, left);
      if (
        !owner ||
        this.srcdocOwners.get(targetId) !== receipt ||
        this.revisions.get(id) !== revision
      )
        return false;
      this.learn(owner);
      if (!this.ordinaryFrameTarget(owner)) return false;
      path.push({ id, revision, url: owner.url, type: owner.type });
      child = owner;
    }
    const current = (subject) => {
      if (
        this.srcdocOwners.get(targetId) !== receipt ||
        this.retiredTargets.has(targetId) ||
        this.revisions.get(targetId) !== childRevision
      )
        return false;
      for (const step of path) {
        if (
          this.srcdocParent(subject, receipt.placement) !== step.id ||
          this.revisions.get(step.id) !== step.revision
        )
          return false;
        subject = this.targets.get(step.id)?.info;
        if (
          !this.ordinaryFrameTarget(subject) ||
          subject.type !== step.type ||
          subject.url !== step.url
        )
          return false;
      }
      return subject.type === 'page';
    };
    if (Date.now() >= deadline || !current(info)) return false;
    receipt.current = current;
    return true;
  }

  hiddenSrcdoc(info, caller) {
    if (!this.needsEmbeddingOwner(info)) return false;
    const receipt = this.srcdocOwners.get(info.targetId);
    return (
      (receipt?.metadataOnly !== undefined && receipt.metadataOnly !== this.arrivals.get(caller)) ||
      !receipt?.current?.(info)
    );
  }

  async ownerRefusal(targetId, info, limit, options) {
    if (info && (await this.confirmHeldAncestry(info))) return SIGNIN_HELD;
    if (
      this.needsEmbeddingOwner(info ?? this.targets.get(targetId)?.info) &&
      (!info || !(await this.verifySrcdocOwners(info, limit, options)))
    )
      return PROTECTED;
    return null;
  }

  withheldIframe(info) {
    return info.type === 'iframe' && (this.relatedHeld(info.targetId) || this.hiddenSrcdoc(info));
  }

  hiddenSrcdocSession(sessionId) {
    return this.hiddenSrcdoc(this.targets.get(this.sessions.get(sessionId)?.targetId)?.info);
  }

  srcdocCommandHidden(command) {
    return (
      this.hiddenSrcdocSession(command.sessionId) ||
      this.hiddenSrcdoc(this.targets.get(command.params?.targetId)?.info, command)
    );
  }

  hiddenSrcdocAttach(message, caller) {
    const info = message.params?.targetInfo;
    const session =
      message.method === 'Target.attachedToTarget'
        ? message.params.sessionId
        : caller?.method === 'Target.attachToTarget' && message.result?.sessionId;
    if (!session) return false;
    const id = info?.targetId ?? caller?.params?.targetId;
    const known = this.targets.get(id)?.info;
    if (!this.needsEmbeddingOwner(info) && !this.needsEmbeddingOwner(known)) return false;
    const entry = this.sessions.get(session);
    if (
      entry &&
      this.publishing(session, id, entry) &&
      !this.hiddenSrcdoc(info) &&
      !this.hiddenSrcdoc(known)
    )
      return false;
    if (entry && entry.targetId === id) this.cut(session, entry.parent, false);
    return true;
  }

  ancestry(info) {
    const child = new Map([[info.targetId, null]]);
    for (const id of child.keys()) {
      const node = id === info.targetId ? info : this.targets.get(id)?.info;
      for (const parent of [node?.openerId, node?.parentId, this.placedParent(node)])
        if (parent && !child.has(parent)) child.set(parent, id);
    }
    return child;
  }

  heldPopup(info, child) {
    if (!info?.targetId) return false;
    child ??= this.ancestry(info);
    const id =
      [...child.keys()].find((id) => explicitlyHeld(id)) ??
      [...child.keys()].find((id) => isHeld(id));
    if (!id) return false;
    for (let next = child.get(id); next; next = child.get(next)) inheritHold(next, id);
    return true;
  }

  async confirmHeldAncestry(info) {
    if (explicitlyHeld(info.targetId)) return true;
    if (
      !info.openerId &&
      !info.parentId &&
      !this.placedParent(info) &&
      !flightHold(info.targetId)?.active
    )
      return false;
    let child = this.ancestry(info);
    if ([...child.keys()].some((id) => id !== info.targetId && !this.targets.has(id))) {
      const answer = await this.answered(this.call('Target.getTargets'));
      for (const ancestor of answer?.result?.targetInfos ?? [])
        if (!this.targets.has(ancestor.targetId)) this.learn(ancestor);
      child = this.ancestry(info);
    }
    if (this.heldPopup(info, child) && explicitlyHeld(info.targetId)) return true;
    const active = inFlight(
      Date.now,
      globalThis.localStorage,
      ['link', 'extension'].includes(this.route)
    );
    for (const id of child.keys()) {
      const node = id === info.targetId ? info : this.targets.get(id)?.info;
      if (await this.flightPopup(node, active)) {
        this.heldPopup(info, child);
        return true;
      }
    }
    return false;
  }

  supersede(frameId, loader) {
    const loaders = this.replacedLoaders.get(frameId) ?? new Set();
    loaders.add(loader);
    this.replacedLoaders.set(frameId, loaders);
  }

  obsoleteFrame(frame) {
    return this.replacedLoaders.get(frame?.id)?.has(frame.loaderId) === true;
  }

  documentOrder(ids, frame, version, positive) {
    if (this.obsoleteFrame(frame)) return 'obsolete';
    for (const id of ids) {
      const prior = this.ownOrigins.get(id);
      if (!prior || prior.version <= version) continue;
      if (prior.frame === frame.id && frame.loaderId && prior.loader === frame.loaderId) continue;
      if (!positive) return 'obsolete';
      return 'uncertain';
    }
    return 'current';
  }

  savedDocument(owner, frame) {
    return frame?.loaderId && this.hostDocuments.get(owner)?.get(frame.id)?.get(frame.loaderId);
  }

  classificationRevision(facts) {
    if (!facts?.targetId && !facts?.id) return undefined;
    const target = facts?.targetId ?? this.frameTarget(facts?.id);
    const frame =
      facts?.id ?? this.documentRoots.get(target) ?? this.frameRoots.get(target) ?? target;
    const seen = this.ownOrigins.get(frame);
    if (
      !target ||
      !seen?.loader ||
      seen.frame !== frame ||
      seen.positive ||
      seen.errorPage ||
      (facts.loaderId !== undefined && facts.loaderId !== seen.loader) ||
      this.closed ||
      this.closing ||
      this.currentHostFact(target, frame) ||
      this.errorFrames.has(frame) ||
      this.contentErrors.has(frame) ||
      this.failedOriginReads.has(frame) ||
      this.pendingCommit.size ||
      this.quarantined.size
    )
      return undefined;
    return this.changes + this.documentVersion;
  }

  currentHostFact(owner, frameId) {
    const frames = this.hostDocuments.get(owner);
    const seen = this.ownOrigins.get(frameId);
    return seen?.loader && frames?.get(seen.frame)?.get(seen.loader);
  }

  hostLive(owner, frameId = this.documentRoots.get(owner) ?? owner) {
    const observed = this.currentHostFact(owner, frameId)?.live;
    return Boolean(observed && this.frameLive(observed));
  }

  hostSealed(owner, frameId) {
    const failed = this.currentHostFact(owner, frameId)?.failed;
    return Boolean(failed && this.is.url(failed));
  }

  forgetDocument(owner, frameId) {
    const frames = this.hostDocuments.get(owner);
    if (frames?.delete(frameId) && !frames.size) this.hostDocuments.delete(owner);
  }

  recordIssued(message) {
    const target = this.scopeTarget(message.sessionId);
    if (!target || !sealable(message.method)) return;
    const root = this.documentRoots.get(target) ?? this.mainFrame(message.sessionId) ?? target;
    const ids = pageScoped(message.method)
      ? this.relatedFrames([root, ...(this.scopes.get(target)?.frames ?? [])])
      : [root];
    const frames = [];
    for (const id of ids) {
      const seen = this.ownOrigins.get(id);
      if (seen?.loader) frames.push({ id: seen.frame, loaderId: seen.loader });
    }
    if (frames.length) this.issuedDocuments.set(message, { target, frames });
  }

  issuedProtected(message) {
    const issued = this.issuedDocuments.get(message);
    if (!issued) return false;
    return issued.frames.some((frame) => {
      const saved = this.savedDocument(issued.target, frame);
      return (
        (saved?.live && this.frameLive(saved.live)) || (saved?.failed && this.is.url(saved.failed))
      );
    });
  }

  rememberDocument(owner, frame, live, failed, source = 'frameTree') {
    if (!owner || !frame.id || !frame.loaderId || (!live && !failed)) return;
    const frames = this.hostDocuments.get(owner) ?? new Map();
    const loaders = frames.get(frame.id) ?? new Map();
    const prior = loaders.get(frame.loaderId) ?? {};
    if (live) {
      const origin = this.is.frameClass(frame).origin;
      if (!prior.live || prior.evidence?.origin !== origin) {
        prior.evidence = {
          frameId: frame.id,
          loaderId: frame.loaderId,
          protected: true,
          source,
          generation: ++this.documentVersion,
          ...(origin ? { origin } : {}),
        };
      }
      prior.live = {
        url: frame.url,
        securityOrigin: frame.securityOrigin,
        contextOrigin: frame.contextOrigin,
        unreachableUrl: frame.unreachableUrl,
      };
    }
    if (failed) prior.failed = failed;
    loaders.set(frame.loaderId, prior);
    frames.set(frame.id, loaders);
    this.hostDocuments.set(owner, frames);
  }

  ownDocument(
    targetId,
    frame,
    replace = false,
    committed = false,
    version = this.documentVersion,
    owner = targetId,
    source = 'frameTree'
  ) {
    if (!frame?.id) return true;
    const frameTarget = this.frameTarget(frame.id);
    owner ??= frameTarget;
    const saved = this.savedDocument(owner, frame);
    const ids = new Set([frame.id, targetId, frameTarget]);
    const live = this.frameLive(frame);
    const inherited = !live && saved?.live && this.frameLive(saved.live) ? saved.live : undefined;
    const positive = Boolean(live || inherited);
    if (!frame.loaderId && replace && !positive && this.hostDocuments.get(owner)?.has(frame.id))
      return false;
    const error =
      saved?.failed && !live && !this.is.url(frame.unreachableUrl) && this.is.url(saved.failed)
        ? { ...frame, url: ERROR_PAGE, unreachableUrl: saved.failed }
        : frame;
    const order = this.documentOrder(ids, frame, version, positive);
    if (order === 'obsolete') return false;
    this.observeErrorContent(targetId, error, replace && order === 'current');
    replace = replace && frame.loaderId && order === 'current';
    if (replace) {
      if (this.ownOrigins.get(frame.id)?.loader !== frame.loaderId)
        this.dropFrameWorlds(owner, frame.id, frame.loaderId);
      this.rememberDocument(
        owner,
        frame,
        live,
        this.contentErrors.get(frame.id)?.unreachableUrl,
        source
      );
      this.replaceErrorLoader(frame);
      const failedRead = this.failedOriginReads.get(frame.id);
      if (failedRead && failedRead.loader !== frame.loaderId)
        this.failedOriginReads.delete(frame.id);
      if (targetId) this.documentRoots.set(targetId, frame.id);
    }
    for (const id of ids)
      if (id) this.recordOrigin(id, frame, { targetId, positive, replace, committed, inherited });
    return true;
  }

  recordOrigin(id, frame, { targetId, positive, replace, committed, inherited }) {
    const prior = this.ownOrigins.get(id);
    const loader =
      frame.loaderId ||
      (prior?.frame === frame.id && prior.loader) ||
      this.frameLoaders.get(frame.id);
    if (!positive) {
      if (!replace) return;
      if (
        prior?.positive &&
        (prior.frame !== frame.id
          ? id !== targetId
          : (!committed && !prior.loader) || prior.loader === loader)
      )
        return;
      this.replaceOwnDocument(id, frame);
    }
    const opaque = opaqueSrcdoc(frame);
    const same = prior?.frame === frame.id && prior.loader === loader;
    if (
      same &&
      prior.opaqueSrcdoc === opaque &&
      prior.positive === positive &&
      prior.errorPage === (frame.url === ERROR_PAGE) &&
      !committed &&
      (!frame.unreachableUrl || frame.unreachableUrl === prior.failedUrl)
    )
      return;
    if (!same && replace && prior?.frame === frame.id && prior.loader)
      this.supersedeDocument(id, frame, prior);
    this.ownOrigins.set(id, {
      frame: frame.id,
      loader,
      positive,
      opaqueSrcdoc: opaque,
      origin: this.is.frameClass(inherited ?? frame).origin,
      errorPage: frame.url === ERROR_PAGE,
      failedUrl: frame.url === ERROR_PAGE ? frame.unreachableUrl : undefined,
      version: ++this.documentVersion,
    });
  }

  supersedeDocument(id, frame, prior) {
    if (id === frame.id) this.forgetBindings(frame.id, frame.parentId ? undefined : id);
    this.supersede(prior.frame, prior.loader);
  }

  replaceOwnDocument(id, frame) {
    const found = this.targets.get(id);
    if (found && !isHeld(id)) found.guarded = this.frameLive(frame);
  }

  contextDocument(sessionId, context, url, loader) {
    if (!this.is.frame({ url, contextOrigin: context.origin })) return;
    const { frameId, isDefault, type } = context.auxData ?? {};
    const targetId = this.workerSubjects.get(sessionId) ?? this.scopeTarget(sessionId);
    if (this.workerSubjects.has(sessionId) || WORKER_TYPES.has(this.targets.get(targetId)?.type)) {
      if (type !== 'isolated' && isDefault !== false) this.workerOrigins.add(targetId);
      return;
    }
    if (isDefault || type === 'default') {
      const frame = { id: frameId, url, contextOrigin: context.origin };
      if (loader && loader === this.ownOrigins.get(frameId)?.loader)
        this.rememberDocument(
          targetId,
          { ...frame, loaderId: loader },
          true,
          undefined,
          'runtimeContext'
        );
      this.ownDocument(frameId === this.mainFrame(sessionId) ? targetId : undefined, frame);
    }
  }

  ownOrigin(id) {
    return (
      this.workerOrigins.has(id) ||
      this.ownOrigins.get(id)?.positive === true ||
      this.ownOrigins.get(this.documentRoots.get(id) ?? this.frameRoots.get(id))?.positive ===
        true ||
      this.hostLive(id)
    );
  }

  observeDocuments(targetId, tree, version, source = 'frameTree') {
    if (!targetId) return true;
    this.checkPlacedDocument(targetId, tree);
    const replace = this.documentFrames(tree) && !this.retiredTargets.has(targetId);
    let current = true;
    const nodes = [tree];
    while (nodes.length) {
      const node = nodes.pop();
      if (
        node?.frame &&
        !this.ownDocument(
          node === tree ? targetId : undefined,
          node.frame,
          replace,
          false,
          version,
          targetId,
          source
        )
      )
        current = false;
      if (Array.isArray(node?.childFrames)) nodes.push(...node.childFrames);
    }
    return current;
  }

  privateWorker(id, info) {
    return (
      this.workerOrigins.has(id) ||
      this.heldWorker(id, info) ||
      this.is.target(info) ||
      this.inheritedWorkerOrigin(id, info)
    );
  }

  inheritedWorkerOrigin(id, info) {
    if (this.workerOwnerFrames.has(id)) this.noteWorkerOwner({ ...info, targetId: id });
    return (
      info.type === 'worker' &&
      !info.url &&
      !this.targets.get(id)?.url &&
      this.is.targetClass({ type: 'worker', contextOrigin: this.workerOwnerOrigins.get(id) })
        .protected
    );
  }

  noteWorkerOwner(info, sessionId) {
    if (info.type !== 'worker' || info.url) return;
    const frame = info.openerFrameId ?? info.parentFrameId;
    if (frame && this.workerOwnerFrames.get(info.targetId) !== frame) {
      this.workerOwnerFrames.set(info.targetId, frame);
      this.workerOwnerOrigins.delete(info.targetId);
    }
    if (this.workerOwnerOrigins.has(info.targetId)) return;
    const owner =
      this.workerOwnerFrames.get(info.targetId) ?? this.scopeTarget(sessionId) ?? info.openerId;
    const observed = this.ownOrigins.get(owner);
    const frameUrl = this.frames.get(owner);
    const document = this.targets.get(owner);
    const origin = observed
      ? observed.origin
      : frameUrl
        ? this.is.frameClass({ url: frameUrl }).origin
        : NAV_TYPES.has(document?.type) && this.is.targetClass(document).origin;
    if (origin) this.workerOwnerOrigins.set(info.targetId, origin);
  }

  heldWorker(id, info) {
    if (isHeld(id)) return true;
    const owners = [info.parentId, info.openerId, ...(this.workerBindings.get(id) ?? [])];
    const bound =
      owners.find((host) => explicitlyHeld(host)) ?? owners.find((host) => isHeld(host));
    if (!bound) return false;
    inheritHold(id, bound);
    return true;
  }

  sessionTarget(sessionId) {
    return this.sessions.get(sessionId)?.targetId ?? this.navSessions.get(sessionId)?.targetId;
  }

  frameTarget(frame) {
    if (this.targets.has(frame)) return frame;
    for (const [targetId, root] of this.frameRoots) if (root === frame) return targetId;
    return undefined;
  }

  async frameRefused(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (this.targets.get(entry?.targetId)?.type !== 'iframe') return false;
    if (entry.parent !== undefined && this.gone.has(entry.parent)) return true;
    return this.current(entry.targetId);
  }

  clientAttachPending(targetId) {
    for (const command of [...this.asked.values(), ...this.callerIds.values()]) {
      if (command.method === 'Target.attachToTarget' && command.params?.targetId === targetId)
        return command;
    }
    return null;
  }

  replacedBlank(info) {
    if (info?.url !== BLANKED) return false;
    const known = this.targets.get(info.targetId);
    if (!known) return false;
    const sticky = this.ownOrigin(info.targetId);
    const committed = this.proofCommits.get(info.targetId)?.url === BLANKED;
    return sticky || committed;
  }

  boundClientAttached() {
    for (const sessionId of [...this.clientAttached]) {
      if (!this.sessions.has(sessionId) && !this.shown.has(sessionId))
        this.clientAttached.delete(sessionId);
    }
    while (this.clientAttached.size > 256) {
      const first = this.clientAttached.values().next().value;
      this.clientAttached.delete(first);
    }
  }

  forgetClientAttach(sessionId) {
    if (sessionId === undefined) return;
    this.clientAttached.delete(sessionId);
    for (const [targetId, entry] of this.pendingClientAttaches) {
      entry.held = entry.held.filter((item) => item.sessionId !== sessionId);
      if (!entry.held.length) {
        clearTimeout(entry.timer);
        this.pendingClientAttaches.delete(targetId);
      }
    }
  }

  forgetClientAttachesForTarget(targetId) {
    for (const sessionId of [...this.clientAttached]) {
      if (this.sessions.get(sessionId)?.targetId === targetId)
        this.clientAttached.delete(sessionId);
    }
    const pending = this.pendingClientAttaches.get(targetId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingClientAttaches.delete(targetId);
    for (const item of pending.held) this.cut(item.sessionId, item.parent, false);
  }

  expireClientAttachHold(targetId) {
    const pending = this.pendingClientAttaches.get(targetId);
    if (!pending) return;
    this.pendingClientAttaches.delete(targetId);
    for (const item of pending.held) this.cut(item.sessionId, item.parent, false);
  }

  holdClientAttachEvent(targetId, message, parent, sessionId) {
    let pending = this.pendingClientAttaches.get(targetId);
    if (!pending) {
      pending = {
        held: [],
        timer: setTimeout(() => this.expireClientAttachHold(targetId), ANSWER_MS),
      };
      pending.timer.unref?.();
      this.pendingClientAttaches.set(targetId, pending);
    }
    pending.held.push({ message, parent, sessionId });
  }

  async resumeClientAttachEvent(item, replySessionId) {
    if (item.sessionId !== replySessionId) {
      this.cut(item.sessionId, item.parent, false);
      return;
    }
    const { message, parent } = item;
    const info = message.params?.targetInfo ?? {};
    if (await this.watch(item.sessionId, info.targetId, parent))
      await this.showAttachment(message, info);
    else void this.reprove(message);
  }

  releaseClientAttachHold(targetId, replySessionId) {
    const pending = this.pendingClientAttaches.get(targetId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingClientAttaches.delete(targetId);
    for (const item of pending.held) void this.resumeClientAttachEvent(item, replySessionId);
  }

  suppressReplacedBlankAttach(sessionId, info, parent, message) {
    if (!this.replacedBlank(info)) return false;
    if (this.clientAttached.has(sessionId)) return false;
    if (this.clientAttachPending(info.targetId)) {
      this.holdClientAttachEvent(info.targetId, message, parent, sessionId);
      return true;
    }
    this.cut(sessionId, parent, false);
    return true;
  }

  scope(targetId) {
    if (!this.scopes.has(targetId))
      this.scopes.set(targetId, {
        frames: new Set(),
        owners: new Set(),
        remoteOwners: new Set(),
        attachedFrames: new Set(),
        extensionOwners: new Set(),
        extensionMarkers: new Map(),
        ready: false,
      });
    return this.scopes.get(targetId);
  }

  extensionFrameMarker(value) {
    if (!value || typeof value !== 'object') return null;
    if (value.version !== 1 || value.kind !== EXTENSION_MARKER_KIND) return null;
    return value;
  }

  noteExtensionMarker(scope, frameId, marker) {
    if (!scope || typeof frameId !== 'string' || !frameId || !marker) return;
    if (frameId === scope.root) return;
    if (this.targets.get(frameId)?.type === 'page') return;
    scope.extensionOwners.add(frameId);
    scope.extensionMarkers ??= new Map();
    scope.extensionMarkers.set(frameId, {
      ...(marker.hidden !== undefined ? { hidden: marker.hidden } : {}),
      ...(marker.focused !== undefined ? { focused: marker.focused } : {}),
    });
  }

  markerShown(marker) {
    if (!marker) return null;
    if (marker.hidden === undefined && marker.focused === undefined) return null;
    return !(marker.hidden === true && marker.focused === false);
  }

  extensionPresent(targetId) {
    const seen = new Set();
    const walk = (id) => {
      if (!id || seen.has(id)) return false;
      seen.add(id);
      const scope = this.scopes.get(id);
      if (!scope) return false;
      if (scope.extensionOwners?.size) return true;
      for (const [child, entry] of this.scopes) {
        if (entry.parent === id && walk(child)) return true;
      }
      return false;
    };
    let id = targetId;
    const up = new Set();
    while (id) {
      if (up.has(id)) break;
      up.add(id);
      if (walk(id)) return true;
      id = this.scopes.get(id)?.parent;
    }
    return false;
  }

  scopeTarget(sessionId) {
    return (
      this.placements.get(sessionId) ??
      this.sessions.get(sessionId)?.targetId ??
      this.navSessions.get(sessionId)?.targetId
    );
  }

  relatedFrames(roots) {
    const frames = new Set(roots);
    for (let size = 0; size !== frames.size; ) {
      size = frames.size;
      for (const [id, parent] of this.parents) if (frames.has(parent)) frames.add(id);
    }
    return frames;
  }

  errorView(targetId, frames) {
    return {
      targetId,
      root: frames.length === 1 && frames[0].url === ERROR_PAGE ? frames[0].id : undefined,
      errors: new Set(
        frames.filter((frame) => this.errorPageUrl(frame.url)).map((frame) => frame.id)
      ),
    };
  }

  setDebuggerLease(targetId, state) {
    const former = this.debuggerLeases.get(targetId);
    if (former?.state === state) return;
    clearTimeout(former?.timer);
    const entry = { state, loader: this.scope(targetId).loader };
    this.debuggerLeases.set(targetId, entry);
    if (state === 'suspended') {
      entry.timer = setTimeout(() => {
        if (this.debuggerLeases.get(targetId) === entry) this.setDebuggerLease(targetId, 'revoked');
      }, 5000);
      entry.timer.unref?.();
    }
  }

  replaceDebuggerLease(targetId, state) {
    const lease = this.debuggerLeases.get(targetId);
    if (lease && lease.state !== 'revoked') this.setDebuggerLease(targetId, state);
  }

  async placePrivateFrames(targetId, deadline) {
    const scope = this.scope(targetId);
    if (!this.extensionFrames || typeof this.privateFrames !== 'function') return;
    if (!(scope.remoteBackendOwners?.size ?? scope.remoteOwners.size)) {
      const group = this.aggregateParents.get(targetId);
      if (
        this.releasesGoneChild() &&
        scope.ownersReady &&
        group?.owners.size &&
        group.frame === scope.root &&
        group.loader === scope.loader
      ) {
        group.owners.clear();
        this.releaseEmptyAggregate(group);
      }
      return;
    }
    scope.privatePlaced = false;
    const revision = this.revisions.get(targetId);
    const loader = scope.loader;
    const owners = [...(scope.remoteBackendOwners?.keys() ?? [])];
    const placement = scope.sessionId;
    const groupAtRead = this.aggregateParents.get(targetId);
    const round = {};
    scope.aggregatePlacement = round;
    const retain = () => {
      if (
        this.scopes.get(targetId) !== scope ||
        scope.aggregatePlacement !== round ||
        scope.loader !== loader ||
        scope.sessionId !== placement
      )
        return;
      const group = this.aggregateGroup(targetId, placement);
      for (const id of owners) {
        if (group.owners.size >= REMEMBERED) group.full = true;
        else group.owners.add(id);
      }
      this.invalidateAggregate(group);
    };
    let list;
    let timer;
    try {
      list = await Promise.race([
        this.privateFrames(targetId),
        new Promise((resolve) => {
          timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
        }),
      ]);
    } catch {
    } finally {
      clearTimeout(timer);
    }
    if (
      this.revisions.get(targetId) !== revision ||
      scope.loader !== loader ||
      Date.now() >= deadline
    ) {
      retain();
      scope.privatePlacement = {
        outcome: 'suspended',
        framesRevision: list?.revision,
        tabRevision: revision,
      };
      return;
    }
    const frames = list?.frames;
    if (
      Array.isArray(frames) &&
      frames.some(
        (frame) =>
          frame?.kind === 'protected' || (frame?.kind === 'error' && frame.errorProtected === true)
      )
    ) {
      retain();
      scope.privateProtected = true;
      scope.privatePlaced = false;
      scope.privatePlacement = {
        outcome: 'suspended',
        framesRevision: list?.revision,
        tabRevision: revision,
      };
      this.replaceDebuggerLease(targetId, 'revoked');
      return;
    }
    if (!Array.isArray(frames) || !frames.every(ordinaryFrame)) {
      retain();
      scope.privatePlacement = {
        outcome: 'suspended',
        framesRevision: list?.revision,
        tabRevision: revision,
      };
      this.replaceDebuggerLease(targetId, 'suspended');
      return;
    }
    const rooted = this.privateFrameListRooted(list, frames, scope, loader);
    if (rooted) {
      scope.privateProtected = false;
      for (const owner of list.remoteOwners)
        this.recordOwner(scope, {
          ...scope.remoteBackendOwners.get(owner.backendNodeId),
          frameId: owner.frameId,
        });
    }
    if (!rooted) retain();
    else this.releasePlacedOwners(targetId, scope, placement, loader, groupAtRead, round, list);
    scope.privatePlaced = rooted;
    scope.privatePlacement = {
      outcome: rooted ? 'rooted' : 'suspended',
      framesRevision: list.revision,
      tabRevision: revision,
    };
    this.replaceDebuggerLease(targetId, rooted ? 'placed' : 'suspended');
  }

  privateFrameListRooted(list, frames, scope, loader) {
    const root = Array.isArray(frames) && frames.find((frame) => frame?.frameId === 0);
    const ids = new Set(Array.isArray(frames) ? frames.map((frame) => frame?.frameId) : []);
    const complete =
      list?.version === 2 &&
      Number.isSafeInteger(list.revision) &&
      root?.parentFrameId === -1 &&
      list.rootFrameId === scope.root &&
      typeof loader === 'string' &&
      loader &&
      list.rootLoaderId === loader &&
      frames.length === ids.size &&
      Array.isArray(list.localFrames) &&
      list.localFrames.length === scope.treeFrames.size &&
      new Set(list.localFrames).size === list.localFrames.length &&
      list.localFrames.every((id) => scope.treeFrames.has(id)) &&
      Array.isArray(list.remoteOwners) &&
      list.remoteOwners.length === scope.remoteBackendOwners.size &&
      new Set(list.remoteOwners.map((owner) => owner?.frameId)).size === list.remoteOwners.length &&
      new Set(list.remoteOwners.map((owner) => owner?.backendNodeId)).size ===
        list.remoteOwners.length &&
      list.remoteOwners.every(
        (owner) =>
          typeof owner?.frameId === 'string' &&
          owner.frameId &&
          !scope.treeFrames.has(owner.frameId) &&
          scope.remoteBackendOwners.has(owner.backendNodeId)
      ) &&
      list.localFrames.length + list.remoteOwners.length === frames.length &&
      this.relatedFrames(scope.frames).size <= frames.length &&
      frames.every((frame) => Number.isSafeInteger(frame.frameId) && ordinaryFrame(frame));
    return Boolean(complete && this.rootedPrivateFrames(frames));
  }

  releasePlacedOwners(targetId, scope, placement, loader, groupAtRead, round, list) {
    if (
      this.scopes.get(targetId) === scope &&
      scope.sessionId === placement &&
      scope.loader === loader
    ) {
      const group = this.aggregateParents.get(targetId);
      if (
        group &&
        group === groupAtRead &&
        scope.aggregatePlacement === round &&
        group.frame === scope.root &&
        group.loader === loader &&
        group.owners.size
      ) {
        if (this.releasesGoneChild()) {
          group.owners.clear();
          this.releaseEmptyAggregate(group);
        } else
          for (const owner of list.remoteOwners)
            if (group.owners.delete(owner.backendNodeId) && !group.owners.size)
              this.releaseEmptyAggregate(group);
      }
    }
  }

  rootedPrivateFrames(frames) {
    for (const frame of frames) {
      let current = frame;
      const seen = new Set();
      while (current?.frameId !== 0) {
        if (!current || seen.has(current.frameId)) return false;
        seen.add(current.frameId);
        current = frames.find((candidate) => candidate.frameId === current.parentFrameId);
      }
    }
    return true;
  }

  holding(targetId) {
    const nav = this.navs.get(targetId);
    return nav?.holds === true && !nav.failed;
  }

  pageLocked(targetId, seen = new Set(), priorRootSeal, reach) {
    if (seen.has(targetId)) return false;
    seen.add(targetId);
    if (this.ownOrigin(targetId) || isHeld(targetId)) return true;
    const scope = this.scopes.get(targetId);
    if (!scope) return false;
    if (
      (scope.ownersReady === false && !scope.treeFrames) ||
      scope.privateProtected ||
      scope.knownProtectedOwner
    )
      return true;
    const placed = reach ? this.placedChildren(targetId) : new Set();
    for (const id of placed) {
      if (reach === 'local' || this.provenErrorChild(id)) continue;
      if (
        !this.scopes.get(id).ready ||
        this.privateTarget({ ...this.targets.get(id), targetId: id }) ||
        this.pageLocked(id, seen, undefined, reach)
      )
        return true;
    }
    for (const [id, child] of this.targets) {
      if (
        child.type === 'iframe' &&
        !placed.has(id) &&
        !this.retiredTargets.has(id) &&
        child.parentId === targetId &&
        !scope.extensionOwners?.has(id) &&
        (this.ownOrigin(id) || this.privateTarget({ ...child, targetId: id }))
      )
        return true;
    }
    for (const id of this.localFrames(scope.frames, placed)) {
      if (scope.extensionOwners?.has(id)) continue;
      const seal = this.contentErrors.get(id);
      if (
        this.ownOrigin(id) ||
        this.hostLive(targetId, id) ||
        this.errorFrames.has(id) ||
        (seal && seal !== priorRootSeal) ||
        this.failedOriginReads.has(id) ||
        this.is.frame({
          id,
          targetId,
          loaderId: this.ownOrigins.get(id)?.loader,
          url: this.frames.get(id),
        })
      )
        return true;
    }
    for (const [id, child] of this.scopes) {
      if (
        child.parent === targetId &&
        !placed.has(id) &&
        !scope.extensionOwners?.has(id) &&
        this.pageLocked(id, seen)
      )
        return true;
    }
    return false;
  }

  placedChildren(targetId) {
    const placed = new Set();
    const tree = this.scopes.get(targetId)?.treeFrames;
    if (!tree) return placed;
    for (const [id, child] of this.scopes)
      if (
        child.parent === targetId &&
        !tree.has(id) &&
        !tree.has(child.root) &&
        this.targets.get(id)?.type === 'iframe' &&
        !this.retiredTargets.has(id) &&
        !this.navs.has(id) &&
        ![...this.sessions.values()].some((entry) => entry.targetId === id) &&
        child.sessionId !== undefined &&
        this.placements.get(child.sessionId) === id &&
        !this.gone.has(child.sessionId)
      )
        placed.add(id);
    return placed;
  }

  provenErrorChild(id) {
    const root = this.scopes.get(id)?.root ?? this.frameRoots.get(id) ?? id;
    return (
      !this.ownOrigin(id) &&
      this.frames.get(root) === ERROR_PAGE &&
      Boolean(this.errorRecord(id) ?? this.contentErrors.get(root))
    );
  }

  localFrames(roots, placed) {
    if (!placed.size) return this.relatedFrames(roots);
    const owned = new Set(placed);
    for (const id of placed) {
      const root = this.scopes.get(id)?.root;
      if (root !== undefined) owned.add(root);
    }
    const frames = new Set([...roots].filter((id) => !owned.has(id)));
    for (let size = 0; size !== frames.size; ) {
      size = frames.size;
      for (const [id, parent] of this.parents)
        if (frames.has(parent) && !owned.has(id)) frames.add(id);
    }
    return frames;
  }

  debuggerLocked(targetId, seen = new Set()) {
    if (seen.has(targetId)) return true;
    seen.add(targetId);
    const scope = this.scopes.get(targetId);
    if (!scope?.ready || !scope.ownersReady || this.pageLocked(targetId)) return true;
    if (this.extensionFrames && scope.remoteBackendOwners?.size && !scope.privatePlaced)
      return true;
    if (!scope.privatePlaced) {
      for (const frame of scope.remoteOwners) {
        if (scope.treeFrames?.has(frame)) continue;
        const child = this.scopes.get(this.frameTarget(frame));
        if (child?.parent !== targetId || child.root !== frame || !child.ready) return true;
      }
    }
    for (const [child, entry] of this.scopes)
      if (entry.parent === targetId && this.debuggerLocked(child, seen)) return true;
    return false;
  }

  invalidateParentPlacement(targetId) {
    const parentId = this.scopes.get(targetId)?.parent;
    if (!parentId) return;
    const parent = this.scopes.get(parentId);
    if (!parent?.privatePlaced) return;
    parent.privatePlaced = false;
    const lease = this.debuggerLeases.get(parentId);
    if (lease && lease.state !== 'revoked') this.setDebuggerLease(parentId, 'suspended');
    this.refresh(parentId);
  }

  remoteFrame(targetId, id) {
    const owner = this.frameTarget(id);
    if (owner !== undefined && owner !== targetId && this.targets.get(owner)?.type === 'iframe')
      return true;
    for (const [other, scope] of this.scopes)
      if (other !== targetId && this.targets.get(other)?.type === 'iframe' && scope.frames?.has(id))
        return true;
    return false;
  }

  locked(sessionId, method) {
    const targetId = this.scopeTarget(sessionId);
    return !targetId || this.pageLocked(targetId, undefined, undefined, readReach(method));
  }

  blankAdmission(message) {
    return (
      message?.method === 'Page.captureScreenshot' &&
      this.shots.has(requestKey(message)) &&
      !this.locked(message.sessionId, true)
    );
  }

  paintPlacementPending(sessionId) {
    if (!this.placementsPending.size) return false;
    const scopes = this.placementPromises(sessionId);
    return !scopes || [...scopes.keys()].some((id) => this.placementsPending.has(id));
  }

  aggregateDocument(target) {
    const scope = this.scopes.get(target);
    const frame = this.frameRoots.get(target) ?? scope?.root;
    return {
      frame,
      loader:
        this.ownOrigins.get(frame)?.loader ??
        this.frameLoaders.get(frame) ??
        scope?.bindingLoaders?.get(frame),
    };
  }

  aggregateGroup(target, outer) {
    let group = this.aggregateParents.get(target);
    if (group) return group;
    group = {
      ...this.aggregateDocument(target),
      target,
      edges: new Map(),
      owners: new Set(),
      ancestry: new Map(),
    };
    this.aggregateParents.set(target, group);
    let id = target;
    while (id && !group.ancestry.has(id)) {
      group.ancestry.set(id, { ...this.aggregateDocument(id), guardian: this.navs.get(id) });
      const groups = this.aggregateBranches.get(id) ?? new Set();
      this.aggregateBranches.set(id, groups.add(group));
      outer = this.sessions.get(outer)?.parent;
      id = this.scopeTarget(outer) ?? this.scopes.get(id)?.parent;
    }
    return group;
  }

  unindexAggregate(group, id) {
    const branch = this.aggregateBranches.get(id);
    if (branch?.delete(group) && !branch.size) this.aggregateBranches.delete(id);
    group.ancestry.delete(id);
  }

  releaseEmptyAggregate(group) {
    if (
      !group ||
      group.full ||
      group.edges.size ||
      group.owners.size ||
      this.aggregateParents.get(group.target) !== group
    )
      return;
    this.aggregateParents.delete(group.target);
    for (const id of group.ancestry.keys()) this.unindexAggregate(group, id);
  }

  endAggregateDocument(session, frame) {
    const nav = this.navSessions.get(session);
    if (
      !nav ||
      nav.session !== session ||
      nav.retired ||
      nav.failed ||
      this.navs.get(nav.targetId) !== nav ||
      !frame?.id ||
      !frame.loaderId ||
      this.gone.has(session)
    )
      return;
    const groups = this.aggregateBranches.get(nav.targetId);
    if (!groups) return;
    for (const group of groups) {
      const old = group.ancestry.get(nav.targetId);
      if (
        old.guardian !== nav ||
        !old.frame ||
        old.frame !== frame.id ||
        !old.loader ||
        old.loader === frame.loaderId
      )
        continue;
      let expired = false;
      for (const id of group.ancestry.keys()) {
        expired ||= id === nav.targetId;
        if (!expired) continue;
        this.unindexAggregate(group, id);
      }
      if (group.target !== nav.targetId || this.aggregateParents.get(group.target) !== group)
        continue;
      this.aggregateParents.delete(group.target);
      for (const edge of group.edges.values()) this.unlinkAggregateEdge(edge);
    }
  }

  acquireAggregate(message, parent, info, transient, cause, sessionKey) {
    const outer = message.sessionId,
      session = message.params.sessionId;
    if (!session || info.type !== 'iframe' || message.id !== undefined) return;
    const target = info.targetId,
      owner = this.scopeTarget(outer);
    const privateParent =
      this.placements.get(outer) === owner && this.scopes.get(owner)?.sessionId === outer;
    if (
      !owner ||
      (!privateParent && (!parent?.published || !this.publishing(outer, owner, parent))) ||
      (info.parentId && info.parentId !== owner)
    )
      return;
    const scope = this.scopes.get(owner);
    if (scope?.extensionOwners?.has(target)) return;
    const previous = this.aggregateParents.get(owner);
    const key = JSON.stringify([outer, session, target]);
    const old = previous?.edges.get(key);
    const edge = {
      parent,
      outer,
      session,
      target,
      owner,
      key,
      ...this.aggregateDocument(owner),
      parentFrame: info.parentFrameId ?? parent?.frameId ?? scope?.root,
      guardian: this.navs.get(owner),
      transient,
      required:
        !!old?.required ||
        !!cause ||
        !info.url ||
        this.failedProof.has(target) ||
        this.proofNeeded.has(target),
    };
    edge.parentLoader =
      edge.parentFrame === edge.frame ? edge.loader : this.frameLoaders.get(edge.parentFrame);
    message[AGGREGATE_EDGE] = edge;
    if (this.removalKeys) {
      edge.targetKey = this.removalKey('frame:' + target);
      edge.sessionKey = sessionKey;
      edge.parentPage = edge.guardian?.pageSubscription;
    }
    this.requireAggregate(edge, !!cause && !this.retiredTargets.has(target));
    return edge;
  }

  requireAggregate(edge, followedByProofScan) {
    const group = this.aggregateGroup(edge.owner, edge.outer);
    const old = group.edges.get(edge.key);
    if (old !== edge) {
      if (edge.group) return;
      edge.group = group;
      if (!old && group.edges.size >= REMEMBERED) {
        group.full = true;
        this.invalidateAggregate(group);
        return;
      }
      const peers = this.aggregateByChild.get(edge.target) ?? new Set();
      if (old) {
        edge.replaced = true;
        edge.formerGuardian = this.navs.get(edge.target);
        edge.formerEntry = this.sessions.get(edge.session);
        this.unlinkAggregateEdge(old);
      }
      this.aggregateByChild.set(edge.target, peers.add(edge));
      group.edges.set(edge.key, edge);
    }
    edge.placed = undefined;
    if (edge.required) this.invalidateAggregate(group, !followedByProofScan);
  }

  invalidateAggregate(group, scan = true) {
    for (const id of group.ancestry.keys()) {
      const scope = this.scopes.get(id);
      if (scope) scope.aggregateVersion = {};
    }
    if (scan) this.stopCasts();
  }

  aggregateEventLost(message, source) {
    if (!aggregateEvents.has(message.method)) return false;
    const scope = this.scopes.get(this.scopeTarget(message.sessionId));
    return (
      this.aggregateTaint.has(source) ||
      this.aggregateArrivals.get(source) !== scope?.aggregateVersion ||
      this.aggregateBlocked(
        message.sessionId,
        message.method === 'Page.screencastFrame' &&
          this.privateCompositeCasts.get(message.sessionId),
        false,
        undefined,
        this.castLeased(message)
      )
    );
  }

  unlinkAggregateEdge(edge) {
    const group = edge.group;
    if (group?.edges.get(edge.key) !== edge) return;
    edge.retired = true;
    group.edges.delete(edge.key);
    const peers = this.aggregateByChild.get(edge.target);
    if (peers?.delete(edge) && !peers.size) this.aggregateByChild.delete(edge.target);
    const entry = this.sessions.get(edge.session);
    if (entry?.acceptedAggregate === edge) delete entry.acceptedAggregate;
    if (entry?.publishedAggregate === edge) delete entry.publishedAggregate;
    delete edge.group;
    return group;
  }

  releasesGoneChild() {
    return this.route === 'link' || (this.route === 'extension' && !this.framesLease);
  }

  endAggregateEdge(edge, gone = false, detachedTarget) {
    if (!edge.retired && detachedTarget && detachedTarget === edge.target)
      edge.detachedFromOwner = true;
    edge.retired = true;
    if (gone && edge.required && this.framesLease) edge.gone = true;
    if (!edge.required || (gone && this.releasesGoneChild()))
      this.releaseEmptyAggregate(this.unlinkAggregateEdge(edge));
  }

  aggregateParentFrame(edge) {
    return (
      !!edge.parentLoader &&
      (edge.parentFrame === edge.frame ||
        (this.scopes.get(edge.owner)?.treeFrames?.has(edge.parentFrame) &&
          this.frameLoaders.get(edge.parentFrame) === edge.parentLoader))
    );
  }

  placementGeneration(id) {
    return this.revisions.get(id)?.placement;
  }

  currentAggregate(edge) {
    const p = edge.placed;
    if (p?.shared) return this.sharedDocumentCurrent(p.shared);
    return this.currentPublishedAggregate(edge, p);
  }

  checkPlacedDocument(target, tree) {
    const peers = this.aggregateByChild.get(target);
    if (!peers) return;
    const root = tree?.frame;
    const scope = this.scopes.get(target);
    if (scope) {
      const prior = scope.placementDocument;
      const observed = root && {
        frame: root.id,
        loader: root.loaderId,
        url: documentLocation(root),
        origin: root.securityOrigin,
        failed: root.unreachableUrl ?? root.unreachableURL,
      };
      if (!prior || !observed || Object.keys(observed).some((key) => prior[key] !== observed[key]))
        scope.placementDocument = observed;
    }
    let lost = false;
    for (const edge of peers) {
      const p = edge.placed;
      if (!p) continue;
      const loader = p.shared ? p.shared.commit.loader : p.doc.loaderId;
      const url = p.shared ? p.shared.commit.url : p.url;
      const frame = p.shared ? p.shared.commit.id : p.doc.frameId;
      if (
        root?.id === frame &&
        root.parentId === edge.parentFrame &&
        root.loaderId === loader &&
        documentLocation(root) === url &&
        root.securityOrigin === URL.parse(url)?.origin &&
        root.unreachableUrl === undefined &&
        root.unreachableURL === undefined &&
        !this.protectedFrame(root)
      )
        continue;
      if (
        p.shared &&
        root?.id === frame &&
        root.parentId === edge.parentFrame &&
        root.loaderId === undefined &&
        documentLocation(root) === url &&
        root.securityOrigin === URL.parse(url)?.origin &&
        root.unreachableUrl === undefined &&
        root.unreachableURL === undefined &&
        !this.protectedFrame(root)
      ) {
        p.shared.gaps = {};
        continue;
      }
      edge.placed = undefined;
      if (p.shared) p.shared.lost = true;
      lost = true;
    }
    if (lost) this.stopCasts();
  }

  currentPublishedAggregate(edge, p) {
    const doc = this.aggregateDocument(edge.owner);
    return (
      !!p &&
      !edge.retired &&
      this.placementGeneration(edge.target) === p.generation &&
      edge.frame === doc.frame &&
      edge.loader === doc.loader &&
      this.aggregateParentFrame(edge) &&
      !edge.guardian.failed &&
      !edge.guardian.retired &&
      this.navSessions.get(edge.guardian.session) === edge.guardian &&
      this.navs.get(edge.owner) === edge.guardian &&
      this.publishing(edge.outer, edge.owner, edge.parent) &&
      p.entry.published &&
      this.published.has(edge.session) &&
      this.sessions.get(edge.session) === p.entry &&
      this.publishing(edge.session, edge.target, p.entry) &&
      this.navs.get(edge.target) === p.nav &&
      !p.nav.failed &&
      !p.nav.retired &&
      !this.gone.has(p.guardian) &&
      p.nav.session === p.guardian &&
      this.navSessions.get(p.guardian) === p.nav &&
      this.proofEpoch.get(edge.target) === p.epoch &&
      !this.failedProof.has(edge.target) &&
      !this.ownOrigin(edge.target) &&
      !this.relatedHeld(edge.target) &&
      !this.targets.get(edge.target)?.guarded &&
      this.sameWorldDocument(edge.session, p.doc) &&
      this.frames.get(p.doc.frameId) === p.url &&
      !this.pageLocked(edge.target)
    );
  }

  aggregateParentCurrent(edge) {
    const parent = this.aggregateDocument(edge.owner);
    return Boolean(
      edge.loader &&
        edge.loader === parent.loader &&
        edge.frame === parent.frame &&
        this.aggregateParentFrame(edge) &&
        edge.guardian &&
        this.navs.get(edge.owner) === edge.guardian &&
        !edge.guardian.retired &&
        !edge.guardian.failed &&
        this.navSessions.get(edge.guardian.session) === edge.guardian &&
        this.publishing(edge.outer, edge.owner, edge.parent)
    );
  }

  publishedChildProof(session, target, entry) {
    const edge = entry.publishedAggregate;
    if (
      !edge?.required ||
      this.currentAggregate(edge) ||
      edge.session !== session ||
      edge.target !== target
    )
      return;
    const commit = this.proofCommits.get(target);
    const nav = commit?.guardian;
    if (!nav || !commit.loader) return;
    const guardian = nav.session;
    const outerGuardian = edge.guardian?.session;
    const parentRevision = this.revisions.get(edge.owner);
    const parentEpoch = this.proofEpoch.get(edge.owner);
    const generation = this.placementGeneration(target);
    const doc = { targetId: target, frameId: commit.id, loaderId: commit.loader };
    const current = () =>
      entry.publishedAggregate === edge &&
      !edge.retired &&
      this.aggregateParents.get(edge.owner) === edge.group &&
      edge.group.edges.get(edge.key) === edge &&
      entry.published &&
      this.published.has(session) &&
      entry.parent === edge.outer &&
      this.publishing(session, target, entry) &&
      !this.quarantined.has(session) &&
      !this.retiredTargets.has(target) &&
      this.aggregateParentCurrent(edge) &&
      edge.parent.published &&
      this.published.has(edge.outer) &&
      edge.guardian.session === outerGuardian &&
      !this.gone.has(outerGuardian) &&
      !this.detachedSessions.has(outerGuardian) &&
      this.revisions.get(edge.owner) === parentRevision &&
      this.proofEpoch.get(edge.owner) === parentEpoch &&
      this.placementGeneration(target) === generation &&
      this.proofCommits.get(target) === commit &&
      commit.epoch === this.proofEpoch.get(target) &&
      this.navs.get(target) === nav &&
      nav.admitted &&
      !nav.failed &&
      !nav.retired &&
      nav.session === guardian &&
      guardian !== session &&
      this.navSessions.get(guardian) === nav &&
      this.privateSessions.has(guardian) &&
      !this.gone.has(guardian) &&
      !this.detachedSessions.has(guardian) &&
      entry.frameId === doc.frameId &&
      this.sameWorldDocument(session, doc);
    if (current()) return { aggregate: edge, entry, commit, guardianSession: guardian, current };
  }

  placeAggregate(edge, witness, entry, epoch) {
    if (
      !edge?.parent ||
      !edge.required ||
      !edge.group ||
      edge.group.edges.get(edge.key) !== edge ||
      edge.retired ||
      this.sessions.get(edge.session) !== entry ||
      entry?.parent !== edge.outer ||
      this.proofEpoch.get(edge.target) !== epoch
    )
      return;
    const { read, root, childGuardian: g } = witness;
    if (edge.replaced && (g?.nav === edge.formerGuardian || entry === edge.formerEntry)) return;
    if (
      (witness.commit
        ? !witness.current() || g?.session !== witness.guardianSession
        : !this.aggregateParentCurrent(edge)) ||
      read?.targetId !== edge.target ||
      read.type !== 'iframe' ||
      read.parentId !== edge.owner ||
      (read.parentFrameId && read.parentFrameId !== edge.parentFrame) ||
      this.placementGeneration(edge.target) !== witness.revision?.placement ||
      !root?.loaderId ||
      !root.id ||
      !g?.root ||
      g.session === edge.session ||
      !this.privateSessions.has(g.session) ||
      this.navs.get(edge.target) !== g.nav ||
      this.navSessions.get(g.session) !== g.nav ||
      g.nav.retired ||
      g.nav.failed ||
      !this.sameDocumentOrdinary(root.url) ||
      (read.url && read.url !== root.url) ||
      this.privateInfo(read) ||
      ![root, g.root].every(
        (f) =>
          f.id === entry.frameId &&
          f.id === root.id &&
          f.parentId === edge.parentFrame &&
          f.loaderId === root.loaderId &&
          documentLocation(f) === root.url &&
          f.securityOrigin === URL.parse(root.url)?.origin &&
          f.unreachableUrl === undefined &&
          f.unreachableURL === undefined &&
          !this.protectedFrame(f)
      )
    )
      return;
    const commit = this.proofCommits.get(edge.target);
    if (
      (witness.commit || edge.replaced || !edge.transient || epoch !== edge.transientEpoch) &&
      !(
        commit &&
        commit.guardian === g.nav &&
        commit.epoch === epoch &&
        commit.id === root.id &&
        commit.loader === root.loaderId &&
        commit.url === this.framed(root)
      )
    )
      return;
    edge.placed = {
      entry,
      generation: this.placementGeneration(edge.target),
      nav: g.nav,
      guardian: g.session,
      epoch,
      url: root.url,
      doc: { targetId: edge.target, frameId: root.id, loaderId: root.loaderId },
    };
    if (this.removalKeys && read.parentFrameId === edge.parentFrame) this.rememberRemoval(edge);
  }

  forgetPageSubscription(nav) {
    if (nav) delete nav.pageSubscription;
  }

  removalKey(id) {
    const keys = this.removalKeys;
    if (!keys) return;
    if (keys.size >= TURNS_KEPT * 2) {
      this.removalKeys = undefined;
      return;
    }
    const key = keys.has(id) ? null : {};
    keys.set(id, key);
    return key;
  }

  uniqueRemoval(edge) {
    const peers = this.aggregateByChild.get(edge.target);
    return (
      edge.targetKey &&
      edge.sessionKey &&
      !edge.replaced &&
      !edge.retired &&
      peers?.size === 1 &&
      peers.has(edge) &&
      this.removalKeys?.get('frame:' + edge.target) === edge.targetKey &&
      this.removalKeys.get('session:' + edge.session) === edge.sessionKey
    );
  }

  rememberRemoval(edge) {
    const p = edge.placed,
      nav = edge.guardian,
      scope = this.scopes.get(edge.owner);
    const page = nav?.pageSubscription;
    if (
      !page ||
      page !== edge.parentPage ||
      !this.uniqueRemoval(edge) ||
      edge.frame !== edge.parentFrame ||
      p.doc.frameId !== edge.target ||
      !p.nav.pageSubscription ||
      p.nav.pageSubscription.session !== p.guardian ||
      p.guardian === page.session ||
      edge.session === page.session ||
      edge.outer === page.session ||
      nav.session !== page.session ||
      !scope?.ready ||
      !scope.ownersReady ||
      scope.sessionId !== page.session ||
      scope.root !== edge.frame ||
      scope.loader !== edge.loader ||
      !scope.treeFrames?.has(edge.frame) ||
      !scope.remoteOwners.has(edge.target) ||
      scope.treeFrames.has(edge.target)
    )
      return;
    p.removal = {
      page,
      scope,
      owners: scope.remoteOwners,
      childPage: p.nav.pageSubscription,
      parentEpoch: this.proofEpoch.get(edge.owner),
      parentRevision: this.revisions.get(edge.owner),
      childRevision: this.revisions.get(edge.target),
    };
  }

  placedRemoval(message) {
    const { method, sessionId, params } = message;
    if (
      !this.removalKeys ||
      method !== 'Page.frameDetached' ||
      message.id !== undefined ||
      params?.reason !== 'remove' ||
      !sessionId ||
      !params.frameId
    )
      return;
    const parent = this.navSessions.get(sessionId),
      group = this.aggregateParents.get(parent?.targetId);
    const peers = this.aggregateByChild.get(params.frameId);
    if (
      !parent?.admitted ||
      parent.retired ||
      parent.failed ||
      !group ||
      group.full ||
      peers?.size !== 1
    )
      return;
    const edge = peers.values().next().value,
      p = edge.placed,
      witness = p?.removal;
    if (
      !witness ||
      !edge.required ||
      !this.uniqueRemoval(edge) ||
      edge.group !== group ||
      group.edges.get(edge.key) !== edge ||
      edge.guardian !== parent ||
      witness.page !== parent.pageSubscription ||
      witness.page.session !== sessionId ||
      parent.session !== sessionId ||
      !this.privateSessions.has(sessionId) ||
      this.gone.has(sessionId) ||
      this.detachedSessions.has(sessionId) ||
      edge.parent !== this.sessions.get(edge.outer) ||
      !edge.parent?.published ||
      !this.published.has(edge.outer) ||
      this.quarantined.has(edge.outer) ||
      this.quarantined.has(edge.session) ||
      !this.aggregateParentCurrent(edge) ||
      p.entry.publishedAggregate !== edge ||
      p.doc.frameId !== params.frameId ||
      p.nav.pageSubscription !== witness.childPage ||
      this.retiredTargets.has(edge.target) ||
      this.retiredTargets.has(edge.owner) ||
      this.ownOrigin(edge.owner) ||
      this.relatedHeld(edge.owner) ||
      this.rootSealed(edge.outer) ||
      this.failedProof.has(edge.owner) ||
      this.targets.get(edge.owner)?.guarded ||
      this.proofEpoch.get(edge.owner) !== witness.parentEpoch ||
      this.revisions.get(edge.owner) !== witness.parentRevision ||
      this.revisions.get(edge.target) !== witness.childRevision ||
      !this.currentAggregate(edge) ||
      this.scopes.get(edge.owner) !== witness.scope ||
      witness.scope.sessionId !== sessionId ||
      !witness.scope.ready ||
      witness.scope.remoteOwners !== witness.owners ||
      !witness.owners.has(edge.target) ||
      witness.scope.treeFrames.has(edge.target)
    )
      return;
    const claim = { edge, p, group, witness };
    this.removalTurn = claim;
    edge.retired = true;
    this.invalidateAggregate(group);
    return claim;
  }

  finishPlacedRemoval(claim) {
    if (this.removalTurn !== claim) return;
    this.removalTurn = undefined;
    const { edge, p, group, witness } = claim;
    if (
      this.closed ||
      this.closing ||
      edge.placed !== p ||
      group.full ||
      this.aggregateParents.get(edge.owner) !== group ||
      group.edges.get(edge.key) !== edge ||
      edge.guardian.pageSubscription !== witness.page ||
      edge.guardian.session !== witness.page.session ||
      this.relatedHeld(edge.target) ||
      this.relatedHeld(edge.owner) ||
      this.proofEpoch.get(edge.target) !== p.epoch ||
      this.proofEpoch.get(edge.owner) !== witness.parentEpoch ||
      !this.retiredTargets.has(edge.target) ||
      !this.aggregateParentCurrent(edge)
    )
      return;
    this.releaseEmptyAggregate(this.unlinkAggregateEdge(edge));
  }

  onlyPrivatePlacement(target, session, outer) {
    if (
      this.sessions.has(outer) ||
      session === outer ||
      this.privateSessions.has(session) ||
      this.navSessions.has(session) ||
      this.sessions.has(session) ||
      this.published.has(session) ||
      this.clientAttachPending(target)
    )
      return false;
    for (const entry of this.sessions.values()) if (entry.targetId === target) return false;
    return true;
  }

  privateScopeCurrent(id, session, scope, loader, epoch, revision) {
    return (
      typeof loader === 'string' &&
      !!loader &&
      this.scopes.get(id) === scope &&
      this.placements.get(session) === id &&
      scope.sessionId === session &&
      scope.loader === loader &&
      scope.bindingLoaders?.get(scope.root) === loader &&
      this.aggregateDocument(id).loader === loader &&
      this.revisions.get(id) === revision &&
      this.proofEpoch.get(id) === epoch &&
      !this.gone.has(session) &&
      !this.detachedSessions.has(session) &&
      !this.retiredTargets.has(id) &&
      !this.failedProof.has(id) &&
      !this.proofNeeded.has(id) &&
      !this.ownOrigin(id) &&
      !this.relatedHeld(id) &&
      !this.targets.get(id)?.guarded &&
      !this.pageLocked(id)
    );
  }

  privateEdgeCurrent(edge, pin) {
    const { owner, target, outer, session, guardian } = edge;
    const peers = this.aggregateByChild.get(target);
    return (
      !this.closed &&
      !this.closing &&
      !edge.parent &&
      !edge.replaced &&
      !edge.retired &&
      this.aggregateParents.get(owner) === edge.group &&
      edge.group?.edges.get(edge.key) === edge &&
      peers?.size === 1 &&
      peers.has(edge) &&
      pin.entry.published &&
      this.published.has(pin.caller) &&
      this.publishing(pin.caller, owner, pin.entry) &&
      !this.quarantined.has(pin.caller) &&
      guardian === this.navs.get(owner) &&
      guardian === this.navSessions.get(outer) &&
      guardian?.admitted &&
      guardian.session === outer &&
      this.privateSessions.has(outer) &&
      !guardian.failed &&
      !guardian.retired &&
      pin.parentScope.aggregateVersion === pin.version &&
      pin.parentScope.root === edge.frame &&
      edge.frame === edge.parentFrame &&
      pin.childScope.parent === owner &&
      pin.childScope.root === target &&
      this.onlyPrivatePlacement(target, session, outer) &&
      (!pin.url || this.frames.get(target) === pin.url) &&
      this.privateScopeCurrent(
        owner,
        outer,
        pin.parentScope,
        edge.loader,
        pin.ownerEpoch,
        pin.ownerRevision
      ) &&
      this.privateScopeCurrent(
        target,
        session,
        pin.childScope,
        pin.loader,
        pin.childEpoch,
        pin.childRevision
      )
    );
  }

  privateEdgePin(edge, caller, entry, parentScope) {
    const { owner, target } = edge;
    const childScope = this.scopes.get(target);
    if (owner !== entry.targetId || !childScope || edge.parent || !edge.guardian) return;
    const pin = {
      caller,
      entry,
      parentScope,
      childScope,
      loader: childScope.loader,
      ownerEpoch: this.proofEpoch.get(owner),
      childEpoch: this.proofEpoch.get(target),
      ownerRevision: this.revisions.get(owner),
      childRevision: this.revisions.get(target),
      parentWait: this.placementsPending.get(owner),
      childWait: this.placementsPending.get(target),
      version: parentScope.aggregateVersion,
    };
    if (this.privateEdgeCurrent(edge, pin)) return pin;
  }

  beginComposite(message) {
    if (!this.aggregateDenied(message)) return true;
    const plan = this.privateCompositePlan(message);
    if (!plan) return this.leaseCandidate(message);
    this.privateCompositeReads.set(message, plan);
    return true;
  }

  privateCompositePlan(message) {
    const caller = message.sessionId,
      entry = this.sessions.get(caller),
      owner = entry?.targetId;
    const scope = this.scopes.get(owner),
      branch = this.aggregateBranches.get(owner);
    if (
      !entry ||
      !scope ||
      !branch ||
      this.aggregateTaint.has(message) ||
      !aggregateMethods.has(message.method) ||
      this.unplacedRemoteOwner(caller)
    )
      return;
    const pins = new Map(),
      documents = new Map();
    for (const group of branch) {
      if (group.full || group.owners.size) return;
      for (const edge of group.edges.values()) {
        if (!edge.required || this.currentAggregate(edge)) continue;
        const pin = this.privateEdgePin(edge, caller, entry, scope);
        if (pin) pins.set(edge, pin);
        else if (!documents.has(edge.target)) {
          const picture = this.attachedPicture(message, branch, edge);
          const shared = this.sharedDocumentPin(edge, caller, picture);
          if (!shared) return;
          documents.set(edge.target, shared);
        }
      }
    }
    if (pins.size || documents.size) return { pins, documents };
  }

  attachedPicture(message, branch, first) {
    const { method, sessionId: caller } = message;
    if (
      method !== 'Page.captureScreenshot' ||
      (this.route !== 'devtools' && this.route !== 'extension') ||
      this.privateFrames ||
      branch.size !== 1 ||
      first.group.edges.size !== 3
    )
      return;
    const peers = [...first.group.edges.values()];
    if (peers.some((e) => e.target !== first.target || e.frame !== e.parentFrame)) return;
    const retired = peers.find((e) => e.retired && e.required && e.outer === caller),
      issued = peers.find((e) => !e.retired && e.parent && e.outer === caller),
      placement = peers.find((e) => !e.retired && !e.parent && e.required);
    const seen = this.scopes.get(first.target)?.placementDocument;
    if (
      !retired?.detachedFromOwner ||
      !issued ||
      !placement ||
      !seen?.loader ||
      !httpLocation(seen.url)
    )
      return;
    return {
      retired,
      issued,
      command: message,
      document: { id: seen.frame, loader: seen.loader, url: seen.url },
      epoch: this.proofEpoch.get(first.target),
      version: this.documentVersion,
    };
  }

  sharedDocumentPin(first, caller, picture) {
    const { target, owner, guardian } = first;
    const commit = this.proofCommits.get(target),
      nav = this.navs.get(target);
    const entry = this.sessions.get(caller);
    if (!nav || !(commit || picture) || !entry || !guardian) return;
    const pin = {
      target,
      owner,
      guardian,
      nav,
      commit,
      picture,
      document: commit ?? picture.document,
      caller,
      entry,
      first,
      version: this.scopes.get(owner)?.aggregateVersion,
      scope: this.scopes.get(target),
      parent: this.scopes.get(owner),
      generation: this.placementGeneration(target),
      replyGeneration: this.revisions.get(target)?.replyPlacement,
      observed: this.scopes.get(target)?.placementDocument,
      parentRevision: this.revisions.get(owner),
      parentEpoch: this.proofEpoch.get(owner),
      members: new Map(),
    };
    for (const edge of this.aggregateByChild.get(target)) {
      if (
        edge.owner !== owner ||
        edge.group !== first.group ||
        edge.guardian !== guardian ||
        edge.frame !== first.frame ||
        edge.loader !== first.loader ||
        edge.parentFrame !== first.parentFrame ||
        (!edge.required && edge !== picture?.issued) ||
        edge.replaced ||
        (edge.retired && edge !== picture?.retired)
      )
        return;
      pin.members.set(edge, edge.parent && this.sessions.get(edge.session));
    }
    const edges = [...pin.members.keys()];
    if (!edges.some((edge) => edge.parent) || !edges.some((edge) => !edge.parent || edge.placed))
      return;
    if (this.sharedDocumentCurrent(pin)) return pin;
  }

  matchingChildEvidence(pin, checking) {
    const { scope, target, document: doc, commit } = pin;
    const now = this.proofCommits.get(target),
      seen = scope?.placementDocument;
    const matching = (loader) => loader === doc.loader || (checking && loader === undefined);
    const sameCommit =
      !now ||
      (commit &&
        now.guardian === commit.guardian &&
        now.epoch === commit.epoch &&
        now.id === commit.id &&
        now.loader === commit.loader &&
        now.url === commit.url);
    return (
      (now === commit || (checking && sameCommit)) &&
      (seen === pin.observed || checking) &&
      seen?.frame === doc.id &&
      matching(seen.loader) &&
      seen.url === doc.url &&
      seen.origin === URL.parse(doc.url)?.origin &&
      seen.failed === undefined &&
      matching(scope.loader) &&
      matching(scope.bindingLoaders?.get(doc.id))
    );
  }

  pictureCurrent({ picture, target, owner, caller, parent, first, members }) {
    return (
      this.pictureVersionCurrent(picture, first) &&
      this.proofEpoch.get(target) === picture.epoch &&
      first.group?.edges.size === members.size &&
      this.aggregateBranches.get(owner)?.size === 1 &&
      !this.pageLocked(owner) &&
      !this.paintPlacementPending(caller) &&
      parent?.ready &&
      parent.ownersReady &&
      parent.root === first.frame &&
      parent.loader === first.loader &&
      !this.clientAttachPending(owner) &&
      ![...this.sessions].some(
        ([sid, peer]) => peer.targetId === target && sid !== picture.issued.session
      )
    );
  }

  pictureVersionCurrent(picture, first) {
    const version = picture.version;
    if (version === this.documentVersion) return true;
    const commit = this.picturePageCommit;
    return (
      commit?.from === version &&
      commit.to === this.documentVersion &&
      commit.target !== first.owner &&
      commit.target !== first.frame &&
      commit.target !== first.target
    );
  }

  sharedDocumentCurrent(pin, checking = false) {
    const { target, owner, guardian, nav, caller, entry, scope, parent } = pin;
    const { picture, document: doc } = pin;
    const peers = this.aggregateByChild.get(target);
    if (
      pin.lost ||
      (checking && [...pin.members.keys()].some((edge) => edge.placed?.shared !== pin)) ||
      this.closed ||
      this.closing ||
      !peers ||
      peers.size !== pin.members.size ||
      (checking
        ? this.revisions.get(target)?.replyPlacement !== pin.replyGeneration
        : this.placementGeneration(target) !== pin.generation) ||
      !this.sharedParentRevision(pin) ||
      this.proofEpoch.get(owner) !== pin.parentEpoch ||
      !entry.published ||
      !this.published.has(caller) ||
      !this.publishing(caller, owner, entry) ||
      this.quarantined.has(caller) ||
      !this.matchingChildEvidence(pin, checking) ||
      (pin.commit &&
        (pin.commit.guardian !== nav || pin.commit.epoch !== this.proofEpoch.get(target))) ||
      (picture && (checking || !this.pictureCurrent(pin))) ||
      this.navs.get(target) !== nav ||
      !nav.admitted ||
      nav.failed ||
      nav.retired ||
      this.navSessions.get(nav.session) !== nav ||
      !this.privateSessions.has(nav.session) ||
      this.gone.has(nav.session) ||
      this.detachedSessions.has(nav.session) ||
      this.navs.get(owner) !== guardian ||
      !guardian.admitted ||
      guardian.failed ||
      guardian.retired ||
      this.navSessions.get(guardian.session) !== guardian ||
      !this.privateSessions.has(guardian.session) ||
      this.gone.has(guardian.session) ||
      this.detachedSessions.has(guardian.session) ||
      !scope ||
      !parent ||
      scope !== this.scopes.get(target) ||
      parent !== this.scopes.get(owner) ||
      parent.aggregateVersion !== pin.version ||
      this.retiredTargets.has(owner) ||
      this.pendingTarget(owner) ||
      !scope.setup ||
      ((!scope.ready || scope.pending) && !(checking && this.placementsPending.has(target))) ||
      scope.failed ||
      !scope.ownersReady ||
      !this.sameDocumentOrdinary(doc.url) ||
      !doc.loader ||
      doc.id !== target ||
      scope.root !== doc.id ||
      scope.parent !== owner ||
      this.frames.get(doc.id) !== doc.url ||
      this.targets.get(target)?.url !== doc.url ||
      this.clientAttachPending(target) ||
      this.pendingTarget(target) ||
      this.retiredTargets.has(target) ||
      this.failedProof.has(target) ||
      (!picture && this.proofNeeded.has(target)) ||
      this.relatedHeld(target) ||
      this.pageLocked(target) ||
      this.targets.get(target)?.guarded ||
      this.ownOrigin(owner) ||
      this.relatedHeld(owner) ||
      this.failedProof.has(owner)
    )
      return false;
    return this.sharedMembersCurrent(pin, peers);
  }

  sharedParentRevision(pin) {
    const latest = this.revisions.get(pin.owner);
    return (
      latest === pin.parentRevision ||
      (pin.picture?.backend !== undefined &&
        pin.parentRevision?.token !== undefined &&
        latest?.parentTitleFrom === pin.parentRevision.token &&
        this.privateCompositeReads.get(pin.picture.command)?.sent === true)
    );
  }

  sharedMembersCurrent(pin, peers) {
    const { owner, nav, caller, entry, target, guardian, picture, document: doc } = pin;
    const parentDoc = this.aggregateDocument(owner);
    for (const [edge, issued] of pin.members) {
      if (
        !peers.has(edge) ||
        edge.group?.edges.get(edge.key) !== edge ||
        this.aggregateParents.get(owner) !== edge.group ||
        edge.frame !== parentDoc.frame ||
        !edge.loader ||
        edge.loader !== parentDoc.loader ||
        !this.aggregateParentFrame(edge) ||
        this.parents.get(doc.id) !== edge.parentFrame ||
        edge.session === nav.session
      )
        return false;
      if (edge === picture?.retired) {
        if (
          !edge.retired ||
          edge.parent !== entry ||
          this.sessions.has(edge.session) ||
          this.placements.has(edge.session) ||
          this.privateSessions.has(edge.session)
        )
          return false;
        continue;
      }
      if (
        edge.retired ||
        this.gone.has(edge.session) ||
        this.detachedSessions.has(edge.session) ||
        this.quarantined.has(edge.session)
      )
        return false;
      if (edge.parent) {
        if (
          !issued ||
          edge.outer !== caller ||
          edge.parent !== entry ||
          !issued.published ||
          issued.publishedAggregate !== edge ||
          !this.published.has(edge.session) ||
          !this.publishing(edge.session, target, issued) ||
          issued.parent !== caller ||
          issued.frameId !== doc.id ||
          !this.sameWorldDocument(edge.session, {
            targetId: target,
            frameId: doc.id,
            loaderId: doc.loader,
          })
        )
          return false;
      } else if (
        edge.outer !== guardian.session ||
        this.placements.get(edge.session) !== target ||
        this.sessions.has(edge.session) ||
        this.privateSessions.has(edge.session) ||
        this.navSessions.has(edge.session)
      )
        return false;
    }
    return true;
  }

  async proveSharedDocument(message, pin, deadline, checking = false) {
    const current = () =>
      this.owns(message) &&
      !this.finished.has(message) &&
      !this.aggregateTaint.has(message) &&
      Date.now() < deadline &&
      this.sharedDocumentCurrent(pin, checking);
    if (!current()) return false;
    const doc = pin.document;
    const child = await this.ordinaryPlacementInfo(pin.target, deadline);
    if (
      !current() ||
      child?.type !== 'iframe' ||
      child.parentId !== pin.owner ||
      child.url !== doc.url ||
      child.openerId
    )
      return false;
    const parent = await this.ordinaryPlacementInfo(pin.owner, deadline);
    if (
      !current() ||
      parent?.type !== 'page' ||
      parent.openerId ||
      parent.parentId ||
      parent.url !== this.frames.get(pin.parent.root) ||
      (pin.picture && !httpLocation(parent.url))
    )
      return false;
    const sessions = this.sharedTreeSessions(pin, child.parentFrameId);
    if (!sessions) return false;
    for (const session of sessions) {
      const enabled = await this.call('Page.enable', {}, session, deadline);
      if (
        !current() ||
        enabled.error ||
        enabled.sessionId !== session ||
        invalidAck(enabled.result)
      )
        return false;
      const reply = await this.call('Page.getFrameTree', {}, session, deadline);
      if (
        (checking && !this.sameCompositeTree(pin, session, reply)) ||
        !current() ||
        !this.privateTreeMatches(
          reply,
          { target: pin.target, parentFrame: pin.first.parentFrame, session },
          { loader: doc.loader },
          child.url
        )
      )
        return false;
      if (pin.picture && reply.result.frameTree.childFrames?.length) return false;
      if (!checking && !pin.picture) {
        pin.trees ??= new Map();
        pin.trees.set(
          session,
          new Map(this.documentFrames(reply.result.frameTree).map((f) => [f.id, f]))
        );
      }
    }
    if (!pin.picture) return true;
    return this.confirmPictureOwner(pin, deadline, current);
  }

  sharedTreeSessions(pin, parentFrame) {
    const sessions = new Set([pin.nav.session]);
    if (pin.picture && parentFrame !== pin.first.parentFrame) return;
    for (const edge of pin.members.keys()) {
      if (edge === pin.picture?.retired) continue;
      if (parentFrame !== undefined && parentFrame !== edge.parentFrame) return;
      sessions.add(edge.session);
    }
    return sessions;
  }

  async confirmPictureOwner(pin, deadline, current) {
    const { caller, picture, guardian, first } = pin;
    const url = this.frames.get(first.frame);
    for (const session of [guardian.session, caller]) {
      const tree = await this.call('Page.getFrameTree', {}, session, deadline);
      if (
        !current() ||
        !this.privateTreeMatches(
          tree,
          { target: first.frame, session },
          { loader: first.loader },
          url
        )
      )
        return false;
      const children = tree.result.frameTree.childFrames ?? [];
      if (
        children.length &&
        (children.length !== 1 ||
          children[0].childFrames?.length ||
          children[0].frame.id !== pin.target ||
          children[0].frame.loaderId !== pin.document.loader ||
          documentLocation(children[0].frame) !== pin.document.url)
      )
        return false;
    }
    const owner = await this.call(
      'DOM.getFrameOwner',
      { frameId: pin.target },
      guardian.session,
      deadline
    );
    const backend = owner.result?.backendNodeId;
    if (
      !current() ||
      owner.error ||
      owner.sessionId !== guardian.session ||
      !Number.isSafeInteger(backend) ||
      backend <= 0 ||
      (picture.backend !== undefined && picture.backend !== backend)
    )
      return false;
    for (const [session, frame, location, expected] of [
      [caller, first.frame, url, backend],
      [picture.issued.session, pin.target, picture.document.url, undefined],
    ]) {
      if (this.placements.has(session)) return false;
      const reply = await this.call(
        'DOMSnapshot.captureSnapshot',
        { computedStyles: [] },
        session,
        deadline
      );
      if (
        !current() ||
        reply.error ||
        reply.sessionId !== session ||
        !this.singlePictureOwner(reply.result, frame, location, expected)
      )
        return false;
    }
    picture.backend = backend;
    return current();
  }

  singlePictureOwner(snapshot, frame, url, backend) {
    const { documents, strings } = snapshot ?? {};
    const doc = documents?.[0],
      nodes = doc?.nodes;
    if (
      !Array.isArray(documents) ||
      documents.length !== 1 ||
      !doc ||
      !Array.isArray(strings) ||
      !Number.isInteger(doc.frameId) ||
      !Number.isInteger(doc.documentURL) ||
      strings[doc.frameId] !== frame ||
      strings[doc.documentURL] !== url ||
      !Array.isArray(nodes?.nodeName) ||
      nodes.nodeName.length > REMEMBERED ||
      strings[nodes.nodeName[0]] !== '#document' ||
      !Array.isArray(nodes.backendNodeId) ||
      nodes.backendNodeId.length !== nodes.nodeName.length ||
      !this.snapshotContentReady(nodes) ||
      nodes.contentDocumentIndex.index.length
    )
      return false;
    let matched = false;
    for (const [i, name] of nodes.nodeName.entries()) {
      if (!Number.isInteger(name) || typeof strings[name] !== 'string') return false;
      const tag = strings[name].toUpperCase();
      if (['OBJECT', 'EMBED', 'FENCEDFRAME', 'PORTAL', 'WEBVIEW'].includes(tag)) return false;
      if (tag !== 'FRAME' && tag !== 'IFRAME') continue;
      if (!backend || matched || nodes.backendNodeId[i] !== backend) return false;
      matched = true;
    }
    return matched === (backend !== undefined);
  }

  sameCompositeTree(pin, session, reply) {
    const frames = this.documentFrames(reply.result?.frameTree),
      previous = pin.trees?.get(session);
    return (
      !!previous &&
      frames?.length === previous.size &&
      frames.every((f) => {
        const prior = previous.get(f.id);
        return (
          prior &&
          prior.loaderId === f.loaderId &&
          prior.parentId === f.parentId &&
          prior.securityOrigin === f.securityOrigin &&
          documentLocation(prior) === documentLocation(f)
        );
      })
    );
  }

  async ordinaryPlacementInfo(id, deadline) {
    const reply = await this.call('Target.getTargetInfo', { targetId: id }, undefined, deadline);
    const item = reply.result?.targetInfo;
    if (
      !reply.error &&
      reply.sessionId === undefined &&
      item?.targetId === id &&
      this.sameDocumentOrdinary(item.url) &&
      !this.privateInfo(item)
    )
      return item;
  }

  privateTreeMatches(reply, edge, pin, url) {
    const frames = this.documentFrames(reply.result?.frameTree),
      root = frames?.[0];
    return (
      !reply.error &&
      reply.sessionId === edge.session &&
      root?.id === edge.target &&
      root.parentId === edge.parentFrame &&
      root.loaderId === pin.loader &&
      documentLocation(root) === url &&
      frames.every(
        (f) =>
          typeof f.loaderId === 'string' &&
          f.loaderId &&
          this.sameDocumentOrdinary(f.url) &&
          f.securityOrigin === URL.parse(f.url)?.origin &&
          f.unreachableUrl === undefined &&
          f.unreachableURL === undefined &&
          !this.protectedFrame(f)
      )
    );
  }

  async provePrivateEdge(message, edge, pin, deadline) {
    const live = () =>
      Date.now() < deadline &&
      this.owns(message) &&
      !this.finished.has(message) &&
      !this.aggregateTaint.has(message) &&
      this.privateEdgeCurrent(edge, pin);
    if (!live()) return false;
    const child = await this.ordinaryPlacementInfo(edge.target, deadline);
    if (
      !live() ||
      child?.type !== 'iframe' ||
      child.parentId !== edge.owner ||
      (child.parentFrameId !== undefined && child.parentFrameId !== edge.parentFrame) ||
      child.openerId
    )
      return false;
    const parent = await this.ordinaryPlacementInfo(edge.owner, deadline);
    if (
      !live() ||
      parent?.type !== 'page' ||
      parent.openerId ||
      parent.parentId ||
      parent.url !== this.frames.get(edge.frame)
    )
      return false;
    const enabled = await this.call('Page.enable', {}, edge.session, deadline);
    if (
      !live() ||
      enabled.error ||
      enabled.sessionId !== edge.session ||
      invalidAck(enabled.result)
    )
      return false;
    const read = await this.call('Page.getFrameTree', {}, edge.session, deadline);
    if (!live() || !this.privateTreeMatches(read, edge, pin, child.url)) return false;
    pin.url = child.url;
    return true;
  }

  async provePrivateComposite(message) {
    const plan = this.privateCompositeReads.get(message);
    if (!plan || plan.proved) return false;
    const deadline = Date.now() + ANSWER_MS;
    for (const [edge, pin] of plan.pins)
      if (!(await this.provePrivateEdge(message, edge, pin, deadline))) return false;
    for (const pin of plan.documents.values())
      if (!(await this.proveSharedDocument(message, pin, deadline))) return false;
    if (
      !this.owns(message) ||
      this.finished.has(message) ||
      this.aggregateTaint.has(message) ||
      this.privatePlanLost(plan)
    )
      return false;
    for (const pin of plan.documents.values()) {
      if (pin.picture) continue;
      for (const edge of pin.members.keys()) edge.placed = { shared: pin };
    }
    plan.proved = true;
    return true;
  }

  privatePlanLost(plan, documents) {
    if (!plan) return false;
    for (const pin of plan.documents.values())
      if (!this.sharedDocumentCurrent(pin, documents?.has(pin))) return true;
    for (const [edge, pin] of plan.pins) if (!this.privateEdgeCurrent(edge, pin)) return true;
    return false;
  }

  privateCompositeReady(plan, edge, waiting) {
    const pin = plan?.pins.get(edge);
    if (!pin) {
      const doc = plan?.documents.get(edge.target);
      return (
        !!doc?.members.has(edge) && ((waiting && !plan.sent) || (!!doc.picture && plan.proved))
      );
    }
    const beforeSend = waiting && !plan.sent;
    if (!plan.proved && !beforeSend) return false;
    const ready = (s, id, initial) =>
      (s.ready && s.ownersReady && s.setup && !s.failed && !s.pending) ||
      (beforeSend && initial && this.placementsPending.get(id) === initial);
    return (
      ready(pin.parentScope, edge.owner, pin.parentWait) &&
      ready(pin.childScope, edge.target, pin.childWait)
    );
  }

  aggregateBlocked(session, plan, waiting = false, documents, leased = false) {
    if (this.privatePlanLost(plan, documents)) return true;
    const target = this.scopeTarget(session),
      branch = this.aggregateBranches.get(target);
    const scope = this.scopes.get(target);
    if (
      !leased &&
      typeof this.privateFrames === 'function' &&
      scope?.remoteBackendOwners?.size &&
      !scope.privatePlaced
    )
      return true;
    if (!branch) return false;
    for (const group of branch)
      if (this.groupBlocksComposite(group, plan, waiting, documents, leased)) return true;
    return false;
  }

  groupBlocksComposite(group, plan, waiting, documents, leased = false) {
    if (group.full || (group.owners.size && !leased)) return true;
    let checked;
    for (const edge of group.edges.values()) {
      if (!edge.required || (leased && edge.gone) || this.errorEdge(edge)) continue;
      const shared = edge.placed?.shared;
      if (shared && checked?.has(shared)) continue;
      if (
        shared && documents?.has(shared)
          ? this.sharedDocumentCurrent(shared, true)
          : this.currentAggregate(edge)
      ) {
        if (shared) (checked ??= new Set()).add(shared);
      } else if (!this.privateCompositeReady(plan, edge, waiting)) return true;
    }
    return false;
  }

  errorEdge(edge) {
    return this.provenErrorChild(edge.target) && this.placedChildren(edge.owner).has(edge.target);
  }

  aggregateDenied(message, waiting = false, documents) {
    return (
      this.aggregateTaint.has(message) ||
      (aggregateMethods.has(message.method) &&
        (this.aggregateBranches.size ||
          typeof this.privateFrames === 'function' ||
          this.privateCompositeReads.has(message)) &&
        this.aggregateBlocked(
          message.sessionId,
          this.privateCompositeReads.get(message),
          waiting,
          documents,
          this.leaseHolds(this.leasedComposites.get(message))
        ))
    );
  }

  leasedMethod({ method, params }) {
    return (
      method === 'Page.captureScreenshot' ||
      method === 'Page.printToPDF' ||
      method === 'Page.captureSnapshot' ||
      method === 'Page.startScreencast' ||
      method === 'LayerTree.makeSnapshot' ||
      method === 'LayerTree.replaySnapshot' ||
      method === 'LayerTree.profileSnapshot' ||
      (method === 'HeadlessExperimental.beginFrame' && !!params?.screenshot)
    );
  }

  leaseCandidate(message) {
    return (
      this.framesLease &&
      this.leasedMethod(message) &&
      !this.aggregateTaint.has(message) &&
      !this.aggregateBlocked(
        message.sessionId,
        this.privateCompositeReads.get(message),
        false,
        undefined,
        true
      )
    );
  }

  leaseHolds(lease) {
    return Boolean(
      lease &&
        this.scopes.get(lease.target) === lease.scope &&
        this.revisions.get(lease.target) === lease.revision &&
        lease.scope.loader === lease.loader &&
        lease.scope.sessionId === lease.session
    );
  }

  async leaseComposite(message) {
    if (!this.leaseCandidate(message)) return false;
    const target = this.scopeTarget(message.sessionId);
    const scope = this.scopes.get(target);
    if (
      !scope?.ready ||
      !scope.ownersReady ||
      !scope.setup ||
      scope.failed ||
      scope.pending ||
      !scope.remoteBackendOwners
    )
      return false;
    const revision = this.revisions.get(target);
    const { loader, sessionId: session } = scope;
    let list;
    let timer;
    try {
      list = await Promise.race([
        this.privateFrames(target),
        new Promise((resolve) => {
          timer = setTimeout(resolve, ANSWER_MS);
        }),
      ]);
    } catch {
    } finally {
      clearTimeout(timer);
    }
    const lease = { target, scope, revision, loader, session };
    if (
      this.finished.has(message) ||
      !this.owns(message) ||
      !this.leaseHolds(lease) ||
      !Array.isArray(list?.frames) ||
      !this.privateFrameListRooted(list, list.frames, scope, loader)
    )
      return false;
    lease.claim = { framesRevision: list.revision, rootLoaderId: list.rootLoaderId };
    this.leasedComposites.set(message, lease);
    if (!this.aggregateDenied(message)) return true;
    this.leasedComposites.delete(message);
    return false;
  }

  needsSurfacePlacement(method) {
    return (
      method === 'Page.captureScreenshot' ||
      method === 'Page.startScreencast' ||
      (typeof this.privateFrames === 'function' && method?.startsWith('Input.'))
    );
  }

  pendingSurface(message) {
    const { method, sessionId } = message;
    if (!this.needsSurfacePlacement(method)) return false;
    return this.paintPlacementPending(sessionId) || this.unleasedRemoteOwner(message);
  }

  unplacedRemoteOwner(sessionId) {
    if (!this.extensionFrames || typeof this.privateFrames !== 'function') return false;
    const target = this.scopeTarget(sessionId);
    const scope = this.scopes.get(target);
    if (!scope?.ownersReady) return true;
    if (!scope.remoteBackendOwners?.size) return false;
    return (
      !scope.privatePlaced || scope.privatePlacement?.tabRevision !== this.revisions.get(target)
    );
  }

  shouldStopCast(sessionId) {
    const targetId = this.scopeTarget(sessionId);
    const leased = this.leaseHolds(this.leasedCasts.get(sessionId));
    return (
      this.aggregateBlocked(
        sessionId,
        this.privateCompositeCasts.get(sessionId),
        false,
        undefined,
        leased
      ) ||
      this.paintPlacementPending(sessionId) ||
      (this.unplacedRemoteOwner(sessionId) && !leased) ||
      this.locked(sessionId, 'Page.startScreencast') ||
      Boolean(targetId && this.extensionPresent(targetId))
    );
  }

  withheldCast({ method, sessionId }) {
    if (method === LEASE_LOST) return true;
    return (
      method === 'Page.screencastFrame' &&
      (!this.casts.has(sessionId) || this.shouldStopCast(sessionId))
    );
  }

  startCast(message) {
    const { sessionId } = message;
    this.casts.add(sessionId);
    const plan = this.privateCompositeReads.get(message);
    if (plan?.proved) this.privateCompositeCasts.set(sessionId, plan);
    else this.privateCompositeCasts.delete(sessionId);
    const lease = this.leasedComposites.get(message);
    if (lease) this.leasedCasts.set(sessionId, lease);
    else this.leasedCasts.delete(sessionId);
  }

  forgetCast(sessionId) {
    if (!this.casts.has(sessionId)) return false;
    this.casts.delete(sessionId);
    this.privateCompositeCasts.delete(sessionId);
    this.leasedCasts.delete(sessionId);
    void this.call('Page.stopScreencast', {}, sessionId);
    return true;
  }

  debuggerReplyLocked(command) {
    if (!debuggerAdmitted(command?.method)) return false;
    const id = this.scopeTarget(command.sessionId);
    return this.debuggerLeases.get(id)?.state !== 'placed' || this.debuggerLocked(id);
  }

  pendingReplyDenied(
    message,
    waiting = false,
    confirmed = this.pendingCompositeReplies.get(message)?.confirmed,
    verifyGap = true
  ) {
    const state = this.pendingCompositeReplies.get(message);
    if (state) {
      for (const pin of state.documents) {
        if (!this.sharedDocumentCurrent(pin, confirmed?.has(pin))) return true;
        if (confirmed && verifyGap && state.gaps.get(pin) !== pin.gaps) return true;
      }
    }
    return this.aggregateDenied(message, waiting, confirmed);
  }

  pendingChildRefresh(message) {
    const state = this.pendingCompositeReplies.get(message);
    if (!state || !this.placementsPending.size) return false;
    const waits = this.placementPromises(message.sessionId);
    if (!waits) return false;
    const children = new Set([...state.documents].map((pin) => pin.target));
    const pending = [...waits.keys()].filter((id) => this.placementsPending.has(id));
    return (
      pending.length > 0 &&
      pending.every((id) => children.has(id)) &&
      !this.unplacedRemoteOwner(message.sessionId)
    );
  }

  checkPendingComposite(message, waiting) {
    const state = this.pendingCompositeReplies.get(message);
    if (!this.pendingReplyDenied(message, waiting) && !this.pendingChildRefresh(message))
      return false;
    if (
      !state ||
      state.confirmed ||
      this.aggregateTaint.has(message) ||
      this.pendingReplyDenied(message, false, state.documents, !!state.check)
    )
      return true;
    if (
      state.check &&
      [...state.documents].some(
        (pin) =>
          this.placementsPending.has(pin.target) &&
          this.placementsPending.get(pin.target) !== state.waits.get(pin.target)
      )
    )
      return true;
    if (!state.check) {
      state.gaps = new Map([...state.documents].map((pin) => [pin, pin.gaps]));
      state.waits = new Map(
        [...state.documents].map((pin) => [pin.target, this.placementsPending.get(pin.target)])
      );
      state.check = Promise.resolve()
        .then(() => this.confirmPendingComposite(message, state))
        .catch(() => false)
        .then((ok) => {
          if (ok && !this.pendingReplyDenied(message, false, state.documents)) {
            state.confirmed = state.documents;
            return true;
          }
          if (!this.finished.has(message) && this.owns(message)) {
            this.aggregateTaint.add(message);
            this.refuse(message);
          }
          return false;
        });
    }
    return false;
  }

  async confirmPendingComposite(message, state) {
    const deadline = Date.now() + ANSWER_MS;
    if (this.pendingChildRefresh(message) && !(await this.placed(message.sessionId, ANSWER_MS)))
      return false;
    for (const pin of state.documents) {
      if (!(await this.proveSharedDocument(message, pin, deadline, true))) return false;
    }
    return true;
  }

  stopCasts() {
    if (this.aggregateBranches.size)
      for (const command of this.pendingContent) {
        if (this.checkPendingComposite(command, true)) this.aggregateTaint.add(command);
      }
    for (const message of new Set([...this.asked.values(), ...this.answering])) {
      if (
        this.checkPendingComposite(message) ||
        (this.pendingSurface(message) &&
          !(
            this.pendingCompositeReplies.get(message)?.check && this.pendingChildRefresh(message)
          )) ||
        (this.scopedRead(message.method, message.sessionId) &&
          (this.locked(message.sessionId, message.method) || this.debuggerReplyLocked(message)) &&
          !this.blankAdmission(message))
      ) {
        message.locked = true;
        this.refuse(message);
      }
    }
    for (const sessionId of [...this.casts]) {
      if (this.shouldStopCast(sessionId)) this.forgetCast(sessionId);
    }
  }

  recordTree(targetId, tree) {
    const scope = this.scope(targetId);
    const all = framed(tree);
    scope.root = tree?.frame?.id;
    scope.loader = tree?.frame?.loaderId;
    scope.opaqueBlank =
      tree?.frame?.url === 'about:blank' &&
      tree.frame.parentId === undefined &&
      ['://', 'null', ''].includes(tree.frame.securityOrigin) &&
      tree.frame.unreachableUrl === undefined &&
      tree.frame.unreachableURL === undefined;
    scope.treeFrames = new Set(all.map((frame) => frame.id));
    scope.bindingLoaders = new Map();
    scope.fragments = undefined;
    scope.frames = new Set([...scope.treeFrames, ...scope.owners]);
    scope.extensionOwners ??= new Set();
    const parentId = tree?.frame?.parentId;
    if (parentId && !scope.parent)
      scope.parent = this.scopes.has(parentId)
        ? parentId
        : [...this.scopes].find(
            ([id, entry]) => id !== targetId && entry.frames.has(parentId)
          )?.[0];
    scope.tree = all.length > 0;
    scope.ready = scope.tree && !scope.failed && !scope.pending;
    for (const frame of all) {
      const url = this.framed(frame);
      scope.bindingLoaders.set(frame.id, frame.loaderId);
      if (frame.urlFragment !== undefined && frame.urlFragment !== '' && url === frame.url)
        (scope.fragments ??= new Map()).set(frame.id, {
          url,
          location: documentLocation(frame) ?? null,
          revision: this.revisions.get(targetId),
        });
      this.frames.set(frame.id, url);
      if (frame.parentId) this.parents.set(frame.id, frame.parentId);
    }
    const parentRoot = this.scopes.get(scope.parent)?.root;
    if (
      this.targets.get(targetId)?.type === 'iframe' &&
      typeof parentRoot === 'string' &&
      parentRoot &&
      tree?.frame?.parentId === parentRoot &&
      tree.frame.securityOrigin === '://' &&
      this.containedError(tree.frame, parentRoot) &&
      this.documentFrames(tree)?.length === 1
    )
      this.noteError(tree.frame, scope.sessionId);
    this.stopCasts();
  }

  recordPlacement(targetId, method, result) {
    if (targetId === undefined) return;
    if (method === 'Page.getFrameTree') this.recordTree(targetId, result?.frameTree);
    if (method === 'DOM.getDocument') this.recordOwners(targetId, result?.root);
    if (method === 'DOMSnapshot.captureSnapshot') this.recordSnapshotOwners(targetId, result);
  }

  noteOwnerNodes(sessionId, nodes) {
    const targetId = this.scopeTarget(sessionId);
    if (!targetId || !Array.isArray(nodes)) return;
    const scope = this.scope(targetId);
    for (const node of nodes) {
      if (!node || (node.nodeName !== 'IFRAME' && node.nodeName !== 'FRAME')) continue;
      if (typeof node.frameId !== 'string' || !node.frameId) continue;
      const marker = this.extensionFrameMarker(node.sliccExtensionFrame);
      if (marker) this.noteExtensionMarker(scope, node.frameId, marker);
    }
  }

  noteDomEventMarkers(method, sessionId, params) {
    if (method === 'DOM.setChildNodes') this.noteOwnerNodes(sessionId, params?.nodes);
    else if (method === 'DOM.childNodeInserted') this.noteOwnerNodes(sessionId, [params?.node]);
  }

  noteDomAnswerMarkers(method, sessionId, params, result) {
    if (method === 'DOM.describeNode' && result?.node)
      this.noteOwnerNodes(sessionId, [result.node]);
    else if (method === 'DOM.getFrameOwner' && result) {
      const marker = this.extensionFrameMarker(result.sliccExtensionFrame);
      if (marker)
        this.noteExtensionMarker(this.scope(this.scopeTarget(sessionId)), params?.frameId, marker);
    }
  }

  recordSnapshotOwners(targetId, snapshot) {
    const scope = this.scope(targetId);
    const documents = snapshot?.documents;
    const strings = snapshot?.strings;
    const refused = () => this.recordOwners(targetId, undefined);
    if (!scope.treeFrames) return refused();
    if (
      !Array.isArray(documents) ||
      !documents.length ||
      !Array.isArray(strings) ||
      strings.some((value) => typeof value !== 'string') ||
      strings[documents[0]?.frameId] !== scope.root
    )
      return refused();
    const local = new Set();
    const backend = new Set();
    const owners = [];
    const remote = new Map();
    for (const document of documents) {
      const frameId = strings[document?.frameId];
      const nodes = document?.nodes;
      if (
        typeof frameId !== 'string' ||
        !frameId ||
        local.has(frameId) ||
        !scope.treeFrames.has(frameId) ||
        !Array.isArray(nodes?.nodeName) ||
        !Array.isArray(nodes.backendNodeId) ||
        !Array.isArray(nodes.attributes) ||
        nodes.nodeName.length !== nodes.backendNodeId.length ||
        nodes.nodeName.length !== nodes.attributes.length
      )
        return refused();
      local.add(frameId);
      if (!this.snapshotContentReady(nodes)) return refused();
      if (!this.snapshotDocumentOwners(scope, documents, strings, nodes, backend, owners, remote))
        return refused();
    }
    if (local.size !== scope.treeFrames.size || owners.length !== local.size - 1) return refused();
    this.recordOwners(targetId, { children: owners });
    scope.remoteBackendOwners = remote;
    if (!remote.size) scope.privateProtected = false;
  }

  snapshotDocumentOwners(scope, documents, strings, nodes, backend, owners, remote) {
    for (let index = 0; index < nodes.nodeName.length; index += 1) {
      const owner = this.snapshotNodeOwner(scope, documents, strings, nodes, index);
      if (owner === undefined) return false;
      if (owner === null) continue;
      if (
        backend.has(owner.backendNodeId) ||
        (owner.frameId && owners.some((entry) => entry.frameId === owner.frameId))
      )
        return false;
      backend.add(owner.backendNodeId);
      if (owner.frameId) owners.push(owner);
      else remote.set(owner.backendNodeId, owner);
    }
    return true;
  }

  snapshotContentReady(nodes) {
    const content = nodes.contentDocumentIndex;
    return (
      Array.isArray(content?.index) &&
      Array.isArray(content.value) &&
      content.index.length === content.value.length &&
      new Set(content.index).size === content.index.length &&
      content.index.every(
        (index) => Number.isSafeInteger(index) && index >= 0 && index < nodes.nodeName.length
      )
    );
  }

  snapshotNodeOwner(scope, documents, strings, nodes, index) {
    const name = strings[nodes.nodeName[index]];
    if (typeof name !== 'string') return undefined;
    if (!['IFRAME', 'FRAME'].includes(name)) return null;
    const backendNodeId = nodes.backendNodeId[index];
    const attributes = nodes.attributes[index];
    if (
      !Number.isSafeInteger(backendNodeId) ||
      backendNodeId <= 0 ||
      !Array.isArray(attributes) ||
      attributes.length % 2 ||
      attributes.some((value) => !Number.isSafeInteger(value) || typeof strings[value] !== 'string')
    )
      return undefined;
    const owner = {
      nodeName: name,
      backendNodeId,
      attributes: attributes.map((value) => strings[value]),
    };
    const position = nodes.contentDocumentIndex.index.indexOf(index);
    return position < 0
      ? owner
      : this.snapshotLocalOwner(
          scope,
          documents,
          strings,
          nodes.contentDocumentIndex.value[position],
          owner
        );
  }

  snapshotLocalOwner(scope, documents, strings, index, owner) {
    const child = documents[index];
    const id = strings[child?.frameId];
    if (
      !Number.isSafeInteger(index) ||
      typeof id !== 'string' ||
      !id ||
      id === scope.root ||
      !scope.treeFrames?.has(id)
    )
      return undefined;
    return { ...owner, frameId: id, contentDocument: { documentURL: strings[child.documentURL] } };
  }

  recordOwners(targetId, root) {
    const scope = this.scope(targetId);
    scope.ownersReady = Boolean(root);
    scope.protectedOwner = false;
    scope.knownProtectedOwner = false;
    const former = scope.owners;
    scope.owners = new Set();
    scope.remoteOwners = new Set();
    scope.remoteBackendOwners = new Map();
    scope.extensionOwners = new Set();
    scope.extensionMarkers = new Map();
    scope.privatePlaced = false;
    const nodes = [root];
    while (nodes.length) {
      const node = nodes.pop();
      if (!node) continue;
      this.recordOwner(scope, node);
      nodes.push(
        ...(node.children ?? []),
        ...(node.shadowRoots ?? []),
        node.contentDocument,
        node.templateContent
      );
    }
    for (const id of former)
      if (!scope.owners.has(id) && !scope.treeFrames?.has(id)) scope.frames.delete(id);
    this.stopCasts();
  }

  recordOwner(scope, node) {
    if (!node || (node.nodeName !== 'IFRAME' && node.nodeName !== 'FRAME')) return;
    if (!node.frameId) {
      scope.ownersReady = false;
      return;
    }
    scope.owners.add(node.frameId);
    if (this.knownUrl(node.contentDocument?.documentURL))
      this.ownDocument(undefined, { id: node.frameId, url: node.contentDocument.documentURL });
    if (!node.contentDocument) scope.remoteOwners.add(node.frameId);
    scope.frames.add(node.frameId);
    if (!this.frames.has(node.frameId)) this.frames.set(node.frameId, '');
    if (!this.parents.has(node.frameId)) this.parents.set(node.frameId, scope.root);
    const marker = this.extensionFrameMarker(node.sliccExtensionFrame);
    if (marker) {
      this.noteExtensionMarker(scope, node.frameId, marker);
      return;
    }
    const url = node.contentDocument?.documentURL;
    if (scope.attachedFrames.has(node.frameId) && this.is.url(url)) {
      scope.protectedOwner = true;
      scope.knownProtectedOwner = true;
    }
  }

  place(targetId, sessionId) {
    this.placements.set(sessionId, targetId);
    this.scope(targetId).sessionId = sessionId;
    const active = this.placementsPending.get(targetId);
    if (active) {
      active.again = true;
      active.sessionId = sessionId;
      return active.promise;
    }
    this.scope(targetId).ready = false;
    const entry = { sessionId, again: false };
    this.placementsPending.set(targetId, entry);
    entry.promise = Promise.resolve().then(() => this.placeNext(targetId, entry));
    this.placing.set(targetId, entry.promise);
    this.stopCasts();
    return entry.promise;
  }

  async placeNext(targetId, entry) {
    try {
      await this.placeSettled(targetId, entry);
      while (entry.again) {
        entry.again = false;
        await this.placeSettled(targetId, entry);
      }
    } finally {
      this.placementsPending.delete(targetId);
    }
  }

  async placeSettled(targetId, entry) {
    const deadline = this.extensionFrames ? Date.now() + PROBE_WAIT : undefined;
    let moved = await this.placeOne(targetId, entry.sessionId, deadline);
    for (let retry = 0; moved && retry < PLACE_RETRIES && Date.now() < deadline; retry += 1)
      moved = await this.placeOne(targetId, entry.sessionId, deadline);
  }

  placementAttach(sessionId, params, deadline) {
    if (!this.placements.has(sessionId) || this.gone.has(sessionId))
      return this.call('Target.setAutoAttach', params, sessionId);
    const config = JSON.stringify(params);
    const cached = this.autoAttachments.get(sessionId);
    if (cached?.config === config) return cached.promise;
    const promise = Promise.resolve()
      .then(() => this.call('Target.setAutoAttach', params, sessionId, deadline))
      .then(
        (answer) => {
          if (answer.error && this.autoAttachments.get(sessionId)?.promise === promise)
            this.autoAttachments.delete(sessionId);
          return answer;
        },
        (error) => {
          if (this.autoAttachments.get(sessionId)?.promise === promise)
            this.autoAttachments.delete(sessionId);
          throw error;
        }
      );
    this.autoAttachments.set(sessionId, { config, promise });
    return promise;
  }

  async placeOne(targetId, sessionId, deadline) {
    this.placements.set(sessionId, targetId);
    this.scope(targetId).pending = (this.scope(targetId).pending ?? 0) + 1;
    this.scope(targetId).ready = false;
    this.stopCasts();
    const revision = this.revisions.get(targetId);
    const nav = this.navSessions.get(sessionId);
    const commit = nav?.contextCommit;
    delete commit?.placement;
    const enabled = await this.call('Page.enable', {}, sessionId, deadline);
    const tree = await this.call('Page.getFrameTree', {}, sessionId, deadline);
    const owners = this.extensionFrames
      ? await this.call(
          'DOMSnapshot.captureSnapshot',
          { computedStyles: [], includeDOMRects: false, includePaintOrder: false },
          sessionId,
          deadline
        )
      : await this.call('DOM.getDocument', { depth: -1, pierce: true }, sessionId);
    const disabled = this.extensionFrames ? {} : await this.call('DOM.disable', {}, sessionId);
    const cleanupFailed =
      disabled.error &&
      !(
        disabled.error.code === -32000 &&
        disabled.error.message === '{"code":-32000,"message":"DOM agent hasn\'t been enabled"}'
      );
    const scope = this.scope(targetId);
    const attached =
      !owners.error && !cleanupFailed && scope.ownersReady && scope.protectedOwner
        ? {}
        : await this.placementAttach(
            sessionId,
            {
              autoAttach: true,
              waitForDebuggerOnStart: false,
              flatten: true,
              filter: FRAME_CHILDREN,
            },
            deadline
          );
    scope.pending -= 1;
    const setupErrors = [
      enabled.error && { error: enabled.error },
      owners.error && { error: owners.error },
      attached.error &&
        attached.error.message !== TRANSPORT_NO_AUTO_ATTACH && { error: attached.error },
      cleanupFailed && { error: disabled.error },
    ].filter(Boolean);
    const { soft, broken } = await this.markSetupRefusal(targetId, setupErrors);
    scope.setup = Boolean(
      (!enabled.error || soft) &&
        (!attached.error || attached.error.message === TRANSPORT_NO_AUTO_ATTACH || soft)
    );
    const provenErrorPage = soft;
    if (provenErrorPage) scope.ownersReady = true;
    await this.placePrivateFrames(targetId, deadline);
    const late = deadline !== undefined && Date.now() >= deadline;
    const moved = deadline !== undefined && this.revisions.get(targetId) !== revision;
    scope.failed = (soft ? false : broken) || !scope.ownersReady || late || moved;
    scope.ready = Boolean(scope.tree && !scope.failed && !scope.pending);
    if (!this.debuggerLocked(targetId) && this.debuggerLeases.get(targetId)?.state === 'suspended')
      this.setDebuggerLease(targetId, 'placed');
    this.stopCasts();
    await Promise.all(
      [...this.scopes]
        .filter(([, scope]) => scope.parent === targetId)
        .map(([id]) => this.placing.get(id))
    );
    this.noteContextPlacement(nav, commit, revision, tree, setupErrors);
    return moved && !broken && !late;
  }

  noteContextPlacement(nav, commit, revision, answer, errors) {
    if (
      !commit ||
      errors.length ||
      !this.scopes.get(nav.targetId)?.ready ||
      nav.contextCommit !== commit ||
      revision !== this.revisions.get(nav.targetId)
    )
      return;
    const frames = !answer.error && this.documentFrames(answer.result?.frameTree);
    if (
      frames &&
      !frames[0].parentId &&
      frames[0].id === commit.id &&
      frames[0].loaderId === commit.loader &&
      this.framed(frames[0]) === commit.url &&
      frames.every(
        (frame) =>
          /^https?:/.test(frame.url) &&
          URL.parse(frame.url)?.origin === frame.securityOrigin &&
          !frame.unreachableUrl &&
          !this.protectedFrame(frame) &&
          !this.errorFrames.has(frame.id)
      )
    )
      commit.placement = this.placing.get(nav.targetId);
  }

  scopeEvent(message) {
    const targetId = this.scopeTarget(message.sessionId);
    const changed = targetId ?? message.params?.targetInfo?.targetId ?? message.params?.targetId;
    const invalidates =
      message.method !== 'Runtime.executionContextCreated' &&
      (message.method !== 'Target.targetInfoChanged' ||
        this.hinted(message.params?.targetInfo ?? {}));
    if (invalidates || this.is.contextOrigin(message.params?.context?.origin))
      for (const command of this.callerIds.values()) {
        if (
          this.scopeTarget(command.sessionId) === changed ||
          this.placementPromises(command.sessionId)?.has(changed)
        )
          this.shots.delete(requestKey(command));
      }
    this.scopeTargets(message, targetId);
    if (targetId) this.scopeFrames(message, targetId);
    this.stopCasts();
  }

  noteChildTargetInfo(info) {
    if (!info?.targetId) return;
    if (this.scopes.has(info.targetId) && this.privateTarget(info))
      this.frames.set(info.targetId, info.url);
    if (
      typeof info.url === 'string' &&
      info.url &&
      (this.is.url(info.url) || this.frames.get(info.targetId) !== info.url)
    )
      this.invalidateParentPlacement(info.targetId);
  }

  scopeTargets({ method, params = {}, sessionId }, targetId) {
    if (method === 'Target.targetInfoChanged') this.noteChildTargetInfo(params.targetInfo);
    if (method === 'Target.attachedToTarget' && this.placements.has(sessionId)) {
      const info = params.targetInfo;
      if (info?.type !== 'iframe') return;
      const child = this.scope(info.targetId);
      child.parent = targetId;
      child.ready = false;
      this.learn(info);
      this.placements.set(params.sessionId, info.targetId);
      this.placing.set(info.targetId, this.place(info.targetId, params.sessionId));
      if (params.waitingForDebugger)
        void this.call('Runtime.runIfWaitingForDebugger', {}, params.sessionId);
    }
    if (method === 'Target.targetDestroyed') {
      this.invalidateParentPlacement(params.targetId);
      this.scopes.delete(params.targetId);
      for (const [id, placed] of this.placements)
        if (placed === params.targetId) this.autoAttachments.delete(id);
    }
    if (method === 'Target.detachedFromTarget' && params.sessionId !== undefined) {
      kept(this.gone, params.sessionId);
      this.refusePending(params.sessionId);
    }
    if (method === 'Target.detachedFromTarget' && this.placements.has(params.sessionId)) {
      const childId = this.placements.get(params.sessionId);
      this.invalidateParentPlacement(childId);
      this.placements.delete(params.sessionId);
      const child = this.scopes.get(childId);
      if (child && (child.sessionId === params.sessionId || child.sessionId === undefined))
        child.ready = false;
    }
  }

  refresh(targetId) {
    const sessionId = this.scopes.get(targetId)?.sessionId;
    const session =
      this.navs.get(targetId)?.session ??
      (this.placements.get(sessionId) === targetId ? sessionId : undefined);
    if (session) this.placing.set(targetId, this.place(targetId, session));
  }

  scopeFrames({ method, params = {}, sessionId }, targetId) {
    if (method === 'Page.frameAttached') {
      const scope = this.scope(targetId);
      scope.frames.add(params.frameId);
      scope.owners.add(params.frameId);
      scope.attachedFrames.add(params.frameId);
      this.frames.set(params.frameId, '');
      if (params.parentFrameId) this.parents.set(params.frameId, params.parentFrameId);
      this.refresh(targetId);
    }
    if (method === 'Page.frameNavigated' && params.frame)
      this.scopeNavigated(params.frame, targetId);
    const foreign =
      params.context?.auxData?.type === 'isolated' &&
      this.is.foreignWorld(params.context?.origin ?? '');
    if (
      method === 'Runtime.executionContextCreated' &&
      !foreign &&
      this.is.contextOrigin(params.context?.origin)
    ) {
      this.commitScope(targetId);
      this.contextDocument(sessionId, params.context);
      const id = params.context.auxData?.frameId;
      if (id) {
        this.scope(targetId).frames.add(id);
        this.frames.set(id, params.context.origin);
      } else this.scope(targetId).ready = false;
    }
    if (method === 'Page.frameDetached') {
      if (params.reason === 'swap') this.swappedFrame(targetId, params.frameId);
      else this.removeFrame(params.frameId, targetId);
      this.refresh(targetId);
    }
  }

  scopeNavigated(frame, targetId) {
    const scope = this.scope(targetId);
    const priorRoot = this.frameRoots.get(targetId);
    if (!frame.parentId && priorRoot && priorRoot !== frame.id) this.forgetFailedUrl(targetId);
    if (frame.id === scope.root || frame.id === priorRoot || (!frame.parentId && !scope.root)) {
      if (scope.root && frame.id !== scope.root) {
        this.frames.delete(scope.root);
        this.parents.delete(scope.root);
      } else {
        for (const id of scope.frames) if (id !== targetId) this.removeFrame(id, targetId);
      }
      scope.root = frame.id;
      scope.frames.clear();
      scope.owners.clear();
      scope.remoteOwners.clear();
      scope.attachedFrames.clear();
      scope.extensionOwners?.clear();
      scope.extensionMarkers?.clear();
      scope.ready = false;
      this.refresh(targetId);
    }
    scope.frames.add(frame.id);
    if (frame.parentId && frame.id !== scope.root) scope.remoteOwners.delete(frame.id);
    this.frames.set(frame.id, this.framed(frame));
    this.noteFrameLoader(frame, scope.root, targetId);
    if (frame.parentId) {
      this.parents.set(frame.id, frame.parentId);
      this.refresh(targetId);
    }
  }

  noteFrameLoader(frame, root, targetId) {
    if (typeof frame.loaderId !== 'string' || !frame.loaderId) return;
    const previous = this.frameLoaders.get(frame.id);
    this.frameLoaders.set(frame.id, frame.loaderId);
    if (previous === undefined || previous === frame.loaderId) return;
    this.forgetProbeFrame(frame.id);
    if (frame.id === root && !this.errorFrames.has(frame.id)) this.forgetFailedUrl(targetId);
  }

  swappedFrame(targetId, frameId) {
    this.forgetBindings(frameId);
    for (const id of this.relatedFrames([frameId])) this.dropFrameWorlds(targetId, id);
    this.frames.set(frameId, '');
    for (const [id, scope] of this.scopes) if (scope.root === frameId) this.refresh(id);
  }

  removeFrame(frameId, targetId) {
    const gone = new Set([frameId]);
    for (let size = 0; size !== gone.size; ) {
      size = gone.size;
      for (const [id, parent] of this.parents) if (gone.has(parent)) gone.add(id);
      for (const [id, scope] of this.scopes) if (gone.has(scope.parent)) gone.add(id);
    }
    this.forgetBindings(frameId, undefined, gone);
    for (const id of gone) {
      this.dropFrameWorlds(targetId, id);
      this.frames.delete(id);
      this.parents.delete(id);
      this.frameLoaders.delete(id);
      this.forgetProbeFrame(id);
      this.scopes.delete(id);
      for (const scope of this.scopes.values()) {
        scope.frames.delete(id);
        scope.owners.delete(id);
        scope.remoteOwners.delete(id);
        scope.attachedFrames.delete(id);
        scope.treeFrames?.delete(id);
        scope.extensionOwners?.delete(id);
        scope.extensionMarkers?.delete(id);
      }
    }
  }

  forgetProbeFrame(frameId) {
    const suffix = `\0${frameId}`;
    for (const key of this.probeContexts.keys()) {
      if (key.endsWith(suffix)) this.probeContexts.delete(key);
    }
  }

  forgetProbeSession(sessionId) {
    const prefix = `${sessionId}\0`;
    for (const key of this.probeContexts.keys()) {
      if (key.startsWith(prefix)) this.probeContexts.delete(key);
    }
  }

  strandable(targetId, nav = this.navs.get(targetId), established = true) {
    return Boolean(
      this.targets.get(targetId)?.type === 'page' &&
        !this.relatedHeld(targetId) &&
        nav?.session &&
        nav.done &&
        (nav.admitted ||
          !established ||
          (this.route === 'link' && this.errorPageByProof(targetId))) &&
        !nav.failed &&
        !nav.held &&
        !nav.taken &&
        ![...this.boundSessions(nav.session)].some((id) => this.pendingCommit.has(id))
    );
  }

  currentProof(proof) {
    return Boolean(
      proof &&
        this.navs.get(proof.targetId) === proof.nav &&
        this.revisions.get(proof.targetId) === proof.revision &&
        (!proof.closeState || this.currentBlankClose(proof)) &&
        this.strandable(proof.targetId, proof.nav)
    );
  }

  fresh(proof) {
    return (
      this.currentProof(proof) &&
      !this.pageLocked(proof.targetId, undefined, proof.closeState?.priorRootSeal)
    );
  }

  currentBlankClose({ targetId, nav, closeState }) {
    return (
      this.readiness.get(targetId) === closeState &&
      nav === closeState.nav &&
      nav.session === nav.historyPageRefusal &&
      !nav.retired &&
      this.navSessions.get(nav.session) === nav &&
      this.publishing(closeState.sessionId, targetId, closeState.entry) &&
      !this.ownOrigin(targetId) &&
      !this.retiredTargets.has(targetId)
    );
  }

  neutralCloseTree(tree, root) {
    const frames = this.documentFrames(tree);
    const frame = frames?.[0];
    return (
      frames?.length === 1 &&
      frame.id === root &&
      !frame.parentId &&
      frame.loaderId === undefined &&
      frame.url === BLANKED &&
      !frame.urlFragment &&
      ['null', '://'].includes(frame.securityOrigin) &&
      frame.unreachableUrl === undefined &&
      frame.unreachableURL === undefined &&
      !this.frameLive(frame)
    );
  }

  async confirmBlankClose(proof, closeState) {
    const info = await this.openerInfo(proof.targetId);
    if (
      info?.type !== 'page' ||
      info.url !== BLANKED ||
      this.privateTarget(info) ||
      (await this.confirmHeldAncestry(info))
    )
      return null;
    const closing = { ...proof, closeState };
    return this.fresh(closing) ? closing : null;
  }

  staleClose(message) {
    if (message.method !== 'Target.closeTarget') return false;
    const current = this.pendingCloseChecks.get(message);
    if (current) return !current();
    const proof = this.recoveries.get(message);
    return proof?.closeState && !this.fresh(proof);
  }

  async stranded(targetId, command) {
    const nav = this.navs.get(targetId);
    if (!this.strandable(targetId, nav)) return null;
    if (!(await this.placed(nav.session)) || !this.strandable(targetId, nav)) return null;
    const proof = { targetId, nav, revision: this.revisions.get(targetId) };
    const state =
      command?.method === 'Target.closeTarget' &&
      command.sessionId === undefined &&
      this.readiness.get(targetId);
    let blank = false;
    const observation = state?.blankExitRoot
      ? {
          unplacedTree: (tree, session) => {
            blank = session === nav.session && this.neutralCloseTree(tree, state.blankExitRoot);
          },
        }
      : undefined;
    const answer = await this.answered(
      this.call('Page.getFrameTree', {}, nav.session, undefined, undefined, observation)
    );
    if (!this.currentProof(proof)) return null;
    if (blank && answer?.error) return this.confirmBlankClose(proof, state);
    const frames = answer && !answer.error ? this.documentFrames(answer.result?.frameTree) : null;
    if (!frames || frames[0].parentId) return null;
    if (frames.some((frame) => this.frameLive(frame))) {
      this.commitScope(targetId);
      return null;
    }
    const reported = this.targets.get(targetId)?.reported;
    if (
      this.is.target({
        url: reported,
        type: 'page',
        documentURL: frames[0].url,
        unreachableURL: frames[0].unreachableUrl,
        securityOrigin: frames[0].securityOrigin,
      })
    )
      return null;
    proof.view = this.errorView(targetId, frames);
    if (!this.fresh(proof)) return null;
    for (const frame of frames) this.noteError(frame, nav.session);
    return proof;
  }

  async frame(frameId) {
    if (frameId === undefined) return false;
    if (this.errorFrames.has(frameId) || this.ownOrigin(frameId)) return true;
    for (const scope of this.scopes.values()) {
      if (scope.extensionOwners?.has(frameId)) return true;
    }
    if (this.targets.has(frameId)) return this.target(frameId);
    if (this.frames.has(frameId)) return this.is.frame({ url: this.frames.get(frameId) });
    return (await this.lookup(frameId)) ? this.target(frameId) : false;
  }

  hidden(sessionId) {
    return sessionId !== undefined && (this.blocked.has(sessionId) || !this.shown.has(sessionId));
  }

  concealed(sessionId) {
    return (
      sessionId !== undefined &&
      (this.blocked.has(sessionId) ||
        !this.published.has(sessionId) ||
        this.hiddenSrcdocSession(sessionId))
    );
  }

  refusePending(sessionId) {
    if (sessionId === undefined) return;
    this.autoAttachments.delete(sessionId);
    for (const wire of this.wireAttaches.values())
      if (wire.command.sessionId === sessionId) wire.cancelled = true;
    this.sessions.get(sessionId)?.onPublished?.(false);
    for (const command of this.asked.values())
      if (command.sessionId === sessionId) {
        if (OBSERVED.has(command.method)) this.standIn(command);
        else this.refuse(command);
      }
    for (const command of this.commands.values())
      if (command.sessionId === sessionId) {
        if (OBSERVED.has(command.method)) this.standIn(command);
        else this.refuse(command);
      }
    for (const [id, answer] of this.internal) {
      if (answer.sessionId !== sessionId) continue;
      this.internal.delete(id);
      answer({ id, sessionId, error: { code: -32000, message: UNGUARDED } });
    }
  }

  cut(sessionId, parent, guardTarget = true) {
    this.quarantined.delete(sessionId);
    if (this.blocked.has(sessionId)) return;
    let tabRetirement;
    const entry = this.sessions.get(sessionId);
    const outer = parent ?? entry?.parent;
    if (entry?.syntheticTab) {
      if (!this.ownsSyntheticTab(entry, sessionId)) return this.retireRoute(sessionId);
      tabRetirement = entry.syntheticTab.receipt;
    } else if (this.route === 'extension' && this.tabSessions.has(outer)) {
      const edge = this.tabPages.get(outer);
      if (edge?.session !== sessionId || !edge?.receipt?.()) return this.retireRoute(sessionId);
      tabRetirement = edge.receipt;
    }
    this.cutSession(sessionId, outer, guardTarget, true, tabRetirement);
  }

  cutUnplacedWorker(sessionId, parent) {
    this.quarantined.delete(sessionId);
    this.cutSession(sessionId, parent, false, false);
  }

  retireRoute(sessionId) {
    this.cancelBlockedBlankSession(sessionId);
    this.sessions.get(sessionId)?.popupNotice?.wake?.(false);
    this.blocked.add(sessionId);
    this.revokeWorkerOwner(sessionId);
    void this.finishWatch(sessionId);
    this.refusePending(sessionId);
  }

  cutSession(sessionId, parent, guardTarget, cutPeers, tabRetirement) {
    if (this.blocked.has(sessionId)) return;
    const entry = this.sessions.get(sessionId);
    const outer = parent ?? entry?.parent;
    const edge = this.tabPages.get(outer);
    this.retireRoute(sessionId);
    const targetId = entry?.targetId;
    for (const [child, owned] of this.sessions)
      if (
        child !== sessionId &&
        this.targets.get(owned.targetId)?.type === 'iframe' &&
        owned.parent === sessionId
      )
        this.cut(child, undefined, false);
    this.decide(targetId);
    if (targetId && guardTarget) {
      const known = this.targets.get(targetId) ?? { url: '' };
      this.targets.set(targetId, { ...known, guarded: true });
    }
    if (entry && this.published.has(sessionId)) {
      entry.cutNotified = true;
      this.deliver({
        method: 'Target.detachedFromTarget',
        params: { sessionId },
        ...(outer ? { sessionId: outer } : {}),
      });
    }
    if (entry && !outer && this.tabSessions.has(sessionId) && this.publishedTabs.has(targetId))
      this.deliver({ method: 'Target.targetDestroyed', params: { targetId } });
    if (this.pausedSessions.delete(sessionId))
      void this.call('Runtime.runIfWaitingForDebugger', {}, sessionId);
    void this.call('Target.detachFromTarget', { sessionId }, outer, undefined, tabRetirement);
    if (this.tabPages.get(outer)?.session === sessionId) {
      if (tabRetirement) this.cutIssuedTab(outer, edge, tabRetirement);
      else this.cut(outer, this.sessions.get(outer)?.parent, false);
    }
    this.cutWorkersOf(sessionId, cutPeers ? targetId : undefined);
  }

  cutIssuedTab(tab, edge, receipt) {
    if (this.tabPages.get(tab) !== edge || !receipt()) return;
    this.quarantined.delete(tab);
    this.cutSession(tab, undefined, false, true, receipt);
  }

  creatorEdge(session) {
    const entry = this.sessions.get(session);
    if (!entry) return;
    const type = this.targets.get(entry.targetId)?.type;
    const doc = NAV_TYPES.has(type) && this.worldDocument(session, this.mainFrame(session));
    if (doc ? !doc.loaderId : !WORKER_TYPES.has(type) || (type === 'worker' && !entry.workerOwner))
      return;
    return { session, entry, doc, parent: entry.workerOwner };
  }

  ownerAvailable(edge, target) {
    if (!edge) return false;
    const seen = new Set([target]);
    for (let current = edge; current; current = current.parent) {
      const { session, entry, doc } = current;
      const id = entry.targetId;
      if (
        seen.has(id) ||
        current.revoked ||
        !entry.published ||
        !this.publishing(session, id, entry) ||
        !this.published.has(session) ||
        !this.shown.has(session) ||
        this.quarantined.has(session) ||
        this.retiredTargets.has(id) ||
        isHeld(id) ||
        this.pendingTarget(id) ||
        this.ownOrigin(id)
      )
        return false;
      seen.add(id);
      if (
        doc &&
        (this.mainFrame(session) !== doc.frameId ||
          !this.sameWorldDocument(session, doc) ||
          this.rootSealed(session) ||
          this.ownOrigin(doc.frameId))
      )
        return false;
      if (
        current.parent &&
        (entry.workerOwner !== current.parent || this.dedicatedOwners.get(id) !== current.parent)
      )
        return false;
    }
    return true;
  }

  workerAuthority(target) {
    const owner = this.dedicatedOwners.get(target);
    return { target, owner, denied: owner && !this.ownerAvailable(owner, target) };
  }

  revokedReceipt(message) {
    return this.changedWorkerOwner(this.workerReceipts.get(message));
  }

  changedWorkerOwner(receipt) {
    if (!receipt || (!receipt.owner && this.targets.get(receipt.target)?.type !== 'worker'))
      return false;
    return (
      receipt.denied ||
      this.retiredTargets.has(receipt.target) ||
      this.dedicatedOwners.get(receipt.target) !== receipt.owner ||
      (receipt.owner && !this.ownerAvailable(receipt.owner, receipt.target))
    );
  }

  recordWorkerMetadata(message, was) {
    if (this.device) return;
    const one =
      was?.method === 'Target.getTargetInfo'
        ? message.result?.targetInfo
        : message.method === 'Target.targetCreated' || message.method === 'Target.targetInfoChanged'
          ? message.params?.targetInfo
          : undefined;
    const items = one ? [one] : was?.method === 'Target.getTargets' && message.result?.targetInfos;
    if (!Array.isArray(items)) return;
    const workers = items.filter((item) => item?.type === 'worker');
    if (workers.length)
      this.workerReceipts.set(message, {
        items: new Map(workers.map(({ targetId }) => [targetId, this.workerAuthority(targetId)])),
      });
  }

  workerMetadata(message, receipt, caller) {
    if (message.error) return message;
    const changed = (info) =>
      info?.type === 'worker' && this.changedWorkerOwner(receipt.items.get(info.targetId));
    const list = message.result?.targetInfos;
    if (Array.isArray(list))
      return {
        ...message,
        result: { ...message.result, targetInfos: list.filter((info) => !changed(info)) },
      };
    if (
      !changed(message.params?.targetInfo ?? message.result?.targetInfo) &&
      !this.revokedReceipt(caller)
    )
      return message;
    return message.id === undefined
      ? null
      : {
          id: message.id,
          sessionId: message.sessionId,
          error: { code: -32000, message: PROTECTED },
        };
  }

  workerSlot(session, target) {
    const bound = this.sessions.get(session)?.targetId;
    if (typeof session !== 'string' || !session || (bound !== undefined && bound !== target))
      return;
    if (!this.workerSlots.has(session)) this.workerSlots.set(session, { target });
    const slot = this.workerSlots.get(session);
    return slot.target === target ? slot : undefined;
  }

  workerNotice(message) {
    const {
      sessionId: parent,
      params: { sessionId, targetInfo: info },
    } = message;
    if (this.device || info.type !== 'worker') return;
    const receipt = this.workerAuthority(info.targetId);
    receipt.slot = this.workerSlot(sessionId, info.targetId);
    receipt.nested = parent !== undefined;
    if (receipt.nested) {
      receipt.source = this.creatorEdge(parent);
      receipt.eligible = receipt.source && this.ownerAvailable(receipt.source, info.targetId);
      receipt.named = [...this.wireAttaches.values()].some(
        ({ command }) => command.sessionId === parent && command.params.targetId === info.targetId
      );
    }
    this.workerReceipts.set(message, receipt);
  }

  firstWorkerPlacement(message, source) {
    const receipt = this.workerReceipts.get(source);
    if (
      receipt?.nested &&
      !receipt.owner &&
      receipt.entry &&
      this.publishing(message.params.sessionId, receipt.target, receipt.entry)
    )
      this.noticeOwner(source, true);
  }

  noticeOwner(message, bind = false) {
    const receipt = this.workerReceipts.get(message);
    if (!receipt) return true;
    const { target, owner, source, slot } = receipt;
    if (
      !slot ||
      this.workerSlots.get(message.params.sessionId) !== slot ||
      this.retiredTargets.has(target)
    )
      return false;
    if (!receipt.nested) return !this.revokedReceipt(message);
    if (!receipt.eligible || !this.ownerAvailable(source, target)) return false;
    const now = this.dedicatedOwners.get(target);
    if (now?.entry === source.entry)
      return !now.revoked && this.ownerAvailable(now, target) && (now === owner || now === source);
    if (
      now !== owner ||
      receipt.named ||
      slot.named ||
      (now &&
        (!now.revoked ||
          now.entry.targetId !== source.entry.targetId ||
          !(source.entry.admittedAt > now.revoked)))
    )
      return false;
    if (bind) this.dedicatedOwners.set(target, source);
    return true;
  }

  ownerPublication(message, caller, source) {
    const metadata = this.workerReceipts.get(source);
    if (metadata?.items) return this.workerMetadata(message, metadata, caller);
    const notice = message.method === 'Target.attachedToTarget';
    if (!notice && !(caller?.method === 'Target.attachToTarget' && message.result?.sessionId))
      return message;
    const receipt = this.workerReceipts.get(notice ? source : caller);
    if (
      !receipt ||
      (!notice && !receipt.owner && this.targets.get(receipt.target)?.type !== 'worker')
    )
      return message;
    const session = notice ? message.params.sessionId : message.result.sessionId;
    const current = this.sessions.get(session);
    const placed =
      current &&
      current === receipt.entry &&
      receipt.slot &&
      this.workerSlots.get(session) === receipt.slot;
    if (
      placed &&
      this.publishing(session, receipt.target, current) &&
      (notice ? this.noticeOwner(source, true) : !this.revokedReceipt(caller))
    ) {
      current.workerOwner = this.dedicatedOwners.get(receipt.target);
      return message;
    }
    if (placed && !current.published) this.cutUnplacedWorker(session, current.parent);
    return notice
      ? null
      : {
          id: message.id,
          sessionId: message.sessionId,
          error: { code: -32000, message: PROTECTED },
        };
  }

  revokeWorkerOwner(session) {
    const retiring = this.sessions.get(session);
    for (const [target, edge] of this.dedicatedOwners) {
      if (edge.revoked || edge.entry !== retiring || edge.session !== session) continue;
      edge.revoked = ++this.clock;
      for (const [id, entry] of this.sessions) {
        if (
          entry.targetId === target &&
          (entry.workerOwner === edge || (entry.published && !entry.workerOwner))
        )
          this.dropWorker(id);
      }
    }
  }

  cutWorkersOf(sessionId, targetId) {
    if (this.device) return;
    const cut = [];
    for (const [worker, creator] of this.workerCreators) {
      const info = creator.params?.targetInfo ?? {};
      if (creator.sessionId === sessionId || (targetId !== undefined && info.targetId === targetId))
        cut.push(worker);
    }
    for (const worker of cut) this.dropWorker(worker);
  }

  workerCutPermanent(worker) {
    return (
      this.workerStates.get(worker) === 'unsafe' ||
      this.workerStates.get(worker) === 'failed' ||
      this.workerTurnedNow(worker)
    );
  }

  dropWorker(worker) {
    const entry = this.sessions.get(worker);
    const creator = this.workerCreators.get(worker);
    if (entry && this.gone.has(entry.parent ?? creator?.sessionId)) entry.parent = undefined;
    this.cut(worker, entry?.parent);
  }

  workerOf(message) {
    if (this.workerCreators.size === 0 || message.method === 'Target.detachedFromTarget')
      return undefined;
    if (this.workerCreators.has(message.sessionId)) return message.sessionId;
    const params = message.params ?? message.result ?? {};
    if (this.workerCreators.has(params.sessionId)) return params.sessionId;
    return this.workerFor(
      params.targetInfo?.targetId ??
        (message.method === 'Target.targetDestroyed' ? params.targetId : undefined)
    );
  }

  workerFor(targetId) {
    if (targetId === undefined) return undefined;
    for (const [worker, creator] of this.workerCreators)
      if (creator.params?.targetInfo?.targetId === targetId) return worker;
    return undefined;
  }

  workerOpen(worker) {
    return (
      !this.blocked.has(worker) &&
      this.workerStates.get(worker) === 'safe' &&
      !this.workerTurnedNow(worker)
    );
  }

  closeWorker(worker) {
    if (this.workerStates.get(worker) !== 'pending') this.dropWorker(worker);
  }

  workerGate(message) {
    if (message.method === 'Target.detachedFromTarget') return message;
    const next = this.listedWorkers(message);
    const worker = this.workerOf(next);
    const session = next.result?.sessionId ?? next.params?.sessionId ?? next.sessionId;
    const entry = this.sessions.get(session);
    const targetId = entry?.targetId;
    const info = this.targets.get(targetId);
    const held =
      (entry?.workerOwner && this.workerAliasLost(entry)) ||
      this.workerOrigins.has(targetId) ||
      (WORKER_TYPES.has(info?.type) &&
        (this.privateWorker(targetId, info) || isHeld(this.workerHosts.get(session))));
    if (held || (worker !== undefined && !this.workerOpen(worker))) {
      if (worker !== undefined && this.workerCutPermanent(worker)) this.closeWorker(worker);
      if (next.id === undefined) return null;
      return {
        id: next.id,
        sessionId: next.sessionId,
        error: { code: -32000, message: PROTECTED },
      };
    }
    return this.discoveredWorker(next) ? null : next;
  }

  shownWorker(targetId) {
    const worker = this.workerFor(targetId);
    if (worker === undefined) {
      const info = this.targets.get(targetId);
      const owner = this.dedicatedOwners.get(targetId);
      return Boolean(
        info &&
          (!owner || this.ownerAvailable(owner, targetId)) &&
          !this.privateWorker(targetId, info)
      );
    }
    if (this.shown.has(worker) && this.workerOpen(worker)) return true;
    if (this.workerCutPermanent(worker)) this.closeWorker(worker);
    return false;
  }

  listedWorkers(message) {
    const infos = message.result?.targetInfos;
    if (!Array.isArray(infos) || !infos.some((info) => WORKER_TYPES.has(info?.type)))
      return message;
    const targetInfos = infos.filter(
      (info) => !WORKER_TYPES.has(info?.type) || this.shownWorker(info.targetId)
    );
    return { ...message, result: { ...message.result, targetInfos } };
  }

  discoveredWorker(message) {
    if (!DISCOVERY_EVENTS.has(message.method)) return false;
    const params = message.params ?? {};
    const targetId = params.targetInfo?.targetId ?? params.targetId;
    const type = params.targetInfo?.type ?? this.targets.get(targetId)?.type;
    if (!WORKER_TYPES.has(type)) return false;
    return !this.shownWorker(targetId);
  }

  workerTurnedNow(worker) {
    const seen = new Set();
    let current = worker;
    while (current !== undefined && !seen.has(current)) {
      seen.add(current);
      const creator = this.workerCreators.get(current);
      if (!creator) break;
      const parent = creator.sessionId;
      if (
        parent !== undefined &&
        (this.blocked.has(parent) || this.gone.has(parent) || !this.shown.has(parent))
      )
        return true;
      if (isHeld(this.workerHosts.get(current))) return true;
      current = this.workerCreators.has(parent) ? parent : undefined;
    }
    const info = this.workerCreators.get(worker)?.params?.targetInfo ?? {};
    return (
      this.workerAliasLost(this.sessions.get(worker)) ||
      this.workerCreatorHeld(info) ||
      this.privateWorker(info.targetId, this.targets.get(info.targetId) ?? info)
    );
  }

  rejudgeWorkers(targetId) {
    if (targetId === undefined || this.device) return;
    for (const [worker, creator] of this.workerCreators)
      if (creator.params?.targetInfo?.targetId === targetId) void this.judgeWorker(worker, creator);
  }

  creatorChainRejudge(method, params, targetId) {
    if (method !== 'Target.targetInfoChanged') return true;
    const known = this.targets.get(targetId)?.info;
    const next = params.targetInfo;
    if (!known || !next) return true;
    return !this.onlySkippableTargetChange(known, next);
  }

  rejudgeFromTargetEvent(message) {
    const { method, params = {} } = message;
    const fromInfo = params.targetInfo?.targetId;
    const fromParams = params.targetId;
    const fromSession = this.sessions.get(params.sessionId)?.targetId;
    const targetId = fromInfo || fromParams || fromSession;
    if (this.creatorChainRejudge(method, params, targetId)) this.rejudgeWorkers(targetId);
  }

  judgeWorker(worker, creator) {
    this.workerStates.set(worker, 'pending');
    const verdict = this.unsafeWorker(creator).then(
      (unsafe) => {
        if (this.workerVerdicts.get(worker) === verdict) {
          this.workerStates.set(worker, unsafe ? 'unsafe' : 'safe');
        }
        return unsafe;
      },
      () => {
        if (this.workerVerdicts.get(worker) === verdict) this.workerStates.set(worker, 'failed');
        return true;
      }
    );
    this.workerVerdicts.set(worker, verdict);
    return verdict;
  }

  async settledWorker(worker) {
    for (let n = 0; n < 8 && this.workerStates.get(worker) === 'pending'; n++)
      await this.workerVerdicts.get(worker);
    return this.workerStates.get(worker);
  }

  async withheld(sessionId, foreign, message) {
    if (this.hidden(sessionId)) return true;
    const proof = this.bindingProofs.get(message);
    if (proof ? !(await proof.check) : foreign && (await this.unplacedEvent(message))) return true;
    return this.creatorTurned(sessionId);
  }

  async creatorTurned(sessionId) {
    if (!this.workerCreators.has(sessionId)) return false;
    if ((await this.settledWorker(sessionId)) === 'safe' && !this.workerTurnedNow(sessionId))
      return false;
    this.closeWorker(sessionId);
    return true;
  }

  errorPageUrl(url) {
    return typeof url === 'string' && url.startsWith('chrome-error:');
  }

  errorFailedRecord(value) {
    if (typeof value === 'string' && value) return { url: value, loader: undefined };
    if (value && typeof value.url === 'string' && value.url) return value;
    return undefined;
  }

  errorFailedKnown(targetId) {
    const root = this.frameRoots.get(targetId);
    const remembered = this.errorFailedRecord(this.errored.get(targetId));
    if (remembered) return remembered.url;
    const marked = root && this.errorUrls.get(root);
    return typeof marked === 'string' && marked ? marked : undefined;
  }

  rememberFailedUrl(targetId, failed, frameId, loaderId) {
    if (typeof failed !== 'string' || !failed || !targetId) return;
    const root = frameId ?? this.frameRoots.get(targetId);
    const loader = loaderId ?? (root ? this.frameLoaders.get(root) : undefined);
    const current = root ? this.frameLoaders.get(root) : undefined;
    if (
      this.obsoleteFrame({ id: root, loaderId: loader }) ||
      (loader && current && loader !== current)
    )
      return;
    if (this.knownUrl(this.errorUrls.get(root)) && !this.knownUrl(failed)) return;
    this.errored.set(targetId, { url: failed, loader });
    if (!root) return;
    this.frameRoots.set(targetId, root);
    this.errorUrls.set(root, failed);
    if (loader) this.errorUrlLoaders.set(root, loader);
  }

  forgetFailedUrl(targetId) {
    if (!targetId) return;
    this.errored.delete(targetId);
    const root = this.frameRoots.get(targetId);
    if (!root) return;
    this.errorUrls.delete(root);
    this.errorUrlLoaders.delete(root);
  }

  async currentInfo(targetId, limit = ANSWER_MS, early) {
    if (early?.listedReject !== undefined) throw early.listedReject;
    const useEarly =
      typeof early?.arrivedAt === 'number' &&
      early.events === this.listedEvents &&
      Date.now() - early.arrivedAt <= LISTED_FRESH_MS;
    const answer = useEarly
      ? early.answer
      : await this.within(this.call('Target.getTargetInfo', { targetId }), limit);
    const info = answer?.result?.targetInfo;
    if (!answer || answer.error || info?.targetId !== targetId || typeof info.type !== 'string')
      return undefined;
    this.learn(info);
    return info;
  }

  async replacementTree(session, deadline, current) {
    const version = this.documentVersion;
    const answer = await this.call('Page.getFrameTree', {}, session, deadline, undefined, {
      current,
    });
    const tree = answer.result?.frameTree;
    return this.documentFrames(tree) ? { tree, version, session: answer.sessionId } : null;
  }

  confirmReplacement(targetId, observation) {
    if (!observation || this.retiredTargets.has(targetId)) return false;
    const { tree, version } = observation;
    return (
      this.observeDocuments(targetId, tree, version) &&
      !this.frameLive(tree.frame) &&
      !this.ownOrigin(targetId)
    );
  }

  async detachPrivate(sessionId, retired, release) {
    if (release) release.started = Date.now();
    const answer = await this.call('Target.detachFromTarget', { sessionId }).catch(() => null);
    if (
      answer &&
      !answer.error &&
      (!release || (answer.sessionId === undefined && !invalidAck(answer.result)))
    ) {
      if (release)
        release.confirmed =
          release.started <= release.detachedAt && Date.now() - release.started < NAV_MS;
      return true;
    }
    if (
      answer?.error &&
      !TIMEOUTS.has(answer) &&
      retired &&
      (await this.closedGuardian(retired, sessionId))
    )
      return true;
    this.fatalClose();
    return false;
  }

  async acquirePrivate(targetId, deadline, nav, requireRoot = false) {
    const answer = await this.call(
      'Target.attachToTarget',
      { targetId, flatten: true },
      undefined,
      deadline
    ).catch(() => null);
    if (nav) {
      nav.waiting.delete('Target.attachToTarget');
      if (answer?.error) nav.cause = answer.error.message;
    }
    const session = answer?.result?.sessionId;
    if (
      !answer ||
      TIMEOUTS.has(answer) ||
      (requireRoot && answer.sessionId !== undefined) ||
      (!answer.error && !(typeof session === 'string' && session))
    )
      this.fatalClose();
    if (
      this.removalKeys &&
      nav &&
      !this.closed &&
      !nav.retired &&
      !answer?.error &&
      answer?.sessionId === undefined &&
      session
    )
      nav.removalAttach = session;
    return answer?.error || this.closed ? null : session;
  }

  async withPrivate(
    targetId,
    owner,
    read,
    deadline,
    { transfer, release: inspection, proof } = {}
  ) {
    if (!this.attachLive(owner)) return null;
    const pending = { targetId, proof };
    this.pendingAttachments.add(pending);
    pending.attaching = Promise.resolve().then(() =>
      this.attachLive(owner)
        ? this.acquirePrivate(
            targetId,
            deadline,
            undefined,
            Boolean(transfer || inspection || proof)
          )
        : null
    );
    const release = () =>
      (pending.release ??= pending.attaching.then(
        async (session) =>
          !session || this.closed || this.detachPrivate(session, undefined, inspection)
      ));
    if (owner) owner.probe = release;
    let transferred = false;
    try {
      const session = await pending.attaching;
      if (!session) return null;
      if (proof && !this.unownedInspectionSession(session)) {
        this.fatalClose();
        return null;
      }
      if (!inspection && !proof) this.gone.delete(session);
      if (!this.attachLive(owner)) return null;
      const answer = await read(session);
      if (transfer && !pending.release) transferred = transfer(answer, session);
      return answer;
    } finally {
      if (!transferred) await release();
      if (inspection && this.srcdocReleases.get(inspection.session) === inspection)
        this.srcdocReleases.delete(inspection.session);
      this.pendingAttachments.delete(pending);
      if (owner) delete owner.probe;
    }
  }

  failedPageRoot(frame, info) {
    return (
      frame.parentId === undefined &&
      typeof frame.loaderId === 'string' &&
      !!frame.loaderId &&
      frame.url === ERROR_PAGE &&
      frame.unreachableUrl === info.url &&
      frame.unreachableURL === undefined &&
      ['null', '://', ''].includes(frame.securityOrigin)
    );
  }

  async verifyFailedTarget(info, owner, limit, hint) {
    const { targetId } = info;
    const deadline = Date.now() + limit;
    const revision = this.revisions.get(targetId);
    const guardian = this.navs.get(targetId);
    const session = guardian?.session;
    const proof =
      !session && this.route === 'extension' && info.type === 'page'
        ? { info, revision }
        : undefined;
    let checked = revision;
    const current = () =>
      this.attachLive(owner) &&
      this.revisions.get(targetId) === checked &&
      !proof?.changed &&
      (checked === revision || Date.now() < deadline);
    const read = async (session) => {
      if (proof?.session === session && proof.next === this.revisions.get(targetId))
        checked = proof.next;
      if (!current()) return false;
      const observe = () =>
        current() ||
        (this.closing &&
          !this.closed &&
          guardian?.admitted &&
          this.navs.get(targetId) === guardian &&
          this.revisions.get(targetId) === revision &&
          !this.relatedHeld(targetId) &&
          Date.now() < deadline &&
          this.liveGuardian(guardian, session));
      const observed = await this.replacementTree(session, deadline, observe);
      if (!observed || observed.session !== session || !current()) return false;
      const frame = observed.tree.frame;
      if (checked !== revision && !this.failedPageRoot(frame, info)) return false;
      if (hint && Date.now() < deadline) this.cutHintSessions(info, hint, session, frame);
      if (!this.confirmReplacement(targetId, observed)) return false;
      return (
        frame.url === ERROR_PAGE &&
        (frame.unreachableUrl ?? this.savedDocument(targetId, frame)?.failed) === info.url &&
        !this.privateTarget(info)
      );
    };
    const verified = session
      ? await read(session)
      : await this.withPrivate(targetId, owner, read, deadline, { proof });
    return Boolean(verified) && current() && !this.surfaceHeld(info);
  }

  async probeReplacement(targetId, limit, owner) {
    const deadline = Date.now() + limit;
    const observation = await this.withPrivate(
      targetId,
      owner,
      (session) => this.replacementTree(session, deadline),
      deadline
    );
    return this.attachLive(owner) && this.confirmReplacement(targetId, observation);
  }

  attachLive(owner) {
    if (!owner) return !this.closing && !this.closed;
    if (owner.entry)
      return (
        owner.entry.owner === owner &&
        this.sessions.get(owner.sessionId) === owner.entry &&
        this.live(owner.sessionId, owner.entry.targetId)
      );
    return !this.finished.has(owner.message) && this.owns(owner.message);
  }

  watchOwner(sessionId) {
    const entry = this.sessions.get(sessionId);
    return (entry.owner ??= { entry, sessionId });
  }

  finishWatch(sessionId, published = false) {
    const entry = this.sessions.get(sessionId);
    if (!entry?.owner) return;
    const owner = entry.owner;
    delete entry.owner;
    return this.finishAttach(owner, published ? {} : { error: { message: PROTECTED } });
  }

  cutHintSessions(info, hint, guardian, frame) {
    const { targetId, url } = info;
    if (
      this.hints.get(targetId) !== hint ||
      hint.params.targetInfo.url !== url ||
      !NAV_TYPES.has(info.type) ||
      this.retiredTargets.has(targetId) ||
      frame.parentId ||
      typeof frame.loaderId !== 'string' ||
      !frame.loaderId ||
      this.frameRoots.get(targetId) !== frame.id ||
      frame.url !== url ||
      !/^https?:/i.test(url) ||
      !URL.canParse(url) ||
      !this.is.url(url)
    )
      return;
    const nav = this.navs.get(targetId);
    if (
      !nav?.admitted ||
      nav.targetId !== targetId ||
      nav.failed ||
      nav.retired ||
      nav.session !== guardian ||
      this.navSessions.get(guardian) !== nav
    )
      return;
    for (const [sessionId, ticket] of this.quarantined) {
      const receipt = ticket.receipt;
      if (
        ticket.hint === hint &&
        receipt?.nav === nav &&
        receipt.guardian === guardian &&
        receipt.revision === this.revisions.get(targetId) &&
        receipt.doc.frameId === frame.id &&
        receipt.doc.loaderId === frame.loaderId &&
        this.sameWorldDocument(guardian, receipt.doc) &&
        receipt.entry === this.sessions.get(sessionId) &&
        this.live(sessionId, targetId) &&
        !this.detachedSessions.has(sessionId) &&
        this.shown.has(sessionId) &&
        this.published.has(sessionId)
      )
        this.cut(sessionId, receipt.entry.parent, false);
    }
  }

  async current(targetId, limit = ANSWER_MS, early, attaching, { hint, metadata } = {}) {
    const info = await this.currentInfo(targetId, limit, early);
    if (
      await this.ownerRefusal(targetId, info, limit, {
        inspection: this.srcdocInspections.get(hint),
        metadata,
        attaching,
      })
    )
      return true;
    if (info && !attaching && this.refusedSetups.has(targetId)) {
      await this.checkRefusedSetup(targetId);
      if (this.refusedSetups.has(targetId)) return true;
    }
    if (
      (info?.type === 'page' && info.url === ERROR_PAGE) ||
      (NAV_TYPES.has(info?.type) && info.documentURL === ERROR_PAGE && !this.is.url(info.url)) ||
      this.childErrorCandidate(info) ||
      this.needsHostProof(info)
    ) {
      const session = this.navs.get(targetId)?.session;
      const verified = session
        ? this.confirmReplacement(targetId, await this.replacementTree(session, Date.now() + limit))
        : await this.probeReplacement(targetId, limit, attaching);
      return !verified || this.privateTarget(info);
    }
    if (
      info &&
      NAV_TYPES.has(info.type) &&
      (this.is.target(info) || (info.documentURL === ERROR_PAGE && this.is.url(info.url)))
    ) {
      return !(await this.verifyFailedTarget(info, attaching, limit, hint));
    }
    if (!info || isHeld(targetId) || !this.ownOrigin(targetId) || this.is.target(info))
      return this.target(targetId);
    const nav = this.navs.get(targetId);
    if (nav?.session && !nav.retired) {
      const observed = await this.replacementTree(nav.session, Date.now() + limit);
      if (!this.confirmReplacement(targetId, observed)) return true;
    } else if (
      attaching &&
      NAV_TYPES.has(info.type) &&
      !(await this.probeReplacement(targetId, limit, attaching))
    )
      return true;
    return this.target(targetId);
  }

  relatedProof(owner, targetId) {
    const seen = new Set();
    for (let id = targetId; id && !seen.has(id); id = this.targets.get(id)?.parentId) {
      if (id === owner) return true;
      seen.add(id);
    }
    return false;
  }

  pageProof(owner, targetId) {
    return (
      this.relatedProof(owner, targetId) &&
      !(targetId !== owner && this.targets.get(targetId)?.type === 'iframe')
    );
  }

  uncertainProof(targetId, uncertain = true, cause = 'unverified') {
    if (!targetId || this.retiredTargets.has(targetId)) return false;
    if (uncertain) {
      if (!this.failedProof.has(targetId) || cause === 'unverified')
        this.failedProof.set(targetId, cause);
      this.proofNeeded.add(targetId);
      this.proofEpoch.set(targetId, (this.proofEpoch.get(targetId) ?? 0) + 1);
      this.proofCommits.delete(targetId);
      for (const edge of this.aggregateByChild.get(targetId) ?? []) {
        edge.placed = undefined;
        edge.required = true;
      }
      if (this.aggregateByChild.has(targetId)) this.stopCasts();
    }
    for (const command of this.pendingContent)
      if (this.pageProof(this.sessions.get(command.sessionId)?.targetId, targetId))
        this.unsafe.add(command);
    return false;
  }

  async proveContent(message) {
    if (!message.sessionId || !contentRead(message.method)) return true;
    const owner = this.sessions.get(message.sessionId)?.targetId;
    for (const record of this.contextChecks.get(message.sessionId)?.values() ?? [])
      if (!record.done && (await this.answered(record.promise)) !== true) return false;
    const needed = [...this.proofNeeded].filter((id) => this.pageProof(owner, id));
    if (
      owner &&
      (this.hidden(message.sessionId) || this.targets.get(owner)?.guarded) &&
      !needed.includes(owner)
    )
      needed.push(owner);
    if (
      needed.length &&
      message.method === 'Page.captureScreenshot' &&
      (await this.blankShot(message.sessionId)) &&
      !this.locked(message.sessionId, true)
    )
      return true;
    for (const id of needed) if (!(await this.proveTarget(id))) return false;
    return true;
  }

  async proveTarget(id) {
    const owned = [...this.sessions].filter(([, entry]) => entry.targetId === id);
    if (!owned.length) return this.provePlacement(id);
    const live = ([session]) =>
      this.shown.has(session) && !this.blocked.has(session) && !this.gone.has(session);
    for (const [session, entry] of [...owned.filter(live), ...owned.filter((item) => !live(item))])
      if (
        this.sessions.get(session) === entry &&
        (await (this.shown.has(session)
          ? this.inspect(
              session,
              id,
              entry.parent,
              false,
              undefined,
              this.publishedChildProof(session, id, entry)
            )
          : this.watch(session, id, entry.parent)))
      )
        return true;
    return false;
  }

  async provePlacement(targetId) {
    const sessionId = this.scopes.get(targetId)?.sessionId;
    if (
      !sessionId ||
      this.placements.get(sessionId) !== targetId ||
      this.retiredTargets.has(targetId) ||
      (await this.answered(this.current(targetId))) !== false
    )
      return false;
    return this.verify(sessionId);
  }

  pauseRegistration(message) {
    const { method, sessionId, params = {} } = message;
    if (
      method !== 'Fetch.requestPaused' ||
      typeof params.requestId !== 'string' ||
      !params.requestId ||
      params.responseStatusCode !== undefined ||
      params.responseErrorReason !== undefined
    )
      return;
    const entry = this.sessions.get(sessionId);
    if (
      entry?.published &&
      entry.documentPattern?.accepted &&
      this.publishing(sessionId, entry.targetId, entry) &&
      this.shown.has(sessionId) &&
      !this.privateSessions.has(sessionId) &&
      this.strandable(entry.targetId) &&
      !this.targets.get(entry.targetId)?.guarded &&
      this.currentDocumentOrdinary(sessionId) &&
      !this.eventError(message)
    )
      return entry.documentPattern;
  }

  noteSubscription(message, stamp, original) {
    if (message.id !== undefined || !/^(?:Network|Fetch)\./.test(message.method)) return;
    const entry = this.sessions.get(message.sessionId);
    const witness = this.subscriptionProof.get(entry?.targetId)?.childProof;
    const commit = entry?.contextTurn && this.navs.get(entry.targetId)?.contextCommit;
    const failed = this.subscriptionFailed(message.sessionId, commit);
    const registration = this.pauseRegistration(message);
    const native = registration && failed && this.native?.arrival(message, entry);
    const candidate =
      registration &&
      failed &&
      witness?.record.entry === entry &&
      message.params?.frameId === witness?.root &&
      witness?.opened &&
      this.childCurrent(witness) &&
      stamp?.fresh === true &&
      this.placement.live(original) &&
      this.laterStamp(stamp, witness.opened)
        ? witness
        : undefined;
    if (entry?.contextTurn || registration)
      this.subscriptionArrivals.set(message, {
        turn: entry.contextTurn,
        commit,
        failed,
        registration,
        native,
        candidate,
        original: candidate && original,
        ingress: candidate && stamp.ingress,
      });
    if (
      failed &&
      !native &&
      !candidate &&
      !['Network.loadingFinished', 'Network.loadingFailed'].includes(message.method)
    )
      this.unsafe.add(message);
  }

  subscriptionWithheld(sessionId, source) {
    const arrival = this.subscriptionArrivals.get(source);
    return (
      arrival?.turn !== this.sessions.get(sessionId)?.contextTurn ||
      this.subscriptionFailed(sessionId, arrival?.commit)
    );
  }

  subscriptionFailed(sessionId, commit) {
    if (this.failedScope(sessionId)) return true;
    const entry = this.sessions.get(sessionId);
    const id = entry?.targetId;
    const cause = this.subscriptionProof.get(id);
    return (
      !!cause &&
      !(
        commit &&
        commit === cause.nav?.contextCommit &&
        cause.entry === entry &&
        cause.epoch === this.proofEpoch.get(id) &&
        this.verifiedReplacement(cause, this.navs.get(id))
      )
    );
  }

  failedScope(sessionId) {
    const owner = this.sessions.get(sessionId)?.targetId;
    return [...this.failedProof.keys()].some((id) => this.pageProof(owner, id));
  }

  contextOwner({ method, sessionId, params = {} }, arriving = false) {
    const entry = this.sessions.get(sessionId);
    if (!entry?.published || !this.runtimes.has(sessionId)) return;
    const { targetId } = entry;
    if (
      !this.shown.has(sessionId) ||
      !this.live(sessionId, targetId) ||
      this.quarantined.has(sessionId) ||
      this.retiredTargets.has(targetId) ||
      this.failedProof.has(targetId) ||
      this.pendingTarget(targetId) ||
      this.relatedHeld(targetId)
    )
      return;
    const target = this.targets.get(targetId);
    if (!target || target.guarded || this.is.url(target.url)) return;
    const root = this.frameRoots.get(targetId);
    const commit = this.proofCommits.get(targetId);
    if (
      target.openerId &&
      (target.url === BLANKED || this.frames.get(root) === BLANKED || commit?.url === BLANKED) &&
      !(
        entry.blankContextLoader &&
        commit?.url === BLANKED &&
        commit.id === root &&
        commit.loader === entry.blankContextLoader
      )
    )
      return;
    if (method !== 'Runtime.executionContextCreated') return { entry };
    const frame = params.context?.auxData?.frameId;
    if (frame === undefined && WORKER_TYPES.has(target.type)) return { entry };
    if (!frame || this.is.url(this.frames.get(frame)) || this.errorFrames.has(frame)) return;
    if (frame === root) return { entry };
    if (this.targets.has(frame)) return;
    const scope = this.scopes.get(targetId);
    if (scope?.treeFrames?.has(frame)) return { entry };
    if (arriving && scope?.attachedFrames.has(frame)) {
      const refresh = this.placementsPending.get(targetId)?.promise;
      if (refresh) return { entry, refresh };
    }
  }

  forgetBindings(frameId, rootTarget, frames) {
    for (const { targetId, bindings } of this.sessions.values()) {
      if (!bindings?.size) continue;
      if (targetId === rootTarget) bindings.clear();
      else {
        frames ??= this.relatedFrames([frameId]);
        sweep(bindings, (binding) => frames.has(binding.frameId));
      }
    }
  }

  bindingPlaced({ sessionId, params }, binding, path) {
    const session = this.sessions.get(sessionId);
    if (!binding || session?.bindings?.get(params.executionContextId) !== binding) return false;
    let target = session.targetId;
    const seen = new Set();
    for (let frame = binding.frameId; frame && !seen.has(frame); frame = this.parents.get(frame)) {
      const scope = this.scopes.get(target);
      if (
        !scope?.ready ||
        !scope.treeFrames?.has(frame) ||
        scope.extensionOwners?.has(frame) ||
        this.errorFrames.has(frame) ||
        this.unsafeUrl(this.frames.get(frame)) ||
        this.pendingTarget(target)
      )
        return false;
      path?.push(frame, scope.treeFrames, this.revisions.get(target));
      if (frame === scope.root) {
        if (!scope.parent) return true;
        target = scope.parent;
      }
      seen.add(frame);
    }
    return false;
  }

  bindingOpenerDocument(target) {
    const id = target?.openerId;
    const owner = this.targets.get(id);
    const scope = this.scopes.get(id);
    if (
      owner?.type !== 'page' ||
      id === target?.info.targetId ||
      !scope?.ready ||
      !scope.ownersReady ||
      this.relatedHeld(id) ||
      this.ownOrigin(id) ||
      this.pageLocked(id) ||
      this.pendingTarget(id) ||
      this.errorRecord(id) ||
      this.retiredTargets.has(id) ||
      this.privateTarget(owner.info)
    )
      return;
    const frame = target.info.openerFrameId ?? scope.root;
    if (!target.info.openerFrameId && (scope.treeFrames?.size !== 1 || scope.owners.size)) return;
    const doc = this.ownOrigins.get(frame);
    if (
      doc?.frame === frame &&
      doc.loader &&
      doc.loader === scope.bindingLoaders?.get(frame) &&
      scope.treeFrames.has(frame) &&
      !doc.positive &&
      !doc.errorPage &&
      !doc.failedUrl &&
      !this.hiddenFrames().has(frame) &&
      !this.failedOriginReads.has(frame) &&
      this.sameDocumentOrdinary(this.frames.get(frame)) &&
      URL.parse(this.frames.get(frame))?.origin === doc.origin &&
      doc.origin !== 'null'
    )
      return doc;
  }

  currentRootBinding(message, proof) {
    const { sessionId } = message;
    const { root, doc, binding, openerId, opener } = proof;
    const target = this.targets.get(doc.targetId);
    const scope = this.scopes.get(doc.targetId);
    return Boolean(
      target?.type === 'page' &&
        target.reported === 'about:blank' &&
        target.info?.targetId === doc.targetId &&
        !target.parentId &&
        !target.parentFrameId &&
        !this.parents.has(binding.frameId) &&
        !scope?.parent &&
        scope?.root === binding.frameId &&
        this.frames.get(binding.frameId) === 'about:blank' &&
        target.openerId === openerId &&
        target.info.openerFrameId === proof.openerFrameId &&
        (!openerId ||
          (opener &&
            this.bindingOpenerDocument(target) === opener &&
            this.revisions.get(openerId) === proof.openerRevision &&
            this.navs.get(openerId) === proof.openerNav &&
            this.scopes.get(openerId)?.loader === proof.openerRootLoader)) &&
        root?.unplaced === binding.context &&
        this.unplacedRoot(sessionId, root) &&
        this.worlds.get(sessionId)?.ids.get(binding.context.id) === root &&
        this.worlds.get(sessionId)?.isolated.has(binding.context.id)
    );
  }

  currentBindingProof(message, proof) {
    const { sessionId } = message;
    const { binding, doc, path } = proof;
    const now = [];
    return (
      Date.now() < proof.deadline &&
      this.bindingPlaced(message, binding, now) &&
      now.length === path.length &&
      now.every((item, i) => item === path[i]) &&
      doc.targetId === binding.targetId &&
      this.shown.has(sessionId) &&
      this.sessions.get(sessionId)?.bindings?.get(binding.context.uniqueId) === binding &&
      (proof.root
        ? this.currentRootBinding(message, proof)
        : this.placedBindingDocument(sessionId, doc)) &&
      !this.hiddenContext(sessionId, binding.context) &&
      !this.concealed(sessionId) &&
      this.runtimes.has(sessionId) &&
      !this.locked(sessionId)
    );
  }

  placedBindingDocument(sessionId, doc) {
    return (
      typeof doc.loaderId === 'string' &&
      doc.loaderId.length > 0 &&
      this.scopes.get(doc.targetId)?.bindingLoaders?.get(doc.frameId) === doc.loaderId &&
      this.worldStatus(sessionId, doc) === false
    );
  }

  ordinaryBindingOrigin(value, proof) {
    const { doc, binding, root, opener } = proof;
    if (root && value === 'null') return true;
    if (!this.sameDocumentOrdinary(value)) return false;
    const origin = URL.parse(value)?.origin;
    return root
      ? !opener || opener.origin === origin
      : origin === binding.context.origin &&
          URL.parse(this.frames.get(doc.frameId))?.origin === origin;
  }

  async verifyRootOpener(proof) {
    const { doc, openerId, opener } = proof;
    const observed = await this.call(
      'Target.getTargetInfo',
      { targetId: doc.targetId },
      undefined,
      proof.deadline
    );
    const root = observed?.result?.targetInfo;
    if (
      observed?.error ||
      root?.targetId !== doc.targetId ||
      root.type !== 'page' ||
      root.url !== 'about:blank' ||
      root.parentId ||
      root.parentFrameId ||
      root.openerId !== openerId ||
      root.openerFrameId !== proof.openerFrameId
    )
      return false;
    if (!openerId) return !root.openerFrameId;
    const session = this.navs.get(openerId)?.session;
    if (
      !session ||
      this.bindingOpenerDocument(this.targets.get(doc.targetId)) !== opener ||
      this.navs.get(openerId) !== proof.openerNav
    )
      return false;
    const seen = await this.replacementTree(session, proof.deadline);
    const frames = seen && this.documentFrames(seen.tree);
    if (!root.openerFrameId && frames?.length !== 1) return false;
    const frame = frames?.find((f) => f.id === opener.frame);
    return Boolean(
      frame?.loaderId === opener.loader &&
        !this.is.frame(frame) &&
        this.sameDocumentOrdinary(frame.url) &&
        URL.parse(frame.url)?.origin === opener.origin
    );
  }

  async verifyBinding(message, proof) {
    const { binding, doc } = proof;
    const { context } = binding;
    const answer = await this.contextAnswer(
      {
        message: { sessionId: message.sessionId, params: { context } },
        targetId: doc.targetId,
        deadline: proof.deadline,
      },
      { uniqueContextId: context.uniqueId }
    );
    const value = answer?.result?.result?.value;
    proof.confirmed = Boolean(
      !answer?.error &&
        !answer?.result?.exceptionDetails &&
        this.ordinaryBindingOrigin(value, proof) &&
        (!proof.root || (await this.verifyRootOpener(proof))) &&
        !this.is.frame({ url: value, contextOrigin: context.origin }) &&
        this.currentBindingProof(message, proof)
    );
    return proof.confirmed;
  }

  receiveBindingCall(message, binding) {
    const path = [];
    if (!this.bindingPlaced(message, binding, path)) return;
    if (binding.context) {
      const { context } = binding;
      const { sessionId, params } = message;
      const doc = this.worldDocument(sessionId, binding.frameId);
      const root = !doc.loaderId && this.worlds.get(sessionId)?.ids.get(context.id);
      const target = this.targets.get(doc.targetId);
      const openerId = (root && target?.openerId) || undefined;
      const proof = {
        binding,
        path,
        doc,
        root,
        deadline: Date.now() + ANSWER_MS,
        openerId,
        openerFrameId: target?.info?.openerFrameId,
        openerRevision: this.revisions.get(openerId),
        openerNav: this.navs.get(openerId),
        openerRootLoader: this.scopes.get(openerId)?.loader,
        opener: openerId ? this.bindingOpenerDocument(target) : undefined,
      };
      if (
        typeof context.uniqueId !== 'string' ||
        !context.uniqueId ||
        !Number.isSafeInteger(context.id) ||
        params.executionContextId !== context.id ||
        typeof params.name !== 'string' ||
        typeof params.payload !== 'string' ||
        Object.keys(params).some(
          (key) => !['name', 'executionContextId', 'payload'].includes(key)
        ) ||
        !this.currentBindingProof(message, proof)
      )
        return;
      this.bindingProofs.set(message, proof);
      proof.check = this.verifyBinding(message, proof).catch(() => false);
    }
    this.bindingEvents.set(message, binding);
  }

  rememberBindingRequest(message) {
    if (message.method !== 'Page.createIsolatedWorld') return;
    const session = this.sessions.get(message.sessionId);
    if (session)
      (session.bindings ??= new Map()).set(message, { frameId: message.params?.frameId });
  }

  forgetBindingKey(bindings, key) {
    const context = bindings?.get(key)?.context;
    if (context) {
      bindings.delete(context.id);
      bindings.delete(context.uniqueId);
    } else bindings?.delete(key);
  }

  rememberBindingContext(sessionId, session, context) {
    const { id, uniqueId, auxData } = context;
    this.forgetBindingKey(session.bindings, id);
    if (typeof uniqueId === 'string') this.forgetBindingKey(session.bindings, uniqueId);
    if (auxData?.type !== 'isolated' || typeof auxData.frameId !== 'string' || !auxData.frameId)
      return;
    const frameId = auxData.frameId;
    const unplaced = !this.worldDocument(sessionId, frameId).loaderId;
    const binding = {
      frameId,
      targetId: session.targetId,
      context: unplaced ? context : undefined,
    };
    const bindings = (session.bindings ??= new Map());
    bindings.set(id, binding);
    if (unplaced && typeof uniqueId === 'string' && uniqueId) bindings.set(uniqueId, binding);
  }

  receiveBinding(message, was) {
    const { sessionId, method, params = {}, result } = message;
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (method === 'Runtime.bindingCalled')
      this.receiveBindingCall(message, session.bindings?.get(params.executionContextId));
    if (method === 'Runtime.executionContextsCleared') delete session.bindings;
    if (method === 'Runtime.executionContextDestroyed')
      this.forgetBindingKey(session.bindings, params.executionContextId);
    if (method === 'Runtime.executionContextCreated' && params.context)
      this.rememberBindingContext(sessionId, session, params.context);
    if (was?.method === 'Page.createIsolatedWorld') {
      const binding = session.bindings?.get(was);
      session.bindings?.delete(was);
      const id = result?.executionContextId;
      if (binding && id !== undefined && !session.bindings.has(id))
        session.bindings.set(id, binding);
    }
  }

  receiveContext(message) {
    const { method, sessionId, params = {} } = message;
    if (method?.startsWith('Runtime.executionContext')) {
      const owner = this.contextOwner(message, true);
      if (owner) this.contextOwners.set(message, owner);
    }
    const previous = this.contextChecks.get(sessionId);
    if (method === 'Runtime.executionContextsCleared') {
      for (const record of previous?.values() ?? []) this.retireContext(record);
      this.contextChecks.delete(sessionId);
      this.worlds.delete(sessionId);
      this.forgetProbeSession(sessionId);
    }
    if (method === 'Runtime.executionContextDestroyed') this.destroyedWorld(sessionId, params);
    const context = params.context;
    if (method === 'Runtime.executionContextCreated' && context) {
      const doc = this.worldDocument(sessionId, context.auxData?.frameId);
      this.contextDocument(sessionId, context);
      this.worldDocuments.set(context, this.createdWorld(sessionId, context, doc));
    }
    if (
      method !== 'Runtime.executionContextCreated' ||
      !context?.auxData?.isDefault ||
      (!this.runtimes.has(sessionId) && !this.primed.has(sessionId))
    )
      return;
    const records = previous ?? new Map();
    this.retireContext(records.get(context.id));
    this.contextChecks.set(sessionId, records);
    const { targetId, loaderId } = this.worldDocuments.get(context);
    const nav = this.navs.get(targetId);
    const record = {
      message,
      entry: this.sessions.get(sessionId),
      done: false,
      targetId,
      loader: loaderId,
      revision: this.revisions.get(targetId),
      reported: this.frameLocation(targetId, context.auxData?.frameId),
      nav,
      guardian: nav?.session,
    };
    this.native?.child(record);
    if (this.placement) this.noteExtensionChild(record);
    records.set(context.id, record);
    this.readContext(record);
  }

  readContext(record) {
    delete record.deadline;
    record.done = false;
    record.confirmed = false;
    record.promise = this.checkContext(record).finally(() => {
      record.done = true;
    });
    return record.promise;
  }

  async retryFailedOrigin(sessionId, method) {
    if (!this.failedOriginReads.size || !sealable(method)) return;
    const targetId = this.scopeTarget(sessionId);
    const root = this.mainFrame(sessionId) ?? targetId;
    const frames = this.relatedFrames([root, ...(this.scopes.get(targetId)?.frames ?? [])]);
    for (const id of frames) {
      const failed = this.failedOriginReads.get(id);
      if (
        failed &&
        this.contextChecks.get(failed.message.sessionId)?.get(failed.message.params.context.id) ===
          failed
      )
        await (failed.done ? this.readContext(failed) : failed.promise);
    }
  }

  async retryContext(record) {
    const {
      sessionId,
      params: { context },
    } = record.message;
    const id = context.auxData.frameId;
    const scope = this.scopes.get(record.targetId);
    if (
      !scope ||
      this.is.frame({ url: this.frames.get(id), contextOrigin: context.origin }) ||
      scope.knownProtectedOwner ||
      this.contentErrors.has(id)
    )
      return false;
    record.deadline ??= Date.now() + ANSWER_MS;
    const left = record.deadline - Date.now();
    if (left <= 0) return false;
    await pause(Math.min(100, left));
    return (
      Date.now() < record.deadline && this.contextChecks.get(sessionId)?.get(context.id) === record
    );
  }

  contextAnswer(record, where) {
    const id = record.message.params.context.auxData?.frameId;
    const url = this.frames.get(id) ?? this.targets.get(record.targetId)?.url ?? '';
    record.originOnly = this.is.inheriting(url);
    const expression = record.originOnly ? 'self.origin' : 'location.href';
    return this.within(
      this.call(
        'Runtime.evaluate',
        { expression, returnByValue: true, silent: true, ...where },
        record.message.sessionId
      ),
      record.deadline ? Math.max(0, Math.min(ANSWER_MS, record.deadline - Date.now())) : ANSWER_MS
    );
  }

  dropLogSummary() {
    const held = this.dropLogHeld;
    if (!held) return;
    this.dropLogHeld = 0;
    console.warn(`the CDP guard suppressed ${held} dropped event log(s)`);
  }

  rateLimitedWarn(key, line) {
    const now = Date.now();
    if (!this.dropLogAt || now - this.dropLogAt >= DROP_LOG_MS) {
      this.dropLogSummary();
      this.dropLogAt = now;
      this.dropLogLines = 0;
      this.dropLogSeen.clear();
      this.after(DROP_LOG_MS, () => {
        if (this.dropLogAt === now) this.dropLogSummary();
      });
    }
    if (this.dropLogSeen.has(key) || this.dropLogLines >= DROP_LOG_CAP) {
      this.dropLogHeld += 1;
      return;
    }
    this.dropLogSeen.add(key);
    this.dropLogLines += 1;
    console.warn(line);
  }

  droppedContext(message, why) {
    const target = this.sessions.get(message.sessionId)?.targetId;
    const context = message.params?.context?.id ?? message.params?.executionContextId;
    this.rateLimitedWarn(
      `${message.method}\0${target}\0${context}\0${why}`,
      `the CDP guard dropped ${message.method}: target ${target}, context ${context}, ${why}`
    );
  }

  logPageLockRefusal(sessionId, method) {
    let id = this.scopeTarget(sessionId);
    const seen = new Set();
    while (id && !seen.has(id)) {
      seen.add(id);
      const scope = this.scopes.get(id);
      const owners = scope?.remoteBackendOwners;
      if (owners?.size && !scope.privatePlaced) {
        const ids = [...owners.keys()];
        const placement = scope.privatePlacement;
        const outcome = placement?.outcome ?? 'suspended';
        const framesRevision = placement?.framesRevision;
        const tabRevision = placement?.tabRevision === this.revisions.get(id) ? 'current' : 'stale';
        this.rateLimitedWarn(
          `pageLock\0${id}\0${method}\0${scope.privatePlaced}\0${ids.join(',')}\0${outcome}\0${framesRevision}\0${tabRevision}`,
          `the CDP guard refused a page read: target ${id}, ${method}, privatePlaced ${scope.privatePlaced}, remoteBackendOwners ${ids.length} [${ids.join(', ')}], placement ${outcome}, framesRevision ${framesRevision}, tabRevision ${tabRevision}`
        );
        return;
      }
      id = scope?.parent;
    }
  }

  retireContext(record) {
    if (!record || record.done) return;
    const {
      entry,
      targetId,
      message: { sessionId },
    } = record;
    if (!entry || !this.publishing(sessionId, targetId, entry)) return;
    entry.contextTurn = {};
    const failed = this.subscriptionProof.get(targetId);
    if (failed && (!failed.entry || (failed.entry === entry && failed.loader === record.loader)))
      return;
    if (!this.verifiedReplacement(record, this.navs.get(targetId))) {
      this.subscriptionProof.set(targetId, failed ? true : record);
      record.epoch = this.proofEpoch.get(targetId);
      if (!failed && record.child) this.native.retired(record);
      if (!failed && record.childRoot) this.startChildCheck(record);
    }
  }

  noteExtensionChild(record) {
    const { message, entry, targetId, nav } = record;
    const { context } = message.params;
    const frame = context.auxData.frameId;
    const root = this.frameRoots.get(targetId);
    const scope = this.scopes.get(targetId);
    const loader = nav?.contextCommit?.loader ?? scope?.loader;
    if (
      entry &&
      root &&
      loader &&
      frame !== root &&
      typeof context.uniqueId === 'string' &&
      context.uniqueId &&
      this.contextOwners.get(message)?.entry === entry &&
      scope?.treeFrames?.has(frame) &&
      !scope.knownProtectedOwner &&
      !this.failedScope(message.sessionId) &&
      !this.locked(message.sessionId) &&
      !this.is.contextOrigin(context.origin) &&
      !this.is.url(this.frames.get(frame)) &&
      !this.errorFrames.has(frame) &&
      !this.contentErrors.has(frame)
    )
      record.childRoot = { id: root, url: this.targets.get(targetId)?.url, loader };
  }

  startChildCheck(record) {
    const { targetId, nav, entry } = record;
    const { loader } = record.childRoot;
    const tab = Number(targetId);
    if (
      !nav?.session ||
      !loader ||
      !Number.isSafeInteger(tab) ||
      tab < 0 ||
      String(tab) !== targetId
    )
      return;
    const proof = {
      record,
      tab,
      loader,
      turn: entry.contextTurn,
      revision: this.revisions.get(targetId),
      root: record.childRoot.id,
      url: record.childRoot.url,
    };
    record.childProof = proof;
    void this.checkRetiredChild(proof)
      .catch(() => {})
      .finally(() => {
        if (!proof.opened) delete record.childProof;
      });
  }

  childCurrent(proof) {
    const { record, revision, turn, root, url } = proof;
    const {
      entry,
      nav,
      targetId,
      epoch,
      message: { sessionId },
    } = record;
    return (
      record.childProof === proof &&
      this.subscriptionProof.get(targetId) === record &&
      this.proofEpoch.get(targetId) === epoch &&
      this.revisions.get(targetId) === revision &&
      entry.contextTurn === turn &&
      this.publishing(sessionId, targetId, entry) &&
      entry.published &&
      this.shown.has(sessionId) &&
      !this.quarantined.has(sessionId) &&
      this.navs.get(targetId) === nav &&
      this.navSessions.get(nav.session) === nav &&
      this.strandable(targetId, nav) &&
      !nav.scrub &&
      !this.opening.has(nav.session) &&
      !this.targets.get(targetId)?.guarded &&
      !this.retiredTargets.has(targetId) &&
      !this.placementsPending.has(targetId) &&
      !this.scopes.get(targetId)?.protectedOwner &&
      !this.scopes.get(targetId)?.remoteBackendOwners?.size &&
      !this.gone.has(nav.session) &&
      this.frameRoots.get(targetId) === root &&
      this.scopes.get(targetId)?.loader === proof.loader &&
      this.frames.get(root) === url &&
      this.targets.get(targetId)?.url === url &&
      !this.unsafeUrl(url) &&
      !this.locked(sessionId) &&
      [...(this.contextChecks.get(sessionId)?.values() ?? [])].every(
        (item) => item.done || item === record
      ) &&
      !this.closed &&
      !this.closing &&
      !nav.retired &&
      !this.rootSealed(sessionId) &&
      !this.errorRecord(targetId) &&
      !this.pendingTarget(targetId) &&
      ![...this.failedProof.keys()].some((id) => this.relatedProof(targetId, id)) &&
      ![...this.subscriptionProof].some(
        ([id, cause]) => cause !== record && this.relatedProof(targetId, id)
      )
    );
  }

  rootInventory(list, { root, loader }) {
    return (
      list?.version === 2 &&
      Number.isSafeInteger(list.revision) &&
      list.revision >= 0 &&
      list.rootFrameId === root &&
      list.rootLoaderId === loader &&
      Array.isArray(list.frames) &&
      list.frames.length === 1 &&
      list.frames[0]?.kind === 'ordinary' &&
      list.frames[0].frameId === 0 &&
      list.frames[0].parentFrameId === -1 &&
      Array.isArray(list.localFrames) &&
      list.localFrames.length === 1 &&
      list.localFrames[0] === root &&
      Array.isArray(list.remoteOwners) &&
      !list.remoteOwners.length
    );
  }

  async checkRetiredChild(proof) {
    if (!this.childCurrent(proof)) return;
    const {
      record: { nav, targetId },
      loader,
      url,
      root,
      tab,
    } = proof;
    const list = await this.answered(this.privateFrames(targetId));
    if (
      !this.rootInventory(list, proof) ||
      !this.placement?.live(list) ||
      !this.childCurrent(proof)
    )
      return;
    const deadline = Date.now() + ANSWER_MS;
    const current = () => this.childCurrent(proof) && Date.now() < deadline;
    const target = await this.openerInfo(targetId);
    if (
      !target ||
      !current() ||
      !this.sameAttachedTargetInfo(target, this.targets.get(targetId)?.info) ||
      target.type !== 'page' ||
      target.url !== url ||
      target.parentId ||
      target.openerId ||
      this.hinted(target) ||
      this.errorRecord(targetId) ||
      this.pendingTarget(targetId)
    )
      return;
    const tree = await this.call('Page.getFrameTree', {}, nav.session, deadline, undefined, {
      current,
      observe: false,
    });
    const frames = !tree.error && this.documentFrames(tree.result?.frameTree);
    if (
      !current() ||
      tree.sessionId !== nav.session ||
      frames?.length !== 1 ||
      !this.ordinaryPlacementRoot(frames[0], root, url, loader)
    )
      return;
    const owners = await this.call(
      'DOMSnapshot.captureSnapshot',
      { computedStyles: [], includeDOMRects: false, includePaintOrder: false },
      nav.session,
      deadline,
      undefined,
      { current, observe: false }
    );
    if (
      !current() ||
      owners.error ||
      owners.sessionId !== nav.session ||
      !this.rootWithoutOwners(owners.result, root, url) ||
      !this.placement?.live(list)
    )
      return;
    const opened = await this.answered(this.placement.fence(tab, list));
    if (
      this.childCurrent(proof) &&
      this.placement.live(opened) &&
      this.laterStamp(opened, {
        framesRevision: list.revision,
        rootLoaderId: loader,
        ingress: list.revision,
      })
    )
      proof.opened = opened;
  }

  rootWithoutOwners(snapshot, root, url) {
    const { documents, strings } = snapshot ?? {};
    const document = documents?.[0];
    const nodes = document?.nodes;
    return (
      Array.isArray(documents) &&
      documents.length === 1 &&
      Array.isArray(strings) &&
      strings[document?.frameId] === root &&
      strings[document.documentURL] === url &&
      Array.isArray(nodes?.nodeName) &&
      nodes.nodeName.length > 0 &&
      strings[nodes.nodeName[0]] === '#document' &&
      Array.isArray(nodes.backendNodeId) &&
      Array.isArray(nodes.attributes) &&
      nodes.backendNodeId.length === nodes.nodeName.length &&
      nodes.attributes.length === nodes.nodeName.length &&
      this.snapshotContentReady(nodes) &&
      !nodes.contentDocumentIndex.index.length &&
      nodes.nodeName.every(
        (index) =>
          Number.isSafeInteger(index) &&
          typeof strings[index] === 'string' &&
          !['IFRAME', 'FRAME'].includes(strings[index].toUpperCase())
      )
    );
  }

  ordinaryPlacementRoot(frame, root, url, loader) {
    return (
      frame.id === root &&
      !frame.parentId &&
      frame.loaderId === loader &&
      frame.url === url &&
      /^https?:/.test(url) &&
      URL.parse(url)?.origin === frame.securityOrigin &&
      !frame.unreachableUrl &&
      !this.protectedFrame(frame) &&
      !this.errorFrames.has(root)
    );
  }

  laterStamp(stamp, opened) {
    return (
      stamp &&
      stamp.framesRevision === opened.framesRevision &&
      stamp.rootLoaderId === opened.rootLoaderId &&
      Number.isSafeInteger(stamp.ingress) &&
      stamp.ingress > opened.ingress
    );
  }

  verifiedReplacement(retired, nav) {
    const commit = nav?.contextCommit;
    if (
      typeof retired?.loader !== 'string' ||
      !retired.loader ||
      !commit?.placement ||
      retired.loader === commit.loader
    )
      return false;
    const { sessionId } = retired.message;
    const { targetId } = retired;
    return (
      !this.placementsPending.has(targetId) &&
      commit.placement === this.placing.get(targetId) &&
      this.scopes.get(targetId)?.loader === commit.loader &&
      this.frameRoots.get(targetId) === commit.id &&
      this.frames.get(commit.id) === commit.url &&
      this.targets.get(targetId)?.url === commit.url &&
      retired.entry.published &&
      this.publishing(sessionId, targetId, retired.entry) &&
      this.shown.has(sessionId) &&
      !this.quarantined.has(sessionId) &&
      retired.nav === nav &&
      this.navSessions.get(nav.session) === nav &&
      this.strandable(targetId, nav) &&
      !nav.retired &&
      !nav.scrub &&
      !this.opening.has(nav.session) &&
      !this.targets.get(targetId)?.guarded &&
      !this.scopes.get(targetId)?.protectedOwner &&
      !this.locked(sessionId)
    );
  }

  noteOriginRead(record, answer) {
    const { context } = record.message.params;
    const id = context.auxData?.frameId ?? this.frameRoots.get(record.targetId) ?? record.targetId;
    if (!id || (record.loader && record.loader !== this.ownOrigins.get(id)?.loader)) return;
    const value = answer?.result?.result?.value;
    if (!answer?.error && !answer?.result?.exceptionDetails && typeof value === 'string') {
      this.failedOriginReads.delete(id);
      return;
    }
    const url =
      this.frames.get(id) ??
      (id === this.mainFrame(record.message.sessionId)
        ? this.targets.get(record.targetId)?.url
        : '') ??
      '';
    if (this.is.inheriting(url)) {
      this.failedOriginReads.set(id, record);
      this.cutSealedChild(this.frameTarget(id));
      this.taintContent();
    }
  }

  frameLocation(targetId, frameId) {
    const url = this.frames.get(frameId);
    const fragment = this.scopes.get(targetId)?.fragments?.get(frameId);
    if (!fragment || fragment.url !== url) return url;
    return fragment.revision === this.revisions.get(targetId) ? fragment.location : null;
  }

  bindLocationShot(command, proof) {
    if (
      command.method !== 'Page.captureScreenshot' ||
      command.locked ||
      !this.relatedProof(this.scopeTarget(command.sessionId), proof.record.targetId)
    )
      return;
    if (this.lostShotLocation(command, true)) {
      command.locked = true;
      this.shotLocations.delete(command);
      return;
    }
    const checks = this.shotLocations.get(command) ?? new Set();
    checks.add(proof);
    this.shotLocations.set(command, checks);
  }

  lostShotLocation(command, allowPending = false) {
    const checks = this.shotLocations.get(command);
    if (checks)
      for (const proof of checks)
        if (
          !(proof.owner.location === proof || (allowPending && this.pendingLocations.has(proof))) ||
          !this.currentContextLocation(proof)
        )
          return true;
    return false;
  }

  currentContextLocation({ record, owner, url, loader }) {
    const { message, targetId, revision, nav, guardian } = record;
    const {
      sessionId,
      params: { context },
    } = message;
    const world = this.worlds.get(sessionId);
    const entry = this.worldDocuments.get(context);
    return Boolean(
      owner &&
        nav?.admitted &&
        guardian &&
        nav.session === guardian &&
        !this.gone.has(guardian) &&
        !nav.retired &&
        !nav.failed &&
        (url === undefined || url === this.frameLocation(targetId, context.auxData.frameId)) &&
        (loader === undefined ||
          this.scopes.get(targetId)?.bindingLoaders?.get(context.auxData.frameId) === loader) &&
        this.contextOwner(message)?.entry === owner.entry &&
        this.navs.get(targetId) === nav &&
        this.navSessions.get(nav.session) === nav &&
        this.revisions.get(targetId) === revision &&
        this.contextChecks.get(sessionId)?.get(context.id) === record &&
        entry &&
        world?.ids.get(context.id) === entry &&
        world.uniques.get(context.uniqueId) === entry &&
        this.sameWorldDocument(sessionId, entry)
    );
  }

  async checkedContextLocation(record, doc, value, deadline, redirect) {
    const { targetId, message, reported, guardian } = record;
    const { context } = message.params;
    const owner = this.contextOwners.get(message);
    const proof = { record, owner };
    const prior = reported ?? this.frames.get(doc.frameId);
    const different = reported !== value;
    if (different && owner)
      for (const command of this.commands.values()) this.bindLocationShot(command, proof);
    if (
      !this.sameDocumentOrdinary(value) ||
      !/^https?:/i.test(value) ||
      !this.sameDocumentOrdinary(prior) ||
      !httpLocation(prior) ||
      typeof context.uniqueId !== 'string' ||
      !context.uniqueId ||
      context.origin !== URL.parse(value)?.origin ||
      !this.currentContextLocation(proof)
    )
      return false;
    if (different) {
      this.pendingLocations.add(proof);
      try {
        const current = () => this.currentContextLocation(proof);
        const seen = await this.replacementTree(guardian, deadline, current).catch(() => null);
        if (!current()) return false;
        const frame =
          seen && this.documentFrames(seen.tree)?.find((item) => item.id === doc.frameId);
        if (
          !frame ||
          Date.now() >= deadline ||
          typeof doc.loaderId !== 'string' ||
          !doc.loaderId ||
          frame.loaderId !== doc.loaderId ||
          this.protectedFrame(frame)
        )
          return this.uncertainProof(targetId);
        proof.url = documentLocation(frame);
        proof.loader = doc.loaderId;
        if (
          !proof.url ||
          (!matchingLocation(proof.url, value, redirect) &&
            !(redirect && bare(proof.url) === maskedRedirectLocation(bare(value), this.is)))
        )
          return false;
      } finally {
        this.pendingLocations.delete(proof);
      }
    } else proof.url = reported;
    if (!this.currentContextLocation(proof)) return false;
    owner.location = proof;
    return true;
  }

  opaqueBlankOrigin(record, answer) {
    const { targetId, loader, message, nav } = record;
    const { context } = message.params;
    const frame = context.auxData?.frameId;
    const scope = this.scopes.get(targetId);
    return (
      record.originOnly &&
      record.reported === 'about:blank' &&
      answer?.sessionId === message.sessionId &&
      !answer.error &&
      !answer.result?.exceptionDetails &&
      answer.result?.result?.type === 'string' &&
      answer.result.result.value === 'null' &&
      ['://', 'null', ''].includes(context.origin) &&
      typeof context.uniqueId === 'string' &&
      !!context.uniqueId &&
      context.auxData.isDefault === true &&
      this.targets.get(targetId)?.type === 'page' &&
      this.navs.get(targetId) === nav &&
      this.liveGuardian(nav, record.guardian) &&
      typeof loader === 'string' &&
      !!loader &&
      scope?.opaqueBlank &&
      scope.ready &&
      scope.loader === loader &&
      scope.root === frame &&
      this.revisions.get(targetId) === record.revision &&
      this.documentRoots.get(targetId) === frame &&
      this.frames.get(frame) === 'about:blank' &&
      !this.ownOrigin(targetId) &&
      !this.hostSealed(targetId, frame)
    );
  }

  async checkContext(record) {
    const {
      sessionId,
      params: { context },
    } = record.message;
    const current = () =>
      this.contextChecks.get(sessionId)?.get(context.id) === record &&
      this.sessions.get(sessionId) === record.entry &&
      this.live(sessionId, record.targetId);
    const where =
      typeof context.uniqueId === 'string'
        ? { uniqueContextId: context.uniqueId }
        : { contextId: context.id };
    const doc = {
      targetId: record.targetId,
      frameId: context.auxData?.frameId,
      loaderId: record.loader,
    };
    const started = Date.now();
    const answer = await this.contextAnswer(record, where).catch(() => null);
    if (!current() || !this.sameWorldDocument(sessionId, doc)) return false;
    this.noteOriginRead(record, answer);
    if (answer === undefined && this.rootSealed(sessionId)) {
      console.warn(
        `the CDP guard could not confirm a context: target ${record.targetId}, context ${context.id}, timeout, ${Date.now() - started} ms of ${ANSWER_MS} ms`
      );
      return false;
    }
    if (KEPT_CAUSES.has(answer?.error?.message) && (await this.retryContext(record)))
      return this.checkContext(record);
    if (!current()) return false;
    const value = answer?.result?.exceptionDetails ? undefined : answer?.result?.result?.value;
    if (
      (answer?.error || this.unsafeUrl(value) || URL.parse(value)?.protocol === 'chrome-error:') &&
      !this.opaqueBlankOrigin(record, answer)
    )
      this.subscriptionProof.set(record.targetId, true);
    if (
      !KEPT_CAUSES.has(answer?.error?.message) &&
      !this.is.frame({ url: value, contextOrigin: context.origin })
    ) {
      const redirect = hasRedirectLocation(record.reported) || hasRedirectLocation(value);
      if (
        (redirect ||
          (!record.originOnly &&
            record.reported !== value &&
            httpLocation(value) &&
            (httpLocation(record.reported) || record.reported === null))) &&
        !(await this.checkedContextLocation(record, doc, value, started + ANSWER_MS, redirect))
      )
        return false;
      record.confirmed = !answer?.error && typeof value === 'string';
      return true;
    }
    this.contextDocument(sessionId, context, value, record.loader);
    const world = this.world(sessionId);
    if (world.main === context.uniqueId) delete world.main;
    rememberWorld(world, context, doc, true);
    if (
      context.auxData?.isDefault &&
      context.auxData.frameId === this.mainFrame(sessionId) &&
      this.is.contextOrigin(context.origin) &&
      this.shown.has(sessionId)
    )
      this.cut(sessionId);
    return false;
  }

  async privateAttachment(targetId, sessionId) {
    if (this.privateSessions.has(sessionId)) return true;
    for (const pending of [...this.pendingAttachments])
      if (pending.targetId === targetId && (await pending.attaching) === sessionId) return true;
    const nav = this.navs.get(targetId);
    return Boolean(nav && (await nav.attaching) === sessionId);
  }

  receiveAttachment(message, tabReceipt) {
    if (message.method !== 'Target.attachedToTarget') return;
    if (typeof tabReceipt === 'function') message[TAB_ACQUISITION] = tabReceipt;
    const info = message.params?.targetInfo;
    if (!info?.targetId) return;
    const sessionKey =
      this.removalKeys &&
      typeof message.params.sessionId === 'string' &&
      this.removalKey('session:' + message.params.sessionId);
    this.noteWorkerOwner(info, message.sessionId);
    if (this.privateSessions.has(message.params.sessionId)) {
      this.attachmentChecks.set(message, true);
      return;
    }
    if (this.pendingAttachments.size)
      this.attachmentChecks.set(
        message,
        this.privateAttachment(info.targetId, message.params.sessionId)
      );
    this.workerNotice(message);
    if (this.workerReceipts.has(message) && !this.workerReceipts.get(message).slot) return;
    if (WORKER_TYPES.has(info.type))
      this.workerSubjects.set(message.params.sessionId, info.targetId);
    const parent = this.sessions.get(message.sessionId);
    const attaching =
      this.route === 'extension' &&
      info.type === 'iframe' &&
      info.url === '' &&
      parent?.published &&
      this.live(message.sessionId, parent.targetId) &&
      this.targets.get(parent.targetId)?.type === 'page' &&
      (!info.parentId || info.parentId === parent.targetId);
    this.learn(info);
    const restricted =
      this.privateTarget(info) ||
      (attaching && (this.ownOrigin(info.targetId) || this.relatedHeld(info.targetId)));
    const cause = restricted ? 'unverified' : attaching && { parent, session: message.sessionId };
    const edge = this.acquireAggregate(message, parent, info, attaching, cause, sessionKey);
    if (this.removalKeys && !edge && message.sessionId && info.type === 'iframe')
      this.removalKey('frame:' + info.targetId);
    if (cause) {
      this.uncertainProof(info.targetId, true, cause);
      if (!restricted && edge && this.failedProof.get(info.targetId) === cause)
        edge.transientEpoch = this.proofEpoch.get(info.targetId);
    }
    if (message.id === undefined && info.type === 'iframe') return this.beginIframeNotice(message);
  }

  receiveFrame(message) {
    const { method, sessionId, params = {} } = message;
    const nav = this.navSessions.get(sessionId);
    const targetId = nav?.targetId ?? this.sessions.get(sessionId)?.targetId;
    if (
      ['Page.frameAttached', 'Page.frameDetached', 'Page.navigatedWithinDocument'].includes(method)
    )
      this.proofCommits.delete(targetId);
    if (method !== 'Page.frameNavigated' || !params.frame) return;
    const frame = params.frame;
    const beforeFrame = this.documentVersion;
    if (this.aggregateParents.size) this.endAggregateDocument(sessionId, frame);
    this.inventoryCommit(sessionId, frame);
    this.forgetBindings(frame.id, frame.parentId ? undefined : targetId);
    this.dropFrameWorlds(targetId, frame.id, frame.loaderId);
    const commit = this.proofCommits.get(targetId);
    const root = this.frameRoots.get(targetId);
    const own = !frame.parentId || frame.id === root || frame.id === targetId;
    this.documentVersion++;
    const publishedIframe = !nav && this.publishedIframeRoot(sessionId, targetId, frame);
    const page = !nav && this.sessions.get(sessionId);
    const pageRoot =
      page?.published &&
      (page.parent === undefined || (this.route === 'extension' && page.syntheticTab)) &&
      frame.parentId === undefined &&
      frame.url !== ERROR_PAGE &&
      frame.unreachableUrl === undefined &&
      frame.unreachableURL === undefined &&
      typeof frame.loaderId === 'string' &&
      frame.loaderId &&
      page.frameId === frame.id &&
      this.frameRoots.get(targetId) === frame.id &&
      this.targets.get(targetId)?.type === 'page';
    const confirmed = nav || !this.changedErrorLoader(frame) || this.protectedFrame(frame);
    if (nav) this.checkReplacementSessions(targetId, frame);
    const rememberRestore = this.callerRestoreReceipt(sessionId, page, params);
    const observed = this.ownDocument(
      own ? targetId : undefined,
      frame,
      confirmed && this.documentFrames({ frame }, true),
      true,
      this.documentVersion,
      targetId
    );
    if (this.protectedFrame(frame))
      this.uncertainProof(targetId, own && (!root || !this.containedError(frame, root)));
    else if (
      commit &&
      (commit.id !== frame.id ||
        commit.loader !== frame.loaderId ||
        commit.url !== this.framed(frame))
    )
      this.proofCommits.delete(targetId);
    rememberRestore?.(observed);
    this.noteGuardianCommit(targetId, nav, root, frame);
    this.noteError(frame, sessionId, confirmed);
    if (publishedIframe) this.cutCommittedRoot(sessionId, publishedIframe, frame);
    if (pageRoot && this.shown.has(sessionId) && this.published.has(sessionId)) {
      this.cutCommittedRoot(sessionId, page, frame);
      this.notePicturePageCommit(frame, sessionId, page, beforeFrame, observed);
    }
  }

  notePicturePageCommit(frame, session, entry, from, observed) {
    const target = entry.targetId;
    const own = this.ownOrigins.get(target);
    if (
      !observed ||
      !this.aggregateBranches.size ||
      frame.id !== target ||
      !this.publishing(session, target, entry) ||
      this.retiredTargets.has(target) ||
      this.parents.has(target) ||
      this.scopes.get(target)?.parent ||
      own?.frame !== target ||
      own.loader !== frame.loaderId ||
      own.positive ||
      !httpLocation(frame.url) ||
      !this.sameDocumentOrdinary(frame.url) ||
      frame.securityOrigin !== URL.parse(frame.url)?.origin
    )
      return;
    this.picturePageCommit = { target, from, to: this.documentVersion };
  }

  noteGuardianCommit(targetId, nav, root, frame) {
    if (
      nav &&
      (root === frame.id || !frame.parentId) &&
      typeof frame.loaderId === 'string' &&
      frame.loaderId &&
      !frame.url?.startsWith('chrome-error:') &&
      !this.protectedFrame(frame)
    )
      this.proofCommits.set(targetId, {
        guardian: nav,
        id: frame.id,
        loader: frame.loaderId,
        url: this.framed(frame),
        epoch: this.proofEpoch.get(targetId),
      });
  }

  cutCommittedRoot(sessionId, entry, frame) {
    const { targetId } = entry;
    const doc = { targetId, frameId: frame.id, loaderId: frame.loaderId };
    if (
      this.frameLive(frame) &&
      this.hostLive(targetId, frame.id) &&
      this.sameWorldDocument(sessionId, doc) &&
      this.publishing(sessionId, targetId, entry) &&
      !this.retiredTargets.has(targetId)
    )
      this.cut(sessionId, entry.parent, false);
  }

  publishedIframeRoot(sessionId, targetId, frame) {
    if (
      this.targets.get(targetId)?.type !== 'iframe' ||
      this.retiredTargets.has(targetId) ||
      typeof frame.loaderId !== 'string' ||
      !frame.loaderId
    )
      return;
    const entry = this.sessions.get(sessionId);
    if (
      entry?.published &&
      this.published.has(sessionId) &&
      this.shown.has(sessionId) &&
      entry.frameId === frame.id &&
      this.frameRoots.get(targetId) === frame.id &&
      this.publishing(sessionId, targetId, entry)
    )
      return entry;
  }

  ownsSyntheticTab(page, sessionId) {
    const { tab, child, receipt } = page.syntheticTab;
    const parent = page.parent;
    return (
      tab?.published &&
      tab.parent === undefined &&
      tab.targetId === TAB_PREFIX + page.targetId &&
      child?.session === sessionId &&
      child.targetId === page.targetId &&
      child.receipt === receipt &&
      receipt?.() &&
      this.tabPages.get(parent) === child &&
      this.tabTargets.get(tab.targetId) === parent &&
      this.tabSessions.has(parent) &&
      this.publishedTabs.has(tab.targetId) &&
      this.published.has(parent) &&
      this.shown.has(parent) &&
      this.publishing(parent, tab.targetId, tab)
    );
  }

  callerRestoreReceipt(sessionId, entry, { type, frame }) {
    if (
      type !== 'BackForwardCacheRestore' ||
      !entry?.published ||
      !this.shown.has(sessionId) ||
      !this.published.has(sessionId) ||
      !this.publishing(sessionId, entry.targetId, entry) ||
      this.quarantined.has(sessionId) ||
      this.targets.get(entry.targetId)?.type !== 'page' ||
      frame.parentId ||
      frame.id !== entry.frameId ||
      frame.id !== this.frameRoots.get(entry.targetId) ||
      frame.url !== ERROR_PAGE ||
      typeof frame.loaderId !== 'string' ||
      !frame.loaderId ||
      !this.is.url(frame.unreachableUrl ?? frame.unreachableURL) ||
      this.contentErrors.has(frame.id) ||
      this.savedDocument(entry.targetId, frame)?.failed
    )
      return;
    return (observed) => {
      if (observed) entry.restoreSeal = this.contentErrors.get(frame.id);
    };
  }

  checkReplacementSessions(targetId, frame) {
    const prior = this.errorRecord(targetId);
    if (
      !prior ||
      frame.parentId ||
      !frame.loaderId ||
      frame.loaderId === prior.loaderId ||
      frame.unreachableUrl !== undefined ||
      !ANSWERABLE.test(frame.url) ||
      !this.sameDocumentOrdinary(frame.url) ||
      this.frameLive(frame)
    )
      return;
    const hint = { params: { targetInfo: { targetId, url: frame.url } } };
    for (const [id, entry] of this.sessions) {
      if (entry.targetId !== targetId || !this.shown.has(id) || this.blocked.has(id)) continue;
      const ticket = this.quarantine(id, hint);
      if (entry.restoreSeal === prior) ticket.replacementFrame = frame;
      delete entry.restoreSeal;
    }
  }

  retireProof(frameId) {
    const ids = [
      frameId,
      ...[...this.frameRoots].filter(([, root]) => root === frameId).map(([id]) => id),
    ];
    for (const id of ids) {
      this.retiredTargets.add(id);
      this.failedProof.delete(id);
      this.subscriptionProof.delete(id);
      this.proofNeeded.delete(id);
      this.proofCommits.delete(id);
      const nav = this.navs.get(id);
      if (!nav) continue;
      void this.releaseGuardian(nav);
    }
  }

  cutTarget(targetId) {
    for (const [sessionId, entry] of this.sessions) {
      if (entry.targetId === targetId) this.cut(sessionId, entry.parent);
    }
  }

  rememberTab(targetId) {
    if (this.targets.get(targetId)?.type !== 'page') return;
    const record = this.tabs.get(targetId) ?? {};
    record.admitted = true;
    this.tabs.set(targetId, record);
    if (this.tabs.size > REMEMBERED) {
      const oldest = [...this.tabs].find(([id, entry]) => id !== targetId && !entry.error)?.[0];
      if (oldest !== undefined) this.tabs.delete(oldest);
    }
  }

  touch(targetId, held = false, owner, acquired) {
    if (this.closed || (owner && !this.attachLive(owner))) return;
    if (!targetId || this.refusedSetups.has(targetId)) return;
    const known = this.navs.get(targetId);
    if (known) {
      if (known.retired) return;
      if (!held) known.held = false;
      if (known.attachOwners && owner) {
        known.attachOwners.add(owner);
        owner.nav = known;
      }
      return;
    }
    if (!NAV_TYPES.has(this.targets.get(targetId)?.type ?? 'page')) return;
    const admitted =
      this.tabs.get(targetId)?.admitted ||
      [...this.sessions].some(([id, entry]) => entry.targetId === targetId && this.shown.has(id));
    const nav = {
      targetId,
      session: null,
      done: false,
      failed: false,
      held,
      admitted,
      waiting: new Set(['Target.attachToTarget']),
    };
    nav.fetched = new Promise((resolve) => {
      nav.fetch = resolve;
    });
    nav.ready = new Promise((resolve) => {
      nav.settle = (failed) => {
        if (nav.done) return;
        nav.done = true;
        nav.failed = failed;
        nav.fetch(false);
        clearTimeout(nav.timer);
        resolve();
      };
    });
    nav.setup = new Promise((resolve) => {
      nav.setupDone = resolve;
    });
    nav.timer = setTimeout(() => {
      if (!nav.done && nav.waiting.size) nav.unanswered = true;
      nav.settle(true);
    }, NAV_MS);
    nav.timer.unref?.();
    if (owner) {
      nav.attachOwners = new Set([owner]);
      owner.nav = nav;
    }
    this.reloadCandidates.delete(targetId);
    this.navs.set(targetId, nav);
    this.pendingAttachments.add(nav);
    if (acquired) nav.waiting.delete('Target.attachToTarget');
    nav.attaching = acquired
      ? Promise.resolve(acquired)
      : Promise.resolve().then(() =>
          nav.retired ? null : this.acquirePrivate(targetId, undefined, nav)
        );
    nav.arming = nav.attaching.then(async (session) => {
      if (session) {
        this.gone.delete(session);
        this.privateSessions.add(session);
      }
      this.pendingAttachments.delete(nav);
      await this.arm(nav, session).catch(() => nav.settle(true));
      nav.setupDone(false);
      nav.ended = true;
    });
    return nav;
  }

  finishAttach(owner, message) {
    const { nav } = owner;
    if (owner.probe) return owner.probe();
    if (!nav) return;
    nav.attachOwners?.delete(owner);
    if (!message.error) delete nav.attachOwners;
    if (nav.release) return nav.release;
    if (nav.attachOwners?.size !== 0 || nav.held || nav.created || nav.taken) return;
    for (const id of this.published) if (this.sessions.get(id)?.targetId === nav.targetId) return;
    if (message.error.message === UNANSWERED && nav.unanswered && !nav.erred && !nav.scrub)
      this.reloadCandidates.set(nav.targetId, {
        targetId: nav.targetId,
        unanswered: true,
        setup: nav.setup,
        navigating: nav.navigating,
      });
    return this.releaseGuardian(nav);
  }

  releaseGuardian(nav) {
    return (nav.release ??= this.retireGuardian(nav));
  }

  async retireGuardian(nav) {
    const { targetId } = nav;
    nav.wiped?.();
    nav.releasing = nav.retired = true;
    nav.settle(true);
    if (KEPT_CAUSES.has(nav.cause) && !this.retiredTargets.has(targetId))
      this.refusedSetups.set(targetId, {
        url: this.targets.get(targetId)?.reported,
        loader: this.ownOrigins.get(targetId)?.loader,
      });
    const session = await nav.attaching;
    if (session) {
      if (this.reloadCandidates.get(targetId)?.setup === nav.setup) await nav.setup;
      kept(this.gone, session);
      const retired = this.closingPages.get(targetId);
      const ownsSession = this.navSessions.get(session) === nav;
      this.navSessions.delete(session);
      if (!this.closed && !nav.detached && !this.detachedSessions.has(session))
        await this.detachPrivate(session, ownsSession && retired?.nav === nav && retired);
      this.refusePending(session);
      await nav.arming;
      this.privateSessions.delete(session);
      this.placements.delete(session);
      this.autoAttachments.delete(session);
      const scope = this.scopes.get(targetId);
      if (scope?.sessionId === session) {
        scope.ready = false;
        delete scope.sessionId;
        this.placing.delete(targetId);
      }
    }
    if (this.navs.get(targetId) === nav) this.navs.delete(targetId);
    const ticket = this.closingPages.get(targetId);
    if (ticket?.nav === nav) this.forgetClosingPage(ticket);
  }

  async checkRefusedSetup(targetId, owner, session) {
    const refused = this.refusedSetups.get(targetId);
    const url = this.targets.get(targetId)?.reported;
    if (
      !refused ||
      (!refused.loader && refused.url === url) ||
      !ANSWERABLE.test(url) ||
      this.unsafeUrl(url)
    )
      return;
    const revision = this.revisions.get(targetId);
    const deadline = Date.now() + ANSWER_MS;
    const read = (id) => this.replacementTree(id, deadline);
    const observed = session
      ? await read(session)
      : await this.withPrivate(targetId, owner, read, deadline);
    const frame = observed?.tree.frame;
    if (
      typeof frame?.loaderId === 'string' &&
      frame.loaderId &&
      frame.loaderId !== refused.loader &&
      !frame.parentId &&
      frame.url === url &&
      !frame.unreachableUrl &&
      this.attachLive(owner) &&
      (!session || this.attachAdmissible(session, targetId)) &&
      this.revisions.get(targetId) === revision &&
      this.targets.get(targetId)?.reported === url &&
      this.refusedSetups.get(targetId) === refused &&
      this.confirmReplacement(targetId, observed) &&
      !this.errorRecord(targetId)
    )
      this.refusedSetups.delete(targetId);
  }

  async renew(targetId, owner) {
    const nav = this.navs.get(targetId);
    if (nav?.release) await nav.release;
    if (this.refusedSetups.has(targetId)) await this.checkRefusedSetup(targetId, owner);
    if (
      !nav?.done ||
      nav.attachOwners?.size ||
      !nav.failed ||
      !nav.ended ||
      nav.retired ||
      nav.scrub ||
      nav.erred ||
      nav.taken ||
      KEPT_CAUSES.has(nav.cause)
    )
      return;
    return this.releaseGuardian(nav);
  }

  unguarded(nav) {
    if (foreignFrame(nav?.cause)) return EXTENSION_FRAME;
    return nav?.unanswered || nav?.cause === EXTENSION_UNANSWERED ? UNANSWERED : UNGUARDED;
  }

  async revive(message) {
    const { params = {} } = message;
    const { targetId, ignoreCache } = params;
    if (Object.keys(params).some((key) => !REVIVES.has(key))) return false;
    if (ignoreCache !== undefined && typeof ignoreCache !== 'boolean') return false;
    if (typeof targetId !== 'string') return false;
    const guard = this.navs.get(targetId);
    const candidate = this.reloadCandidates.get(targetId);
    if (candidate && guard?.release && candidate.setup === guard.setup) {
      if (
        !(await this.answered(guard.release.then(() => true))) ||
        this.reloadCandidates.get(targetId) !== candidate ||
        this.navs.has(targetId)
      ) {
        this.refuse(message, UNANSWERED);
        return true;
      }
    }
    const nav = this.navs.get(targetId) ?? this.reloadCandidates.get(targetId);
    if (!(await this.reloadable(nav))) return false;
    const busy = this.reloadShielded(targetId) ? PROTECTED : reserveReload(targetId);
    if (busy) {
      this.refuse(message, busy);
      return true;
    }
    const key = `reload:${requestKey(message)}`;
    const flight = await this.exclusiveTurn(targetId, key);
    if (!flight) {
      this.refuse(message, UNANSWERED);
      return true;
    }
    let answer;
    try {
      answer = !nav.attaching
        ? await this.withPrivate(
            targetId,
            { message },
            async (session) => {
              if (this.reloadCandidates.get(targetId) !== nav)
                return { error: { code: -32000, message: UNANSWERED } };
              this.navSessions.set(session, nav);
              nav.session = session;
              try {
                return await this.reloadUnder(message, targetId, nav, flight.until);
              } finally {
                this.navSessions.delete(session);
                delete nav.session;
              }
            },
            flight.until
          )
        : await this.reloadUnder(message, targetId, nav, flight.until);
    } finally {
      this.turnFlights.delete(key);
      flight.land(answer?.result !== undefined);
    }
    if (this.attachLive({ message })) {
      if (answer) this.deliver({ id: message.id, ...answer });
      else this.refuse(message, UNANSWERED);
    }
    return true;
  }

  async exclusiveTurn(targetId, key) {
    const deadline = Date.now() + TURN_MS;
    while (this.turnBusy(targetId))
      if (!(await quietTurn(targetId, deadline - Date.now()))) return null;
    const flight = this.flyTurn(targetId, 'move', key);
    flight.until = Date.now() + TURN_MS;
    return flight;
  }

  async reloadUnder(message, targetId, nav, until) {
    const { refusal, record } = await this.reloadRefusal(targetId, nav);
    if (refusal) return { error: { code: -32000, message: refusal } };
    if (!this.attachLive({ message })) return null;
    nav.revived = true;
    const { ignoreCache } = message.params;
    const answer = await this.call(
      'Page.reload',
      { ...(ignoreCache === undefined ? {} : { ignoreCache }), loaderId: record.loaderId },
      nav.session,
      until
    );
    nav.retired = true;
    if (nav.attaching) await this.releaseGuardian(nav);
    else if (this.reloadCandidates.get(targetId) === nav) this.reloadCandidates.delete(targetId);
    if (TIMEOUTS.has(answer)) return { error: { code: -32000, message: UNANSWERED } };
    if (answer.error) return { error: { code: -32000, message: PROTECTED } };
    return { result: answer.result ?? {} };
  }

  reloadShielded(targetId) {
    const info = this.targets.get(targetId);
    return (
      this.pendingTarget(targetId) ||
      isHeld(targetId) ||
      this.relatedHeld(targetId) ||
      info?.type !== 'page' ||
      Boolean(info.guarded) ||
      !ANSWERABLE.test(info.url) ||
      this.is.url(info.url)
    );
  }

  async reloadable(nav) {
    if (!nav?.unanswered || (nav.attaching && !nav.session) || nav.retired || nav.revived)
      return false;
    if (nav.held || nav.taken || nav.erred || nav.scrub) return false;
    const answered = (await this.within(nav.setup, NAV_MS)) === true;
    sweepDocuments();
    return answered && !nav.retired && !nav.revived && Boolean(recordedDocument(nav.targetId));
  }

  async reloadRefusal(targetId, nav) {
    const before = this.targetMoves.get(targetId);
    const reads = Promise.all([
      this.current(targetId).catch(refusedRead),
      this.call('Page.getNavigationHistory', {}, nav.session, Date.now() + ANSWER_MS),
    ]);
    const [fresh, history] = (await this.within(reads, ANSWER_MS)) ?? [];
    const moved = fresh !== false || this.targetMoves.get(targetId) !== before;
    if (moved || nav.navigating || this.reloadShielded(targetId)) return { refusal: PROTECTED };
    const record = recordedDocument(targetId);
    const shown = history?.result?.entries?.[history.result.currentIndex]?.url;
    const url = this.targets.get(targetId).url;
    if (!record || shown !== record.url || url !== record.url) return { refusal: PROTECTED };
    return (this.navs.get(targetId) === nav || this.reloadCandidates.get(targetId) === nav) &&
      !nav.retired
      ? { record }
      : { refusal: UNANSWERED };
  }

  noteDocument({ id, method, params = {}, sessionId }) {
    if (id !== undefined) return;
    if (method === 'Target.targetDestroyed' && sessionId === undefined)
      return keepDocument(params.targetId);
    if (sessionId === undefined) return;
    const nav = this.navSessions.get(sessionId);
    if (method === 'Page.frameStartedNavigating') {
      const owner = nav ?? this.reloadCandidates.get(params?.frameId);
      if (owner) owner.navigating = true;
    }
    const targetId = this.scopeTarget(sessionId);
    if (method === 'Page.frameNavigated') {
      if (targetId && params.frame?.loaderId && !params.frame.parentId)
        flightDocument(targetId, params.frame.loaderId);
      this.recordDocument(targetId, params.frame);
    }
    if (method !== 'Page.navigatedWithinDocument') return;
    const record = recordedDocument(targetId);
    if (record && this.topFrame(targetId, { id: params.frameId }))
      keepDocument(
        targetId,
        this.admissible(targetId, params.url, record) ? { ...record, url: params.url } : undefined
      );
  }

  recordDocument(targetId, frame) {
    if (!this.topFrame(targetId, frame)) return;
    const url = `${frame.url ?? ''}${frame.urlFragment ?? ''}`;
    const record = { loaderId: frame.loaderId, url };
    keepDocument(targetId, this.admissible(targetId, url, frame) ? record : undefined);
  }

  topFrame(targetId, frame) {
    const info = this.targets.get(targetId);
    return Boolean(
      typeof targetId === 'string' &&
        frame?.id === targetId &&
        !frame.parentId &&
        info?.type === 'page' &&
        !info.parentId &&
        !info.subtype
    );
  }

  admissible(targetId, url, { loaderId, unreachableUrl }) {
    return (
      typeof loaderId === 'string' &&
      loaderId !== '' &&
      !unreachableUrl &&
      typeof url === 'string' &&
      ANSWERABLE.test(url) &&
      URL.canParse(url) &&
      !this.is.url(url) &&
      !isHeld(targetId) &&
      !this.relatedHeld(targetId) &&
      !this.targets.get(targetId).guarded
    );
  }

  iframeChange(method, params, outer) {
    const info = params.targetInfo;
    const target = info?.targetId ?? params.targetId;
    if (method === 'Target.targetInfoChanged') {
      const note = this.iframeNotices.get(target);
      if (note && outer === note.source.sessionId) note.change = info;
      return;
    }
    for (const [child, { parent, source }] of this.iframeNotices) {
      if (
        target === child ||
        target === parent.targetId ||
        params.sessionId === source.params.sessionId ||
        params.sessionId === source.sessionId
      )
        this.iframeNotices.delete(child);
    }
  }

  noteTargetMove({ id, method, params = {}, sessionId }) {
    if (id !== undefined || typeof method !== 'string') return;
    if (
      this.iframeNotices?.size &&
      (method === 'Target.attachedToTarget' ||
        method === 'Target.detachedFromTarget' ||
        method === 'Target.targetCreated' ||
        method === 'Target.targetDestroyed' ||
        method === 'Target.targetInfoChanged')
    )
      this.iframeChange(method, params, sessionId);
    const targetId = params.targetInfo?.targetId ?? params.targetId ?? this.scopeTarget(sessionId);
    if (targetId === undefined) return;
    this.targetMoves.delete(targetId);
    this.targetMoves.set(targetId, ++this.moveClock);
    if (this.targetMoves.size > TURNS_KEPT)
      this.targetMoves.delete(this.targetMoves.keys().next().value);
  }

  async forward(message) {
    const read = this.replacementReads.get(message);
    if (read && ((await read.checking) !== true || !read.current())) return this.refuse(message);
    const subject = this.scopeTarget(message.sessionId);
    if (this.hostLive(subject)) {
      const observed = await this.replacementTree(message.sessionId, Date.now() + ANSWER_MS);
      if (!this.confirmReplacement(subject, observed)) return this.refuse(message);
    }
    if (
      this.aggregateDenied(message) &&
      !(await this.leaseComposite(message)) &&
      !(await this.provePrivateComposite(message))
    )
      return this.refuse(message);
    await this.retryFailedOrigin(message.sessionId, message.method);
    if (await this.refuseUnsafeContent(message)) return;
    if (!(await this.proveContent(message))) return this.refuse(message);
    if (!(await this.admitContent(message))) return this.refuse(message);
    const window = WINDOW_COMMANDS.has(message.method);
    const entry = window && this.sessions.get(message.sessionId);
    if (entry && !entry.published) {
      const flag = await this.windowPublication(message, entry);
      if (flag) return this.refuse(message, PROTECTED, true, flag);
    }
    const why = await this.check(message);
    if (this.finished.has(message) || !this.owns(message)) {
      this.blankReads.delete(requestKey(message));
      return;
    }
    if (why) return this.refuse(message, why);
    return window ? this.windowCommand(message, entry) : this.sendChecked(message);
  }

  async unguardedNow(targetId, nav) {
    if (foreignFrame(nav?.cause) || (!nav?.unanswered && nav?.cause !== EXTENSION_UNANSWERED))
      return this.unguarded(nav);
    if (this.pendingTarget(targetId)) return PROTECTED;
    return (await this.current(targetId)) ? PROTECTED : UNANSWERED;
  }

  errorPageByProof(targetId, tree) {
    if (tree !== undefined) {
      const frames = this.documentFrames(tree);
      return Boolean(
        frames?.length &&
          !frames[0].parentId &&
          typeof frames[0].url === 'string' &&
          frames[0].url.startsWith('chrome-error:')
      );
    }
    const urls = [];
    const target = this.targets.get(targetId);
    if (typeof target?.url === 'string' && target.url) urls.push(target.url);
    const root = this.frameRoots.get(targetId);
    if (root) {
      if (this.errorFrames.has(root)) urls.push(ERROR_PAGE);
      else {
        const url = this.frames.get(root);
        if (typeof url === 'string' && url) urls.push(url);
      }
    }
    const nav = this.navs.get(targetId);
    if (typeof nav?.last === 'string' && nav.last) urls.push(nav.last);
    if (nav?.document && typeof nav.document.url === 'string' && nav.document.url)
      urls.push(nav.document.url);
    return urls.length > 0 && urls.every((url) => url.startsWith('chrome-error:'));
  }

  ownSetupRefused(message) {
    return typeof message === 'string' && message.startsWith('slicc: refused: ');
  }

  historyRestoreRefused(message) {
    return message === "slicc: refused: the target's history may restore a protected document";
  }

  setupRefusalOnly(errors) {
    return errors.length > 0 && errors.every((step) => this.ownSetupRefused(step.error?.message));
  }

  historyRestoreRefusal(errors) {
    return errors.some((step) => this.historyRestoreRefused(step.error?.message));
  }

  setupRefusalRecoverable(errors, proven) {
    return this.route === 'link' && this.setupRefusalOnly(errors) && proven;
  }

  async waitErrorPageProof(targetId, limit = HISTORY_WAIT) {
    if (this.errorPageByProof(targetId)) return true;
    const deadline = Date.now() + limit;
    while (Date.now() < deadline) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      await this.proofSignal(targetId, Math.min(POLL_MS, left));
      if (this.errorPageByProof(targetId)) return true;
      const answer = await this.within(
        this.call('Target.getTargetInfo', { targetId }),
        Math.min(ANSWER_MS, Math.max(0, deadline - Date.now()))
      );
      const info = answer?.result?.targetInfo;
      if (info?.targetId === targetId) this.learn(info);
      if (this.errorPageByProof(targetId)) return true;
      const nav = this.navs.get(targetId);
      if (nav?.session) {
        const tree = await this.within(
          this.call('Page.getFrameTree', {}, nav.session),
          Math.min(ANSWER_MS, Math.max(0, deadline - Date.now()))
        );
        if (tree && !tree.error) {
          if (this.errorPageByProof(targetId, tree.result?.frameTree)) return true;
        }
      }
    }
    return this.errorPageByProof(targetId);
  }

  async freshErrorPageTree(targetId, nav = this.navs.get(targetId)) {
    const session = nav?.session;
    if (!session) return false;
    const revision = this.revisions.get(targetId);
    const answer = await this.answered(this.call('Page.getFrameTree', {}, session));
    const tree = answer?.result?.frameTree;
    if (!tree || answer.error || !this.errorPageByProof(targetId, tree)) return false;
    if (!nav.setupRefused && !nav.historySetup) return true;
    const { id: frame, loaderId: loader } = tree.frame;
    const pin = nav.historySetup ?? { session, frame, loader };
    if (
      answer.sessionId !== session ||
      revision !== this.revisions.get(targetId) ||
      pin.frame !== frame ||
      pin.loader !== loader ||
      !this.currentHistorySetup(nav, pin)
    )
      return false;
    return pin;
  }

  currentHistorySetup(nav, proof = nav?.historySetup) {
    if (!proof || !nav || this.navs.get(nav.targetId) !== nav) return false;
    const doc = this.ownOrigins.get(nav.targetId);
    const info = this.hints.get(nav.targetId)?.params.targetInfo;
    const matches = (url) => url === ERROR_PAGE || (url && url === doc?.failedUrl);
    return Boolean(
      !nav.failed &&
        !nav.retired &&
        nav.session === proof.session &&
        this.navSessions.get(proof.session) === nav &&
        !this.gone.has(proof.session) &&
        typeof proof.loader === 'string' &&
        proof.loader &&
        doc?.errorPage &&
        doc.frame === proof.frame &&
        doc.loader === proof.loader &&
        matches(this.targets.get(nav.targetId)?.reported) &&
        (!info || matches(info.url))
    );
  }

  async markSetupRefusal(targetId, errors) {
    const nav = this.navs.get(targetId);
    const history = this.route === 'link' && this.historyRestoreRefusal(errors);
    if (nav && history) nav.setupRefused = true;
    const revision = this.revisions.get(targetId);
    let proven = this.errorPageByProof(targetId);
    if (history && !proven) {
      if (!nav?.setupProofWaited) {
        if (nav) nav.setupProofWaited = true;
        proven = await this.waitErrorPageProof(targetId);
      } else proven = await this.freshErrorPageTree(targetId, nav);
    }
    let soft = this.setupRefusalRecoverable(errors, proven);
    if (soft && this.revisions.get(targetId) !== revision) soft = false;
    if (soft) soft = await this.freshErrorPageTree(targetId, nav);
    if (nav && history) {
      nav.setupRefused = !soft;
      if (soft) nav.historySetup ??= soft;
    }
    return {
      soft: Boolean(soft),
      broken: errors.length > 0 && !soft,
    };
  }

  linkSetupRefusalBlocks(targetId, nav = this.navs.get(targetId)) {
    return nav?.setupRefused || (nav?.historySetup && !this.currentHistorySetup(nav));
  }

  async arm(nav, session) {
    if (nav.retired) {
      if (session && !nav.releasing)
        void this.call('Target.detachFromTarget', { sessionId: session });
      return nav.settle(true);
    }
    if (!session) return nav.settle(true);
    nav.session = session;
    nav.dialog = { known: false, open: 0, mark: serial };
    this.navSessions.set(session, nav);
    const step = (method, params) => {
      nav.waiting.add(method);
      return this.call(method, params, session).then((answer) => {
        nav.waiting.delete(method);
        return answer;
      });
    };
    const fetching = step('Fetch.enable', { patterns: ARM });
    void fetching.then(
      (answer) => nav.fetch(!answer.error),
      () => nav.fetch(false)
    );
    const steps = await Promise.all([
      fetching,
      step('Network.enable', {
        maxTotalBufferSize: 0,
        maxResourceBufferSize: 0,
        maxPostDataSize: 0,
      }),
      step('Network.setBypassServiceWorker', { bypass: true }),
      step('Page.enable', {}),
    ]);
    const page = steps[3];
    if (this.route === 'link' && this.historyRestoreRefused(page.error?.message))
      nav.historyPageRefusal = session;
    if (
      this.removalKeys &&
      nav.removalAttach === session &&
      this.privateSessions.has(session) &&
      this.navs.get(nav.targetId) === nav &&
      this.navSessions.get(session) === nav &&
      nav.session === session &&
      !nav.retired &&
      !page.error &&
      page.sessionId === session &&
      page.result &&
      typeof page.result === 'object' &&
      !Array.isArray(page.result) &&
      !Object.keys(page.result).length
    )
      nav.pageSubscription = { session };
    nav.holds = steps[0].result?.holdsDocuments === true;
    nav.setupDone(
      TIMEOUTS.has(steps[3]) && steps.every((step) => !step.error || TIMEOUTS.has(step))
    );
    const errors = steps.filter((step) => step.error);
    nav.cause ??= errors[0]?.error.message;
    await this.focusCreated(nav);
    if (nav.revived || nav.retired) return nav.settle(true);
    this.placing.set(nav.targetId, this.place(nav.targetId, session));
    await this.placing.get(nav.targetId);
    nav.settle((await this.markSetupRefusal(nav.targetId, errors)).broken);
  }

  async focusCreated(nav) {
    if (nav.focused || !nav.session || !this.backgrounded.has(nav.targetId)) return;
    nav.focused = true;
    await this.call('Emulation.setFocusEmulationEnabled', { enabled: true }, nav.session);
  }

  navEvent({ method, params = {} }, nav) {
    if (method === 'Page.frameNavigated' && params.frame && !params.frame.parentId) {
      nav.last = `${params.frame.url}${params.frame.urlFragment ?? ''}`;
      nav.stopped = false;
      return;
    }
    if (method === 'Page.frameStoppedLoading' && params.frameId === this.mainFrame(nav.session)) {
      nav.stopped = true;
    }
    if (method === 'Fetch.requestPaused') this.pausedDocument(params, nav);
  }

  pausedDocument(params, nav) {
    const { requestId } = params;
    const go = () => void this.call('Fetch.continueRequest', { requestId }, nav.session);
    if (params.resourceType !== 'Document' || !this.is.url(params.request?.url))
      return this.afterAnswers(nav.targetId, go);
    if (nav.held) {
      nav.taken = true;
      return this.afterAnswers(nav.targetId, go);
    }
    const failure = this.failDocument(params, nav.session, nav.targetId);
    this.planBlockedBlank(nav, params, failure);
    this.failed(nav.targetId, params);
  }

  lost(session) {
    const nav = this.navSessions.get(session);
    nav.wiped?.();
    this.navSessions.delete(session);
    nav.detached = true;
    nav.session = null;
    nav.settle?.(true);
    nav.failed = true;
  }

  async guarding(method, sessionId) {
    if (sessionId === undefined || UNWAITED.has(method)) return null;
    const entry = this.sessions.get(sessionId);
    const targetId = entry?.targetId;
    const nav = entry?.historyGuardian ?? this.navs.get(targetId);
    if (!nav) return null;
    await nav.ready;
    if (nav.scrub && !RECOVERS.has(method)) await nav.scrub;
    if (nav.failed || this.linkSetupRefusalBlocks(targetId, nav))
      return this.unguardedNow(targetId, nav);
    if (nav.historySetup && contentRead(method) && !TREES.has(method) && !RECOVERS.has(method))
      return PROTECTED;
    return null;
  }

  async verify(sessionId, proof, witness) {
    const placed = this.placements.has(sessionId)
      ? { targetId: this.placements.get(sessionId) }
      : undefined;
    const entry = this.sessions.get(sessionId) ?? this.navSessions.get(sessionId) ?? placed;
    const epoch = this.proofEpoch.get(entry?.targetId);
    void this.call('Page.enable', {}, sessionId);
    const answer = await this.proofTree(sessionId);
    if (epoch !== this.proofEpoch.get(entry?.targetId)) return false;
    const tree = answer?.result?.frameTree;
    if (
      answer &&
      (answer.error || !tree?.frame) &&
      WORKER_TYPES.has(this.targets.get(entry?.targetId)?.type)
    )
      return !this.errorDocument(sessionId);
    const all = answer && !answer.error && this.proofFrames(tree);
    if (!all) return this.uncertainProof(entry?.targetId);
    this.rootDocument(entry, tree?.frame);
    if (proof) {
      for (const frame of all) this.noteError(frame, sessionId);
      return this.fresh(proof) && !this.frameLive(tree.frame);
    }
    if (
      (this.protectedFrame(tree.frame) && !this.containedError(tree.frame, tree.frame.id)) ||
      this.errorFrames.has(tree.frame.id)
    )
      return this.uncertainProof(entry?.targetId);
    if (
      all.some(
        (frame) => this.containedError(frame, tree.frame.id) && !this.errorFrames.has(frame.id)
      )
    )
      this.uncertainProof(entry?.targetId, false);
    for (const frame of all) this.noteError(frame, sessionId);
    this.completeProof(sessionId, entry, tree);
    if (witness && answer.sessionId === sessionId) witness.root = tree.frame;
    return Boolean(tree?.frame) || WORKER_TYPES.has(this.targets.get(entry?.targetId)?.type);
  }

  rootDocument(entry, frame) {
    if (!entry || !frame?.id) return;
    entry.frameId = frame.id;
    this.frameRoots.set(entry.targetId, frame.id);
  }

  completeProof(sessionId, entry, tree) {
    if (entry)
      entry.provedBlankLoader = tree?.frame?.url === BLANKED ? tree.frame.loaderId : undefined;
    this.failedProof.delete(entry?.targetId);
    this.subscriptionProof.delete(entry?.targetId);
    if (this.navSessions.has(sessionId)) {
      const commit = this.proofCommits.get(entry?.targetId);
      if (
        commit &&
        commit.epoch === this.proofEpoch.get(entry.targetId) &&
        commit.id === tree.frame.id &&
        commit.loader === tree.frame.loaderId &&
        commit.url === this.framed(tree.frame)
      )
        this.proofNeeded.delete(entry.targetId);
    }
  }

  async retainedBlank(sessionId, info) {
    const targetId = info?.targetId;
    const nav = this.navs.get(targetId);
    const commit = this.proofCommits.get(targetId);
    if (
      !this.shown.has(sessionId) ||
      this.sessions.get(sessionId)?.targetId !== targetId ||
      isHeld(targetId) ||
      nav?.held ||
      !nav?.done ||
      nav.failed ||
      nav.retired ||
      !nav.session ||
      this.navSessions.get(nav.session) !== nav ||
      info.type !== 'page' ||
      info.url !== BLANKED ||
      !commit ||
      commit.url !== BLANKED ||
      commit.epoch !== this.proofEpoch.get(targetId)
    )
      return false;
    const answer = await this.proofTree(nav.session);
    const frames = answer && !answer.error && this.documentFrames(answer.result?.frameTree);
    const frame = frames?.[0];
    return Boolean(
      this.navs.get(targetId) === nav &&
        this.navSessions.get(nav.session) === nav &&
        !nav.failed &&
        !nav.retired &&
        this.proofCommits.get(targetId) === commit &&
        commit.epoch === this.proofEpoch.get(targetId) &&
        !isHeld(targetId) &&
        !nav.held &&
        !this.errorFrames.has(commit.id) &&
        this.frameRoots.get(targetId) === commit.id &&
        frames?.length === 1 &&
        !frame.parentId &&
        frame.id === commit.id &&
        frame.loaderId === commit.loader &&
        this.framed(frame) === BLANKED &&
        !this.protectedFrame(frame)
    );
  }

  async attachmentProof(targetId, guarded, recoverable, owner) {
    return recoverable && guarded ? this.stranded(targetId, owner) : null;
  }

  async createdTargetInfo(targetId, notice) {
    const answer = await this.answered(this.call('Target.getTargetInfo', { targetId }));
    const raw = answer?.result?.targetInfo;
    if (notice && answer?.sessionId === undefined)
      Object.assign(notice, { read: raw, revision: this.revisions.get(targetId) });
    return { answer, raw };
  }

  proofInfo(raw, targetId) {
    if (raw?.url !== '' || !NAV_TYPES.has(raw.type)) return raw;
    return { ...raw, url: this.frames.get(this.frameRoots.get(targetId)) || '' };
  }

  withholdAttachment(session, parent, info, owner, observed, edge) {
    if (this.retainUnconfirmedChild(session, info, owner, observed, edge))
      return this.uncertainProof(info.targetId);
    this.cut(session, parent);
    return false;
  }

  unpublishedChild(session, entry) {
    return (
      this.publishing(session, entry.targetId, entry) &&
      !entry.published &&
      !this.published.has(session) &&
      !this.shown.has(session)
    );
  }

  retainUnconfirmedChild(session, info, owner, observed, acquired) {
    const entry = owner?.entry;
    const edge = entry?.unconfirmedChild?.edge ?? acquired;
    if (
      !entry ||
      !edge ||
      edge.session !== session ||
      edge.target !== info.targetId ||
      !this.unpublishedChild(session, entry) ||
      observed?.session !== session ||
      info.type !== 'iframe' ||
      info.url !== ERROR_PAGE
    )
      return false;
    const frame = observed.tree.frame,
      record = this.errorRecord(info.targetId);
    if (
      frame.id !== info.targetId ||
      frame.url !== ERROR_PAGE ||
      frame.loaderId !== undefined ||
      !frame.unreachableUrl ||
      !record ||
      record.loaderId !== undefined ||
      record.unreachableUrl !== frame.unreachableUrl ||
      this.frameLive(frame) ||
      !edge.parent?.published ||
      !frame.parentId ||
      edge.parentFrame !== frame.parentId ||
      edge.owner !== info.parentId ||
      edge.parent.frameId !== frame.parentId
    )
      return false;
    const ticket = entry.unconfirmedChild ?? {
      edge,
      failed: record.unreachableUrl,
      revision: this.revisions.get(edge.target),
      ownerRevision: this.revisions.get(edge.owner),
    };
    if (!this.unconfirmedChildCurrent(ticket, entry) || ticket.failed !== record.unreachableUrl)
      return false;
    entry.unconfirmedChild = ticket;
    return true;
  }

  unconfirmedChildCurrent({ edge, revision, ownerRevision }, entry) {
    const { target, session, parent, owner, outer, parentFrame, guardian } = edge;
    const ownerDocument = this.aggregateDocument(owner);
    return (
      edge.frame === parentFrame &&
      ownerDocument.frame === edge.frame &&
      ownerDocument.loader === edge.loader &&
      !edge.retired &&
      !edge.replaced &&
      edge.group?.edges.get(edge.key) === edge &&
      entry.parent === outer &&
      this.publishing(session, target, entry) &&
      this.publishing(outer, owner, parent) &&
      parent.frameId === parentFrame &&
      this.published.has(outer) &&
      this.targets.get(owner)?.type === 'page' &&
      this.ordinaryFrameTarget(this.targets.get(owner)?.info) &&
      this.navs.get(owner) === guardian &&
      this.liveGuardian(guardian, guardian?.session) &&
      this.revisions.get(target) === revision &&
      this.revisions.get(owner) === ownerRevision &&
      this.documentRoots.get(target) === target &&
      this.targets.get(target)?.type === 'iframe' &&
      this.targets.get(target)?.info?.parentId === owner &&
      !this.retiredTargets.has(target) &&
      !this.relatedHeld(target) &&
      !this.pendingTarget(target) &&
      !this.quarantined.has(session) &&
      !this.ownOrigin(target) &&
      !this.failedTargetOrigin(target) &&
      !this.errorFrames.has(target) &&
      !this.ownOrigins.get(target)?.loader &&
      !this.frameLoaders.get(target) &&
      !this.hostDocuments.get(target)?.has(target)
    );
  }

  async inspect(sessionId, targetId, parent, recoverable = false, owner, notice) {
    if (this.privateSessions.has(sessionId) || this.retiredTargets.has(targetId)) return false;
    const edge = notice?.aggregate;
    const issued = notice?.entry;
    const epoch = edge && this.proofEpoch.get(targetId);
    const { answer, raw } = await this.createdTargetInfo(targetId, notice);
    const info = this.proofInfo(raw, targetId);
    if (
      !answer ||
      answer.error ||
      info?.targetId !== targetId ||
      typeof info.type !== 'string' ||
      (info.url !== undefined && typeof info.url !== 'string')
    )
      return this.uncertainProof(targetId);
    this.learn(info);
    const refusal = await this.ownerRefusal(targetId, info, undefined, { session: sessionId });
    if (refusal) {
      this.cut(sessionId, parent, refusal === SIGNIN_HELD);
      return false;
    }
    if (this.childErrorCandidate(info) || (NAV_TYPES.has(info.type) && this.is.target(info))) {
      const observed = await this.replacementTree(sessionId, Date.now() + ANSWER_MS);
      if (!this.confirmReplacement(targetId, observed) || this.sealedChild(info))
        return this.withholdAttachment(sessionId, parent, raw, owner, observed, edge);
    }
    const guarded = await this.target(targetId);
    const proof = await this.attachmentProof(targetId, guarded, recoverable, owner);
    if (guarded && !proof) {
      if (await this.retainedBlank(sessionId, raw)) return true;
      this.cut(sessionId, parent);
      return false;
    }
    if (!(await this.verify(sessionId, proof, notice))) return this.uncertainProof(targetId);
    if (
      !WORKER_TYPES.has(info.type) &&
      !(await this.verifyGuardian(sessionId, targetId, owner, proof, notice))
    )
      return false;
    if (owner?.message && !this.attachLive(owner)) return false;
    if (!this.attachAdmissible(sessionId, targetId)) return false;
    if (this.withheldIframe(info)) {
      this.cut(sessionId, parent, false);
      return false;
    }
    return this.finishInspection(sessionId, targetId, edge, notice, issued, proof, epoch);
  }

  finishInspection(sessionId, targetId, edge, notice, issued, proof, epoch) {
    if (
      edge &&
      !proof &&
      !edge.retired &&
      edge.session === sessionId &&
      edge.target === targetId &&
      notice.aggregate === edge &&
      issued &&
      notice.entry === issued &&
      this.sessions.get(sessionId) === issued &&
      issued.parent === edge.outer &&
      edge.group?.edges.get(edge.key) === edge
    ) {
      if (
        !notice.commit &&
        !issued.published &&
        edge.parent?.published &&
        this.aggregateParents.get(edge.owner) === edge.group
      )
        issued.acceptedAggregate = edge;
      this.placeAggregate(edge, notice, issued, epoch);
    }
    this.failedProof.delete(targetId);
    this.subscriptionProof.delete(targetId);
    this.blocked.delete(sessionId);
    this.shown.add(sessionId);
    const nav = this.navs.get(targetId);
    if (nav) {
      nav.admitted = true;
      this.rememberTab(targetId);
    }
    return true;
  }

  async verifyGuardian(sessionId, targetId, owner, proof, notice) {
    const previous = this.navs.get(targetId);
    if (previous?.release) await previous.release;
    else if (previous?.failed && !previous.retired) {
      if (previous.attachOwners?.size) return false;
      await this.releaseGuardian(previous);
    }
    if (this.refusedSetups.has(targetId)) await this.checkRefusedSetup(targetId, owner, sessionId);
    if (!this.attachAdmissible(sessionId, targetId) || (owner && !this.attachLive(owner)))
      return false;
    this.touch(targetId, false, owner);
    const nav = this.navs.get(targetId);
    if (!nav) return this.uncertainProof(targetId);
    if ((await this.answered(nav.ready.then(() => !nav.failed))) !== true || nav.retired)
      return this.uncertainProof(targetId);
    const guardian = nav.session;
    const witness = notice &&
      guardian &&
      guardian !== sessionId &&
      this.navs.get(targetId) === nav &&
      this.navSessions.get(guardian) === nav && { nav, session: guardian };
    if (!(await this.verify(guardian, proof, witness))) return this.uncertainProof(targetId);
    if (nav.historySetup) {
      const entry = this.sessions.get(sessionId);
      if (entry?.targetId !== targetId || this.linkSetupRefusalBlocks(targetId, nav)) return false;
      entry.historyGuardian = nav;
    }
    if (notice) notice.childGuardian = witness;
    return true;
  }

  attachAdmissible(sessionId, targetId) {
    const entry = this.sessions.get(sessionId);
    return Boolean(
      entry &&
        this.sessions.get(sessionId) === entry &&
        entry.targetId === targetId &&
        !this.detachedSessions.has(sessionId)
    );
  }

  undoAdmission(sessionId, targetId, entry) {
    void this.finishWatch(sessionId);
    this.shown.delete(sessionId);
    this.watching.delete(sessionId);
    if (entry) entry.announced = false;
    if (
      [...this.sessions].some(
        ([id, other]) =>
          id !== sessionId &&
          other.targetId === targetId &&
          this.shown.has(id) &&
          !this.blocked.has(id)
      )
    )
      return;
    const nav = this.navs.get(targetId);
    if (nav) nav.admitted = false;
    const record = this.tabs.get(targetId);
    if (record) record.admitted = false;
  }

  watch(sessionId, targetId, parent, owner, notice) {
    this.gone.delete(sessionId);
    if (!this.sessions.has(sessionId)) this.sessions.set(sessionId, { targetId, parent });
    if (this.pendingTarget(targetId)) {
      this.cut(sessionId, parent, false);
      return Promise.resolve(false);
    }
    if (!this.watching.has(sessionId)) {
      const watch = owner ?? this.watchOwner(sessionId);
      if (notice) notice.entry = this.sessions.get(sessionId);
      const proof = (async () => {
        let ok;
        try {
          ok = await this.inspect(sessionId, targetId, parent, true, watch, notice);
          return ok;
        } finally {
          if (!ok && this.watching.get(sessionId) === proof) {
            this.watching.delete(sessionId);
            await this.finishWatch(sessionId);
          }
        }
      })();
      this.watching.set(sessionId, proof);
    }
    return this.watching.get(sessionId);
  }

  async request({ request = {}, documentURL, frameId, initiator, url }) {
    const { is } = this;
    return (
      is.url(request.url) ||
      is.url(url) ||
      is.url(documentURL) ||
      is.url(initiator?.url) ||
      is.url(header(request.headers, 'referer')) ||
      is.url(header(request.headers, 'origin')) ||
      (await this.frame(frameId))
    );
  }

  remember(requestId, marked) {
    this.requests.set(requestId, marked);
    if (this.requests.size > REMEMBERED) this.requests.delete(this.requests.keys().next().value);
  }

  settle(requestId, marked) {
    this.remember(requestId, marked);
    const waiting = this.held.get(requestId);
    if (!waiting) return [];
    this.held.delete(requestId);
    clearTimeout(waiting.timer);
    return waiting.messages;
  }

  hold(requestId, message) {
    const waiting = this.held.get(requestId) ?? {
      messages: [],
      timer: setTimeout(() => this.held.delete(requestId), HOLD_MS),
    };
    waiting.timer.unref?.();
    waiting.messages.push(message);
    this.held.set(requestId, waiting);
  }

  async network(message) {
    const { method, params = {} } = message;
    const { requestId } = params;
    if (method === 'Network.requestWillBeSent' || method === 'Network.webSocketCreated') {
      const shown = this.delivered.has(requestId);
      const marked = this.requests.get(requestId) === true || (await this.request(params));
      const waiting = this.settle(requestId, marked);
      if (marked && shown && params.redirectResponse && !this.continued.has(requestId)) {
        return this.hopped(message);
      }
      if (marked) return !shown || this.continuing(message);
      kept(this.delivered, requestId);
      this.redacted(message);
      for (const held of waiting) this.redacted(held);
      return true;
    }
    if (!this.requests.has(requestId)) {
      this.hold(requestId, message);
      return true;
    }
    if (this.requests.get(requestId) && this.delivered.has(requestId)) {
      return this.continuing(message);
    }
    return this.requests.get(requestId);
  }

  hopped(message) {
    const { requestId, redirectResponse } = message.params;
    kept(this.continued, requestId);
    if (redirectResponse.url) kept(this.hops, hopKey(redirectResponse.url));
    kept(this.redirected, requestId);
    this.redacted(message);
    return true;
  }

  continuing(message) {
    const { method, params = {} } = message;
    if (method === 'Network.loadingFailed' || method === 'Network.loadingFinished') {
      this.redacted(
        {
          method: 'Network.loadingFailed',
          sessionId: message.sessionId,
          params: {
            requestId: params.requestId,
            timestamp: params.timestamp,
            type: params.type ?? 'Other',
            errorText: 'net::ERR_BLOCKED_BY_CLIENT',
            canceled: false,
            blockedReason: 'inspector',
          },
        },
        message
      );
      return true;
    }
    if (method !== 'Network.responseReceivedExtraInfo') return true;
    const redirect = params.statusCode >= 300 && params.statusCode < 400;
    if (!redirect || this.extras.has(params.requestId)) return true;
    const { params: scrubbed } = this.redact(params);
    if (
      !provenRedirectExtraNeverForwardsPathQueryFragmentOrProtectedSetCookieOrLocation(
        this,
        scrubbed,
        params
      )
    )
      return true;
    kept(this.extras, params.requestId);
    this.redacted({ ...message, params: scrubbed }, message);
    return true;
  }

  async paused(message) {
    const { params = {} } = message;
    const marked = this.requests.get(params.networkId) === true || (await this.request(params));
    if (!marked) return false;
    this.remember(params.requestId, true);
    if (params.networkId !== undefined) this.settle(params.networkId, true);
    this.release(message);
    return true;
  }

  async offerPause(message) {
    const { sessionId, params = {} } = message;
    const { requestId } = params;
    const entry = this.sessions.get(sessionId);
    const arrival = this.subscriptionArrivals.get(message);
    const proof = arrival?.candidate;
    const alive = () => this.placement?.live(proof.opened) && this.placement.live(arrival.original);
    let fenced = false;
    if (arrival?.native) {
      const end = await this.native.confirm(arrival.native);
      fenced = end && this.native.admits(arrival.native, end);
    } else if (proof && this.childCurrent(proof) && alive()) {
      const { opened, tab } = proof;
      const end = await this.answered(
        this.placement.fence(tab, opened, opened.ingress).catch(() => undefined)
      );
      fenced =
        this.placement?.live(end) &&
        alive() &&
        this.laterStamp(end, { ...opened, ingress: arrival.ingress }) &&
        this.childCurrent(proof);
    }
    if (
      fenced &&
      this.pauseRegistration(message) === arrival.registration &&
      !this.unsafe.has(message) &&
      !this.eventError(message)
    ) {
      this.fencedPauses.add(message);
      return this.publishPause(message, entry, requestId);
    }
    if (proof && !alive()) return;
    if (
      arrival?.registration &&
      (arrival.failed || this.subscriptionWithheld(sessionId, message)) &&
      this.pauseRegistration(message) === arrival.registration
    ) {
      entry.offered?.delete(requestId);
      void this.call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sessionId);
      return;
    }
    const record = proof?.record ?? arrival?.native?.proof?.record;
    if (record) {
      if (this.publishing(sessionId, record.targetId, record.entry)) this.discardEvent(message);
      return;
    }
    this.publishPause(message, entry, requestId);
  }

  publishPause(message, entry, requestId) {
    const { params } = message;
    this.remember(requestId, false);
    if (entry) {
      const offered = (entry.offered ??= new Map());
      offered.set(requestId, {
        url: params.request?.url,
        type: params.resourceType,
        status: params.responseStatusCode,
      });
      if (offered.size > REMEMBERED) offered.delete(offered.keys().next().value);
    }
    this.redacted(message);
  }

  async intercepted(message) {
    const { params = {}, sessionId } = message;
    const marked =
      this.requests.get(params.requestId) === true ||
      (await this.request({ ...params, url: params.redirectUrl }));
    if (!marked) return params.requestId !== undefined && this.network(message);
    const { interceptionId } = params;
    let answer = {};
    if (params.authChallenge) answer = { authChallengeResponse: { response: 'Default' } };
    else if (params.resourceType === 'Document' && this.is.url(params.request?.url)) {
      answer = { errorReason: 'BlockedByClient' };
      this.failed(this.sessions.get(sessionId)?.targetId, params);
    }
    void this.call('Network.continueInterceptedRequest', { interceptionId, ...answer }, sessionId);
    return true;
  }

  loadKey(targetId, requestId) {
    return JSON.stringify([targetId, requestId]);
  }

  loadSnapshot(sessionId) {
    return [...this.boundSessions(sessionId)]
      .filter((id) => this.opening.get(id)?.input !== undefined)
      .map((id) => [id, this.opening.get(id)]);
  }

  settleLoad(load, stopped = false) {
    if (!load?.length || load.some(([id, open]) => this.opening.get(id) !== open)) return false;
    for (const [id, open] of load) {
      open.stopped = stopped;
      this.pendingCommit.delete(id);
      this.uncommitted.delete(id);
      this.opening.delete(id);
    }
    return true;
  }

  loadingEvent({ method, params = {}, sessionId }) {
    const targetId = this.scopeTarget(sessionId);
    if (!targetId || !params.requestId) return;
    const key = this.loadKey(targetId, params.requestId);
    if (method === 'Network.loadingFailed') {
      const load = this.loading.get(key);
      this.loading.delete(key);
      this.settleLoad(load);
    }
    if (method !== 'Network.requestWillBeSent' || params.type !== 'Document') return;
    const load = this.loadSnapshot(sessionId);
    if (
      !load.length ||
      !params.loaderId ||
      load.some(
        ([, open]) =>
          open.input !== params.frameId ||
          open.url !== params.request?.url ||
          (open.loaderId && open.loaderId !== params.loaderId)
      )
    )
      return;
    for (const [, open] of load) open.loaderId = params.loaderId;
    this.loading.set(key, load);
    if (this.loading.size > REMEMBERED) this.loading.delete(this.loading.keys().next().value);
  }

  async failDocument(params, sessionId, targetId) {
    const load = this.loading.get(this.loadKey(targetId, params.networkId));
    const answer = await this.call(
      'Fetch.failRequest',
      { requestId: params.requestId, errorReason: 'BlockedByClient' },
      sessionId
    );
    if (!answer.error) this.settleLoad(load);
    return answer.sessionId === sessionId && !answer.error && !invalidAck(answer.result);
  }

  planBlockedBlank(nav, params, failure) {
    const { targetId, session } = nav;
    const { frameId: root, request } = params;
    const target = this.targets.get(targetId);
    if (nav.blockedBlank) return nav.wiped();
    if (
      !this.liveGuardian(nav, session) ||
      !nav.admitted ||
      !this.strandable(targetId, nav) ||
      target?.type !== 'page' ||
      target.parentId ||
      target.openerId ||
      target.guarded ||
      root !== this.frameRoots.get(targetId) ||
      !root ||
      this.errorRecord(targetId) ||
      typeof params.requestId !== 'string' ||
      !params.requestId ||
      !httpLocation(request?.url) ||
      !this.is.url(request.url) ||
      params.responseStatusCode !== undefined ||
      params.responseErrorReason !== undefined
    )
      return;
    const owner = [...this.sessions].find(
      ([id, entry]) =>
        entry.targetId === targetId &&
        entry.published &&
        !this.quarantined.has(id) &&
        this.shown.has(id) &&
        this.publishing(id, targetId, entry) &&
        this.currentDocumentOrdinary(id)
    );
    if (!owner) return;
    const ticket = { nav, session, owner, root, url: request.url, done: Promise.withResolvers() };
    nav.blockedBlank = ticket;
    ticket.finish = (confirmed) => {
      if (nav.blockedBlank !== ticket) return;
      clearTimeout(ticket.wake);
      delete nav.blockedBlank;
      delete nav.wiped;
      ticket.done.resolve(confirmed === true);
    };
    nav.wiped = ticket.finish;
    void failure.then((ok) => {
      if (ok) ticket.failed = true;
      else ticket.finish();
    }, ticket.finish);
    ticket.wake = setTimeout(
      () => void this.proveBlockedBlank(ticket).catch(ticket.finish),
      SCRUB_MS
    );
    ticket.wake.unref?.();
  }

  blockedBlankCurrent(ticket) {
    const {
      nav,
      session,
      root,
      loader,
      url,
      owner: [caller, entry],
    } = ticket;
    const { targetId } = nav;
    const seal = this.errorRecord(targetId);
    const target = this.targets.get(targetId);
    return (
      nav.blockedBlank === ticket &&
      ticket.failed &&
      !!loader &&
      this.navs.get(targetId) === nav &&
      this.liveGuardian(nav, session) &&
      this.strandable(targetId, nav) &&
      !this.retiredTargets.has(targetId) &&
      !this.opening.has(session) &&
      !this.placementsPending.has(targetId) &&
      !target.guarded &&
      !target.parentId &&
      !target.openerId &&
      !this.ownOrigin(targetId) &&
      this.publishing(caller, targetId, entry) &&
      entry.published &&
      this.shown.has(caller) &&
      this.documentRoots.get(targetId) === root &&
      this.frameRoots.get(targetId) === root &&
      this.frameLoaders.get(root) === loader &&
      seal?.loaderId === loader &&
      seal.unreachableUrl === url
    );
  }

  blockedBlankProof(nav, deadline = Infinity) {
    const ticket = nav?.blockedBlank;
    if (!ticket || ticket.checking || ticket.sent || !this.blockedBlankCurrent(ticket)) return;
    return {
      ticket,
      deadline: Math.min(deadline, Date.now() + ANSWER_MS),
      revision: this.revisions.get(nav.targetId),
    };
  }

  observeBlockedBlankProof(proof, reply) {
    if (!proof || proof.ticket.checking) return;
    const { ticket } = proof;
    if (ticket.sent || ticket.nav.blockedBlank !== ticket) return;
    if (this.acceptBlockedBlankProof(proof, reply)) return;
    const frame = reply.result?.frameTree?.frame;
    if (
      reply.sessionId === ticket.session &&
      frame?.id === ticket.root &&
      !frame.parentId &&
      frame.loaderId &&
      frame.loaderId !== ticket.loader
    )
      ticket.nav.wiped();
  }

  async proveBlockedBlank(ticket) {
    const proof = this.blockedBlankProof(ticket.nav);
    if (!proof || proof.ticket !== ticket) return ticket.finish();
    ticket.checking = true;
    const reply = await this.call(
      'Page.getFrameTree',
      {},
      ticket.session,
      proof.deadline,
      undefined,
      { observe: false }
    );
    if (!this.acceptBlockedBlankProof(proof, reply)) ticket.finish();
  }

  acceptBlockedBlankProof({ ticket, deadline, revision }, answer) {
    const { nav, session, root, loader, url } = ticket;
    if (
      ticket.sent ||
      answer.error ||
      answer.sessionId !== session ||
      Date.now() >= deadline ||
      this.revisions.get(nav.targetId) !== revision ||
      !this.blockedBlankCurrent(ticket)
    )
      return false;
    const frames = this.documentFrames(answer.result?.frameTree);
    const frame = frames?.[0];
    if (
      frames?.length !== 1 ||
      frame.id !== root ||
      frame.parentId ||
      frame.loaderId !== loader ||
      frame.url !== ERROR_PAGE ||
      frame.unreachableUrl !== url ||
      !this.is.url(url) ||
      (frame.unreachableURL !== undefined && frame.unreachableURL !== url) ||
      !['null', '://', ''].includes(frame.securityOrigin) ||
      this.frameLive(frame)
    )
      return false;
    clearTimeout(ticket.wake);
    ticket.sent = true;
    void this.sendBlockedBlank(ticket).catch(ticket.finish);
    return true;
  }

  async sendBlockedBlank(ticket) {
    const { nav, session, root } = ticket;
    const moved = await this.call('Page.navigate', { url: BLANKED }, session);
    if (nav.blockedBlank !== ticket) return;
    if (
      moved.error ||
      moved.sessionId !== session ||
      !moved.result ||
      typeof moved.result !== 'object' ||
      Array.isArray(moved.result) ||
      moved.result.errorText ||
      moved.result.isDownload ||
      (moved.result.frameId !== undefined && moved.result.frameId !== root)
    )
      return nav.wiped();
    ticket.ack = moved.result;
    if (ticket.blankLoader)
      nav.wiped(ticket.ack.loaderId === undefined || ticket.ack.loaderId === ticket.blankLoader);
  }

  blockedBlankMove(sessionId, method, params) {
    if (method !== 'Page.frameStartedNavigating' && method !== 'Page.navigatedWithinDocument')
      return;
    const nav = this.navs.get(this.scopeTarget(sessionId));
    const ticket = nav?.blockedBlank;
    if (!ticket || params.frameId !== ticket.root) return;
    if (method === 'Page.frameStartedNavigating' && params.url === BLANKED && ticket.sent) return;
    nav.wiped();
  }

  cancelBlockedBlankSession(sessionId) {
    const nav = this.navs.get(this.scopeTarget(sessionId));
    if (nav?.blockedBlank && (nav.session === sessionId || nav.blockedBlank.owner[0] === sessionId))
      nav.wiped();
  }

  cancelBlockedBlankCommand({ method, sessionId, params = {} }) {
    const close = method === 'Target.closeTarget' && sessionId === undefined;
    if (!close && !MOVES.has(method)) return;
    const entry = this.sessions.get(sessionId);
    const nav = this.navs.get(close ? params.targetId : entry?.targetId);
    if (!nav?.blockedBlank || (!close && (!entry?.published || !this.shown.has(sessionId)))) return;
    if (params.frameId === undefined || params.frameId === nav.blockedBlank.root) nav.wiped();
  }

  blockedBlankFrame(nav, frame, session) {
    const ticket = nav.blockedBlank;
    if (!ticket || frame.parentId) return;
    if (
      frame.id === ticket.root &&
      frame.url === ERROR_PAGE &&
      frame.unreachableUrl === ticket.url &&
      (!ticket.loader || frame.loaderId === undefined || frame.loaderId === ticket.loader)
    ) {
      if (session === ticket.session && typeof frame.loaderId === 'string' && frame.loaderId)
        ticket.loader = frame.loaderId;
      return;
    }
    if (
      ticket.sent &&
      session === ticket.session &&
      frame.id === ticket.root &&
      frame.url === BLANKED &&
      !frame.unreachableUrl &&
      !frame.unreachableURL &&
      ['null', '://'].includes(frame.securityOrigin) &&
      typeof frame.loaderId === 'string' &&
      frame.loaderId &&
      frame.loaderId !== ticket.loader &&
      this.liveGuardian(nav, session)
    ) {
      ticket.blankLoader = frame.loaderId;
      if (ticket.ack)
        nav.wiped(ticket.ack.loaderId === undefined || ticket.ack.loaderId === frame.loaderId);
      return;
    }
    nav.wiped();
  }

  failed(targetId, { frameId, request, loaderId }) {
    const root = this.frameRoots.get(targetId) ?? this.scopes.get(targetId)?.root ?? targetId;
    if (!targetId || frameId !== root) return;
    this.rememberFailedUrl(targetId, bare(request.url), frameId, loaderId);
  }

  release({ method, params = {}, sessionId }) {
    const { requestId } = params;
    if (
      method === 'Fetch.requestPaused' &&
      params.resourceType === 'Document' &&
      this.is.url(params.request?.url)
    ) {
      const targetId = this.sessions.get(sessionId)?.targetId;
      void this.failDocument(params, sessionId, targetId);
      this.failed(targetId, params);
      return;
    }
    if (method === 'Fetch.authRequired') {
      const authChallengeResponse = { response: 'Default' };
      void this.call('Fetch.continueWithAuth', { requestId, authChallengeResponse }, sessionId);
      return;
    }
    const response =
      params.responseStatusCode !== undefined || params.responseErrorReason !== undefined;
    const next = response ? 'Fetch.continueResponse' : 'Fetch.continueRequest';
    void this.call(next, { requestId }, sessionId);
  }

  discardPending(sessionId) {
    for (const command of [...this.callerIds.values()]) {
      if (command.sessionId !== sessionId) continue;
      this.unsafe.add(command);
      this.pendingContent.delete(command);
      this.cancelWireAttach(command);
      if (!this.wireAttaches.has(requestKey(command))) this.asked.delete(requestKey(command));
      this.refuse(command);
    }
  }

  quarantine(sessionId, hint) {
    const ticket = { hint };
    this.quarantined.set(sessionId, ticket);
    for (const command of this.callerIds.values()) {
      if (command.sessionId !== sessionId || RECOVERS.has(command.method)) continue;
      this.unsafe.add(command);
      this.shots.delete(requestKey(command));
    }
    return ticket;
  }

  relatedHeld(targetId) {
    return isHeld(targetId) || this.heldPopup(this.targets.get(targetId)?.info);
  }

  hinted(info) {
    const known = this.targets.get(info.targetId);
    return (
      this.ownOrigin(info.targetId) ||
      isHeld(info.targetId) ||
      this.heldPopup(info) ||
      this.privateTarget({ ...known?.info, ...info })
    );
  }

  receiveHint(message) {
    const info = message.params?.targetInfo;
    if (!info?.targetId) return;
    const inspection = this.srcdocOwners.get(info.targetId);
    if (
      message.method === 'Target.targetInfoChanged' &&
      inspection?.opaque &&
      this.sameAttachedTargetInfo(inspection.info, info)
    )
      this.srcdocInspections.set(message, { receipt: inspection, work: inspection.opaque });
    this.hints.set(info.targetId, message);
    if (info.type === 'page') {
      const doc = this.noticeDocument(info.targetId);
      if (doc) this.noticeDocuments.set(message, doc);
    }
    const guarded = this.hinted(info);
    for (const [id, entry] of this.sessions)
      if (
        entry.targetId === info.targetId &&
        !this.blocked.has(id) &&
        (guarded || this.quarantined.has(id))
      ) {
        const ticket = this.quarantine(id, message);
        const nav = this.navs.get(info.targetId);
        if (guarded && nav?.admitted && nav.session && entry.published)
          ticket.receipt = {
            entry,
            nav,
            guardian: nav.session,
            revision: this.revisions.get(info.targetId),
            doc: this.worldDocument(nav.session, this.frameRoots.get(info.targetId)),
          };
      }
  }

  proofFrames(tree) {
    return this.documentFrames(tree);
  }

  proofTree(sessionId) {
    return this.answered(this.call('Page.getFrameTree', {}, sessionId));
  }

  documentFrames(tree) {
    const pending = [{ tree }];
    const frames = [];
    const ids = new Set();
    while (pending.length) {
      const { tree: node, parent } = pending.pop();
      const frame = node?.frame;
      if (
        !frame ||
        typeof frame.id !== 'string' ||
        !frame.id ||
        ids.has(frame.id) ||
        (frame.url !== undefined && typeof frame.url !== 'string') ||
        (frame.securityOrigin !== undefined && typeof frame.securityOrigin !== 'string') ||
        (parent !== undefined && frame.parentId !== parent) ||
        (node.childFrames !== undefined && !Array.isArray(node.childFrames)) ||
        frames.length + pending.length >= 4096
      )
        return null;
      ids.add(frame.id);
      frames.push(frame);
      for (const child of node.childFrames ?? []) pending.push({ tree: child, parent: frame.id });
    }
    return frames;
  }

  async checkHint(sessionId, ticket) {
    const entry = this.sessions.get(sessionId);
    const revision = this.revisions.get(entry?.targetId);
    const recovery = this.readiness.get(entry?.targetId);
    if (this.quarantined.get(sessionId) !== ticket) return;
    if (
      !entry ||
      !this.shown.has(sessionId) ||
      isHeld(entry.targetId) ||
      !NAV_TYPES.has(this.targets.get(entry.targetId)?.type)
    )
      return this.cut(sessionId);
    const answer = await this.answered(this.call('Page.getFrameTree', {}, sessionId));
    if (this.quarantined.get(sessionId) !== ticket) return;
    const tree = answer && !answer.error ? answer.result?.frameTree : undefined;
    const frames = tree ? this.documentFrames(tree) : null;
    if (!frames || this.rootLive(frames) || isHeld(entry.targetId)) return this.cut(sessionId);
    for (const frame of frames) this.noteError(frame, sessionId);
    ticket.verified = true;
    if (this.pendingTarget(entry.targetId)) return;
    const commit = ticket.commit;
    if (commit) {
      const root = frames[0];
      if (
        root.parentId ||
        root.id !== commit.id ||
        root.url !== commit.url ||
        root.loaderId !== commit.loaderId ||
        this.protectedFrame(root)
      )
        return;
    } else {
      const url = ticket.hint.params?.targetInfo?.url;
      if (typeof url !== 'string' || !URL.canParse(url) || this.is.url(url)) return;
    }
    if (recovery?.entry === entry && !recovery.done && recovery.loader && recovery.owned) {
      if (!this.matchesReadiness(recovery, frames[0], revision)) {
        this.endReadiness(recovery, false);
        return;
      }
      recovery.revision = revision;
      recovery.verified = true;
    }
    this.quarantined.delete(sessionId);
    this.refresh(entry.targetId);
    if (recovery?.verified && !recovery.done) this.endReadiness(recovery, true);
    return this.confirmsReplacementRead(ticket, frames[0], answer.sessionId, sessionId);
  }

  confirmsReplacementRead(ticket, root, replySession, sessionId) {
    return Boolean(
      ticket.replacement &&
        replySession === sessionId &&
        root.unreachableUrl === undefined &&
        root.unreachableURL === undefined &&
        ticket.replacement.url === `${root.url}${root.urlFragment ?? ''}`
    );
  }

  startHint(sessionId, ticket) {
    if (ticket.checking) return;
    ticket.checking = this.checkHint(sessionId, ticket).catch(() => {
      if (this.quarantined.get(sessionId) === ticket) this.cut(sessionId);
    });
  }

  refreshHint(message, committed) {
    for (const id of this.boundSessions(message.sessionId)) {
      const ticket = this.quarantined.get(id);
      if (!ticket) continue;
      if (!message.params.frame.parentId && this.frameLive(message.params.frame)) this.cut(id);
      else {
        const frame = message.params.frame;
        const targetId = this.sessions.get(id)?.targetId;
        const next = this.quarantine(id, ticket.hint);
        if (
          committed?.has(id) &&
          !this.pendingTarget(targetId) &&
          this.targets.get(targetId)?.type === 'page' &&
          !frame.parentId &&
          frame.id === this.frameRoots.get(targetId) &&
          typeof frame.loaderId === 'string' &&
          frame.loaderId &&
          !this.protectedFrame(frame) &&
          !this.unsafeUrl(frame.url) &&
          !inherits(frame.url)
        ) {
          next.commit = { id: frame.id, url: frame.url, loaderId: frame.loaderId };
          if (ticket.replacementFrame === frame) next.replacement = this.proofCommits.get(targetId);
        }
        this.startHint(id, next);
      }
    }
  }

  hintCurrent(info, message) {
    if (this.hinted(info) || this.is.url(info?.url))
      return this.answered(
        this.current(info?.targetId, ANSWER_MS, undefined, undefined, { hint: message })
      );
    const inspection = this.srcdocInspections.has(message) ? message : undefined;
    return this.within(
      this.current(info?.targetId, HINT_MS, undefined, undefined, { hint: inspection }),
      HINT_MS + ANSWER_MS
    );
  }

  learnTargetHint(info) {
    const known = info?.targetId && this.targets.get(info.targetId);
    const keepAt = Boolean(known?.info && this.onlySkippableTargetChange(known.info, info));
    const stamped = keepAt ? known.at : undefined;
    this.learn(info);
    if (stamped !== undefined) {
      const entry = this.targets.get(info.targetId);
      if (entry) entry.at = stamped;
    }
  }

  async targetHint(message) {
    const info = message.params?.targetInfo;
    this.learnTargetHint(info);
    const targetId = info?.targetId;
    const guarded = await this.hintCurrent(info, message);
    if (this.hints.get(targetId) !== message) return;
    if (guarded === false && !this.privateTarget(info)) {
      let pending = false;
      for (const [id, ticket] of this.quarantined) {
        if (ticket.hint !== message) continue;
        pending = true;
        this.startHint(id, ticket);
      }
      if (!pending || this.readinessEvents.has(message)) this.shownTarget(message, info);
      return;
    }
    for (const [id, entry] of this.sessions) {
      if (entry.targetId !== targetId || this.blocked.has(id)) continue;
      if (guarded === undefined) {
        this.cut(id);
        continue;
      }
      const ticket = this.quarantined.get(id) ?? this.quarantine(id, message);
      if (ticket.hint === message) this.startHint(id, ticket);
    }
    await Promise.all(
      [...this.quarantined.values()]
        .filter((ticket) => ticket.hint === message)
        .map((ticket) => ticket.checking)
    );
    const proof = guarded || this.is.url(info?.url) ? await this.stranded(targetId) : null;
    if (this.hints.get(targetId) === message && this.fresh(proof))
      this.shownTarget(message, info, message, proof);
  }

  async targetEvent(message) {
    const { method, params = {}, sessionId } = message;
    this.rejudgeFromTargetEvent(message);
    if (method === 'Target.attachedToTarget') {
      const info = params.targetInfo ?? {};
      this.notePageUnderTab(message);
      if (await this.skippedAttachment(message)) return true;
      if (params.waitingForDebugger) void this.resumeArmed(info, params.sessionId, sessionId);
      this.learn(info);
      if (this.suppressReplacedBlankAttach(params.sessionId, info, sessionId, message)) return true;
      const pending = this.iframeNotices?.get(info.targetId);
      const edge = message[AGGREGATE_EDGE];
      const notice = pending?.source === message ? pending : edge && {};
      if (edge) notice.aggregate = edge;
      if (await this.watch(params.sessionId, info.targetId, sessionId, undefined, notice))
        await this.showAttachment(message, info, notice);
      else void this.reprove(message);
      return true;
    }
    if (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged') {
      void this.targetHint(message).catch(() => {
        for (const [id, ticket] of this.quarantined) if (ticket.hint === message) this.cut(id);
      });
      return true;
    }
    if (method === 'Target.targetDestroyed') {
      const nav = this.navs.get(params.targetId);
      nav?.wiped?.();
      nav?.settle(true);
      this.navs.delete(params.targetId);
      this.forgetFailedUrl(params.targetId);
      this.forgetClientAttachesForTarget(params.targetId);
      this.boundClientAttached();
      if (nav?.session) this.navSessions.delete(nav.session);
      return this.forgetTargetOrigins(params.targetId, message);
    }
    if (method === 'Target.detachedFromTarget') {
      this.detachedSessions.delete(params.sessionId);
      this.discardPending(params.sessionId);
      this.watching.delete(params.sessionId);
      this.worlds.delete(params.sessionId);
      this.forgetProbeSession(params.sessionId);
      this.runtimes.delete(params.sessionId);
      this.primed.delete(params.sessionId);
      this.forgetClientAttach(params.sessionId);
      this.boundClientAttached();
      if (this.navSessions.has(params.sessionId)) {
        this.lost(params.sessionId);
        return true;
      }
      const notified = this.sessions.get(params.sessionId)?.cutNotified;
      this.forgetTab(params.sessionId);
      this.initScripts.delete(params.sessionId);
      this.sessions.delete(params.sessionId);
      return !this.shown.delete(params.sessionId) || notified === true;
    }
    return false;
  }

  forgetTargetOrigins(targetId, message) {
    this.failedOriginReads.delete(this.documentRoots.get(targetId));
    this.failedOriginReads.delete(targetId);
    this.contentErrors.delete(this.documentRoots.get(targetId));
    this.contentErrors.delete(targetId);
    this.workerBindings.delete(targetId);
    this.workerOwnerOrigins.delete(targetId);
    this.workerOwnerFrames.delete(targetId);
    for (const [session, id] of this.workerSubjects)
      if (id === targetId) this.workerSubjects.delete(session);
    const hidden =
      this.workerOrigins.delete(targetId) ||
      this.ownOrigin(targetId) ||
      this.targets.get(targetId)?.guarded === true;
    this.blankErrors.delete(this.frameRoots.get(targetId));
    this.blankErrors.delete(targetId);
    this.replacedLoaders.delete(this.frameRoots.get(targetId));
    this.replacedLoaders.delete(targetId);
    this.ownOrigins.delete(this.frameRoots.get(targetId));
    this.ownOrigins.delete(targetId);
    this.documentRoots.delete(targetId);
    return hidden || this.hiddenTargetRemovals.has(message);
  }

  async dispatchIframeNotice(message, notice) {
    try {
      return await this.event(message);
    } finally {
      const id = message.params.targetInfo.targetId;
      if (this.iframeNotices.get(id) === notice) this.iframeNotices.delete(id);
    }
  }

  beginIframeNotice(message) {
    const { sessionId, params } = message;
    const info = params.targetInfo;
    if (
      this.route !== 'devtools' ||
      !this.device ||
      info.url !== '' ||
      typeof params.sessionId !== 'string' ||
      !params.sessionId ||
      typeof info.targetId !== 'string' ||
      !info.targetId ||
      this.sessions.has(params.sessionId)
    )
      return false;
    const parent = this.sessions.get(sessionId);
    const host = this.targets.get(parent?.targetId)?.info;
    const tabPage = this.tabPages.get(parent?.parent);
    if (
      !parent?.published ||
      !parent.frameId ||
      parent.targetId !== info.parentId ||
      parent.frameId !== info.parentFrameId ||
      host?.type !== 'page' ||
      host.parentId ||
      host.openerId ||
      typeof info.browserContextId !== 'string' ||
      !info.browserContextId ||
      host.browserContextId !== info.browserContextId ||
      !tabPage ||
      tabPage.session !== sessionId
    )
      return false;
    const doc = this.ownOrigins.get(parent.frameId);
    if (!doc?.loader || doc.positive || doc.errorPage) return false;
    this.iframeNotices ??= new Map();
    if (this.iframeNotices.size >= TURNS_KEPT) return false;
    const notice = {
      parent,
      doc,
      tabPage,
      guardian: this.navs.get(parent.targetId),
      source: message,
    };
    this.iframeNotices.set(info.targetId, notice);
    return notice;
  }

  ordinaryIframeScope(session) {
    const id = this.sessions.get(session)?.targetId;
    const nav = this.navs.get(id);
    return (
      this.armed(session) &&
      !nav.retired &&
      this.navSessions.get(nav.session) === nav &&
      !this.failedTargetOrigin(id) &&
      !this.failedScope(session) &&
      !this.quarantined.has(session) &&
      !this.rootSealed(session) &&
      !this.locked(session)
    );
  }

  placedIframeUrl(message, info, entry, note) {
    const { read, change, root, parent, doc, childGuardian } = note;
    if (
      this.iframeNotices.get(info.targetId) !== note ||
      !read ||
      !change ||
      typeof root?.loaderId !== 'string' ||
      !root.loaderId ||
      !childGuardian?.root ||
      !entry ||
      entry !== note.entry
    )
      return;
    const outer = message.sessionId;
    const session = message.params.sessionId;
    const id = info.targetId;
    const placed = (item) =>
      item?.targetId === id &&
      item.type === 'iframe' &&
      item.parentId === parent.targetId &&
      item.parentFrameId === parent.frameId &&
      item.browserContextId === info.browserContextId &&
      item.url === read.url;
    const placedRoot = (frame) =>
      frame.id === id &&
      frame.parentId === parent.frameId &&
      frame.loaderId === root.loaderId &&
      documentLocation(frame) === read.url &&
      frame.securityOrigin === new URL(read.url).origin &&
      frame.unreachableUrl === undefined &&
      frame.unreachableURL === undefined;
    const hint = this.hints.get(id);
    const last = hint?.params.targetInfo;
    const host = this.targets.get(parent.targetId)?.info;
    if (
      !placed(read) ||
      !placed(change) ||
      !placed(last) ||
      (hint.sessionId !== undefined && hint.sessionId !== outer) ||
      !host ||
      host.browserContextId !== info.browserContextId ||
      host.type !== 'page' ||
      host.parentId ||
      host.openerId ||
      !this.sameDocumentOrdinary(read.url) ||
      !placedRoot(root) ||
      !placedRoot(childGuardian.root) ||
      childGuardian.session === session ||
      this.navs.get(id) !== childGuardian.nav ||
      childGuardian.nav.targetId !== id ||
      childGuardian.nav.session !== childGuardian.session ||
      this.navSessions.get(childGuardian.session) !== childGuardian.nav ||
      !this.privateSessions.has(childGuardian.session) ||
      entry.frameId !== root.id ||
      entry.parent !== outer ||
      this.revisions.get(id) !== note.revision ||
      this.ownOrigins.get(parent.frameId) !== doc ||
      !this.publishing(outer, parent.targetId, parent) ||
      !this.sameWorldDocument(session, {
        targetId: id,
        frameId: root.id,
        loaderId: root.loaderId,
      }) ||
      this.frames.get(root.id) !== read.url ||
      this.parents.get(root.id) !== parent.frameId ||
      this.tabPages.get(parent.parent) !== note.tabPage ||
      this.navs.get(parent.targetId) !== note.guardian ||
      !this.ordinaryIframeScope(outer) ||
      !this.ordinaryIframeScope(session) ||
      this.privateInfo(read) ||
      this.privateInfo(change) ||
      this.privateInfo(last) ||
      this.privateInfo(host)
    )
      return;
    return read.url;
  }

  unpublishedPopup(entry) {
    return (
      entry &&
      !entry.published &&
      (entry.popupNotice || this.sealedPopup(this.targets.get(entry.targetId)?.info, entry))
    );
  }

  sealedPopup(info, entry) {
    if (info?.type !== 'page' || !(info.openerId || this.targets.get(info.targetId)?.openerId))
      return;
    const root = entry?.frameId;
    const record = this.errorRecord(info.targetId);
    if (root && (this.hostSealed(info.targetId, root) || this.is.url(record?.unreachableUrl)))
      return { root, loader: this.ownOrigins.get(root)?.loader ?? record?.loaderId };
  }

  async popupReplacement(session, targetId, commit, deadline, current) {
    const [seen, reply] = await Promise.all([
      this.replacementTree(session, deadline, current),
      this.call('Target.getTargetInfo', { targetId }, undefined, deadline),
    ]);
    const info = reply.result?.targetInfo;
    const frame = seen?.tree.frame;
    if (
      current() &&
      seen?.session === session &&
      frame?.id === commit.id &&
      !frame.parentId &&
      frame.loaderId === commit.loader &&
      frame.url === commit.url &&
      frame.unreachableUrl === undefined &&
      frame.unreachableURL === undefined &&
      !this.protectedFrame(frame) &&
      this.ownOrigins.get(commit.id)?.loader === commit.loader &&
      !reply.error &&
      reply.sessionId === undefined &&
      info?.targetId === targetId &&
      info.type === 'page' &&
      info.url === commit.url
    )
      return { ...info, attached: true };
  }

  async waitPopupNotice(message, info, entry, sealed) {
    const { sessionId } = message.params;
    const { targetId } = info;
    const { root, loader } = sealed;
    const nav = this.navs.get(targetId);
    const guardian = nav?.session;
    const outer = this.sessions.get(message.sessionId);
    const deadline = Date.now() + BLANK_MS;
    const pending = {};
    entry.popupNotice = pending;
    this.shown.delete(sessionId);
    const current = () =>
      Date.now() < deadline &&
      this.publishing(sessionId, targetId, entry) &&
      entry.frameId === root &&
      this.documentRoots.get(targetId) === root &&
      this.sessions.get(message.sessionId) === outer &&
      this.liveGuardian(nav, guardian) &&
      this.navs.get(targetId) === nav &&
      !this.retiredTargets.has(targetId) &&
      !this.pendingTarget(targetId) &&
      !this.ownOrigin(targetId) &&
      !this.concealed(message.sessionId) &&
      !this.heldInfo(info) &&
      !this.surfaceHeld(info);
    try {
      while (current()) {
        const stillSealed = this.sealedPopup(info, entry);
        if (stillSealed && stillSealed.loader !== loader) break;
        if (stillSealed && entry.published) {
          this.shownTarget(message, info);
          return;
        }
        const commit = this.proofCommits.get(targetId);
        if (
          commit?.guardian === nav &&
          commit.id === root &&
          loader &&
          commit.loader !== loader &&
          commit.epoch === this.proofEpoch.get(targetId) &&
          this.sameDocumentOrdinary(commit.url) &&
          !this.rootSealed(sessionId)
        ) {
          const fresh = await this.popupReplacement(sessionId, targetId, commit, deadline, current);
          if (
            !fresh ||
            !current() ||
            this.proofCommits.get(targetId) !== commit ||
            commit.epoch !== this.proofEpoch.get(targetId) ||
            this.rootSealed(sessionId) ||
            this.quarantined.has(sessionId) ||
            this.privateInfo(fresh)
          )
            break;
          const notice = {
            ...message,
            params: { sessionId, targetInfo: fresh, waitingForDebugger: false },
          };
          this.shown.add(sessionId);
          const inventory = this.inventoryNotices.get(message);
          if (inventory) this.inventoryNotices.set(notice, inventory);
          this.shownTarget(notice, fresh);
          return;
        }
        if (!(await this.proofSignal(targetId, deadline - Date.now(), pending))) break;
      }
    } catch {
      return;
    } finally {
      delete entry.popupNotice;
      if (this.publishing(sessionId, targetId, entry) && !this.published.has(sessionId))
        this.cut(sessionId, message.sessionId, false);
    }
  }

  async showAttachment(message, info, notice) {
    const { sessionId } = message.params;
    const entry = this.sessions.get(sessionId);
    if (entry?.announced) return;
    if (entry) entry.announced = true;
    const sealedAtWatch = !entry?.published && this.sealedPopup(info, entry);
    this.touch(info.targetId);
    const proof = this.is.url(info.url) ? await this.stranded(info.targetId) : null;
    const outer = message.sessionId;
    if (outer !== undefined && !this.published.has(outer) && this.watching.has(outer))
      await this.watching.get(outer);
    if (this.hiddenSrcdoc(info)) {
      const deadline = Date.now() + ANSWER_MS;
      const placement = await this.attachmentPlacement(sessionId, entry, notice, deadline);
      if (
        !(await this.verifySrcdocOwners(info, deadline - Date.now(), {
          placement,
          session: sessionId,
        }))
      ) {
        if (this.publishing(sessionId, info.targetId, entry)) this.cut(sessionId, outer, false);
        return;
      }
    }
    if (
      !this.publishing(sessionId, info.targetId, entry) ||
      this.concealed(outer) ||
      this.ownOrigin(info.targetId)
    ) {
      if (this.clientAttached.has(sessionId)) return;
      this.undoAdmission(sessionId, info.targetId, entry);
      return;
    }
    const sealed = !entry.published && (sealedAtWatch || this.sealedPopup(info, entry));
    await this.announceAttachment(message, info, proof, notice, entry, sealed);
  }

  async announceAttachment(message, info, proof, notice, entry, sealed) {
    const { sessionId } = message.params;
    if (info.type === 'page' && !this.privateInfo(info, proof))
      info = { ...this.latestPublicInfo(info, message), attached: true };
    else if (notice?.tabPage && !proof && !this.privateInfo(info)) {
      const url = this.placedIframeUrl(message, info, entry, notice);
      if (url) info = { ...info, url };
    }
    const receipt = this.workerReceipts.get(message);
    if (receipt) receipt.entry = entry;
    const inventory = this.inventoryNotices.get(message);
    if (inventory)
      Object.assign(inventory, {
        entry,
        sealed: this.rootSealed(sessionId),
        revision: this.revisions.get(info.targetId),
      });
    if (sealed) {
      void this.waitPopupNotice(message, info, entry, sealed);
      return;
    }
    this.shownTarget(message, info, message, proof);
    if (!this.published.has(sessionId)) await this.finishWatch(sessionId);
  }

  rememberOrdinaryAdmission(entry) {
    const { targetId, frameId } = entry;
    const nav = this.navs.get(targetId);
    const observed = this.ownOrigins.get(targetId);
    const url = this.frames.get(frameId);
    if (
      nav?.done &&
      !nav.failed &&
      this.navSessions.get(nav.session) === nav &&
      this.targets.get(targetId)?.type === 'page' &&
      observed?.loader &&
      observed.frame === frameId &&
      !observed.positive &&
      !observed.errorPage &&
      typeof url === 'string' &&
      ORDINARY.test(url) &&
      !this.unsafeUrl(url)
    )
      nav.inventoryDocument = { root: frameId, ordinary: observed.loader, guardian: nav.session };
  }

  inventoryCommit(sessionId, frame) {
    const nav = this.navSessions.get(sessionId);
    const prior = nav?.inventoryDocument;
    if (!prior || frame.parentId) return;
    const loader = frame.loaderId;
    if (
      this.navs.get(nav.targetId) === nav &&
      prior.guardian === sessionId &&
      prior.root === frame.id &&
      typeof loader === 'string' &&
      loader
    ) {
      if (
        !prior.sealed &&
        prior.ordinary === loader &&
        ORDINARY.test(frame.url) &&
        !this.protectedFrame(frame)
      )
        return;
      if (frame.url === ERROR_PAGE && this.is.frameClass(frame).sealed && !this.frameLive(frame)) {
        if (prior.sealed === loader) return;
        if (!prior.sealed && prior.ordinary !== loader) {
          nav.inventoryDocument = { ...prior, sealed: loader };
          return;
        }
      }
    }
    delete nav.inventoryDocument;
  }

  inventoryAllowed(source) {
    const ticket = this.inventoryNotices.get(source);
    if (!ticket) return true;
    const {
      sessionId,
      targetInfo: { targetId },
    } = source.params;
    if (!ticket.sealed && !this.rootSealed(sessionId)) return true;
    const { entry, nav, document } = ticket;
    if (
      ticket.sealed &&
      ticket.eligible() &&
      document?.sealed &&
      nav === this.navs.get(targetId) &&
      document.guardian === nav.session &&
      !this.detachedSessions.has(document.guardian) &&
      this.navSessions.get(nav.session) === nav &&
      this.strandable(targetId, nav) &&
      nav.inventoryDocument === document &&
      !this.heldInfo(source.params.targetInfo) &&
      !this.surfaceHeld(source.params.targetInfo) &&
      !this.ownOrigin(targetId) &&
      this.publishing(sessionId, targetId, entry) &&
      !this.quarantined.has(sessionId) &&
      !this.pendingTarget(targetId) &&
      this.revisions.get(targetId) === ticket.revision &&
      this.documentRoots.get(targetId) === document.root &&
      this.errorRecord(targetId)?.loaderId === document.sealed
    )
      return true;
    if (entry && this.sessions.get(sessionId) === entry && !entry.published) {
      this.shown.delete(sessionId);
      this.cut(sessionId, undefined, false);
    }
    return false;
  }

  publishing(sessionId, targetId, entry) {
    return (
      this.live(sessionId, targetId) &&
      this.sessions.get(sessionId) === entry &&
      !this.detachedSessions.has(sessionId)
    );
  }

  live(sessionId, targetId) {
    return (
      !this.closing &&
      !this.closed &&
      this.sessions.get(sessionId)?.targetId === targetId &&
      !this.blocked.has(sessionId) &&
      !this.gone.has(sessionId)
    );
  }

  undecided(sessionId, targetId) {
    return this.live(sessionId, targetId) && !this.shown.has(sessionId);
  }

  signalProof({ method, params = {}, sessionId }) {
    const targetId =
      method === 'Target.targetInfoChanged'
        ? params.targetInfo?.targetId
        : method === 'Target.targetDestroyed'
          ? params.targetId
          : method === 'Page.frameNavigated' && !params.frame?.parentId
            ? this.sessionTarget(sessionId)
            : undefined;
    const waiting = targetId && this.proofSignals.get(targetId);
    if (!waiting) return;
    this.proofSignals.delete(targetId);
    for (const resolve of waiting) resolve(true);
  }

  proofSignal(targetId, ms, pending) {
    return new Promise((resolve) => {
      const waiting = this.proofSignals.get(targetId) ?? new Set();
      const done = (signalled) => {
        clearTimeout(timer);
        if (pending) delete pending.wake;
        waiting.delete(done);
        if (!waiting.size && this.proofSignals.get(targetId) === waiting)
          this.proofSignals.delete(targetId);
        resolve(signalled);
      };
      const timer = setTimeout(() => done(false), Math.max(0, ms));
      timer.unref?.();
      if (pending) pending.wake = done;
      waiting.add(done);
      this.proofSignals.set(targetId, waiting);
    });
  }

  async readable(targetId) {
    const answer = await this.answered(this.call('Target.getTargetInfo', { targetId }));
    const url = answer?.result?.targetInfo?.url;
    return typeof url === 'string' && URL.canParse(url);
  }

  async reprove(message) {
    const { params, sessionId: parent } = message;
    const { sessionId } = params;
    const targetId = params.targetInfo?.targetId;
    const deadline = Date.now() + BLANK_MS;
    let failures = 0;
    let poll = true;
    while (this.undecided(sessionId, targetId)) {
      const left = deadline - Date.now();
      if (left <= 0 || this.retiredTargets.has(targetId))
        return this.withdraw(sessionId, targetId, parent);
      const signalled = await this.proofSignal(targetId, poll ? Math.min(POLL_MS, left) : left);
      if (!this.undecided(sessionId, targetId)) return;
      if (!signalled && !poll) continue;
      if (!signalled && !(await this.readable(targetId))) continue;
      if (!this.undecided(sessionId, targetId)) return;
      if (this.retiredTargets.has(targetId)) continue;
      const edge = message[AGGREGATE_EDGE];
      if (await this.watch(sessionId, targetId, parent, undefined, edge && { aggregate: edge }))
        return this.reproved(message, sessionId, targetId, parent);
      failures += 1;
      poll = failures < PROBE_TRIES;
    }
  }

  reproved(message, sessionId, targetId, parent) {
    const info = this.targets.get(targetId)?.info;
    if (!this.live(sessionId, targetId)) return;
    if (!info || this.retiredTargets.has(targetId))
      return this.withdraw(sessionId, targetId, parent);
    return this.showAttachment(message, { ...info, attached: true });
  }

  withdraw(sessionId, targetId, parent) {
    const hiddenChild =
      this.sessions.get(sessionId)?.unconfirmedChild && !this.publishedInfo.has(targetId);
    this.cut(sessionId, parent, false);
    if (
      !hiddenChild &&
      ![...this.sessions].some(
        ([id, entry]) => entry.targetId === targetId && this.shown.has(id) && !this.blocked.has(id)
      )
    )
      this.deliver({ method: 'Target.targetDestroyed', params: { targetId } });
  }

  async skippedAttachment(message) {
    const { params } = message;
    const info = params.targetInfo ?? {};
    if (
      await (this.attachmentChecks.get(message) ??
        this.privateAttachment(info.targetId, params.sessionId))
    )
      return true;
    const held = await this.confirmHeldAncestry(info);
    const receipt = this.workerReceipts.get(message);
    if (
      receipt &&
      (!receipt.slot ||
        this.workerSlots.get(params.sessionId) !== receipt.slot ||
        (this.published.has(params.sessionId) && !this.noticeOwner(message)))
    )
      return true;
    if (held) {
      this.sessions.set(params.sessionId, { targetId: info.targetId, parent: message.sessionId });
      this.cut(params.sessionId, message.sessionId, false);
      return true;
    }
    if (await this.cutWorker(message)) return true;
    if (info.type !== 'tab') return false;
    if (params.waitingForDebugger) this.pausedTab(params.sessionId);
    return this.tabAttached(message);
  }

  async tabAttached(message) {
    const { params, sessionId: parent } = message;
    const info = params.targetInfo;
    this.gone.delete(params.sessionId);
    this.sessions.set(params.sessionId, { targetId: info.targetId, parent });
    this.tabSessions.add(params.sessionId);
    this.tabTargets.set(info.targetId, params.sessionId);
    this.learn(info);
    const page =
      this.route === 'extension' && info.targetId.startsWith(TAB_PREFIX)
        ? info.targetId.slice(TAB_PREFIX.length)
        : undefined;
    if (page) this.tabPages.set(params.sessionId, { targetId: page });
    if (this.is.url(info.url) || this.is.target(info) || (await this.heldTab(params.sessionId))) {
      this.cut(params.sessionId, parent, false);
      return true;
    }
    this.shown.add(params.sessionId);
    this.shownTarget(message, info);
    return true;
  }

  walked({ method, params = {}, sessionId }) {
    if (method === 'Page.frameNavigated' && params.frame) {
      this.frames.set(params.frame.id, this.framed(params.frame));
      if (params.frame.parentId) this.parents.set(params.frame.id, params.frame.parentId);
      const targetId = this.sessions.get(sessionId)?.targetId;
      if (!params.frame.parentId && targetId && this.targets.has(targetId)) {
        this.targets.get(targetId).url = params.frame.url;
      }
      if (this.childFrame(sessionId, params.frame.id)) return false;

      return this.frameLive(params.frame);
    }
    if (method === 'Page.frameAttached' && params.frameId) {
      if (!this.frames.has(params.frameId)) this.frames.set(params.frameId, '');
      if (params.parentFrameId) this.parents.set(params.frameId, params.parentFrameId);
    }
    if (NAVIGATED.has(method)) return this.topNavigation(sessionId, params.frameId, params.url);
    if (method === 'Network.requestWillBeSent' && params.type === 'Document')
      return this.topNavigation(sessionId, params.frameId, params.request?.url);
    return (
      method === 'Runtime.executionContextCreated' &&
      !this.childFrame(sessionId, params.context?.auxData?.frameId) &&
      this.is.contextOrigin(params.context?.origin)
    );
  }

  topNavigation(sessionId, frameId, url) {
    if (this.armed(sessionId) || this.childFrame(sessionId, frameId)) return false;
    return this.is.url(url);
  }

  childFrame(sessionId, frameId) {
    if (frameId === undefined) return false;
    if (frameId === this.mainFrame(sessionId)) return false;
    return this.parents.has(frameId);
  }

  world(sessionId) {
    let world = this.worlds.get(sessionId);
    if (!world) {
      world = { ids: new Map(), uniques: new Map(), names: new Set(), isolated: new Set() };
      this.worlds.set(sessionId, world);
    }
    return world;
  }

  worldDocument(sessionId, frameId) {
    const targetId = this.scopeTarget(sessionId);
    const seen = this.ownOrigins.get(frameId);
    const loaderId =
      (seen && seen.frame === frameId ? seen.loader : undefined) ?? this.frameLoaders.get(frameId);
    return { targetId, frameId, loaderId };
  }

  sameWorldDocument(sessionId, doc) {
    return doc && sameWorldDocument(doc, this.worldDocument(sessionId, doc.frameId));
  }

  worldStatus(sessionId, entry) {
    if (
      !entry?.targetId ||
      !entry.frameId ||
      !entry.loaderId ||
      !this.sameWorldDocument(sessionId, entry)
    )
      return undefined;
    const { targetId, frameId } = entry;
    return (
      entry.hidden ||
      this.ownOrigin(frameId) ||
      this.hostSealed(targetId, frameId) ||
      this.contentErrors.has(frameId) ||
      this.failedOriginReads.has(frameId)
    );
  }

  dropFrameWorlds(targetId, frameId, loaderId) {
    for (const world of this.worlds.values())
      for (const [id, entry] of world.ids)
        if (
          entry.targetId === targetId &&
          entry.frameId === frameId &&
          (!loaderId || entry.loaderId !== loaderId)
        )
          forgetWorld(world, id);
  }

  staleSelectors(message) {
    return this.selectedWorlds
      .get(message)
      ?.some(
        ([kind, value, entry]) =>
          this.worlds.get(message.sessionId)?.[kind]?.get(value) !== entry ||
          this.worldStatus(message.sessionId, entry) !== false
      );
  }

  hiddenContext(sessionId, { name, origin, auxData }) {
    if (name === EXTENSION_WORLD) return true;
    if (auxData?.type === 'isolated' && this.is.foreignWorld(origin ?? '')) return true;
    if (this.childFrame(sessionId, auxData?.frameId) && this.is.contextOrigin(origin)) return true;
    return this.hiddenFrames().has(auxData?.frameId);
  }

  createdWorld(sessionId, context, doc) {
    const { id, uniqueId, name, origin, auxData } = context;
    const hidden = this.hiddenContext(sessionId, context);
    const world = this.world(sessionId);
    rememberWorld(world, context, doc, hidden);
    if (hidden && name) world.names.add(name);
    if (!hidden && !this.is.contextOrigin(origin)) {
      if (auxData?.type === 'isolated') world.isolated.add(id);
      const root = this.mainFrame(sessionId);
      if (
        uniqueId &&
        !world.main &&
        (!auxData?.frameId || !root || auxData.frameId === root) &&
        (auxData?.isDefault === true || (auxData?.type === 'default' && !name))
      )
        world.main = uniqueId;
    }
    return world.ids.get(id);
  }

  destroyedWorld(sessionId, params) {
    const world = this.worlds.get(sessionId);
    const id = params.executionContextId;
    const entry = world?.ids.get(id);
    if (
      entry &&
      (!params.executionContextUniqueId || params.executionContextUniqueId === entry.uniqueId)
    ) {
      this.worldDocuments.set(params, entry);
      forgetWorld(world, id);
      const records = this.contextChecks.get(sessionId);
      this.retireContext(records?.get(id));
      records?.delete(id);
    }
  }

  foreign({ method, params = {}, sessionId }) {
    const world = this.worlds.get(sessionId);
    if (method === 'Runtime.executionContextCreated' && params.context) {
      const entry = this.worldDocuments.get(params.context);
      return (
        !entry ||
        world?.ids.get(params.context.id) !== entry ||
        !this.sameWorldDocument(sessionId, entry) ||
        entry.hidden ||
        this.hiddenContext(sessionId, params.context)
      );
    }
    if (method === 'Runtime.executionContextDestroyed')
      return this.worldStatus(sessionId, this.worldDocuments.get(params)) !== false;
    if (!world || !method.startsWith('Runtime.')) return method === 'Runtime.bindingCalled';
    const hidden = mentioned(params).some(
      ([kind, value]) => this.worldStatus(sessionId, world[kind]?.get(value)) !== false
    );
    if (method === 'Runtime.bindingCalled')
      return hidden || !world.isolated.has(params.executionContextId);
    return hidden;
  }

  unplacedRoot(sessionId, entry) {
    return (
      entry?.unplaced?.uniqueId &&
      !entry.hidden &&
      entry.targetId &&
      entry.frameId &&
      entry.frameId === this.mainFrame(sessionId) &&
      this.sameWorldDocument(sessionId, entry) &&
      this.worlds.get(sessionId)?.uniques.get(entry.uniqueId) === entry &&
      !this.hiddenContext(sessionId, entry.unplaced) &&
      !this.ownOrigin(entry.frameId) &&
      !this.rootSealed(sessionId)
    );
  }

  async unplacedEvent({ method, sessionId, params = {} }) {
    const world = this.worlds.get(sessionId);
    if (
      !world ||
      !method.startsWith('Runtime.') ||
      method.startsWith('Runtime.executionContext') ||
      (method === 'Runtime.bindingCalled' && !world.isolated.has(params.executionContextId))
    )
      return true;
    const entries = new Set(mentioned(params).map(([kind, id]) => world[kind]?.get(id)));
    const [entry] = entries;
    if (entries.size !== 1 || !this.unplacedRoot(sessionId, entry)) return true;
    const context = entry.unplaced;
    const answer = await this.contextAnswer(
      { message: { sessionId, params: { context } }, targetId: entry.targetId },
      { uniqueContextId: context.uniqueId }
    );
    const value = answer?.result?.result?.value;
    return (
      answer?.error ||
      answer?.result?.exceptionDetails ||
      typeof value !== 'string' ||
      this.is.frame({ url: value, contextOrigin: context.origin }) ||
      !this.unplacedRoot(sessionId, entry)
    );
  }

  verdict(found, sessionId) {
    const world = this.worlds.get(sessionId);
    const known = found.map(([kind, value]) =>
      this.worldStatus(sessionId, world?.[kind]?.get(value))
    );
    if (known.includes(true)) return WORLD;
    return known.includes(undefined) ? UNSEEN_CONTEXT : null;
  }

  async prime(sessionId) {
    if (!this.runtimes.has(sessionId)) this.primed.add(sessionId);
    await this.call('Runtime.enable', {}, sessionId);
    await this.queues.get(sessionId);
  }

  async learned(sessionId) {
    if (!this.runtimes.has(sessionId) && !this.primed.has(sessionId)) await this.prime(sessionId);
    return this.world(sessionId);
  }

  async gating(method, params, sessionId) {
    if (!sessionId) return null;
    if (method === 'Page.createIsolatedWorld' && typeof params.worldName === 'string') {
      return (await this.learned(sessionId)).names.has(params.worldName) ? WORLD : null;
    }
    if (PROFILERS.some((domain) => method.startsWith(domain)) || debuggerAdmitted(method)) {
      return [...(await this.learned(sessionId)).ids.values()].some(
        (entry) => this.worldStatus(sessionId, entry) !== false
      )
        ? PROFILED
        : null;
    }
    return null;
  }

  async probe(found, sessionId) {
    const world = this.world(sessionId);
    for (const [kind, value] of found) {
      if (kind === 'unreadable' || world[kind].has(value)) continue;
      const where = kind === 'ids' ? { contextId: value } : { uniqueContextId: value };
      const probed = await this.call(
        'Runtime.evaluate',
        { expression: PROBE, returnByValue: true, silent: true, ...where },
        sessionId
      );
      const extension = probed.result?.result?.value;
      if (extension === true && !probed.result.exceptionDetails) return WORLD;
    }
    return this.verdict(found, sessionId);
  }

  async selecting(method, params, sessionId) {
    const gated = await this.gating(method, params, sessionId);
    if (gated) return gated;
    const found = selected(method, params);
    if (!found.length) return null;
    const verdict = this.verdict(found, sessionId);
    if (verdict !== UNSEEN_CONTEXT || !sessionId) return verdict;
    await this.learned(sessionId);
    if (this.verdict(found, sessionId) !== UNSEEN_CONTEXT) return this.verdict(found, sessionId);
    return this.probe(found, sessionId);
  }

  hides(entry) {
    return this.knownUrl(entry.url) || this.knownUrl(entry.userTypedURL);
  }

  changedErrorLoader(frame) {
    const pin = this.errorUrlLoaders.get(frame.id);
    return pin && frame.loaderId && pin !== frame.loaderId;
  }

  replaceErrorLoader(frame) {
    if (!this.changedErrorLoader(frame)) return;
    this.supersede(frame.id, this.errorUrlLoaders.get(frame.id));
    this.blankErrors.delete(frame.id);
    this.errorFrames.delete(frame.id);
    this.errorUrls.delete(frame.id);
    this.errorUrlLoaders.delete(frame.id);
    for (const nav of this.navs.values()) nav.errors?.delete(frame.id);
    for (const [id, root] of this.frameRoots) {
      if (root !== frame.id) continue;
      this.errored.delete(id);
    }
  }

  observeErrorContent(targetId, frame, replace) {
    const prior = this.contentErrors.get(frame.id);
    const failed =
      frame.unreachableUrl ??
      frame.unreachableURL ??
      (!this.changedErrorLoader(frame) ? this.errorUrls.get(frame.id) : undefined);
    if (
      frame.url === ERROR_PAGE &&
      (this.is.frameClass({ ...frame, unreachableUrl: failed }).sealed || this.is.url(failed)) &&
      !this.frameLive(frame)
    ) {
      this.contentErrors.set(frame.id, {
        url: ERROR_PAGE,
        unreachableUrl: failed,
        loaderId: frame.loaderId ?? prior?.loaderId,
      });
      if (targetId) this.documentRoots.set(targetId, frame.id);
      this.cutSealedChild(targetId ?? this.frameTarget(frame.id));
      this.taintContent();
    } else if (prior && replace && frame.loaderId && frame.loaderId !== prior.loaderId) {
      this.contentErrors.delete(frame.id);
    }
  }

  cutSealedChild(child) {
    if (this.targets.get(child)?.type === 'iframe')
      for (const [session, entry] of this.sessions)
        if (entry.targetId === child && this.shown.has(session)) this.cut(session, entry.parent);
  }

  errorRecord(targetId) {
    return this.contentErrors.get(
      this.documentRoots.get(targetId) ?? this.frameRoots.get(targetId) ?? targetId
    );
  }

  targetFacts(info) {
    const record = this.errorRecord(info?.targetId);
    if (!record || (info.url !== record.unreachableUrl && info.url !== ERROR_PAGE)) return info;
    return {
      ...info,
      url: ERROR_PAGE,
      documentURL: record.url,
      unreachableURL: undefined,
      unreachableUrl: undefined,
    };
  }

  needsHostProof(info) {
    if (
      !NAV_TYPES.has(info?.type) ||
      !this.hostDocuments.get(info.targetId)?.size ||
      this.is.target(info)
    )
      return false;
    return (
      !this.documentRoots.has(info.targetId) ||
      this.ownOrigin(info.targetId) ||
      Boolean(this.errorRecord(info.targetId))
    );
  }

  childErrorCandidate(info) {
    return info?.type === 'iframe' && (info.url === ERROR_PAGE || this.sealedChild(info));
  }

  failedTargetOrigin(targetId) {
    return this.failedOriginReads.has(
      this.documentRoots.get(targetId) ?? this.frameRoots.get(targetId) ?? targetId
    );
  }

  sealedChild(info) {
    return (
      info?.type === 'iframe' &&
      (Boolean(this.errorRecord(info.targetId)) || this.failedTargetOrigin(info.targetId))
    );
  }

  privateTarget(info) {
    const facts = this.targetFacts(info);
    return (
      this.sealedChild(info) ||
      this.is.target(facts) ||
      (NAV_TYPES.has(facts.type) && facts.documentURL === ERROR_PAGE && this.is.url(facts.url))
    );
  }

  sealedErrorContent(sessionId, method) {
    return sealable(method) && this.rootSealed(sessionId);
  }

  rootSealed(sessionId) {
    const targetId = this.scopeTarget(sessionId);
    if (
      !this.contentErrors.size &&
      !this.failedOriginReads.size &&
      !this.hostDocuments.has(targetId)
    )
      return false;
    const root = this.documentRoots.get(targetId) ?? this.frameRoots.get(targetId) ?? targetId;
    return (
      this.contentErrors.has(root) ||
      this.failedOriginReads.has(root) ||
      this.hostSealed(targetId, root)
    );
  }

  scopedRead(method, sessionId) {
    return pageScoped(method) && !(subscriptionAck(method) && this.rootSealed(sessionId));
  }

  mixedRoot(sessionId) {
    const targetId = this.scopeTarget(sessionId);
    if (
      !sessionId ||
      (!this.contentErrors.size &&
        !this.failedOriginReads.size &&
        !this.hostDocuments.has(targetId))
    )
      return undefined;
    const root =
      this.documentRoots.get(targetId) ??
      this.frameRoots.get(targetId) ??
      this.mainFrame(sessionId) ??
      targetId;
    if (!root || this.contentErrors.has(root) || this.failedOriginReads.has(root)) return undefined;
    const scope = this.scopes.get(targetId);
    const frames = this.localFrames(
      [root, ...(scope?.frames ?? [])],
      this.placedChildren(targetId)
    );
    return [...frames].some(
      (id) =>
        id !== root &&
        (this.contentErrors.has(id) ||
          this.failedOriginReads.has(id) ||
          this.hostSealed(targetId, id))
    )
      ? root
      : undefined;
  }

  ordinaryRoot(sessionId, root) {
    const target = this.scopeTarget(sessionId);
    const url = this.frames.get(root);
    return Boolean(
      url &&
        bare(url) === bare(this.targets.get(target)?.url ?? '') &&
        !this.hidden(sessionId) &&
        !this.quarantined.has(sessionId) &&
        !this.failedProof.has(target) &&
        !this.pendingTarget(target) &&
        !this.ownOrigin(root) &&
        !this.ownOrigin(target) &&
        this.currentDocumentOrdinary(sessionId) &&
        !this.is.frame({ url })
    );
  }

  rootSelector(sessionId, root, kind, value) {
    if (kind !== 'ids' && kind !== 'uniques') return false;
    for (const record of this.contextChecks.get(sessionId)?.values() ?? []) {
      const c = record.message.params.context;
      if (
        record.confirmed &&
        c.auxData?.isDefault &&
        c.auxData.frameId === root &&
        record.loader === this.ownOrigins.get(root)?.loader &&
        (kind === 'ids' ? c.id : c.uniqueId) === value
      )
        return true;
    }
    return false;
  }

  mixedRead({ method, sessionId, params = {} }, root = this.mixedRoot(sessionId)) {
    if (!root || typeof method !== 'string') return false;
    if (!sealable(method) || TREES.has(method) || method === 'Browser.getVersion') return false;
    if (
      !this.ordinaryRoot(sessionId, root) ||
      pageScoped(method) ||
      PROFILERS.some((prefix) => method.startsWith(prefix))
    )
      return true;
    if (method === 'Runtime.evaluate' || method === 'Runtime.callFunctionOn') {
      const selectors = selected(method, params);
      if (!selectors.length && this.worlds.get(sessionId)?.main)
        selectors.push(['uniques', this.worlds.get(sessionId).main]);
      if (!selectors.length) return this.frames.get(root) === BLANKED;
      return !selectors.every(([kind, id]) => this.rootSelector(sessionId, root, kind, id));
    }
    if (method === 'Runtime.getProperties' && typeof params.objectId === 'string') {
      const selectors = selected(method, params);
      return (
        !selectors.length ||
        !selectors.every(([kind, id]) => this.rootSelector(sessionId, root, kind, id))
      );
    }
    return !(
      ['Page.createIsolatedWorld', 'Network.loadNetworkResource'].includes(method) &&
      params.frameId === root
    );
  }

  mixedEventBlocked({ method, sessionId, params = {} }) {
    if (typeof method !== 'string' || method.startsWith('Target.')) return false;
    const root = this.mixedRoot(sessionId);
    if (!root) return false;
    if (
      !this.ordinaryRoot(sessionId, root) ||
      pageScoped(method) ||
      PROFILERS.some((prefix) => method.startsWith(prefix))
    )
      return true;
    const frame = params.frameId ?? params.frame?.id ?? params.context?.auxData?.frameId;
    if (frame !== undefined) {
      const attributed =
        ERROR_METADATA.has(method) ||
        method === 'Page.lifecycleEvent' ||
        method === 'Runtime.executionContextCreated' ||
        /^(?:Network|Fetch)\./.test(method);
      return (
        !attributed ||
        frame !== root ||
        this.frameError(params, sessionId, this.eventFrames(method))
      );
    }
    return (
      !method.startsWith('Runtime.') ||
      !Number.isInteger(params.executionContextId) ||
      !this.rootSelector(sessionId, root, 'ids', params.executionContextId)
    );
  }

  lockedWorld(sessionId, method) {
    return (
      method === 'Page.createIsolatedWorld' &&
      Boolean(this.scopes.get(this.scopeTarget(sessionId))?.privateProtected)
    );
  }

  sealedFrameCommand(method, frameId) {
    return Boolean(
      frameId &&
        sealable(method) &&
        (this.contentErrors.has(frameId) || this.failedOriginReads.has(frameId))
    );
  }

  protectedFrame(frame) {
    const failed =
      frame.unreachableUrl ??
      (this.errorPageUrl(frame.url) && !this.changedErrorLoader(frame)
        ? this.errorUrls.get(frame.id)
        : undefined);
    return this.frameLive({ ...frame, unreachableUrl: failed });
  }

  containedError(frame, root) {
    return Boolean(
      frame.id !== root &&
        frame.parentId &&
        typeof frame.url === 'string' &&
        frame.url.startsWith('chrome-error:') &&
        this.protectedFrame(frame)
    );
  }

  unsafeUrl(url) {
    return typeof url !== 'string' || !URL.canParse(url) || this.is.url(url);
  }

  recoverError(frame, sessionId, targetId) {
    if (
      !targetId ||
      (this.errorFrames.has(frame.id) && this.errorUrlLoaders.has(frame.id)) ||
      this.protectedFrame(frame) ||
      this.unsafeUrl(frame.url) ||
      inherits(frame.url)
    )
      return;
    const target = this.targets.get(targetId);
    const root = this.frameRoots.get(targetId);
    if (
      root !== frame.id &&
      (frame.parentId || target?.type !== 'page' || !this.navSessions.has(sessionId))
    )
      return;
    if (root !== frame.id) {
      for (const [child, parent] of this.parents)
        if (parent === root) this.parents.set(child, frame.id);
      this.errorFrames.delete(root);
      this.errorUrls.delete(root);
      this.navs.get(targetId)?.errors?.delete(root);
    }
    this.frameRoots.set(targetId, frame.id);
    this.errored.delete(targetId);
    if (!target) return;
    target.url = frame.url;
    this.scope(targetId).committed = false;
    target.guarded = this.frameLive(frame);
  }

  markErrorFrame(frame, nav, committed) {
    if (this.obsoleteFrame(frame)) return;
    if (
      !frame.parentId &&
      frame.url === 'about:blank' &&
      ['null', '://'].includes(frame.securityOrigin) &&
      this.knownUrl(frame.unreachableUrl)
    )
      this.blankErrors.add(frame.id);
    else this.blankErrors.delete(frame.id);
    if (
      this.protectedFrame(frame) &&
      (this.errorPageUrl(frame.url) ||
        this.knownUrl(frame.unreachableUrl) ||
        this.errorFrames.has(frame.id))
    ) {
      this.errorFrames.add(frame.id);
      if (this.knownUrl(frame.unreachableUrl)) this.errorUrls.set(frame.id, frame.unreachableUrl);
      if (frame.loaderId) this.errorUrlLoaders.set(frame.id, frame.loaderId);
      return;
    }
    if (!committed) return;
    this.errorFrames.delete(frame.id);
    this.errorUrls.delete(frame.id);
    this.errorUrlLoaders.delete(frame.id);
    nav?.errors?.delete(frame.id);
  }

  noteError(frame, sessionId, committed = false) {
    if (this.obsoleteFrame(frame)) return;
    const targetId =
      this.sessions.get(sessionId)?.targetId ?? this.navSessions.get(sessionId)?.targetId;
    const target = this.targets.get(targetId);
    const nav = this.navs.get(targetId);
    const root = this.frameRoots.get(targetId);
    if (committed) this.recoverError(frame, sessionId, targetId);
    this.frames.set(frame.id, this.framed(frame));
    this.markErrorFrame(frame, nav, committed);
    if (nav && this.errorFrames.has(frame.id)) {
      nav.errors ??= new Set();
      nav.errors.add(frame.id);
    }
    if (
      targetId &&
      (root === frame.id ||
        (!root &&
          (!frame.parentId || (target?.type === 'iframe' && this.navSessions.has(sessionId)))))
    )
      this.frameRoots.set(targetId, frame.id);
    for (const entry of this.sessions.values()) {
      if (entry.targetId !== targetId || (frame.parentId && entry.frameId !== frame.id)) continue;
      entry.frameId = frame.id;
      if (this.errorFrames.has(frame.id))
        this.rememberFailedUrl(
          targetId,
          this.errorUrls.get(frame.id) ?? ERROR_PAGE,
          frame.id,
          frame.loaderId
        );
    }
    if (frame.parentId) this.parents.set(frame.id, frame.parentId);
    this.taintContent();
  }

  taintContent() {
    if (!this.pendingContent.size) return;
    const errors = new Map();
    const roots = new Map();
    for (const command of this.pendingContent) {
      const { sessionId, method } = command;
      if (!sealable(method)) continue;
      let methods = errors.get(sessionId);
      if (!methods) {
        methods = new Map();
        errors.set(sessionId, methods);
      }
      if (!methods.has(method)) methods.set(method, this.errorDocument(sessionId, method));
      if (methods.get(method)) {
        this.unsafe.add(command);
        continue;
      }
      if (!roots.has(sessionId)) roots.set(sessionId, this.mixedRoot(sessionId) ?? null);
      if (this.mixedRead(command, roots.get(sessionId))) this.unsafe.add(command);
    }
  }

  errorDocument(sessionId, method = '') {
    if (this.sealedErrorContent(sessionId, method)) return true;
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    const known = this.frameRoots.get(entry.targetId);
    if (
      !known &&
      [...(this.navs.get(entry.targetId)?.errors ?? [])].some((frame) =>
        this.errorFrames.has(frame)
      )
    )
      return true;
    const root = known ?? entry.frameId ?? entry.targetId;
    const blankShot =
      method === 'Page.captureScreenshot' &&
      this.blankErrors.has(root) &&
      !this.ownOrigin(root) &&
      !this.ownOrigin(entry.targetId);
    if (this.errorFrames.has(root) && !blankShot) return true;
    if (
      !RENDERED.has(method) &&
      !/^(?:DOM|DOMSnapshot|Accessibility|CSS|LayerTree|Log)\.|^Page\.capture/.test(method)
    )
      return false;
    const hidden = this.holding(entry.targetId) ? this.errorFrames : this.hiddenFrames();
    for (const frame of hidden) {
      if (blankShot && frame === root) continue;
      const seen = new Set();
      let id = frame;
      while (id && !seen.has(id)) {
        if (id === root) return true;
        if (this.remoteFrame(entry.targetId, id)) break;
        seen.add(id);
        id = this.parents.get(id);
      }
    }
    return false;
  }

  frameError(params = {}, sessionId, names = this.errorFrames) {
    if (!names.size) return false;
    const pending = [params];
    let visited = 0;
    while (pending.length) {
      visited += 1;
      const value = pending.pop();
      if (typeof value === 'string' && names.has(value)) return true;
      if (!value || typeof value !== 'object') continue;
      for (const key of Object.keys(value)) {
        if (names.has(key)) return true;
        if (pending.length + visited >= 4096)
          return this.errorDocument(sessionId, 'Page.captureScreenshot');
        pending.push(value[key]);
      }
    }
    return false;
  }

  hiddenFrames() {
    const names = new Set([
      ...this.errorFrames,
      ...this.contentErrors.keys(),
      ...this.failedOriginReads.keys(),
    ]);
    const roots = new Set(this.frameRoots.values());
    for (const [id, url] of this.frames)
      if ((this.is.url(url) || this.ownOrigin(id)) && !this.targets.has(id) && !roots.has(id))
        names.add(id);
    return names;
  }

  eventFrames(method) {
    if (
      !/^Page\.(?:javascriptDialogOpening|javascriptDialogClosed|windowOpen|downloadWillBegin)$/.test(
        method
      )
    )
      return this.hiddenFrames();
    return new Set([
      ...this.hiddenFrames(),
      ...[...this.contentErrors.values()].map((record) => record.unreachableUrl),
      ...[...this.errorFrames]
        .map((frame) => this.errorUrls.get(frame))
        .filter((url) => typeof url === 'string' && url.length > 0),
    ]);
  }

  pendingCarrier(message) {
    const sessionId = message.sessionId;
    if (sessionId && this.pendingCommit.has(sessionId)) return true;
    const targetId =
      message.params?.targetInfo?.targetId ??
      message.params?.frameId ??
      message.params?.frame?.id ??
      this.scopeTarget(sessionId);
    return this.pendingTarget(targetId);
  }

  eventError(message) {
    if (
      message.method === 'Runtime.bindingCalled' &&
      !this.bindingPlaced(message, this.bindingEvents.get(message))
    )
      return true;
    return (
      this.quarantined.has(message.sessionId) ||
      this.frameError(message.params, message.sessionId, this.eventFrames(message.method)) ||
      this.errorDocument(message.sessionId, message.method) ||
      (ERROR_METADATA.has(message.method) && this.pendingCarrier(message))
    );
  }

  privateFrameNavigation({ method, params, sessionId }) {
    const frame = params?.frame;
    return (
      method === 'Page.frameNavigated' &&
      frame?.parentId &&
      (this.protectedFrame(frame) || this.hostSealed(this.scopeTarget(sessionId), frame.id))
    );
  }

  rememberUnsafe(message) {
    if (message.id !== undefined || this.navSessions.has(message.sessionId)) return;
    const named = this.frameError(
      message.params,
      message.sessionId,
      this.eventFrames(message.method)
    );
    if (
      this.quarantined.has(message.sessionId) ||
      named ||
      this.errorDocument(message.sessionId, message.method)
    )
      this.unsafe.add(message);
  }

  history(result, sessionId) {
    const target = this.scopeTarget(sessionId);
    const entries = result.entries.map((entry, i) =>
      this.entry(entry, sessionId, i === result.currentIndex)
    );
    const known = this.historyEntries.get(target);
    if (known) {
      const ids = new Set(entries.map((entry) => entry.id));
      for (const id of known.keys()) if (!ids.has(id)) known.delete(id);
    }
    return { ...result, entries };
  }

  entry(entry, sessionId, current = true) {
    const targetId = this.scopeTarget(sessionId);
    const sealed = this.errorRecord(targetId);
    const known = this.historyEntries.get(targetId) ?? new Map();
    const neutral = [entry.url, entry.userTypedURL].includes(ERROR_PAGE);
    const frame = this.navs.get(targetId)?.document;
    const failed = frame?.unreachableUrl ?? this.errorFailedKnown(targetId);
    const failedHere = this.ownOrigins.get(targetId)?.failedUrl ?? failed;
    if (current) {
      if (this.rootSealed(sessionId)) {
        known.set(entry.id, sealed ? this.publicFrame(sealed).unreachableUrl : ERROR_PAGE);
        this.historyEntries.set(targetId, known);
      } else if (neutral && failedHere && !this.is.url(failedHere)) {
        known.set(entry.id, false);
        this.historyEntries.set(targetId, known);
      } else if (!neutral) known.delete(entry.id);
    }
    const unsafeURL = (url) => typeof url === 'string' && url !== '' && this.is.url(url);
    const stale = !current && (neutral || [entry.url, entry.userTypedURL].some(unsafeURL));
    const projection = known.get(entry.id) ?? (stale && ERROR_PAGE);
    if (projection) return { ...entry, url: projection, userTypedURL: projection, title: '' };
    if (
      !this.hides(entry) &&
      !(
        frame?.url === ERROR_PAGE &&
        failed &&
        this.is.url(failed) &&
        [entry.url, entry.userTypedURL].includes(failed)
      )
    )
      return entry;
    if (!current || frame?.url !== ERROR_PAGE || !failed || bare(entry.url ?? '') !== bare(failed))
      return { ...entry, url: ERROR_PAGE, userTypedURL: ERROR_PAGE, title: '' };
    const project = (url) =>
      this.is.url(url) ? (this.is.targetClass({ url }).origin ?? ERROR_PAGE) : url;
    return {
      ...entry,
      url: project(entry.url),
      userTypedURL: project(entry.userTypedURL),
      title: '',
    };
  }

  framed(frame) {
    if (!this.frameLive(frame)) return frame.url ?? '';
    return (
      [frame.securityOrigin, frame.url, frame.unreachableUrl].find((url) => this.is.url(url)) ??
      frame.url ??
      ''
    );
  }

  publicFrame(frame) {
    if (!this.is.url(frame.unreachableUrl)) return frame;
    return {
      ...frame,
      unreachableUrl: this.is.targetClass({ url: frame.unreachableUrl }).origin ?? ERROR_PAGE,
    };
  }

  framePlaceholder(frame) {
    const record = this.contentErrors.get(frame.id);
    if (!record) return placeholder(frame);
    const origin = this.is.targetClass({ url: record.unreachableUrl }).origin;
    return { ...placeholder(frame), ...(origin ? { unreachableUrl: origin } : {}) };
  }

  tree({ frame, childFrames, resources, ...rest }, sessionId, hiddenFrames = this.hiddenFrames()) {
    if (frame.id !== undefined && !this.targets.has(frame.id)) {
      this.frames.set(frame.id, this.framed(frame));
      if (frame.parentId) this.parents.set(frame.id, frame.parentId);
    }
    const hidden =
      this.contentErrors.has(frame.id) ||
      this.failedOriginReads.has(frame.id) ||
      this.errorFrames.has(frame.id) ||
      this.ownOrigin(frame.id) ||
      this.protectedFrame(frame);
    return {
      ...(hidden ? {} : rest),
      frame: hidden ? this.framePlaceholder(frame) : this.publicFrame(frame),
      ...(childFrames
        ? { childFrames: childFrames.map((child) => this.tree(child, sessionId, hiddenFrames)) }
        : {}),
      ...(resources
        ? {
            resources: hidden
              ? []
              : resources.filter(
                  (item) =>
                    !this.frameError(item, sessionId, hiddenFrames) && !this.is.url(item.url)
                ),
          }
        : {}),
    };
  }

  reaches(method) {
    if (typeof method !== 'string') return false;
    if (debuggerAdmitted(method) || PAGE_CONTENT.has(method) || REACHES.test(method)) return true;
    if (method.startsWith('DOM.')) return method !== 'DOM.enable' && method !== 'DOM.disable';
    if (method.startsWith('Runtime.') && !RUNTIME_META.has(method)) return true;
    return DOCUMENT_STYLE_READS.has(method);
  }

  currentDocumentOrdinary(sessionId) {
    const targetId = this.scopeTarget(sessionId);
    if (!targetId) return false;
    const target = this.targets.get(targetId);
    if (!target?.url || this.is.url(target.url)) return false;
    const root = this.scopes.get(targetId)?.root;
    const frameUrl = root !== undefined ? this.frames.get(root) : undefined;
    if (frameUrl !== undefined && this.is.url(frameUrl)) return false;
    return true;
  }

  moveFrom(message) {
    if (!message.sessionId) return null;
    if (message.method === 'Page.navigateToHistoryEntry') return { kind: 'entry' };
    return null;
  }

  idle(move, now) {
    if (move.kind === 'back') return now.index <= 0;
    if (move.kind === 'forward') return now.index < 0 || now.index >= now.length - 1;
    return move.kind === 'go' && move.delta === 0;
  }

  within(work, limit) {
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(undefined), limit);
    });
    return Promise.race([
      work.then((value) => {
        clearTimeout(timer);
        return value;
      }),
      late,
    ]);
  }

  answered(work) {
    return this.within(work, ANSWER_MS);
  }

  view(info, frames, history) {
    const entries = history.result.entries ?? [];
    const index = history.result.currentIndex;
    const infoUrl = info.result?.targetInfo?.url;
    const root = frames[0];
    const facts = {
      ...info.result?.targetInfo,
      documentURL: root?.url,
      unreachableURL: root?.unreachableUrl,
      securityOrigin: root?.securityOrigin,
    };
    const failedDocument =
      root?.url === ERROR_PAGE && (infoUrl === root.unreachableUrl || infoUrl === ERROR_PAGE);
    const live =
      (failedDocument
        ? this.frameLive({ ...root, type: facts.type, contextOrigin: facts.contextOrigin })
        : this.is.target(facts)) || Boolean(root && this.frameLive(root));
    return {
      url: infoUrl || root?.url || '',
      index,
      length: entries.length,
      live,
      visible: live,
      protected: live,
      painted: live || frames.some((frame) => this.frameLive(frame)),
      frames,
      info: info.result?.targetInfo,
    };
  }

  lateTree(sessionId, tree) {
    if (tree.error) return;
    const frames = framed(tree.result?.frameTree);
    for (const frame of frames) this.noteError(frame, sessionId);
    if (!this.rootLive(frames)) return;
    this.note(sessionId, { frames, info: null });
    this.cut(sessionId);
  }

  frameLive(frame) {
    return this.is.frame(
      frame.url === ERROR_PAGE
        ? { ...frame, unreachableURL: undefined, unreachableUrl: undefined }
        : frame
    );
  }

  rootLive(frames) {
    return Boolean(frames?.length && this.frameLive(frames[0]));
  }

  pageShown(now) {
    return this.rootLive(now?.frames);
  }

  async openDocument(sessionId) {
    const tree = await this.answered(this.call('Page.getFrameTree', {}, sessionId));
    const frames = tree && !tree.error ? framed(tree.result?.frameTree) : [];
    return frames.length > 0 && !this.rootLive(frames);
  }

  unattached(info, frames, treeNow) {
    if (!treeNow || treeNow.error) return undefined;
    return this.view(info, frames, { result: { entries: [] } });
  }

  async confirmHistoryFailure(sessionId, targetId, root, revision) {
    const until = Date.now() + ANSWER_MS;
    const history = await this.call('Page.getNavigationHistory', {}, sessionId, until);
    const index = history.result?.currentIndex;
    const failed =
      Number.isInteger(index) && Array.isArray(history.result.entries)
        ? history.result.entries[index]?.url
        : undefined;
    if (
      history.error ||
      this.revisions.get(targetId) !== revision ||
      this.scopeTarget(sessionId) !== targetId
    )
      return false;
    if (failed === ERROR_PAGE || !this.is.url(failed)) return false;
    const observation = await this.replacementTree(sessionId, until);
    const frame = observation?.tree.frame;
    if (
      !frame ||
      frame.id !== root.id ||
      frame.loaderId !== root.loaderId ||
      frame.url !== ERROR_PAGE ||
      frame.parentId ||
      this.revisions.get(targetId) !== revision ||
      this.scopeTarget(sessionId) !== targetId
    )
      return false;
    if (frame.unreachableUrl || frame.unreachableURL) return true;
    return this.ownDocument(
      targetId,
      { ...frame, unreachableUrl: failed },
      true,
      false,
      observation.version,
      targetId
    );
  }

  async checkedView(sessionId, targetId, info, frames, history, revision) {
    const root = frames[0];
    const failed = history.result.entries[history.result.currentIndex]?.url;
    if (
      root.url === ERROR_PAGE &&
      !root.parentId &&
      !root.unreachableUrl &&
      !root.unreachableURL &&
      failed !== ERROR_PAGE &&
      this.is.url(failed) &&
      !this.errorRecord(targetId) &&
      info.result?.targetInfo?.type === 'page' &&
      (!root.loaderId || !(await this.confirmHistoryFailure(sessionId, targetId, root, revision)))
    ) {
      this.uncertainProof(targetId, false);
      return undefined;
    }
    return this.view(info, frames, history);
  }

  async once(sessionId, budget, treeDeadline) {
    const targetId = this.sessions.get(sessionId)?.targetId;
    const revision = this.revisions.get(targetId);
    const limit = Math.max(0, budget);
    const tree = this.call('Page.getFrameTree', {}, sessionId);
    const [info, treeNow, history] = await Promise.all([
      targetId
        ? this.within(this.call('Target.getTargetInfo', { targetId }), Math.min(PROBE_WAIT, limit))
        : Promise.resolve(null),
      this.within(tree, treeDeadline === undefined ? FRAME_MS : Math.min(FRAME_MS, limit)),
      this.within(
        this.call('Page.getNavigationHistory', {}, sessionId),
        Math.min(ANSWER_MS, limit)
      ),
    ]);
    if (treeNow === undefined) void tree.then((late) => this.lateTree(sessionId, late));
    const frames = treeNow && !treeNow.error ? framed(treeNow.result?.frameTree) : [];
    for (const frame of frames) this.noteError(frame, sessionId);
    const historyKnown =
      history &&
      !history.error &&
      Number.isInteger(history.result?.currentIndex) &&
      Array.isArray(history.result?.entries) &&
      history.result.currentIndex >= 0 &&
      history.result.currentIndex < history.result.entries.length;
    if (!info || info.error) return undefined;
    if (!historyKnown) return this.unattached(info, frames, treeNow);
    if (this.pendingHistory.has(sessionId) && !frames.length) return null;
    if (treeNow === undefined)
      return this.slowTree(sessionId, info, history, tree, revision, treeDeadline);
    if (treeNow.error || !frames.length) return undefined;
    return this.checkedView(sessionId, targetId, info, frames, history, revision);
  }

  async surface(sessionId, limitTree = false) {
    const started = Date.now();
    const treeDeadline = limitTree ? started + PROBE_BUDGET : undefined;
    let now;
    for (let attempt = 0; attempt < PROBE_TRIES; attempt += 1) {
      const left = PROBE_BUDGET - (Date.now() - started);
      if (left <= 0) break;
      now = await this.once(sessionId, left, treeDeadline);
      if (now !== undefined) break;
      const slot = Math.floor(((attempt + 1) * PROBE_BUDGET) / PROBE_TRIES);
      const wait = slot - (Date.now() - started);
      if (wait > 0 && attempt + 1 < PROBE_TRIES) await pause(wait);
    }
    if (now) {
      if (!now.probed && !now.pendingTree) this.settled.set(sessionId, now);
      return now;
    }
    if (this.pendingCommit.has(sessionId)) {
      return {
        url: '',
        index: 0,
        length: 0,
        live: true,
        protected: true,
        frames: [],
        info: null,
        probed: true,
      };
    }
    return null;
  }

  async slowTree(sessionId, info, history, tree, revision, deadline = Infinity) {
    const preview = this.view(info, [], history);
    if (preview.protected) return preview;
    if (this.uncommitted.has(sessionId)) return { ...preview, pendingTree: true };
    const wait = Math.max(0, Math.min(TREE_WAIT, deadline - Date.now()));
    const arrived = await this.within(tree, wait);
    const frames = arrived && !arrived.error ? framed(arrived.result?.frameTree) : [];
    if (!frames.length) return { ...preview, pendingTree: true };
    return this.checkedView(
      sessionId,
      this.scopeTarget(sessionId),
      info,
      frames,
      history,
      revision
    );
  }

  note(sessionId, now) {
    for (const frame of now.frames) {
      if (!frame.id) continue;
      this.noteError({ ...frame, url: `${frame.url ?? ''}${frame.urlFragment ?? ''}` }, sessionId);
    }
    if (now.info) this.learn(now.info);
  }

  async untilSettled(sessionId, before) {
    const deadline = Date.now() + HISTORY_WAIT;
    while (Date.now() < deadline) {
      const now = await this.surface(sessionId);
      if (now?.live) {
        this.pendingHistory.delete(sessionId);
        this.note(sessionId, now);
        this.cut(sessionId);
        return;
      }
      if (
        now?.frames?.length &&
        !now.live &&
        (now.url !== before.url || now.index !== before.index)
      ) {
        this.pendingHistory.delete(sessionId);
        this.note(sessionId, now);
        return;
      }
      await pause(HISTORY_POLL);
    }
    const now = await this.surface(sessionId);
    if (!now?.frames?.length) return;
    this.pendingHistory.delete(sessionId);
    this.note(sessionId, now);
    if (now.live) this.cut(sessionId);
  }

  boundSessions(sessionId) {
    const targetId =
      this.sessions.get(sessionId)?.targetId ?? this.navSessions.get(sessionId)?.targetId;
    const ids = new Set(sessionId ? [sessionId] : []);
    if (!targetId) return ids;
    for (const [id, entry] of this.sessions) if (entry.targetId === targetId) ids.add(id);
    for (const [id, nav] of this.navSessions) if (nav.targetId === targetId) ids.add(id);
    return ids;
  }

  rememberMain(sessionId, frameId) {
    if (!frameId) return;
    for (const id of this.boundSessions(sessionId)) this.mains.set(id, frameId);
  }

  mainFrame(sessionId) {
    const targetId = this.scopeTarget(sessionId);
    return (
      this.mains.get(sessionId) ??
      this.frameRoots.get(targetId) ??
      this.scopes.get(targetId)?.root ??
      this.sessions.get(sessionId)?.frameId
    );
  }

  noteStarted(id, frameId, url, loaderId, guardian, holdInput = true) {
    const main = this.mainFrame(id);
    if (main !== undefined && frameId !== undefined && frameId !== main) return;
    const former = this.opening.get(id);
    if (
      loaderId &&
      former?.loaderId === loaderId &&
      former.input === frameId &&
      former.url === url
    ) {
      former.guardian ||= guardian;
      if (holdInput) this.uncommitted.add(id);
      return;
    }
    const open = { input: frameId, url, loaderId, guardian };
    if (holdInput) this.uncommitted.add(id);
    else this.uncommitted.delete(id);
    if (this.is.url(url)) {
      this.pendingCommit.add(id);
      open.commit = frameId;
    } else this.pendingCommit.delete(id);
    this.opening.set(id, open);
  }

  noteCommitted(id, method, frameId, parentId, loaderId) {
    const top = method === 'Page.frameNavigated' && !parentId;
    const same =
      method === 'Page.navigatedWithinDocument' &&
      frameId !== undefined &&
      frameId === (this.mains.get(id) ?? this.sessions.get(id)?.frameId) &&
      !this.opening.has(id);
    if (top) this.worlds.delete(id);
    const open = this.opening.get(id) ?? {};
    if (open.loaderId && (top || same || open.input === frameId) && open.loaderId !== loaderId) {
      if (top && loaderId === undefined && !this.pendingCommit.has(id)) this.uncommitted.delete(id);
      return false;
    }
    if (top || same || open.input === frameId) {
      this.uncommitted.delete(id);
      delete open.input;
    }
    if (top || same || open.commit === frameId) {
      this.pendingCommit.delete(id);
      delete open.commit;
    }
    if (open.input === undefined && open.commit === undefined) this.opening.delete(id);
    else this.opening.set(id, open);
    return true;
  }

  noteNavigation(sessionId, method, params = {}) {
    const frameId = params.frameId ?? params.frame?.id;
    const guardian = this.navSessions.has(sessionId);
    if (
      method === 'Page.frameStoppedLoading' &&
      guardian &&
      frameId === this.mainFrame(sessionId)
    ) {
      const load = this.loadSnapshot(sessionId);
      if (load.every(([, open]) => open.guardian && open.input === frameId))
        this.settleLoad(load, true);
      return;
    }
    if (method === 'Page.frameNavigated' && frameId && !params.frame?.parentId) {
      this.rememberMain(sessionId, frameId);
    }
    const started = method === 'Page.frameStartedNavigating';
    const committed = method === 'Page.frameNavigated' || method === 'Page.navigatedWithinDocument';
    if (!started && !committed) return;
    const accepted = new Set();
    for (const id of this.boundSessions(sessionId)) {
      if (started)
        this.noteStarted(
          id,
          frameId,
          params.url,
          params.loaderId,
          guardian,
          HISTORY_NAV.has(params.navigationType) || this.is.url(params.url)
        );
      else if (
        this.noteCommitted(id, method, frameId, params.frame?.parentId, params.frame?.loaderId)
      )
        accepted.add(id);
    }
    this.blockedBlankMove(sessionId, method, params);
    if (started)
      for (const command of this.callerIds.values())
        if (this.pendingRecovery(command)) this.unsafe.add(command);
    return accepted;
  }

  pendingTarget(targetId) {
    return Boolean(
      targetId && [...this.pendingCommit].some((id) => this.scopeTarget(id) === targetId)
    );
  }

  pendingRecovery({ method, params = {}, sessionId }) {
    if (
      !OBSERVED.has(method) &&
      method !== 'Target.getTargetInfo' &&
      method !== 'Target.attachToTarget'
    )
      return false;
    const targetId = method.startsWith('Target.')
      ? (params.targetId ?? this.scopeTarget(sessionId))
      : this.scopeTarget(sessionId);
    return this.pendingTarget(targetId);
  }

  workerAliasLost(entry) {
    const edge = entry?.workerOwner;
    return (
      edge &&
      (this.dedicatedOwners.get(entry.targetId) !== edge ||
        !this.ownerAvailable(edge, entry.targetId))
    );
  }

  async workerSession(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (entry?.workerOwner && this.workerAliasLost(entry)) return PROTECTED;
    const targetId = entry?.targetId;
    if (!targetId) return undefined;
    const kind = (await this.lookup(targetId))?.type;
    if (!WORKER_TYPES.has(kind)) return undefined;
    if (this.device) return NO_WORKERS;
    if (await this.creatorTurned(sessionId)) return PROTECTED;
    return (await this.target(targetId)) ? PROTECTED : null;
  }

  async cutWorker(message) {
    const { params = {}, sessionId } = message;
    const info = params.targetInfo ?? {};
    if (!WORKER_TYPES.has(info.type)) return false;
    if (this.device) {
      this.sessions.set(params.sessionId, { targetId: info.targetId, parent: sessionId });
      this.learn(info);
      if (params.waitingForDebugger) this.pausedSessions.add(params.sessionId);
      this.cut(params.sessionId, sessionId);
      return true;
    }
    if (!this.noticeOwner(message)) {
      this.sessions.set(params.sessionId, { targetId: info.targetId, parent: sessionId });
      if (params.waitingForDebugger) this.pausedSessions.add(params.sessionId);
      this.cutUnplacedWorker(params.sessionId, sessionId);
      return true;
    }
    if (!(await this.judgeWorker(params.sessionId, message))) return false;
    this.sessions.set(params.sessionId, { targetId: info.targetId, parent: sessionId });
    if (params.waitingForDebugger) this.pausedSessions.add(params.sessionId);
    this.cut(params.sessionId, sessionId);
    return true;
  }

  async unsafeWorker(message) {
    const { params = {}, sessionId: parent } = message;
    const info = params.targetInfo ?? {};
    this.workerCreators.set(params.sessionId, message);
    const host = this.sessions.get(parent)?.targetId;
    if (host !== undefined) this.workerHosts.set(params.sessionId, host);
    return this.workerTransportClosed(parent) || this.privateWorker(info.targetId, info);
  }

  workerCreatorHeld(info) {
    return isHeld(info.parentId) || isHeld(info.openerId);
  }

  workerTransportClosed(parent) {
    return (
      parent !== undefined &&
      (!this.sessions.has(parent) ||
        this.blocked.has(parent) ||
        !this.shown.has(parent) ||
        isHeld(this.sessions.get(parent).targetId))
    );
  }

  workerless(message) {
    if (!this.device) return message;
    const params = message.params ?? {};
    if (DISCOVERY_EVENTS.has(message.method)) {
      const type = params.targetInfo?.type ?? this.targets.get(params.targetId)?.type;
      if (WORKER_TYPES.has(type)) return null;
    }
    const infos = message.result?.targetInfos;
    if (Array.isArray(infos) && infos.some((info) => WORKER_TYPES.has(info?.type)))
      return {
        ...message,
        result: {
          ...message.result,
          targetInfos: infos.filter((info) => !WORKER_TYPES.has(info?.type)),
        },
      };
    if (WORKER_TYPES.has(message.result?.targetInfo?.type))
      return {
        id: message.id,
        sessionId: message.sessionId,
        error: { code: -32000, message: NO_WORKERS },
      };
    return message;
  }

  prelude(sessionId, method) {
    if (method.startsWith('Input.') && this.uncommitted.has(sessionId)) return PROTECTED;
    if (
      method === 'Page.handleJavaScriptDialog' &&
      !this.pendingCommit.has(sessionId) &&
      !this.settled.get(sessionId)?.protected
    ) {
      return null;
    }
    if (
      (this.pendingCommit.has(sessionId) || this.pendingTarget(this.scopeTarget(sessionId))) &&
      !NAVIGATES.has(method)
    ) {
      if (
        DOCUMENT_STYLE_READS.has(method) &&
        !PENDING_STYLE_HOLDS.has(method) &&
        this.currentDocumentOrdinary(sessionId)
      )
        return false;
      return PROTECTED;
    }
    return false;
  }

  surfaceHeld(info) {
    return isHeld(info?.targetId) || this.heldPopup(info);
  }

  sessionReserved(info) {
    return info?.openerId || info?.parentId
      ? this.confirmHeldAncestry(info)
      : this.surfaceHeld(info);
  }

  paintedVerdict(now, method) {
    const shot = method === 'Page.captureScreenshot';
    return painted(method) && now.painted && !(shot && this.blankFrames(now)) ? PROTECTED : null;
  }

  commandSurface(sessionId, method, arrived) {
    if (method === 'Runtime.evaluate' && this.ownedBlank(sessionId))
      return this.surface(sessionId, true);
    return this.reuse(`surface:${sessionId}`, arrived, () => this.surface(sessionId));
  }

  async confirmed(sessionId, method, arrived) {
    const shot = method === 'Page.captureScreenshot';
    if (this.pendingHistory.has(sessionId) || this.blocked.has(sessionId)) {
      if (shot && this.blocked.has(sessionId) && (await this.blankShot(sessionId))) return null;
      return PROTECTED;
    }
    const early = this.prelude(sessionId, method);
    if (early !== false) return early;
    const worker = await this.workerSession(sessionId);
    if (worker !== undefined) return worker;
    const now = await this.commandSurface(sessionId, method, arrived);
    const navigating = NAVIGATES.has(method);
    if (!now) return navigating && (await this.openDocument(sessionId)) ? null : PROTECTED;
    if (await this.sessionReserved(now.info)) {
      this.cutReserved(sessionId);
      return SIGNIN_HELD;
    }
    if (now.pendingTree) return navigating ? null : PROTECTED;
    this.note(sessionId, now);
    if (!now.protected) return this.paintedVerdict(now, method);
    if (this.liveProtectedInfo(now)) {
      this.cut(sessionId);
      return PROTECTED;
    }
    if (shot && this.blankFrames(now)) return null;
    if (this.pageShown(now) && !now.probed) this.cut(sessionId);
    if (!now.live && navigating) return null;
    if (!now.live && shot && this.blankShown(now)) return null;
    return PROTECTED;
  }

  liveProtectedInfo(now) {
    return !now.probed && now.live && now.info && this.privateTarget(now.info);
  }

  blankFrames(now) {
    const frames = now?.frames ?? [];
    return (
      frames.length > 0 &&
      frames.every((frame) => {
        const url = frame?.url;
        return (
          !this.is.url(frame?.securityOrigin) &&
          (url === BLANKED || (typeof url === 'string' && url.startsWith('about:blank')))
        );
      })
    );
  }

  async blankShot(sessionId) {
    const now = await this.surface(sessionId);
    return Boolean(now && this.blankFrames(now));
  }

  nudgePendingShot(message) {
    if (message.method !== 'Page.captureScreenshot') return;
    const nav = this.navs.get(this.scopeTarget(message.sessionId));
    if (!nav?.focused || !nav.session) return;
    const session = nav.session;
    const redraw = async () => {
      if (
        !this.owns(message) ||
        this.finished.has(message) ||
        this.asked.get(requestKey(message)) !== message
      )
        return;
      const rect = { x: 0, y: 0, width: 0, height: 0 };
      const contentColor = { r: 0, g: 0, b: 0, a: 0 };
      await this.call('Overlay.setShowHinge', { hingeConfig: { rect, contentColor } }, session);
      await this.call('Overlay.setShowHinge', {}, session);
    };
    setTimeout(() => void redraw().catch(() => {}), 700).unref?.();
  }

  async noteShot(message) {
    if (message.method !== 'Page.captureScreenshot') return;
    if (
      (await this.blankShot(message.sessionId)) &&
      !this.finished.has(message) &&
      this.owns(message)
    )
      this.shots.add(requestKey(message));
  }

  blankShown(now) {
    const urls = [now.url, now.info?.url, ...now.frames.map((frame) => frame.url)].filter(
      (url) => typeof url === 'string' && url
    );
    return urls.length > 0 && urls.every((url) => url === BLANKED || url.startsWith('about:blank'));
  }

  async back(params, sessionId) {
    const history = await this.answered(this.call('Page.getNavigationHistory', {}, sessionId));
    if (!history || history.error) return true;
    const entries = history.result?.entries;
    if (!Array.isArray(entries)) return true;
    const entry = entries.find((item) => item.id === params.entryId);
    return !entry || this.unsafeUrl(entry.url) || this.hides(entry);
  }

  heldInfo(info) {
    const id = info?.targetId;
    if (typeof id !== 'string' || !id) return true;
    const page = this.tabPages.get(this.tabTargets.get(id))?.targetId;
    const lineage = new Set([id, info.openerId, info.parentId, page].filter(Boolean));
    for (const ancestor of lineage) {
      if (isHeld(ancestor)) return true;
      const known = this.targets.get(ancestor);
      if (known?.openerId) lineage.add(known.openerId);
      if (known?.parentId) lineage.add(known.parentId);
    }
    return false;
  }

  privateInfo(info, proof, caller) {
    const id = info?.targetId;
    if (
      this.heldInfo(info) ||
      this.hiddenSrcdoc(info, caller) ||
      this.pendingTarget(id) ||
      this.refusedSetups.has(id) ||
      this.sealedChild(info) ||
      this.retiredTargets.has(id) ||
      this.ownOrigin(id) ||
      this.surfaceHeld(info)
    )
      return true;
    const known = this.targets.get(id);
    if (known && known.type !== info.type) return true;
    if (WORKER_TYPES.has(info.type))
      return (
        this.privateWorker(id, info) ||
        (known && (this.workerCreatorHeld(known) || this.is.url(known.url)))
      );
    if (proof) return !this.fresh(proof);
    return this.privateTarget(info) || (known && this.privateTarget({ ...known, targetId: id }));
  }

  withholdHeldTarget(message, info) {
    if (!this.heldInfo(info) && !this.surfaceHeld(info)) return false;
    if (message.method === 'Target.attachedToTarget') {
      const session = message.params.sessionId;
      if (!this.sessions.get(session)?.published) this.shown.delete(session);
      this.cut(session, message.sessionId);
    }
    return true;
  }

  shownTarget(message, info, source = message, proof) {
    if (this.withholdHeldTarget(message, info)) return;
    const tag = this.readinessEvents.get(source);
    if (tag) {
      if (!tag.loader || info.url !== tag.state.owned?.url) return;
      if (!tag.state.done)
        return this.holdReadyEvent(tag, () => this.shownTarget(message, info, source, proof));
      if (!this.readyEvent(tag)) return;
    }
    if (this.concealed(message.sessionId) || this.privateInfo(info, proof)) return;
    if (message.method === 'Target.attachedToTarget') this.attachmentShown(message, info);
    if (this.unsafe.has(source) || this.eventError(source)) {
      this.deliver(this.metadataEvent(message, proof, source), true, source, proof);
      return;
    }
    const raw = info ?? {};
    const originOnly = message.method === 'Target.attachedToTarget' && this.fresh(proof);
    const shown = this.masked(raw, originOnly);
    const names = (value) =>
      typeof value === 'string' && value.includes('://') && this.is.url(value);
    const origin =
      (originOnly && this.is.url(raw.url) && shown.url === shown.title) ||
      (raw.url === ERROR_PAGE && shown.title === ERROR_PAGE) ||
      (Boolean(raw.url) &&
        this.errorRecord(info.targetId)?.unreachableUrl === raw.url &&
        !this.privateTarget(info));
    if (
      [raw.url, raw.title, shown.url, shown.title].some(names) &&
      !origin &&
      !this.sealedTargetFields(raw)
    )
      return;
    this.deliver(
      {
        ...message,
        params: { ...message.params, targetInfo: shown },
      },
      true,
      source,
      proof
    );
  }

  masked(info, stranded = false, fresh = false) {
    return this.redact(this.masking(info, stranded, fresh)).params;
  }

  noticeDocument(targetId) {
    const root = this.documentRoots.get(targetId) ?? this.frameRoots.get(targetId) ?? targetId;
    const doc = this.ownOrigins.get(root);
    return doc?.errorPage &&
      doc.frame === root &&
      doc.loader &&
      doc.failedUrl &&
      this.currentHostFact(targetId, root)?.failed === doc.failedUrl
      ? doc
      : undefined;
  }

  sealedTargetFields(info, notice) {
    if (info.type !== 'page') return null;
    if (this.failedTargetOrigin(info.targetId)) return { url: '', title: '' };
    if (this.currentHistorySetup(this.navs.get(info.targetId)))
      return { url: ERROR_PAGE, title: info.title === '' ? '' : ERROR_PAGE };
    const record = this.errorRecord(info.targetId);
    const observed = this.ownOrigins.get(info.targetId);
    const failed =
      record?.unreachableUrl ?? this.currentHostFact(info.targetId, observed?.frame)?.failed;
    if (!failed || !this.is.url(failed)) return null;
    if (notice) {
      const arrival = this.noticeDocuments.get(notice);
      if (arrival?.failedUrl !== failed || arrival !== this.noticeDocument(info.targetId))
        return { url: ERROR_PAGE, title: info.title === '' ? '' : ERROR_PAGE };
    }
    const url = this.is.targetClass({ url: failed }).origin ?? '';
    return { url, title: info.title === '' ? '' : url };
  }

  errorTargetProjection(info) {
    const fields = this.sealedTargetFields(info);
    if (fields) return { ...info, ...fields };
    if (info.url !== ERROR_PAGE) return null;
    const observed = this.ownOrigins.get(info.targetId);
    if (!info.title) return info;
    const unverifiedHost =
      info.type === 'page' &&
      !observed?.failedUrl &&
      typeof info.title === 'string' &&
      /^[a-z0-9.-]+$/i.test(info.title) &&
      this.is.url('https://' + info.title);
    return !observed?.errorPage || unverifiedHost ? { ...info, title: ERROR_PAGE } : info;
  }

  masking(info, stranded = false, fresh = false) {
    if (
      info.type === 'tab' &&
      !(fresh && this.ordinaryTab(info.targetId) && !this.is.url(info.url) && !this.is.target(info))
    ) {
      const { openerId, openerFrameId, ...bare } = info;
      return { ...bare, url: '', title: '' };
    }
    const projection = this.errorTargetProjection(info);
    if (projection) return projection;
    if (stranded && this.is.url(info.url) && URL.canParse(info.url)) {
      const { origin } = new URL(info.url);
      return { ...info, url: origin, title: origin };
    }
    const failed = this.errorFailedKnown(info.targetId);
    const entries = [...this.sessions.values()].filter((entry) => entry.targetId === info.targetId);
    const error =
      this.errorFrames.has(this.frameRoots.get(info.targetId)) ||
      entries.some((entry) => this.errorFrames.has(entry.frameId));
    if (error) return { ...info, url: ERROR_PAGE, title: ERROR_PAGE };
    if (info.url === undefined || failed === undefined) return info;
    if (failed !== bare(info.url) || !this.is.url(failed)) return info;
    return { ...info, url: this.is.targetClass({ url: failed }).origin ?? ERROR_PAGE };
  }

  armed(sessionId) {
    const nav = this.navs.get(this.sessions.get(sessionId)?.targetId);
    return Boolean(nav?.done && !nav.failed && nav.session);
  }

  naming(message) {
    const { method, params } = message;
    if (method.startsWith('Network.') || method.startsWith('Fetch.')) return false;
    return this.valued(params, 0, true);
  }

  swallowed(message) {
    const method = message.method ?? '';
    const { params = {} } = message;
    if (method === 'Fetch.requestPaused' || method === 'Fetch.authRequired') {
      return this.paused(message);
    }
    if (method === 'Network.requestIntercepted') return this.intercepted(message);
    if (method.startsWith('Network.') && params.requestId !== undefined) {
      return this.network(message);
    }
    return false;
  }

  async styleLater(message) {
    const { sessionId, params = {} } = message;
    const header = params.header;
    const scope = this.scopes.get(this.scopeTarget(sessionId));
    if (!header || header.frameId !== scope?.root || this.is.url(this.frames.get(header.frameId)))
      return;
    if (this.is.url(header.sourceURL)) kept(this.sheets, header.styleSheetId);
    if ((await this.placed(sessionId)) && !this.hidden(sessionId) && !this.locked(sessionId))
      this.redacted(message);
  }

  deferredStyle(message) {
    if (message.method !== 'CSS.styleSheetAdded' || !this.locked(message.sessionId)) return false;
    void this.styleLater(message).catch(() => {});
    return true;
  }

  extensionWorldFaults(targetId) {
    if (this.route !== 'extension' || !this.failedProof.size) return [];
    return [...this.failedProof].filter(
      ([id, cause]) => this.relatedProof(targetId, id) || cause.parent?.targetId === targetId
    );
  }

  async confirmedPageWorld(message, faults) {
    const {
      sessionId,
      params: { context },
    } = message;
    const arrival = this.contextOwners.get(message);
    const owner = arrival?.entry;
    const targetId = owner?.targetId;
    const frame = context.auxData?.frameId;
    const url = this.frames.get(frame);
    const doc = this.worldDocuments.get(context);
    const epoch = this.proofEpoch.get(targetId);
    const nav = this.navs.get(targetId);
    const guardian = nav?.session;
    const revision = this.revisions.get(targetId);
    const epochs = new Map(faults.map(([id]) => [id, this.proofEpoch.get(id)]));
    const attributed = (entries) =>
      entries.length === faults.length &&
      entries.every(
        ([id, cause]) =>
          id !== targetId &&
          cause.parent === owner &&
          cause.session === sessionId &&
          epochs.has(id) &&
          epochs.get(id) === this.proofEpoch.get(id)
      );
    const token = () =>
      context.auxData?.isDefault === true
        ? this.contextChecks.get(sessionId)?.get(context.id)
        : context.auxData?.type === 'isolated' && owner?.bindings?.get(context.id);
    const world = token();
    if (
      !owner ||
      this.targets.get(targetId)?.type !== 'page' ||
      !attributed(faults) ||
      !frame ||
      !doc?.loaderId ||
      doc.targetId !== targetId ||
      doc.frameId !== frame ||
      !world ||
      (world.message && world.message !== message) ||
      !context.uniqueId ||
      typeof context.uniqueId !== 'string' ||
      !/^https?:/.test(url) ||
      !this.sameDocumentOrdinary(url) ||
      URL.parse(url)?.origin !== context.origin ||
      !guardian
    )
      return false;
    const current = () =>
      this.contextOwner(message)?.entry === owner &&
      this.frameRoots.get(targetId) === frame &&
      this.frameLoaders.get(frame) === doc.loaderId &&
      this.frameLocation(targetId, frame) === url &&
      this.targets.get(targetId)?.url === url &&
      this.navs.get(targetId) === nav &&
      this.navSessions.get(guardian) === nav &&
      nav.session === guardian &&
      nav.admitted &&
      !nav.failed &&
      !nav.retired &&
      !this.gone.has(guardian) &&
      this.revisions.get(targetId) === revision &&
      this.proofEpoch.get(targetId) === epoch &&
      token() === world &&
      this.worldStatus(sessionId, doc) === false &&
      this.worlds.get(sessionId)?.ids.get(context.id) === doc &&
      this.worlds.get(sessionId)?.uniques.get(context.uniqueId) === doc &&
      attributed(this.extensionWorldFaults(targetId));
    if (!current()) return false;
    const [answer, fresh] = await Promise.all([
      this.contextAnswer({ message, targetId }, { uniqueContextId: context.uniqueId }),
      this.currentInfo(targetId),
    ]);
    if (
      fresh?.type !== 'page' ||
      fresh.url !== url ||
      this.privateInfo(fresh) ||
      answer?.sessionId !== sessionId ||
      answer.error ||
      answer.result?.exceptionDetails ||
      answer.result?.result?.value !== url ||
      !current()
    )
      return false;
    arrival.current = current;
    return true;
  }

  async contentEvent(message) {
    if (message.method === 'Page.screencastFrame') {
      if (this.shouldStopCast(message.sessionId)) this.forgetCast(message.sessionId);
      return !this.casts.has(message.sessionId);
    }
    if (message.method === 'Runtime.executionContextCreated') {
      const owner = this.contextOwners.get(message);
      if (
        owner?.refresh &&
        (!(await this.answered(owner.refresh.then(() => true))) ||
          !this.scopes.get(owner.entry.targetId)?.ready)
      )
        return true;
      const record = this.contextChecks.get(message.sessionId)?.get(message.params?.context?.id);
      if (message.params?.context?.auxData?.isDefault && record?.message !== message) return true;
      if (record?.message === message && (!(await record.promise) || record.loading)) {
        this.droppedContext(
          message,
          record.unconfirmed ?? (record.loading ? 'loading' : 'unconfirmed')
        );
        return true;
      }
    }
    if (
      message.method === 'Runtime.executionContextCreated' &&
      this.route === 'extension' &&
      this.failedProof.size
    ) {
      const targetId = this.sessionTarget(message.sessionId);
      const faults = this.extensionWorldFaults(targetId);
      if (faults.length) return !(await this.confirmedPageWorld(message, faults));
    }
    return this.unprovedContentEvent(message);
  }

  unprovedContentEvent(message) {
    const dropped = this.failedScope(message.sessionId) && contentRead(message.method);
    if (dropped && message.method.startsWith('Runtime.')) {
      const owner = this.sessions.get(message.sessionId)?.targetId;
      const failed = [...this.failedProof.keys()].find((id) => this.pageProof(owner, id));
      this.droppedContext(message, `failed proof of ${failed}`);
    }
    return dropped;
  }

  async debuggerEventReady(message, revision) {
    const { method, sessionId } = message;
    if (
      (await this.placed(sessionId)) &&
      this.revisions.get(this.scopeTarget(sessionId)) === revision &&
      !['suspended', 'revoked'].includes(
        this.debuggerLeases.get(this.scopeTarget(sessionId))?.state
      ) &&
      !this.debuggerLocked(this.scopeTarget(sessionId)) &&
      !this.hidden(sessionId)
    )
      return true;
    if (method === 'Debugger.paused') void this.call('Debugger.resume', {}, sessionId);
    return false;
  }

  projectedFrameEvent(message) {
    const frame = message.params?.frame;
    if (message.method !== 'Page.frameNavigated' || !frame || this.frameLive(frame)) return false;
    const { unreachableUrl, ...live } = frame;
    if (!unreachableUrl || this.naming({ ...message, params: { ...message.params, frame: live } }))
      return false;
    if (!message.sessionId || this.pages.has(message.sessionId))
      this.redacted(
        { ...message, params: { ...message.params, frame: this.publicFrame(frame) } },
        message
      );
    return true;
  }

  lockedEvent({ sessionId, method }) {
    return (
      (pageScoped(method) || method === 'Page.screencastFrame') && this.locked(sessionId, method)
    );
  }

  reservedEvent(message) {
    return !message.method?.startsWith('Target.') && this.cutReserved(message.sessionId);
  }

  protectedDocumentEvent(message) {
    return (
      this.hostLive(this.scopeTarget(message.sessionId)) ||
      this.sealedErrorContent(message.sessionId, message.method) ||
      this.mixedEvents.has(message) ||
      this.mixedEventBlocked(message)
    );
  }

  discardDocumentEvent(message) {
    if (
      message.method.startsWith('Runtime.') &&
      Number.isInteger(message.params?.executionContextId)
    )
      this.droppedContext(message, 'protected document');
    return this.discardEvent(message);
  }

  async event(message) {
    const method = message.method ?? '';
    const { sessionId } = message;
    const foreign = this.foreign({ ...message, method });
    if (this.navSessions.has(sessionId))
      return this.navEvent(message, this.navSessions.get(sessionId));
    if (this.placements.has(sessionId)) return;
    this.noteDomEventMarkers(method, sessionId, message.params);
    if (this.reservedEvent(message)) return this.discardEvent(message);
    if (await this.publishRecoveryLoad(message)) return;
    if (method.startsWith('Target.') && (await this.targetEvent(message))) return;
    if (this.protectedDocumentEvent(message)) return this.discardDocumentEvent(message);
    if (this.deferredStyle(message) || this.lockedEvent(message)) return;
    if (this.blocked.has(sessionId) && PAUSES.has(method)) return this.release(message);
    if (await this.withheld(sessionId, foreign, message)) return;
    if (await this.contentEvent(message)) return;
    if (this.walked({ ...message, method })) return this.cut(sessionId);
    if (sessionId && method.startsWith('Runtime.') && !this.runtimes.has(sessionId)) return;
    if (await this.swallowed(message)) return;
    if (this.unreadableStored(message)) return;
    if (this.stored(message)) return;
    if (this.projectedFrameEvent(message)) return;
    if (sessionId && this.naming({ ...message, method })) return;
    if (sessionId && method.startsWith('Page.') && !this.pages.has(sessionId)) return;
    return this.publishEvent(message);
  }

  publishEvent(message) {
    if (PAUSES.has(message.method)) return this.offerPause(message);
    this.redacted(message);
  }

  async searched(method, params, sessionId) {
    const [read, args] = SEARCHES[method](params);
    const { result, error } = await this.call(read, args, sessionId);
    return (
      error ||
      !result ||
      !['body', 'data', 'content'].some((field) => typeof result[field] === 'string') ||
      this.mentions(result)
    );
  }

  mentions(result) {
    if (!result || typeof result !== 'object') return false;
    const field = ['body', 'data', 'content'].find((key) => typeof result[key] === 'string');
    const coded = field ? result[field] : '';
    const plain = result.base64Encoded ? decodedBytes(coded) : coded;
    const printable = /content-transfer-encoding:\s*quoted-printable|=\r?\n|=3d/i.test(plain)
      ? plain
          .replace(/=\r?\n/g, '')
          .replace(/=([0-9a-f]{2})/gi, (found, hex) =>
            String.fromCharCode(Number.parseInt(hex, 16))
          )
      : plain;
    const rest = field ? { ...result, [field]: undefined } : result;
    const strings = [];
    const collect = (value) => {
      if (typeof value === 'string') strings.push(unescaped(value));
      else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
          strings.push(key);
          collect(item);
        }
      }
    };
    collect(rest);
    return this.redact({ text: unescaped(printable), strings }).named;
  }

  contents(message, was) {
    if (TREED.has(was?.method) && message.result && typeof message.result === 'object') {
      this.deliver({ ...message, result: this.redact(message.result).params });
      return true;
    }
    if (!CONTENTS.has(was?.method) || !this.mentions(message.result)) return false;
    this.refuse(was);
    return true;
  }

  async listed(message, result, caller) {
    const infos = result.targetInfos;
    for (const info of infos) this.learn(info);
    for (const info of infos) {
      this.heldPopup(info);
      this.noteWorkerOwner(info);
    }
    const early = new Array(infos.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(LISTED_CHECKS, infos.length) }, async () => {
      for (;;) {
        const index = cursor++;
        if (index >= infos.length) return;
        try {
          const answer = await this.within(
            this.call('Target.getTargetInfo', { targetId: infos[index].targetId }),
            ANSWER_MS
          );
          early[index] = { answer, arrivedAt: Date.now(), events: this.listedEvents };
        } catch (error) {
          early[index] = { listedReject: error };
        }
      }
    });
    await Promise.all(workers);
    const candidates = [];
    for (let index = 0; index < infos.length; index++) {
      const info = infos[index];
      this.learn(info);
      const guarded =
        (await this.current(info.targetId, ANSWER_MS, early[index], undefined, {
          metadata: this.srcdocMetadataCommand(caller),
        })) || this.privateTarget(info);
      const proof = guarded ? await this.stranded(info.targetId) : null;
      if (!guarded || proof) candidates.push({ info, proof });
    }
    return this.deliver(
      {
        ...message,
        result: {
          ...result,
          targetInfos: candidates
            .map(({ info, proof }) => this.publicTarget(info, proof, message, caller))
            .filter(Boolean),
        },
      },
      true,
      message
    );
  }

  pageAnswer(was) {
    if (
      !this.scopedRead(was?.method, was?.sessionId) ||
      (!was.locked && (!this.locked(was.sessionId, was.method) || this.blankAdmission(was)))
    )
      return false;
    if (was.method === 'Page.startScreencast')
      void this.call('Page.stopScreencast', {}, was.sessionId);
    this.refuse(was);
    return true;
  }

  endedAnswer(was) {
    if (this.finished.has(was)) {
      const key = requestKey(was);
      if (
        this.callerIds.get(key) === was &&
        this.asked.get(key) !== was &&
        !this.answering.has(was)
      )
        this.callerIds.delete(key);
      if (was.method === 'Page.startScreencast')
        void this.call('Page.stopScreencast', {}, was.sessionId);
      return true;
    }
    if (
      !this.blocked.has(was?.sessionId) ||
      (was?.method === 'Page.captureScreenshot' && this.shots.has(requestKey(was)))
    )
      return false;
    this.refuse(was);
    return true;
  }

  unsafeContent(message) {
    const recovering = this.pendingRecovery(message);
    const quarantined = this.quarantined.has(message.sessionId) && !RECOVERS.has(message.method);
    const sticky = recovering || quarantined;
    return (
      this.unsafe.has(message) ||
      sticky ||
      (contentRead(message.method) &&
        this.errorDocument(message.sessionId, message.method) &&
        !(subscriptionAck(message.method) && this.rootSealed(message.sessionId)))
    );
  }

  async retainedBlankSession(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    return this.retainedBlank(sessionId, {
      targetId: entry.targetId,
      type: 'page',
      url: BLANKED,
    });
  }

  async admitContent(message) {
    if (!this.unsafeContent(message)) return true;
    if (!contentRead(message.method)) return false;
    if (!this.ownedBlank(message.sessionId)) return false;
    if (this.errorDocument(message.sessionId, message.method)) return false;
    if (!(await this.retainedBlankSession(message.sessionId))) return false;
    this.unsafe.delete(message);
    this.blankReads.add(requestKey(message));
    return !this.pendingRecovery(message);
  }

  async blankAnswer(was) {
    if (!this.blankReads.has(requestKey(was))) return true;
    return this.retainedBlankSession(was.sessionId);
  }

  async admitAnswer(was) {
    return (await this.admitContent(was)) && (await this.blankAnswer(was));
  }

  blankSealed(was) {
    if (!this.blankReads.has(requestKey(was))) return this.sealed(was);
    if (was && this.moved.delete(requestKey(was))) return true;
    return this.blocked.has(was.sessionId);
  }

  replyProtected(was) {
    return this.blocked.has(was.sessionId) || this.unsafeContent(was);
  }

  owns(message) {
    return (
      !this.closing &&
      !this.closed &&
      (message.id === undefined || this.callerIds.get(requestKey(message)) === message)
    );
  }

  sealed(was) {
    if (was && this.moved.delete(requestKey(was))) return true;
    return Boolean(was?.sessionId && this.replyProtected(was));
  }

  async keptShot(was) {
    const admitted = was?.method === 'Page.captureScreenshot' && this.shots.delete(requestKey(was));
    if (!admitted) return false;
    return this.blankShot(was.sessionId);
  }

  async openShot(was) {
    const now = await this.surface(was?.sessionId);
    return Boolean(now && !now.protected && !now.painted && !now.pendingTree);
  }

  async shotAnswer(message, was) {
    if (!(await this.keptShot(was)) && (this.sealed(was) || !(await this.openShot(was))))
      return this.refuse(was);
    for (const pin of this.privateCompositeReads.get(was)?.documents.values() ?? [])
      if (
        !message.error &&
        pin.picture &&
        !(await this.proveSharedDocument(was, pin, Date.now() + ANSWER_MS))
      )
        return this.refuse(was);
    if (await this.extensionGate('Page.captureScreenshot', was.sessionId))
      return this.refuse(was, SHOWN_REFUSAL);
    return this.deliver(message);
  }

  async entryAnswer(message, was) {
    const sessionId = was.sessionId;
    const deadline = Date.now() + HISTORY_WAIT;
    while (sessionId && this.pendingHistory.has(sessionId) && Date.now() < deadline) {
      await pause(HISTORY_POLL);
    }
    if (sessionId && this.blocked.has(sessionId)) return this.refuse(was);
    const now = await this.surface(sessionId);
    if (!now || now.protected || now.pendingTree) return this.refuse(was);
    return this.deliver(message);
  }

  async routed(message, was) {
    if (this.emulatedAutoAttach(message, was)) {
      this.deliver({ id: message.id, sessionId: message.sessionId, result: {} });
      return true;
    }
    if (was?.method === 'Page.captureScreenshot') {
      await this.shotAnswer(message, was);
      return true;
    }
    if (was?.method !== 'Page.navigateToHistoryEntry' || !this.moved.delete(requestKey(was)))
      return false;
    await this.entryAnswer(message, was);
    return true;
  }

  worldReply(was, result) {
    if (was?.method === 'Page.createIsolatedWorld' && result?.executionContextId !== undefined) {
      const world = this.world(was.sessionId);
      const hidden = was.params?.worldName === EXTENSION_WORLD;
      const id = result.executionContextId;
      const doc = this.worldDocuments.get(was);
      if (!this.sameWorldDocument(was.sessionId, doc)) return;
      const prior = world.ids.get(id);
      if (hidden || !sameWorldDocument(prior, doc))
        rememberWorld(
          world,
          { id, uniqueId: prior && sameWorldDocument(prior, doc) ? prior.uniqueId : undefined },
          doc,
          hidden
        );
      if (hidden) world.names.add(EXTENSION_WORLD);
      else if (this.worldStatus(was.sessionId, world.ids.get(result.executionContextId)) === false)
        world.isolated.add(result.executionContextId);
    }
    if (
      was?.method === 'Page.addScriptToEvaluateOnNewDocument' &&
      typeof result?.identifier === 'string'
    ) {
      const scripts = this.initScripts.get(was.sessionId) ?? new Set();
      scripts.add(result.identifier);
      this.initScripts.set(was.sessionId, scripts);
    }
    if (was?.method === 'Page.removeScriptToEvaluateOnNewDocument')
      this.initScripts.get(was.sessionId)?.delete(was.params?.identifier);
  }

  async publishRecoveryLoad(message) {
    if (!LOAD_SIGNALS.has(message.method)) return false;
    if (this.readinessEvents.has(message)) this.deliver(message);
    else if (await this.settledRecoveryLoad(message)) {
      const { method, sessionId, params } = message;
      this.deliver({ method, sessionId, params: { timestamp: params.timestamp } });
    } else return false;
    return true;
  }

  async settledRecoveryLoad(message) {
    if (
      message.method !== 'Page.loadEventFired' ||
      typeof message.params?.timestamp !== 'number' ||
      !Number.isFinite(message.params.timestamp)
    )
      return false;
    const { sessionId } = message;
    const entry = this.sessions.get(sessionId);
    const nav = this.navs.get(entry?.targetId);
    const owned = this.proofCommits.get(entry?.targetId);
    let ticket = this.quarantined.get(sessionId);
    const commit = ticket?.commit;
    if (
      !entry ||
      !nav ||
      !ticket ||
      !owned?.accepted ||
      this.targets.get(entry.targetId)?.type !== 'page' ||
      !URL.canParse(owned.url)
    )
      return false;
    const url = new URL(owned.url);
    url.hash = '';
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    if (commit) {
      if (owned.id !== commit.id || owned.loader !== commit.loaderId || url.href !== commit.url)
        return false;
    } else {
      const hint = ticket.hint?.params?.targetInfo;
      if (hint?.targetId !== entry.targetId || hint.url !== owned.url) return false;
    }
    const deadline = Date.now() + ANSWER_MS;
    while (ticket?.checking && Date.now() < deadline) {
      await this.answered(ticket.checking);
      const next = this.quarantined.get(sessionId);
      if (next === ticket) break;
      ticket = next;
    }
    if (!(await this.placed(sessionId))) return false;
    return Boolean(
      this.sessions.get(sessionId) === entry &&
        this.navs.get(entry.targetId) === nav &&
        this.navSessions.get(nav.session) === nav &&
        !nav.failed &&
        !nav.retired &&
        this.proofCommits.get(entry.targetId) === owned &&
        owned.epoch === this.proofEpoch.get(entry.targetId) &&
        !this.quarantined.has(sessionId) &&
        !this.blocked.has(sessionId) &&
        !this.gone.has(sessionId) &&
        this.shown.has(sessionId) &&
        !this.pendingTarget(entry.targetId) &&
        !this.errorDocument(sessionId, message.method) &&
        !this.locked(sessionId)
    );
  }

  async finishRecovery(was) {
    if (!this.recoveries.has(was)) return;
    const ticket = this.quarantined.get(was.sessionId);
    if (!ticket) return;
    this.startHint(was.sessionId, ticket);
    await ticket.checking;
  }

  publicTarget(info, proof, source, caller, fresh = false) {
    if (this.privateInfo(info, proof, caller)) return null;
    const latest = this.latestPublicInfo(info, source);
    if (latest !== info && this.privateInfo(latest, proof, caller)) return null;
    return this.masked(latest, Boolean(proof), fresh);
  }

  targetAnswer(message, was) {
    const proof = this.recoveries.get(was);
    const info = message.result.targetInfo;
    const requested =
      was.params?.targetId ??
      (was.sessionId === undefined ? info.targetId : this.sessionTarget(was.sessionId));
    if (requested !== info.targetId) return this.refuse(was);
    if (
      typeof requested === 'string' &&
      requested &&
      (this.heldInfo(info) || this.surfaceHeld(info))
    )
      return this.refuse(was, SIGNIN_HELD);
    const targetInfo = this.publicTarget(info, proof, message, was, this.freshReads.delete(was));
    if (!targetInfo) return this.refuse(was);
    this.deliver({ ...message, result: { targetInfo } }, true, message);
  }

  async attachmentAnswer(message, was) {
    const { params } = was;
    const { result } = message;
    const info = this.targets.get(params.targetId);
    const owner = this.attachments.get(was);
    const receipt = this.workerReceipts.get(was);
    if (
      this.revokedReceipt(was) ||
      (receipt &&
        info?.type === 'worker' &&
        (!receipt.slot || this.workerSlots.get(result.sessionId) !== receipt.slot))
    ) {
      if (
        receipt?.freshSlot &&
        this.workerSlots.get(result.sessionId) === receipt.slot &&
        !this.sessions.has(result.sessionId)
      )
        this.cancelWireAttach(was);
      return this.refuse(was);
    }
    const watch = this.watch(result.sessionId, params.targetId, was.sessionId, owner);
    if (receipt && info?.type === 'worker') receipt.entry = this.sessions.get(result.sessionId);
    const ok = await watch;
    if ((owner && !this.attachLive(owner)) || !ok || this.ownOrigin(params.targetId))
      return this.refuse(was);
    if (WORKER_TYPES.has(info?.type)) {
      const hosts = new Set(this.workerBindings.get(params.targetId));
      for (const host of [info.parentId, info.openerId, this.scopeTarget(was.sessionId)])
        if (host) hosts.add(host);
      this.workerBindings.set(params.targetId, [...hosts]);
    }
    let proof = this.recoveries.get(was);
    if (proof && !this.fresh(proof)) {
      proof = await this.stranded(params.targetId, owner);
      if (!this.fresh(proof)) return this.refuse(was);
    }
    const latest = this.targets.get(params.targetId)?.info;
    if (!latest || !this.live(result.sessionId, params.targetId) || this.privateInfo(latest, proof))
      return this.refuse(was);
    this.touch(params.targetId, false, owner);
    this.clientAttached.add(result.sessionId);
    this.boundClientAttached();
    this.releaseClientAttachHold(params.targetId, result.sessionId);
    return this.deliver(message);
  }

  async answer(message, was) {
    await this.finishRecovery(was);
    await this.settledWorker(was?.sessionId);
    this.pendingContent.delete(was);
    if (this.endedAnswer(was) || !this.owns(was)) return;
    if (!(await this.admitAnswer(was))) return this.refuse(was);
    if (this.pageAnswer(was)) return;
    if (await this.routed(message, was)) return;
    if (this.blankSealed(was)) return this.refuse(was);
    const { method, params = {} } = was ?? {};
    const { result } = message;
    this.noteDomAnswerMarkers(method, was.sessionId, params, result);
    this.worldReply(was, result);
    if (method === 'Target.attachToTarget' && result?.sessionId)
      return this.attachmentAnswer(message, was);
    if (method === 'Target.getTargets' && Array.isArray(result?.targetInfos)) {
      return this.listed(message, result, was);
    }
    if (HISTORY.has(method) && Array.isArray(result?.entries)) {
      return this.deliver({ ...message, result: this.history(result, message.sessionId) });
    }
    if (TREES.has(method)) return this.treeAnswer(message, was);
    if (this.contents(message, was)) return;
    if (method === 'Target.getTargetInfo' && result?.targetInfo)
      return this.targetAnswer(message, was);
    if (method === 'Target.createBrowserContext' && result?.browserContextId) {
      this.contexts.add(result.browserContextId);
    }
    if (typeof result?.stream === 'string') this.streams.add(result.stream);
    this.deliver(this.withVersionRoute(this.filtered(message, method, result), method, result));
  }

  filtered(message, method, result) {
    if (COOKIES.has(method) && Array.isArray(result?.cookies)) {
      const cookies = result.cookies.filter((item) => !this.cookie(item));
      return { ...message, result: { ...result, cookies } };
    }
    if (AFFECTED === method && Array.isArray(result?.matchedUrls)) {
      const matchedUrls = result.matchedUrls.filter((url) => !this.is.unparseable(url));
      return { ...message, result: { ...result, matchedUrls } };
    }
    return message;
  }

  emulatedAutoAttach(message, was) {
    const { method, params, sessionId } = was;
    return (
      this.route === 'extension' &&
      method === 'Target.setAutoAttach' &&
      sessionId !== undefined &&
      message.error?.message === TRANSPORT_NO_AUTO_ATTACH &&
      (omitted(params) || wide(params, this.device))
    );
  }

  withVersionRoute(message, method, result) {
    if (
      method !== 'Browser.getVersion' ||
      message.error ||
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result)
    )
      return message;
    const next = { ...result };
    delete next.slicc;
    next.slicc = { route: this.route };
    return { ...message, result: next };
  }

  cookie(item) {
    const site = partitionSite(item?.partitionKey);
    return (
      typeof item?.domain !== 'string' ||
      this.is.cookieDomain(item.domain) ||
      this.is.url(item?.url) ||
      this.is.site(site) ||
      hostlessSite(site)
    );
  }

  planted(method, params) {
    if (!WRITES.has(method)) return false;
    const lines = cookieLines(params);
    if (!lines) return true;
    if (lines.length && !this.cookieUrls.has(params.requestId)) return true;
    return lines.some((line) => this.lineDomains(line) === true);
  }

  keyed(key, value, readOnly) {
    const { is } = this;
    if (key === 'urls' && Array.isArray(value)) {
      return (
        value.length > 0 &&
        value.every((url) => typeof url === 'string' && is.url(url, { readOnly }))
      );
    }
    if (typeof value !== 'string') return false;
    if (SITES.has(key)) return is.site(value, { readOnly: true });
    if (ORIGINS.has(key)) return is.url(value, { readOnly: readOnly || !CLOSED.has(key) });
    if (key === 'storageKey') return is.storageKey(value);
    if (key === 'cacheId') return is.storageKey(value.split('|')[0]);
    if (key === 'domain') return is.cookieDomain(value);
    return false;
  }

  unreadableKey(key) {
    const [first, ...rest] = key.split('^');
    return (
      this.is.unparseable(first) ||
      rest.some((part) => part.startsWith('0') && hostlessSite(part.slice(1)))
    );
  }

  unreadableKeyed(key, value) {
    if (typeof value !== 'string') return false;
    if (SITES.has(key)) return hostlessSite(value);
    if (ORIGINS.has(key)) return this.is.unparseable(value);
    if (key === 'storageKey') return this.unreadableKey(value);
    if (key === 'cacheId') return this.unreadableKey(value.split('|')[0]);
    return false;
  }

  unreadable(params, depth = 0) {
    if (!params || typeof params !== 'object') return false;
    if (depth > 6) return true;
    return Object.entries(params).some(
      ([key, value]) =>
        !FREE.has(key) &&
        (this.unreadableKeyed(key, value) ||
          (typeof value === 'object' && this.unreadable(value, depth + 1)))
    );
  }

  unreadableStored({ method = '', params }) {
    return storageDomain(method) && this.unreadable(params);
  }

  noteCookieSite({ id, method, params }) {
    if (id !== undefined || !/^(?:Network|Fetch)\./.test(method ?? '') || !params) return;
    const urls = [
      params.request?.url,
      params.response?.url,
      params.redirectResponse?.url,
      params.url,
    ];
    if (!urls.some((url) => typeof url === 'string')) return;
    for (const key of [params.requestId, params.networkId])
      if (key !== undefined) kept(this.cookieUrls, key);
  }

  cookiesOut(value, near) {
    if (Array.isArray(value)) return value.map((item) => this.cookiesOut(item, near));
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (near && HEADER_MAPS.has(key)) out[key] = withoutCookies(item);
      else if (near && HEADER_TEXTS.has(key) && typeof item === 'string')
        out[key] = cookieless(item);
      else if (COOKIE_LISTS.has(key) && Array.isArray(item))
        out[key] = near ? [] : item.filter((entry) => !this.protectedCookieEntry(entry));
      else out[key] = this.cookiesOut(item, near);
    }
    return out;
  }

  protectedCookieEntry(entry) {
    if (entry?.cookie !== undefined && this.cookie(entry.cookie)) return true;
    if (typeof entry?.cookieLine === 'string') return this.lineDomains(entry.cookieLine) === true;
    return entry?.cookie === undefined;
  }

  cookieDomainNamed(text) {
    return typeof text === 'string' && this.is.cookieDomain(text);
  }

  lineDomains(line) {
    const named = [...line.matchAll(COOKIE_DOMAIN)].map(([, value]) => attributeDomain(value));
    if (named.some((value) => !DOMAIN_VALUE.test(value) || this.cookieDomainNamed(value)))
      return true;
    return named.length ? false : null;
  }

  uncookied(message) {
    const { method, params } = message;
    if (message.id !== undefined || !params || typeof params !== 'object') return message;
    if (method === 'Audits.issueAdded') {
      const details = params.issue?.details?.cookieIssueDetails;
      return details && typeof details === 'object' && this.cookieIssue(details) ? null : message;
    }
    if (!/^(?:Network|Fetch)\./.test(method ?? '')) return message;
    const keys = [params.requestId, params.networkId].filter((key) => key !== undefined);
    const near = !keys.length || keys.some((key) => !this.cookieUrls.has(key));
    return { ...message, params: this.cookiesOut(params, near) };
  }

  cookieIssue(details) {
    const url = (text) => typeof text === 'string' && this.is.url(text);
    const { cookie, cookieUrl, rawCookieLine, request } = details;
    if (url(cookieUrl) || url(request?.url) || this.cookieDomainNamed(cookie?.domain)) return true;
    if (typeof rawCookieLine !== 'string') return false;
    const named = this.lineDomains(rawCookieLine);
    if (named !== null) return named;
    return [cookieUrl, request?.url].every((text) => typeof text !== 'string');
  }

  valued(params, depth = 0, readOnly = false) {
    if (!params || typeof params !== 'object' || depth > 6) return false;
    return Object.entries(params).some(
      ([key, value]) =>
        !FREE.has(key) &&
        (this.keyed(key, value, readOnly) ||
          (typeof value === 'object' && this.valued(value, depth + 1, readOnly)))
    );
  }

  workers(method, params) {
    if (!method.startsWith('ServiceWorker.')) return false;
    return WORKERS.some(
      (key) => params[key] !== undefined && !this.allowed.has(`${key}:${params[key]}`)
    );
  }

  stored(message) {
    const method = message.method ?? '';
    const { params = {} } = message;
    if (!STORED.some((domain) => method.startsWith(domain))) return false;
    if (
      method === 'ServiceWorker.workerRegistrationUpdated' &&
      Array.isArray(params.registrations)
    ) {
      const registrations = params.registrations.filter((item) => this.worker(item));
      if (registrations.length)
        this.deliver({ ...message, params: { ...params, registrations } }, true, message);
      return true;
    }
    if (method === 'ServiceWorker.workerVersionUpdated' && Array.isArray(params.versions)) {
      const versions = params.versions.filter((item) => this.worker(item));
      if (versions.length) this.deliver({ ...message, params: { ...params, versions } });
      return true;
    }
    return this.valued(params, 0, true);
  }

  worker(item) {
    if (this.valued(item) || this.blockedWorkers.has(item.registrationId)) {
      if (item.registrationId !== undefined) this.blockedWorkers.add(item.registrationId);
      return false;
    }
    for (const key of WORKERS) if (item[key] !== undefined) this.allowed.add(`${key}:${item[key]}`);
    return true;
  }

  unsafeException(method, params, sessionId) {
    if (method === 'Browser.cancelDownload') return sessionId === undefined;
    if (!CLEARS.has(method)) return false;
    if (sessionId === undefined) {
      return method === 'Storage.clearCookies' && this.contexts.has(params.browserContextId);
    }
    const context = this.targets.get(this.sessions.get(sessionId)?.targetId)?.context;
    return params.browserContextId === undefined && this.contexts.has(context);
  }

  plainRefusal(method, params, sessionId) {
    if (this.plainly(method, params, sessionId)) return PROTECTED;
    return (storageDomain(method) || COOKIE_WRITES.has(method)) && this.unreadable(params)
      ? PROTECTED
      : null;
  }

  plainly(method, params, sessionId) {
    if (sessionId !== undefined && this.hidden(sessionId)) {
      if (method === 'Page.captureScreenshot' && this.blocked.has(sessionId)) return false;
      return !(this.blocked.has(sessionId) && OBSERVED.has(method));
    }
    if (UNSAFE.has(method) && !this.unsafeException(method, params, sessionId)) return true;
    return (
      this.valued(params) ||
      this.planted(method, params) ||
      (REQUESTS.has(method) &&
        typeof params.url === 'string' &&
        this.hops.has(hopKey(params.url))) ||
      this.sheets.has(params.styleSheetId) ||
      this.workers(method, params) ||
      (method === 'Target.detachFromTarget' &&
        params.sessionId !== undefined &&
        !this.sessions.has(params.sessionId))
    );
  }

  redirectWrite(method, params, pause) {
    const code = params.responseCode ?? pause.status;
    if (!WRITES.has(method) || pause.type !== 'Document' || !(code >= 300 && code < 400))
      return false;
    const headers = params.responseHeaders ?? [];
    const fields = Array.isArray(headers)
      ? headers.map((h) => [h.name, h.value])
      : Object.entries(headers);
    if (params.binaryResponseHeaders !== undefined) {
      if (!BASE64.test(params.binaryResponseHeaders)) return true;
      for (const line of atob(params.binaryResponseHeaders).split(LINES)) {
        const at = line.indexOf(':');
        fields.push([line.slice(0, at), line.slice(at + 1)]);
      }
    }
    return fields.some(([name, value]) => {
      if (String(name).toLowerCase() !== 'location') return false;
      const destination = URL.parse(value, pause.url);
      return !destination || this.is.url(destination.href);
    });
  }

  unseen(method, params, sessionId) {
    if (!BODIES.has(method) && !REQUESTS.has(method)) return null;
    const id = params.requestId ?? params.interceptionId;
    if (this.redirected.has(id) && BODIES.has(method)) return PROTECTED;
    if (!this.requests.has(id)) return UNSEEN;
    if (this.requests.get(id)) return PROTECTED;
    if (!REQUESTS.has(method)) return null;
    const offered = this.sessions.get(sessionId)?.offered;
    const pause = offered?.get(id);
    if (!pause) return UNSEEN;
    if (this.redirectWrite(method, params, pause)) return REDIRECT;
    offered.delete(id);
    return null;
  }

  placementPromises(sessionId) {
    let root = this.scopeTarget(sessionId);
    if (root === undefined) return new Map();
    const seen = new Set();
    while (this.scopes.get(root)?.parent) {
      if (seen.has(root)) return null;
      seen.add(root);
      root = this.scopes.get(root).parent;
    }
    const targets = new Set([root]);
    for (let size = 0; size !== targets.size; ) {
      size = targets.size;
      for (const [id, scope] of this.scopes) if (targets.has(scope.parent)) targets.add(id);
    }
    return new Map(
      [...targets].filter((id) => this.placing.has(id)).map((id) => [id, this.placing.get(id)])
    );
  }

  async placementsReady(sessionId, pending) {
    for (;;) {
      await Promise.all(pending.values());
      const latest = this.placementPromises(sessionId);
      if (latest === null) return false;
      if ([...latest].every(([id, promise]) => pending.get(id) === promise)) return true;
      pending = latest;
    }
  }

  async placed(sessionId, limit = NAV_MS) {
    const pending = this.placementPromises(sessionId);
    if (!pending) return false;
    if (!pending.size) return true;
    let timer;
    const expired = new Promise((resolve) => {
      timer = setTimeout(resolve, limit);
      timer.unref?.();
    });
    try {
      return await Promise.race([this.placementsReady(sessionId, pending), expired]);
    } finally {
      clearTimeout(timer);
    }
  }

  extensionFrameIds(sessionId) {
    const root = this.scopeTarget(sessionId);
    if (!root) return [];
    const ids = [];
    const seen = new Set();
    const collect = (targetId) => {
      if (!targetId || seen.has(targetId)) return;
      seen.add(targetId);
      const scope = this.scopes.get(targetId);
      if (!scope) return;
      for (const id of scope.extensionOwners ?? []) {
        if (!ids.includes(id)) ids.push(id);
      }
      for (const [child, entry] of this.scopes) {
        if (entry.parent === targetId) collect(child);
      }
    };
    let id = root;
    const up = new Set();
    while (id && !up.has(id)) {
      up.add(id);
      collect(id);
      id = this.scopes.get(id)?.parent;
    }
    return ids;
  }

  async extensionProbeContext(guard, parent) {
    const doc = this.worldDocument(guard, parent);
    const loaderId = doc.loaderId ?? '';
    const key = `${guard}\0${parent}`;
    const cached = this.probeContexts.get(key);
    if (cached && cached.loaderId === loaderId && Number.isSafeInteger(cached.contextId)) {
      return cached.contextId;
    }
    const world = await this.call(
      'Page.createIsolatedWorld',
      { frameId: parent, worldName: EXTENSION_WORLD },
      guard
    );
    const context = world.result?.executionContextId;
    if (world.error || !Number.isSafeInteger(context) || !this.sameWorldDocument(guard, doc))
      return null;
    const book = this.world(guard);
    rememberWorld(book, { id: context }, doc, true);
    book.names.add(EXTENSION_WORLD);
    this.probeContexts.set(key, { loaderId, contextId: context });
    return context;
  }

  async extensionFrameShown(sessionId, frameId) {
    const targetId = this.scopeTarget(sessionId);
    const marker = this.scopes.get(targetId)?.extensionMarkers?.get(frameId);
    const fromMarker = this.markerShown(marker);
    if (fromMarker === true) return true;
    const parent = this.parents.get(frameId);
    const guard = this.scopes.get(targetId)?.sessionId ?? sessionId;
    if (typeof parent !== 'string' || !parent || guard === undefined) return true;
    let timer;
    const expired = new Promise((resolve) => {
      timer = setTimeout(() => resolve(true), EXTENSION_CHECK_MS);
      timer.unref?.();
    });
    const probe = (async () => {
      const key = `${guard}\0${parent}`;
      const context = await this.extensionProbeContext(guard, parent);
      if (context === null) return true;
      const owner = await this.call('DOM.getFrameOwner', { frameId }, guard);
      const next = this.extensionFrameMarker(owner.result?.sliccExtensionFrame);
      if (next) this.noteExtensionMarker(this.scope(targetId), frameId, next);
      if (this.markerShown(next) === true) return true;
      const node = owner.result?.backendNodeId;
      if (owner.error || !Number.isSafeInteger(node)) return true;
      const resolved = await this.call(
        'DOM.resolveNode',
        { backendNodeId: node, executionContextId: context, objectGroup: EXTENSION_WORLD },
        guard
      );
      const objectId = resolved.result?.object?.objectId;
      if (resolved.error || typeof objectId !== 'string') {
        this.probeContexts.delete(key);
        return true;
      }
      const shown = await this.call(
        'Runtime.callFunctionOn',
        { objectId, functionDeclaration: EXTENSION_PROBE, returnByValue: true },
        guard
      );
      await this.call('Runtime.releaseObjectGroup', { objectGroup: EXTENSION_WORLD }, guard);
      if (shown.error) {
        this.probeContexts.delete(key);
        return true;
      }
      return shown.result?.result?.value !== false;
    })().catch(() => true);
    try {
      return await Promise.race([probe, expired]);
    } finally {
      clearTimeout(timer);
    }
  }

  async extensionFramesShown(sessionId) {
    const frames = this.extensionFrameIds(sessionId);
    if (!frames.length) return false;
    for (const frameId of frames) {
      if (await this.extensionFrameShown(sessionId, frameId)) return true;
    }
    return false;
  }

  async extensionGate(method, sessionId) {
    if (!WHEN_SHOWN.has(method) && !WHILE_PRESENT.has(method)) return null;
    const targetId = this.scopeTarget(sessionId);
    if (!targetId || !this.extensionPresent(targetId)) return null;
    if (WHILE_PRESENT.has(method)) return PRESENT_REFUSAL;
    if (WHEN_SHOWN.has(method) && (await this.extensionFramesShown(sessionId)))
      return SHOWN_REFUSAL;
    return null;
  }

  async pageCheck(method, sessionId) {
    if (!this.scopedRead(method, sessionId)) return null;
    const unguarded = await this.guarding(method, sessionId);
    if (unguarded) return unguarded;
    if (this.needsSurfacePlacement(method)) {
      const target = this.scopeTarget(sessionId);
      const scope = this.scopes.get(target);
      if (
        scope?.remoteBackendOwners?.size &&
        scope.privatePlacement &&
        scope.privatePlacement.tabRevision !== this.revisions.get(target) &&
        !this.placementsPending.has(target)
      )
        this.refresh(target);
    }
    const limit = typeof this.privateFrames === 'function' ? PROBE_WAIT : NAV_MS;
    if (!(await this.placed(sessionId, limit))) return UNGUARDED;
    if (!(await this.reread(sessionId))) return UNGUARDED;
    if (debuggerAdmitted(method) && this.debuggerLocked(this.scopeTarget(sessionId))) {
      this.logPageLockRefusal(sessionId, method);
      return PROTECTED;
    }
    if (this.locked(sessionId, method)) {
      this.logPageLockRefusal(sessionId, method);
      return PROTECTED;
    }
    return this.extensionGate(method, sessionId);
  }

  async reread(sessionId) {
    const targetId = this.scopeTarget(sessionId);
    if (!this.holding(targetId)) return true;
    const session = this.scopes.get(targetId)?.sessionId;
    const { error, result } = await this.call('Page.getFrameTree', {}, session);
    return !error && Boolean(result?.frameTree);
  }

  async recover(message) {
    const { method, sessionId } = message;
    if (!RECOVERS.has(method) || sessionId === undefined) return false;
    const ticket = this.quarantined.get(sessionId);
    if (ticket?.checking && !ticket.verified && !NAVIGATES.has(method)) return true;
    const targetId = this.sessions.get(sessionId)?.targetId;
    const target = this.targets.get(targetId);
    if (!ticket && !target?.guarded && !this.errorDocument(sessionId)) return false;
    const proof = await this.stranded(targetId);
    if (!proof) return true;
    this.recoveries.set(message, proof);
    return false;
  }

  async precheck(message) {
    if (INTERCEPTS.has(message.method)) return INTERCEPTION;
    const targetId = this.scopeTarget(message.sessionId);
    const target = this.targets.get(targetId);
    if (target?.type === 'page' && this.prelude(message.sessionId, message.method) !== null) {
      const info = await this.reuse(`opener:${targetId}`, this.arrivals.get(message), () =>
        this.openerInfo(targetId)
      );
      if (info?.type !== 'page') return PROTECTED;
      if (
        message.method === 'Fetch.continueRequest' &&
        info.canAccessOpener === true &&
        !info.openerId &&
        this.sessions.get(message.sessionId)?.offered?.get(message.params?.requestId)?.type ===
          'Document'
      )
        return PROTECTED;
      if (await this.sessionReserved(info)) {
        this.cutReserved(message.sessionId);
        return SIGNIN_HELD;
      }
    }
    const frame = await this.reuse(
      `frame:${message.sessionId}`,
      this.arrivals.get(message),
      async () => ({ refused: await this.frameRefused(message.sessionId) })
    );
    if (frame.refused) {
      this.cut(message.sessionId);
      return PROTECTED;
    }
    if (!(await this.admitContent(message)) || (await this.recover(message))) return PROTECTED;
    return this.pageCheck(message.method, message.sessionId);
  }

  async debuggerCheck(message) {
    const { method, sessionId } = message;
    if (!DEBUGGERS.some((domain) => method.startsWith(domain))) return null;
    if (!debuggerAdmitted(method)) return DEBUGGER;
    if (!this.debuggerSupported) return DEBUGGER_ROUTE_UPDATE;
    const targetId = this.sessions.get(sessionId)?.targetId;
    const target = this.targets.get(targetId);
    if (!sessionId || target?.type !== 'page') return UNGUARDED;
    if (this.extensionFrames && typeof this.privateFrames !== 'function')
      return DEBUGGER_ROUTE_UPDATE;
    const state = this.debuggerLeases.get(targetId)?.state;
    if (state === 'revoked' || state === 'suspended') return PROTECTED;
    this.setDebuggerLease(targetId, 'placed');
    return null;
  }

  async workersAsked(method, params) {
    if (!this.device) return false;
    if (method === 'Target.attachToTarget' && params.targetId !== undefined)
      return WORKER_TYPES.has((await this.lookup(params.targetId))?.type);
    return (
      this.route !== 'extension' &&
      method === 'Target.setAutoAttach' &&
      params.autoAttach === true &&
      Array.isArray(params.filter) &&
      !wide(params, true) &&
      WORKER_FAMILY.some((type) => admits(params.filter, type))
    );
  }

  async scopedBinding(params, sessionId) {
    if (sessionId === undefined) return false;
    const name = params.executionContextName;
    if (params.executionContextId === undefined)
      return (
        typeof name === 'string' &&
        name !== '' &&
        name !== EXTENSION_WORLD &&
        !(await this.learned(sessionId)).names.has(name)
      );
    if (name !== undefined) return false;
    return (await this.learned(sessionId)).isolated.has(params.executionContextId);
  }

  async later(method, params, sessionId) {
    if (method === 'Page.createIsolatedWorld')
      return this.errorDocument(sessionId, method) ||
        this.ownedBlank(sessionId) ||
        this.blanking(sessionId)
        ? PROTECTED
        : null;
    if (method === 'Page.addScriptToEvaluateOnNewDocument')
      return sessionId !== undefined &&
        noCode(params.source) &&
        params.worldName !== EXTENSION_WORLD
        ? null
        : SCRIPTS;
    if (method === 'Page.removeScriptToEvaluateOnNewDocument')
      return this.initScripts.get(sessionId)?.has(params.identifier) ? null : SCRIPTS;
    if (method === 'Runtime.addBinding')
      return (await this.scopedBinding(params, sessionId)) ? null : SCRIPTS;
    return LATER.has(method) ? SCRIPTS : null;
  }

  documentRefusal({ method, sessionId, params = {} }) {
    return this.hostLive(this.scopeTarget(sessionId)) ||
      this.sealedErrorContent(sessionId, method) ||
      this.mixedRead({ method, sessionId, params }) ||
      this.sealedFrameCommand(method, params.frameId) ||
      this.lockedWorld(sessionId, method)
      ? PROTECTED
      : null;
  }

  navigationRefusal(method, url) {
    if (method !== 'Page.navigate') return null;
    if (this.is.unparseable(url)) return INVALID_URL;
    return inherits(url) ? INHERITED : null;
  }

  async check(message) {
    const { method, params = {}, sessionId } = message;
    if (typeof method !== 'string') return null;
    const early = this.documentRefusal(message) || (await this.precheck(message));
    if (early) return early;
    if (method.startsWith('Fetch.') && sessionId === undefined) return FETCH;
    if (this.device && (await this.workersAsked(method, params))) return NO_WORKERS;
    const later = await this.later(method, params, sessionId);
    if (later) return later;
    const navigation = this.navigationRefusal(method, params.url);
    if (navigation) return navigation;
    if (FLAT.has(method) && params.flatten !== true) {
      const target = params.targetId !== undefined && (await this.current(params.targetId));
      return target ? PROTECTED : UNFLAT;
    }
    if (sticky(method)) return HEADERS;
    const debuggerRefusal = await this.debuggerCheck(message);
    if (debuggerRefusal) return debuggerRefusal;
    if (STREAMED.has(method)) return STREAMING;
    if (SEARCHES[method] && (await this.searched(method, params, sessionId))) return PROTECTED;
    const world = await this.selecting(method, params, sessionId);
    if (world) return world;
    const plain = this.plainRefusal(method, params, sessionId);
    if (plain) return plain;
    const unguarded = await this.guarding(method, sessionId);
    if (unguarded) return unguarded;
    if ((method === 'IO.read' || method === 'IO.close') && !this.streams.has(params.handle)) {
      return STREAM;
    }
    return this.reaching(method, params, sessionId, message);
  }

  async confirmPendingClose(message, revision) {
    if (message.method !== 'Target.closeTarget' || message.sessionId !== undefined) return false;
    const targetId = message.params.targetId;
    const nav = this.navs.get(targetId);
    const session = nav?.session;
    const open = this.opening.get(session);
    const root = open?.commit;
    const address = this.targets.get(targetId)?.reported;
    if (
      !session ||
      !root ||
      !open.guardian ||
      !ANSWERABLE.test(address) ||
      !this.sameDocumentOrdinary(address)
    )
      return false;
    const current = () =>
      this.revisions.get(targetId) === revision &&
      this.targets.get(targetId)?.reported === address &&
      this.navs.get(targetId) === nav &&
      nav.session === session &&
      this.navSessions.get(session) === nav &&
      nav.admitted &&
      !nav.held &&
      !nav.failed &&
      !nav.retired &&
      !this.retiredTargets.has(targetId) &&
      this.opening.get(session) === open &&
      this.pendingCommit.has(session) &&
      open.commit === root &&
      this.mainFrame(session) === root &&
      !this.relatedHeld(targetId) &&
      !this.pageLocked(targetId);
    if (!current()) return false;
    const [info, answer] = await Promise.all([
      this.openerInfo(targetId),
      this.call('Page.getFrameTree', {}, session, Date.now() + ANSWER_MS),
    ]);
    const frames = !answer.error && this.documentFrames(answer.result?.frameTree);
    const frame = frames?.[0];
    if (
      info?.type !== 'page' ||
      info.url !== address ||
      this.privateTarget(info) ||
      answer.sessionId !== session ||
      frame?.id !== root ||
      frame.parentId ||
      frame.unreachableUrl !== undefined ||
      frame.unreachableURL !== undefined ||
      !this.sameDocumentOrdinary(frame.url) ||
      address !== frame.url + (frame.urlFragment ?? '') ||
      frames.some((f) => this.protectedFrame(f)) ||
      (await this.confirmHeldAncestry(info)) ||
      !current()
    )
      return false;
    this.pendingCloseChecks.set(message, current);
    return true;
  }

  async reachTarget(message) {
    const { method, params = {} } = message;
    if (params.targetId === undefined) return false;
    const limit =
      method === 'Target.attachToTarget' && this.navs.get(params.targetId)?.admitted
        ? PROBE_WAIT
        : ANSWER_MS;
    const owner = method === 'Target.attachToTarget' ? { message } : undefined;
    if (owner) {
      if (!this.attachLive(owner)) return true;
      this.attachments.set(message, owner);
    }
    const revision = this.revisions.get(params.targetId);
    const guarded = await this.current(params.targetId, limit, undefined, owner, {
      metadata: this.srcdocMetadataCommand(message),
    });
    if (guarded && revision !== this.revisions.get(params.targetId)) return true;
    if (owner && !this.attachLive(owner)) return true;
    if (this.pendingTarget(params.targetId) && STRANDED.has(method))
      return guarded || !(await this.confirmPendingClose(message, revision));
    const target = this.targets.get(params.targetId);
    if (target?.type === 'tab' && !this.ordinaryTab(params.targetId)) return true;
    if (method === 'Target.attachToTarget' && !guarded)
      return this.prepareTargetAttach(params.targetId, owner, limit);
    if (!guarded) return false;
    if (this.sealedChild(this.targets.get(params.targetId)?.info)) return true;
    const proof = STRANDED.has(method) ? await this.stranded(params.targetId, message) : null;
    if (!proof) return true;
    this.recoveries.set(message, proof);
    return false;
  }

  async prepareTargetAttach(targetId, owner, limit) {
    const receipt = this.srcdocOwners.get(targetId);
    const info = this.targets.get(targetId)?.info;
    const prior = this.route === 'link' ? receipt?.opaqueDocument : undefined;
    const checked = prior?.currentDocument(info);
    await this.renew(targetId, owner);
    if (!this.attachLive(owner) || this.retiredTargets.has(targetId)) return true;
    this.touch(targetId, false, owner);
    const nav = this.navs.get(targetId);
    await nav?.ready;
    if (!checked || !this.hiddenSrcdoc(info)) return false;
    const change = this.revisions.get(targetId)?.srcdoc;
    if (
      change?.recheck !== prior.token ||
      change.guardian !== nav?.session ||
      !this.liveGuardian(nav, nav?.session) ||
      this.srcdocOwners.get(targetId) !== receipt ||
      !this.attachLive(owner)
    )
      return true;
    return (
      !(await this.readOpaqueSrcdoc(info, receipt, Date.now() + limit)) || !this.attachLive(owner)
    );
  }

  async reaching(method, params, sessionId, message) {
    if (!WINDOW_COMMANDS.has(method) && (await this.reachTarget(message))) return PROTECTED;
    const proof = this.recoveries.get(message);
    if (method === 'Target.attachToTarget') {
      if (this.finished.has(message) || !this.owns(message)) return PROTECTED;
      if (this.refusedSetups.has(params.targetId)) return UNGUARDED;
      this.touch(params.targetId, false, this.attachments.get(message));
      const nav = this.navs.get(params.targetId);
      if (nav) await nav.ready;
      if (nav?.scrub && !proof) await nav.scrub;
      if (this.linkSetupRefusalBlocks(params.targetId, nav)) {
        if (nav) nav.failed = true;
        return this.unguardedNow(params.targetId, nav);
      }
      if (nav?.failed) return this.unguardedNow(params.targetId, nav);
    }
    if (
      params.frameId !== undefined &&
      !(proof && params.frameId === this.frameRoots.get(proof.targetId) && NAVIGATES.has(method)) &&
      (await this.frame(params.frameId))
    )
      return PROTECTED;
    if (method === 'Page.navigateToHistoryEntry' && (await this.back(params, sessionId))) {
      return PROTECTED;
    }
    return this.unseen(method, params, sessionId);
  }

  async create(message) {
    if (this.finished.has(message) || !this.owns(message)) return;
    const { id, params, sessionId } = message;
    const background = params.background ?? true;
    const answer = await this.call('Target.createTarget', {
      ...params,
      background,
      url: 'about:blank',
    });
    const targetId = answer.result?.targetId;
    if (this.finished.has(message) || !this.owns(message)) return;
    if (!targetId) return this.deliver({ ...answer, id, ...(sessionId ? { sessionId } : {}) });
    if (background) kept(this.backgrounded, targetId);
    this.learn({ targetId, url: 'about:blank', type: 'page' });
    this.touch(targetId);
    const nav = this.navs.get(targetId);
    if (nav) nav.created = params.url;
    await nav.ready;
    await this.focusCreated(nav);
    if (this.finished.has(message) || !this.owns(message)) return;
    if (!nav.failed) {
      nav.admitted = true;
      this.rememberTab(targetId);
    }
    if (!nav.failed && !inherits(params.url)) {
      await this.call('Page.navigate', { url: params.url }, nav.session);
    }
    await this.attachDecided(targetId);
    if (this.finished.has(message) || !this.owns(message)) return;
    this.deliver({ id, ...(sessionId ? { sessionId } : {}), result: answer.result });
  }

  notePageUnderTab(message) {
    const { params = {}, sessionId } = message;
    if (!this.tabSessions.has(sessionId) || params.targetInfo?.type !== 'page') return;
    this.tabPages.set(sessionId, {
      targetId: params.targetInfo.targetId,
      session: params.sessionId,
      receipt: message[TAB_ACQUISITION],
    });
    if (this.pausedSessions.has(sessionId))
      void this.resumeArmed(params.targetInfo, sessionId, this.sessions.get(sessionId)?.parent);
  }

  attachmentShown(message, info) {
    this.decide(info?.targetId);
    const session = message.params?.sessionId;
    if (!this.tabSessions.has(session) && this.pausedSessions.delete(session))
      void this.call('Runtime.runIfWaitingForDebugger', {}, session);
  }

  pausedTab(sessionId) {
    this.pausedSessions.add(sessionId);
    this.after(NAV_MS, () => {
      if (this.tabPages.get(sessionId)?.session || !this.pausedSessions.delete(sessionId)) return;
      if (!this.blocked.has(sessionId))
        void this.call('Runtime.runIfWaitingForDebugger', {}, sessionId);
    });
  }

  after(ms, work) {
    const timer = setTimeout(work, ms);
    timer.unref?.();
  }

  async resumeArmed(info, sessionId, parent) {
    this.pausedSessions.add(sessionId);
    if (this.is.url(info.url) || this.is.target(info) || isHeld(info.targetId)) {
      this.after(ANSWER_MS, () => {
        if (this.pausedSessions.has(sessionId) && !this.blocked.has(sessionId))
          this.cut(sessionId, parent);
      });
      return;
    }
    let armed = true;
    if (NAV_TYPES.has(info.type)) {
      this.learn(info);
      if (this.refusedSetups.has(info.targetId)) return;
      this.touch(info.targetId, !info.url);
      const nav = this.navs.get(info.targetId);
      if (nav) armed = await this.within(nav.fetched, ANSWER_MS);
    }
    if (!this.pausedSessions.has(sessionId) || this.blocked.has(sessionId)) return;
    if (armed === false) return this.cut(sessionId, parent, false);
    this.pausedSessions.delete(sessionId);
    void this.call('Runtime.runIfWaitingForDebugger', {}, sessionId);
  }

  forgetTab(sessionId) {
    const subject = this.sessions.get(sessionId)?.targetId;
    this.cutWorkersOf(sessionId, this.dedicatedOwners.has(subject) ? undefined : subject);
    this.workerCreators.delete(sessionId);
    this.workerSubjects.delete(sessionId);
    this.workerHosts.delete(sessionId);
    this.workerVerdicts.delete(sessionId);
    this.workerStates.delete(sessionId);
    this.tabSessions.delete(sessionId);
    this.tabPages.delete(sessionId);
    const tabId = this.sessions.get(sessionId)?.targetId;
    if (this.tabTargets.get(tabId) === sessionId) this.tabTargets.delete(tabId);
  }

  async heldTab(sessionId) {
    const page = this.tabPages.get(sessionId)?.targetId;
    if (page === undefined) return false;
    const fresh = (await this.answered(this.call('Target.getTargetInfo', { targetId: page })))
      ?.result?.targetInfo;
    if (fresh?.targetId !== page) return true;
    this.learn(fresh);
    return isHeld(page) || (await this.target(page));
  }

  ordinaryTab(tabId) {
    const session = this.tabTargets.get(tabId);
    const page = this.tabPages.get(session);
    return Boolean(
      page?.session &&
        this.shown.has(page.session) &&
        !this.blocked.has(page.session) &&
        !this.blocked.has(session) &&
        !isHeld(page.targetId) &&
        !this.targets.get(page.targetId)?.guarded
    );
  }

  async tabCommand(message) {
    const { method, params = {}, sessionId } = message;
    if (!TAB_COMMANDS.has(method)) return this.refuse(message, TAB_ONLY);
    if (params.targetId !== undefined && params.targetId !== this.sessions.get(sessionId)?.targetId)
      return this.refuse(message, TAB_FOREIGN);
    if (await this.heldTab(sessionId)) {
      this.cut(sessionId, this.sessions.get(sessionId)?.parent, false);
      return this.refuse(message, PROTECTED);
    }
    if (method === 'Target.getTargetInfo' && this.tabPages.get(sessionId)?.session)
      this.freshReads.add(message);
    return this.pass(message);
  }

  notePageAutoAttach({ method, params, sessionId }) {
    if (method !== 'Target.setAutoAttach' || sessionId !== undefined) return;
    this.pageAutoAttach = params?.autoAttach === true && admits(params.filter, 'page');
  }

  decide(targetId) {
    kept(this.decided, targetId);
    for (const resolve of this.deciding.get(targetId) ?? []) resolve();
    this.deciding.delete(targetId);
  }

  attachDecided(targetId) {
    if (!this.pageAutoAttach || this.decided.has(targetId)) return undefined;
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, NAV_MS);
      timer.unref?.();
      this.deciding.set(targetId, [
        ...(this.deciding.get(targetId) ?? []),
        () => {
          clearTimeout(timer);
          resolve();
        },
      ]);
    });
  }

  async withMainWorld(message) {
    const { method, params = {}, sessionId } = message;
    if (method !== 'Runtime.evaluate' && method !== 'Runtime.callFunctionOn') return message;
    if (
      params.contextId !== undefined ||
      params.executionContextId !== undefined ||
      params.uniqueContextId !== undefined ||
      params.executionContextUniqueId !== undefined ||
      params.objectId !== undefined ||
      params.nodeId !== undefined
    ) {
      return message;
    }
    await this.queues.get(sessionId);
    const uniqueContextId = this.worlds.get(sessionId)?.main;
    if (!uniqueContextId || this.verdict([['uniques', uniqueContextId]], sessionId)) return message;
    return { ...message, params: { ...params, uniqueContextId } };
  }

  departing(message) {
    const proof = this.recoveries.get(message);
    if (proof && !this.fresh(proof)) return true;
    const targetId = this.sessions.get(message.sessionId)?.targetId ?? message.params?.targetId;
    if (message.method === 'Page.stopLoading')
      message.stopping = this.loadSnapshot(message.sessionId);
    if (
      message.method === 'Page.navigate' ||
      message.method === 'Page.reload' ||
      message.method === 'Page.navigateToHistoryEntry' ||
      message.method === 'Target.closeTarget'
    )
      this.navs.get(targetId)?.wiped?.();
    return false;
  }

  rememberFetchPattern(message, outgoing) {
    const { method, sessionId } = outgoing;
    const session = this.sessions.get(sessionId);
    if (session && method === 'Fetch.enable') {
      const patterns = outgoing.params?.patterns;
      const pattern = patterns?.[0];
      session.documentPattern = {
        command: message,
        accepted: false,
        catchAll:
          Array.isArray(patterns) &&
          patterns.length === 1 &&
          pattern &&
          Object.keys(pattern).length === 3 &&
          pattern.urlPattern === '*' &&
          pattern.resourceType === 'Document' &&
          pattern.requestStage === 'Request',
      };
    }
    if (session && method === 'Fetch.disable') delete session.documentPattern;
  }

  rememberFetchAnswer(message) {
    if (message.id === undefined) return;
    const was = this.asked.get(requestKey(message));
    const pattern = this.sessions.get(was?.sessionId)?.documentPattern;
    if (was?.method === 'Fetch.enable' && pattern?.command === was)
      pattern.accepted = !message.error;
  }

  logPassRefusal(message, reason) {
    const target = this.sessions.get(message.sessionId)?.targetId;
    this.rateLimitedWarn(
      `pass\0${target}\0${message.method}\0${reason}`,
      `the CDP guard refused a command: target ${target}, ${message.method}, ${reason}`
    );
  }

  refusePass(message, reason) {
    this.logPassRefusal(message, reason);
    return this.refuse(message);
  }

  async pass(message) {
    if (this.finished.has(message) || !this.owns(message)) return;
    this.commands.set(requestKey(message), message);
    const outgoing = narrowed(await this.withMainWorld(message), this.device);
    const { id, method, sessionId } = outgoing;
    this.notePageAutoAttach(outgoing);
    if (this.finished.has(message) || !this.owns(message)) return;
    const reason = await passGate(this, message, method, sessionId);
    if (reason) {
      this.logPassRefusal(message, reason);
      return this.refuse(message);
    }
    const gate = await this.extensionGate(method, sessionId);
    if (gate) return this.refuse(message, gate);
    if (this.turnWaits(message)) {
      const waited = await this.waitTurn(message);
      if (this.finished.has(message) || !this.owns(message)) return;
      if (waited) return this.refuse(message, waited);
    }
    const turn = this.turnRefusal(message);
    if (turn) return this.refuse(message, turn);
    if (method === 'Page.stopScreencast') {
      this.casts.delete(sessionId);
      this.privateCompositeCasts.delete(sessionId);
      this.leasedCasts.delete(sessionId);
    }
    this.noteRuntimeSubscription(method, sessionId);
    if (sessionId && method === 'Page.enable') this.pages.add(sessionId);
    if (method === 'Page.disable') this.forgetPageSubscription(this.navSessions.get(sessionId));
    if (sessionId && method === 'Page.disable' && this.shown.has(sessionId)) {
      this.pages.delete(sessionId);
      return this.deliver({ id, sessionId, result: {} });
    }
    this.rememberFetchPattern(message, outgoing);
    if (TREES.has(method)) this.treeVersions.set(message, this.documentVersion);
    this.sendOwned(message, outgoing);
  }

  noteRuntimeSubscription(method, sessionId) {
    if (sessionId && method === 'Runtime.enable') this.runtimes.add(sessionId);
    if (sessionId && method === 'Runtime.disable') {
      const session = this.sessions.get(sessionId);
      if (session) delete session.bindings;
      this.runtimes.delete(sessionId);
      this.worlds.delete(sessionId);
      this.forgetProbeSession(sessionId);
    }
  }

  recordDispatch(message) {
    const plan = this.privateCompositeReads.get(message);
    if (plan) plan.sent = true;
    if (aggregateMethods.has(message.method)) {
      const branch = this.aggregateBranches.get(this.scopeTarget(message.sessionId));
      if (branch) {
        const documents = new Set();
        for (const group of branch)
          for (const edge of group.edges.values())
            if (edge.required && edge.placed?.shared) documents.add(edge.placed.shared);
        if (documents.size) this.pendingCompositeReplies.set(message, { documents });
      }
    }
    this.asked.set(requestKey(message), message);
  }

  sendOwned(message, outgoing) {
    if (this.finished.has(message) || !this.owns(message)) return;
    if (this.heldCommand(message)) return this.refuseHeld(message);
    const entry = this.sessions.get(message.sessionId);
    if (
      this.staleClose(message) ||
      this.staleReplacementRead(message) ||
      this.srcdocCommandHidden(message) ||
      (entry?.workerOwner && this.workerAliasLost(entry)) ||
      ((message.method === 'Target.attachToTarget' || message.method === 'Target.getTargetInfo') &&
        this.revokedReceipt(message))
    )
      return this.refuse(message);
    if (
      this.aggregateDenied(message) ||
      (typeof this.privateFrames === 'function' &&
        aggregateMethods.has(message.method) &&
        this.scopes.get(this.scopeTarget(message.sessionId))?.remoteBackendOwners?.size &&
        this.unleasedRemoteOwner(message)) ||
      this.pendingSurface(message) ||
      this.hostLive(this.scopeTarget(message.sessionId)) ||
      this.sealedErrorContent(message.sessionId, message.method) ||
      this.mixedRead(outgoing) ||
      this.lockedWorld(message.sessionId, message.method)
    )
      return this.refuse(message);
    const { method, sessionId, params = {} } = outgoing;
    const selectors = typeof method === 'string' ? selected(method, params) : [];
    if (selectors.length) {
      const refusal = this.verdict(selectors, sessionId);
      if (refusal) return this.refuse(message, refusal);
      const world = this.worlds.get(sessionId);
      this.selectedWorlds.set(
        message,
        selectors.map(([kind, value]) => [kind, value, world[kind].get(value)])
      );
    }
    if (TREES.has(method) && this.treeLocked(sessionId) && !this.treeReads.has(message))
      return this.refuse(message);
    if (method === 'Page.createIsolatedWorld')
      this.worldDocuments.set(message, this.worldDocument(sessionId, params.frameId));
    if (method === 'Page.startScreencast') this.startCast(message);
    this.recordIssued(message);
    this.timeAttach(message);
    if (method === 'Target.closeTarget') this.rememberClosingPage(message);
    this.rememberBindingRequest(message);
    this.recordDispatch(message);
    if (sealable(outgoing.method)) this.pendingContent.add(message);
    if (!QUIET.has(outgoing.method)) this.changed();
    this.takeTurn(message);
    this.beginReadiness(message);
    try {
      this.connection.send(this.wire(message, outgoing));
    } catch (error) {
      if (!this.attachments.has(message)) throw error;
      this.fatalClose();
    }
    this.nudgePendingShot(message);
  }

  wire(message, outgoing) {
    const { framesLease: _, ...plain } = outgoing;
    const lease = this.leasedComposites.get(message);
    return JSON.stringify(lease ? { ...plain, framesLease: lease.claim } : plain);
  }

  unleasedRemoteOwner(message) {
    return (
      this.unplacedRemoteOwner(message.sessionId) &&
      !this.leaseHolds(this.leasedComposites.get(message))
    );
  }

  liveGuardian(nav, session) {
    return (
      !!session &&
      this.navSessions.get(session) === nav &&
      nav?.session === session &&
      nav.done &&
      !nav.held &&
      !nav.failed &&
      !nav.retired &&
      !nav.detached &&
      this.privateSessions.has(session) &&
      !this.gone.has(session) &&
      !this.detachedSessions.has(session)
    );
  }

  async childReadLocation(session, edge, deadline, current) {
    if (!current()) return;
    const reply = await this.call('Page.getFrameTree', {}, session, deadline, undefined, {
      current,
    });
    const frames = this.documentFrames(reply.result?.frameTree),
      root = frames?.[0];
    if (
      !reply.error &&
      reply.sessionId === session &&
      current() &&
      frames?.length === 1 &&
      root.id === edge.target &&
      root.parentId === edge.parentFrame &&
      root.loaderId === undefined &&
      httpLocation(root.url) &&
      this.sameDocumentOrdinary(root.url) &&
      root.securityOrigin === URL.parse(root.url)?.origin &&
      root.unreachableUrl === undefined &&
      root.unreachableURL === undefined &&
      !this.protectedFrame(root)
    )
      return documentLocation(root);
  }

  async confirmChildRead(ticket, deadline, current) {
    const { edge } = ticket;
    const url = await this.childReadLocation(edge.session, edge, deadline, current);
    if (!url || !current()) return false;
    const owner = this.watchOwner(edge.session);
    this.touch(edge.target, false, owner);
    const nav = this.navs.get(edge.target);
    if (
      !nav ||
      !(await this.within(
        nav.ready.then(() => !nav.failed),
        Math.max(0, deadline - Date.now())
      )) ||
      !current()
    )
      return false;
    const session = nav.session;
    const armed = () => this.navs.get(edge.target) === nav && this.liveGuardian(nav, session);
    if (
      session === edge.session ||
      this.sessions.has(session) ||
      !armed() ||
      (await this.childReadLocation(session, edge, deadline, current)) !== url
    )
      return false;
    const seen = this.scopes.get(edge.target)?.placementDocument;
    if (
      !seen ||
      seen.frame !== edge.target ||
      seen.url !== url ||
      seen.origin !== URL.parse(url)?.origin ||
      seen.failed !== undefined ||
      seen.loader !== undefined
    )
      return false;
    return () =>
      armed() &&
      this.scopes.get(edge.target)?.placementDocument === seen &&
      !this.linkSetupRefusalBlocks(edge.target, nav) &&
      this.frames.get(edge.target) === url &&
      this.parents.get(edge.target) === edge.parentFrame;
  }

  deferChildRead(message) {
    const { sessionId } = message,
      entry = this.sessions.get(sessionId),
      ticket = entry?.unconfirmedChild;
    if (
      message.method !== 'Runtime.evaluate' ||
      !ticket ||
      !this.unpublishedChild(sessionId, entry)
    )
      return false;
    const seal = this.errorRecord(entry.targetId);
    if (!seal || seal.loaderId !== undefined || seal.unreachableUrl !== ticket.failed) return false;
    const deadline = Date.now() + ANSWER_MS;
    const epoch = this.proofEpoch.get(entry.targetId);
    const live = () =>
      entry.unconfirmedChild === ticket &&
      this.proofEpoch.get(entry.targetId) === epoch &&
      this.unconfirmedChildCurrent(ticket, entry);
    const pinned = () =>
      live() &&
      this.unpublishedChild(sessionId, entry) &&
      this.errorRecord(entry.targetId) === seal &&
      Date.now() < deadline &&
      this.owns(message) &&
      !this.finished.has(message);
    if (!pinned()) return false;
    let confirmed;
    const checking = this.confirmChildRead(ticket, deadline, pinned).then(
      (matches) => {
        if (!matches || !pinned() || this.unsafe.has(message) || !matches()) return false;
        this.contentErrors.delete(ticket.edge.target);
        confirmed = matches;
        return true;
      },
      () => false
    );
    this.replacementReads.set(message, {
      checking,
      current: () => live() && !this.errorRecord(entry.targetId) && confirmed?.(),
    });
    return true;
  }

  deferReplacementRead(message, ticket) {
    const { method, sessionId } = message;
    const commit = ticket.replacement;
    if (method !== 'Runtime.evaluate' || !commit?.accepted || !ticket.checking) return false;
    const entry = this.sessions.get(sessionId);
    if (!entry?.published) return false;
    const { targetId } = entry;
    const nav = commit.guardian;
    const guardian = nav.session;
    const revision = this.revisions.get(targetId);
    const doc = { targetId, frameId: commit.id, loaderId: commit.loader };
    const current = () =>
      this.publishing(sessionId, targetId, entry) &&
      this.shown.has(sessionId) &&
      this.published.has(sessionId) &&
      !this.retiredTargets.has(targetId) &&
      this.navs.get(targetId) === nav &&
      nav.session === guardian &&
      this.navSessions.get(guardian) === nav &&
      nav.admitted &&
      !nav.retired &&
      !nav.failed &&
      this.proofCommits.get(targetId) === commit &&
      nav.contextCommit === commit &&
      commit.epoch === this.proofEpoch.get(targetId) &&
      this.revisions.get(targetId) === revision &&
      this.mainFrame(sessionId) === commit.id &&
      this.sameWorldDocument(sessionId, doc) &&
      !this.readiness.has(targetId) &&
      !this.pendingTarget(targetId) &&
      !this.relatedHeld(targetId);
    if (!current()) return false;
    this.replacementReads.set(message, {
      checking: ticket.checking,
      current: () => current() && !this.quarantined.has(sessionId),
    });
    return true;
  }

  staleReplacementRead(message) {
    const read = this.replacementReads.get(message);
    return read && !read.current();
  }

  unsafeAtReceipt(message) {
    const { method, sessionId } = message;
    if (sealable(method) && this.errorDocument(sessionId, method)) {
      const blank = this.navs.get(this.scopeTarget(sessionId))?.blockedBlank;
      if (blank && contentRead(method))
        this.blockedBlankReads.set(
          message,
          blank.sent && blank.owner[0] === sessionId ? blank : false
        );
      return !this.deferChildRead(message);
    }
    if (RECOVERS.has(method)) return false;
    const state = this.readiness.size && this.readiness.get(this.scopeTarget(sessionId));
    if (state && !state.done && state.sessionId === sessionId) return true;
    const ticket = this.quarantined.get(sessionId);
    return ticket && !this.deferReplacementRead(message, ticket);
  }

  beginReadiness(command) {
    const { method, sessionId, params = {} } = command;
    if (!MOVES.has(method)) return;
    const entry = this.sessions.get(sessionId);
    const target = entry?.targetId;
    const root = this.mainFrame(sessionId);
    if (!target || (params.frameId !== undefined && params.frameId !== root)) return;
    const prior = this.readiness.get(target);
    if (prior) {
      this.endReadiness(prior, false);
      this.readiness.delete(target);
    }
    if (
      method !== 'Page.navigate' ||
      !(
        this.rootSealed(sessionId) ||
        this.quarantined.has(sessionId) ||
        this.recoveries.has(command) ||
        prior?.failed
      )
    )
      return;
    const state = {
      command,
      entry,
      target,
      deadline: Date.now() + HINT_MS,
      sessionId,
      nav: this.navs.get(target),
      before: this.ownOrigins.get(root)?.loader,
      events: [],
    };
    this.readiness.set(target, state);
    if (this.historyBlankAcknowledgement(state)) {
      const { frame, loader } = state.nav.historySetup;
      state.blankExitRoot = frame;
      const seal = this.contentErrors.get(frame);
      if (seal?.loaderId === loader) state.priorRootSeal = seal;
    } else this.readinessReplies.set(command, state);
    state.timer = setTimeout(() => this.endReadiness(state, false), HINT_MS);
    state.timer.unref?.();
  }

  historyBlankAcknowledgement({ command, entry, nav }) {
    return (
      command.params.url === BLANKED &&
      this.currentHistorySetup(nav) &&
      entry.historyGuardian === nav &&
      nav.historyPageRefusal === nav.session
    );
  }

  matchesReadiness(state, frame, revision) {
    const { target, root, loader, nav, entry, sessionId, owned } = state;
    return Boolean(
      owned?.accepted &&
        loader &&
        frame?.id === root &&
        !frame.parentId &&
        frame.loaderId === loader &&
        frame.unreachableUrl === undefined &&
        !this.protectedFrame(frame) &&
        this.mainFrame(sessionId) === root &&
        this.ownOrigins.get(root)?.loader === loader &&
        owned.id === root &&
        owned.loader === loader &&
        this.framed(frame) === owned.url &&
        this.proofCommits.get(target) === owned &&
        owned.epoch === this.proofEpoch.get(target) &&
        this.readiness.get(target) === state &&
        Date.now() < state.deadline &&
        this.revisions.get(target) === revision &&
        this.publishing(sessionId, target, entry) &&
        nav &&
        this.navs.get(target) === nav &&
        this.navSessions.get(nav.session) === nav &&
        !nav.failed &&
        !nav.retired &&
        !this.relatedHeld(target) &&
        !this.pendingTarget(target) &&
        !this.rootSealed(sessionId) &&
        !this.locked(sessionId)
    );
  }

  readyToPublish(state) {
    return Boolean(
      state.verified &&
        !state.failed &&
        !this.quarantined.has(state.sessionId) &&
        this.matchesReadiness(state, state.nav?.document, state.revision)
    );
  }

  endReadiness(state, ok) {
    if (state.done) return;
    state.done = true;
    state.failed = !ok || !this.readyToPublish(state);
    clearTimeout(state.timer);
    const events = state.events.splice(0);
    if (!state.failed) {
      for (const publish of events) publish();
    } else if (this.readinessReplies.has(state.command)) this.refuse(state.command);
    state.answer?.();
    delete state.answer;
  }

  observeReadiness(state, message, was) {
    const { method, params = {}, sessionId, result } = message;
    const { nav, target, root } = state;
    if (was === state.command) {
      if (
        message.error ||
        !result ||
        result.errorText ||
        result.isDownload ||
        typeof result.frameId !== 'string' ||
        !result.frameId ||
        (root && result.frameId !== root) ||
        typeof result.loaderId !== 'string' ||
        !result.loaderId ||
        result.loaderId === state.before
      )
        return this.endReadiness(state, false);
      state.root = result.frameId;
      state.loader = result.loaderId;
    }
    if (method === 'Page.frameNavigated' && !params.frame?.parentId && nav?.session === sessionId) {
      const owned = this.proofCommits.get(target);
      if (
        !owned?.accepted ||
        !owned.id ||
        (root && owned.id !== root) ||
        owned.loader === state.before ||
        (state.owned && owned !== state.owned)
      )
        return this.endReadiness(state, false);
      state.root = owned.id;
      state.owned = owned;
    }
    if (state.owned && this.mainStart(method, params, sessionId))
      return this.endReadiness(state, false);
    if (!state.loader || !state.owned) return;
    if (state.owned.loader !== state.loader) return this.endReadiness(state, false);
    if (
      was !== state.command &&
      method !== 'Target.targetInfoChanged' &&
      method !== 'Page.frameNavigated'
    )
      return;
    const ticket =
      this.quarantined.get(state.sessionId) ??
      this.quarantine(state.sessionId, {
        params: { targetInfo: { targetId: target, url: state.owned.url } },
      });
    this.startHint(state.sessionId, ticket);
  }

  queueReadiness(message, was, task, failed) {
    const key = message.sessionId ?? was?.sessionId ?? '';
    if (!this.readiness.size) return this.queue(key, task, failed);
    const queue = () => this.queue(key, task, failed);
    const { method, params = {}, sessionId } = message;
    const target =
      method === 'Target.targetInfoChanged'
        ? params.targetInfo?.targetId
        : this.scopeTarget(sessionId);
    const state = this.readiness.get(target);
    if (!state) return queue();
    if (
      state.done &&
      method === 'Page.frameNavigated' &&
      sessionId === state.nav?.session &&
      !params.frame?.parentId &&
      params.frame?.loaderId &&
      params.frame.loaderId !== state.loader &&
      params.frame.loaderId !== state.owned?.loader &&
      params.frame.loaderId !== state.before
    ) {
      this.readiness.delete(target);
      return queue();
    }
    if (!state.done) {
      if (was === state.command && this.readinessReplies.has(was)) {
        state.answer = queue;
        return this.observeReadiness(state, message, was);
      }
      this.observeReadiness(state, message, was);
    }
    const info = method === 'Target.targetInfoChanged' && params.targetInfo?.type === 'page';
    const page =
      sessionId === state.sessionId &&
      ((method === 'Page.frameNavigated' && !params.frame?.parentId) ||
        method === 'Page.lifecycleEvent' ||
        method === 'Page.frameStoppedLoading' ||
        method === 'Page.loadEventFired' ||
        method === 'Page.domContentEventFired');
    if ((!info && !page) || (state.done && !state.failed && this.finished.has(state.command)))
      return queue();
    const loader = params.frame?.loaderId ?? params.loaderId ?? state.owned?.loader;
    const frame = params.frame?.id ?? params.frameId ?? state.owned?.id;
    const tag = { state, frame, loader };
    this.readinessEvents.set(message, tag);
    if (info) return queue();
    if (!frame || !loader) return;
    return this.holdReadyEvent(tag, queue);
  }

  readyEvent({ state, frame, loader }) {
    return frame === state.root && loader === state.loader && this.readyToPublish(state);
  }

  holdReadyEvent(tag, publish) {
    const { state } = tag;
    const checked = () => {
      if (this.readyEvent(tag)) publish();
    };
    if (state.done) return checked();
    if (state.events.length >= 32) return this.endReadiness(state, false);
    state.events.push(checked);
  }

  timeAttach(command) {
    if (!this.attachments.has(command)) return;
    const timer = setTimeout(() => this.fatalClose(), NAV_MS);
    timer.unref?.();
    this.wireAttaches.set(requestKey(command), { command, timer });
  }

  cancelWireAttach(command) {
    const wire = this.wireAttaches.get(requestKey(command));
    if (wire?.command === command) wire.cancelled = true;
  }

  noteTurn(message) {
    if (message.id !== undefined) {
      const key = requestKey(message);
      const flight = this.turnFlights.get(key);
      this.turnFlights.delete(key);
      return flight?.land(!message.error);
    }
    const { method, params = {}, sessionId } = message;
    if (method === 'Target.targetDestroyed') return forgetTurn(params.targetId);
    const detached = method === 'Target.detachedFromTarget';
    const nav = this.navSessions.get(detached ? params.sessionId : sessionId);
    if (!nav?.dialog) return;
    if (detached || method === 'Inspector.targetCrashed')
      nav.dialog = { known: false, open: 0, mark: serial };
    else this.navDialog(method, params, nav);
  }

  mainStart(method, params, sessionId) {
    const main = this.mainFrame(sessionId);
    return (
      MAIN_STARTS.has(method) &&
      (main === undefined || params.frameId === main) &&
      !SAME_DOCUMENT.has(params.navigationType) &&
      (params.disposition ?? 'currentTab') === 'currentTab'
    );
  }

  navDialog(method, params, nav) {
    const state = nav.dialog;
    if (method === 'Page.javascriptDialogOpening') {
      const turn = tabTurn(nav.targetId);
      const leaving = params.type === 'beforeunload';
      Object.assign(state, { known: true, discarded: false });
      state.open += 1;
      state.record = {
        params,
        opened: this.clock,
        serial: turn.serial,
        before: leaving ? new Set(turn.flying) : undefined,
        leaving,
        stale: !leaving && turn.flying.size > 0,
      };
      return;
    }
    if (method === 'Page.javascriptDialogClosed') {
      if (state.record?.leaving && params.result === false) state.loading = undefined;
      if (state.open) state.discarded = false;
      state.known = true;
      state.open = Math.max(0, state.open - 1);
      if (!state.open) state.record = undefined;
      return;
    }
    if (this.mainStart(method, params, nav.session)) {
      if (!state.record?.leaving)
        Object.assign(state, { open: 0, record: undefined, discarded: true });
      Object.assign(state, { known: true, loading: Date.now() });
      return;
    }
    if (method === 'Page.frameNavigated' && params.frame && !params.frame.parentId)
      Object.assign(state, { known: true, loading: undefined });
    if (method === 'Page.frameStoppedLoading' && params.frameId === this.mainFrame(nav.session))
      state.loading = undefined;
  }

  dialogBefore({ method, sessionId }) {
    if (method !== 'Page.handleJavaScriptDialog') return undefined;
    return this.navs.get(this.scopeTarget(sessionId))?.dialog?.record?.before;
  }

  dialogProtected(sessionId, targetId, record) {
    const params = record?.params;
    return Boolean(
      isHeld(targetId) ||
        this.settled.get(sessionId)?.protected ||
        this.pendingCommit.has(sessionId) ||
        this.pendingTarget(targetId) ||
        this.is.url(this.targets.get(targetId)?.url) ||
        this.errorDocument(sessionId, 'Page.handleJavaScriptDialog') ||
        (params &&
          (this.is.url(params.url) ||
            !DIALOG_OWNER.test(params.url ?? '') ||
            this.eventError({ method: 'Page.javascriptDialogOpening', sessionId, params })))
    );
  }

  dialogRefusal(message) {
    const { sessionId } = message;
    const targetId = this.scopeTarget(sessionId);
    const state = this.navs.get(targetId)?.dialog;
    if (this.dialogProtected(sessionId, targetId, state?.record)) return PROTECTED;
    const turn = tabTurn(targetId);
    if (!state?.known) {
      const landed = turn.landed > (state?.mark ?? Infinity) && Date.now() - turn.landedAt < NAV_MS;
      return others(turn).length || landed ? DIALOG_GONE : null;
    }
    const { record } = state;
    if (Date.now() - (state.loading ?? -Infinity) < NAV_MS && !record?.leaving) return DIALOG_GONE;
    if (!record) return state.discarded ? DIALOG_GONE : DIALOG_UNSEEN;
    if (state.open !== 1) return DIALOG_UNSEEN;
    if (
      record.opened >= (this.arrivals.get(message) ?? 0) ||
      record.stale ||
      others(turn, record.before).length ||
      turn.landed > record.serial
    )
      return DIALOG_GONE;
    return null;
  }

  turnTarget({ method, params, sessionId }) {
    if (sessionId !== undefined)
      return method === 'Page.handleJavaScriptDialog' || MOVES.has(method)
        ? this.scopeTarget(sessionId)
        : undefined;
    return MOVES.has(method) && typeof params?.targetId === 'string' ? params.targetId : undefined;
  }

  turnWaits(message) {
    const tab = this.turnTarget(message);
    if (tab === undefined) return false;
    return message.method === 'Page.handleJavaScriptDialog' || this.turnBusy(tab);
  }

  async waitTurn(message) {
    const tab = this.turnTarget(message);
    const before = this.dialogBefore(message);
    if (this.turnBusy(tab, before)) await quietTurn(tab, TURN_MS, before);
    if (message.method !== 'Page.handleJavaScriptDialog') return null;
    const fresh = await this.within(
      this.current(tab).catch(() => true),
      ANSWER_MS
    );
    return fresh === false ? null : PROTECTED;
  }

  turnBusy(targetId, except) {
    return targetId !== undefined && others(tabTurn(targetId), except).length > 0;
  }

  turnRefusal(message) {
    if (message.method !== 'Page.handleJavaScriptDialog') return null;
    return this.turnTarget(message) === undefined ? null : this.dialogRefusal(message);
  }

  takeTurn(message) {
    const targetId = this.turnTarget(message);
    if (targetId === undefined) return;
    const kind = message.method === 'Page.handleJavaScriptDialog' ? 'answer' : 'move';
    this.flyTurn(targetId, kind, requestKey(message));
  }

  flyTurn(targetId, kind, key) {
    const flight = fly(targetId, kind);
    this.turnFlights.set(key, flight);
    if (kind === 'answer') this.holdDocuments(targetId, flight);
    return flight;
  }

  holdDocuments(targetId, flight) {
    const hold = this.documentHolds.get(targetId) ?? { count: 0, waiting: [] };
    hold.count += 1;
    this.documentHolds.set(targetId, hold);
    void flight.landed.then(() => {
      hold.count -= 1;
      if (hold.count > 0) return;
      this.documentHolds.delete(targetId);
      for (const go of hold.waiting) go();
    });
  }

  afterAnswers(targetId, go) {
    const hold = this.documentHolds.get(targetId);
    if (hold) hold.waiting.push(go);
    else go();
  }

  landTurns() {
    for (const flight of this.turnFlights.values()) flight.land();
    this.turnFlights.clear();
  }

  commitScope(targetId) {
    const seen = new Set();
    let id = targetId;
    while (id && !seen.has(id)) {
      seen.add(id);
      this.scope(id).committed = true;
      id = this.scopes.get(id).parent;
    }
  }

  sameDocumentOrdinary(url) {
    return typeof url === 'string' && ORDINARY.test(url) && URL.canParse(url) && !this.is.url(url);
  }

  refuseScopedCommands(targetId) {
    for (const message of new Set([...this.asked.values(), ...this.answering])) {
      if (
        this.scopeTarget(message.sessionId) === targetId &&
        this.scopedRead(message.method, message.sessionId) &&
        !this.blankAdmission(message)
      ) {
        message.locked = true;
        this.refuse(message);
      }
    }
  }

  reviseDebuggerLease(targetId, method, params = {}) {
    if (
      ![
        'Page.frameAttached',
        'Page.frameDetached',
        'Page.frameNavigated',
        'Page.navigatedWithinDocument',
      ].includes(method)
    )
      return;
    const scope = this.scope(targetId);
    const sameDocument = method === 'Page.navigatedWithinDocument';
    if (!sameDocument) {
      scope.privatePlaced = false;
      this.invalidateParentPlacement(targetId);
    }
    const lease = this.debuggerLeases.get(targetId);
    if (
      method === 'Page.frameNavigated' &&
      !params.frame?.parentId &&
      params.frame?.loaderId !== lease?.loader
    ) {
      clearTimeout(lease?.timer);
      this.debuggerLeases.delete(targetId);
      return;
    }
    if (sameDocument) {
      this.refuseScopedCommands(targetId);
      const url = params.url;
      const frameId = params.frameId;
      if (typeof frameId === 'string' && frameId && typeof url === 'string' && url)
        this.frames.set(frameId, url);
      if (!this.sameDocumentOrdinary(url) || this.debuggerLocked(targetId)) {
        if (lease && lease.state !== 'revoked') this.setDebuggerLease(targetId, 'suspended');
        this.refresh(targetId);
        return;
      }
      if (lease && lease.state !== 'revoked') this.setDebuggerLease(targetId, 'placed');
      return;
    }
    if (!lease || lease.state === 'revoked') return;
    this.setDebuggerLease(targetId, 'suspended');
  }

  childPlacementGeneration(target, { method, params }) {
    if (!this.aggregateByChild.has(target)) return;
    if (
      method === 'Runtime.executionContextCreated' &&
      !this.is.contextOrigin(params?.context?.origin)
    )
      return this.placementGeneration(target);
    if (method === 'Target.targetInfoChanged') {
      const info = params.targetInfo;
      const before = this.hints.get(target)?.params.targetInfo ?? this.targets.get(target)?.info;
      if (this.onlySkippableTargetChange(before, info) && !this.privateTarget(info))
        return this.placementGeneration(target);
    }
    return {};
  }

  pictureParentTitle(target, { id, method, sessionId, params }, previous) {
    if (
      !previous ||
      !this.aggregateParents.has(target) ||
      method !== 'Target.targetInfoChanged' ||
      id !== undefined ||
      sessionId !== undefined
    )
      return;
    const info = params?.targetInfo;
    const before = this.hints.get(target)?.params.targetInfo ?? this.targets.get(target)?.info;
    if (
      info?.type === 'page' &&
      info.targetId === target &&
      typeof before?.title === 'string' &&
      typeof info.title === 'string' &&
      info.title !== before.title &&
      httpLocation(info.url) &&
      this.sameDocumentOrdinary(info.url) &&
      this.onlySkippableTargetChange(before, info)
    )
      return previous.token;
  }

  blankTitleUpdate({ method, params }) {
    const info = params?.targetInfo;
    if (
      method !== 'Target.targetInfoChanged' ||
      info?.type !== 'page' ||
      info.url !== 'about:blank' ||
      info.title !== info.url
    )
      return undefined;
    const before = this.hints.get(info.targetId)?.params.targetInfo;
    return !before || this.onlySkippableTargetChange(before, info) ? info : undefined;
  }

  sameAttachedTargetInfo(before, after) {
    return (
      before &&
      after &&
      before.title === after.title &&
      this.onlySkippableTargetChange({ ...before, attached: after.attached }, after)
    );
  }

  srcdocRevision(targetId, { method, params, sessionId }, previous) {
    if (!this.srcdocOwners.has(targetId)) return;
    if (
      method === 'Target.detachedFromTarget' ||
      ((method === 'Target.attachedToTarget' || method === 'Target.targetInfoChanged') &&
        this.sameAttachedTargetInfo(this.targets.get(targetId)?.info, params?.targetInfo))
    )
      return previous?.srcdoc;
    if (method === 'Page.frameNavigated' && this.route === 'link') {
      const prior = this.srcdocOwners.get(targetId)?.opaqueDocument;
      const guardian = this.navSessions.get(sessionId);
      const frame = params?.frame;
      if (
        prior &&
        prior.generation === previous?.srcdoc &&
        guardian &&
        !guardian.done &&
        guardian === this.navs.get(targetId) &&
        guardian.session === sessionId &&
        frame?.id === targetId &&
        frame.parentId === prior.parent &&
        frame.loaderId === prior.loader &&
        documentLocation(frame) === prior.url &&
        opaqueSrcdoc(frame) &&
        frame.unreachableUrl === undefined &&
        frame.unreachableURL === undefined
      )
        return { recheck: prior.token, guardian: sessionId };
    }
    return {};
  }

  notePrivateProofAttach(message, before, next) {
    if (
      !this.pendingAttachments.size ||
      message.method !== 'Target.attachedToTarget' ||
      message.sessionId !== undefined ||
      message.id !== undefined
    )
      return;
    const { targetInfo, sessionId, waitingForDebugger } = message.params ?? {};
    if (
      targetInfo?.type !== 'page' ||
      targetInfo.attached !== true ||
      waitingForDebugger !== false ||
      typeof sessionId !== 'string' ||
      !sessionId
    )
      return;
    for (const { targetId, proof } of this.pendingAttachments) {
      if (
        proof &&
        !proof.next &&
        targetId === targetInfo.targetId &&
        proof.revision === before &&
        this.sameAttachedTargetInfo(proof.info, targetInfo)
      )
        Object.assign(proof, { session: sessionId, next });
    }
  }

  invalidatePrivatePageRead({ id, method, sessionId }) {
    if (
      this.route !== 'extension' ||
      !this.pendingAttachments.size ||
      id !== undefined ||
      !sessionId ||
      !(
        NAVIGATED.has(method) ||
        STRUCTURE.has(method) ||
        method === 'Page.documentOpened' ||
        method?.startsWith('Inspector.')
      )
    )
      return;
    for (const { proof } of this.pendingAttachments)
      if (proof?.session === sessionId) proof.changed = true;
  }

  receiveNavigation(message) {
    this.invalidatePrivatePageRead(message);
    const committed = this.noteNavigation(message.sessionId, message.method, message.params);
    const targetId =
      message.params?.targetInfo?.targetId ??
      message.params?.targetId ??
      this.scopeTarget(message.sessionId);
    if (
      targetId &&
      (message.method?.startsWith('Target.target') ||
        NAVIGATED.has(message.method) ||
        STRUCTURE.has(message.method) ||
        ((this.aggregateByChild.has(targetId) || this.srcdocOwners.has(targetId)) &&
          message.method === 'Page.documentOpened'))
    ) {
      const placement = this.childPlacementGeneration(targetId, message);
      const prev = this.revisions.get(targetId);
      const sameLocation =
        message.method === 'Page.navigatedWithinDocument' &&
        this.aggregateByChild.has(targetId) &&
        this.frameRoots.get(targetId) === message.params?.frameId &&
        this.frames.get(message.params.frameId) === message.params.url &&
        this.sameDocumentOrdinary(message.params.url);
      this.revisions.set(targetId, {
        placement,
        srcdoc: this.srcdocRevision(targetId, message, prev),
        replyPlacement:
          placement === prev?.placement || sameLocation ? prev?.replyPlacement : placement,
        token: Symbol(),
        previous: this.revisions.get(targetId)?.token,
        parentTitleFrom: this.pictureParentTitle(targetId, message, prev),
        blankTitle: this.blankTitleUpdate(message),
        event:
          STRUCTURE.has(message.method) || NAVIGATED.has(message.method)
            ? message.method
            : 'target',
      });
      this.notePrivateProofAttach(message, prev, this.revisions.get(targetId));
    }
    if (targetId) this.reviseDebuggerLease(targetId, message.method, message.params);
    if (message.method !== 'Page.frameNavigated' || !message.params?.frame) return;
    const { frame } = message.params;
    const nav = this.navs.get(targetId);
    if (nav && !frame.parentId) {
      this.blockedBlankFrame(nav, frame, message.sessionId);
      if (this.navSessions.get(message.sessionId) === nav)
        this.acceptContextCommit(nav, frame, committed?.has(message.sessionId));
      nav.document = frame;
    }
    if (targetId && this.frameLive(frame)) this.commitScope(targetId);
    this.refreshHint(message, committed);
  }

  acceptContextCommit(nav, frame, committed) {
    delete nav.contextCommit;
    if (
      committed &&
      typeof frame.id === 'string' &&
      frame.id &&
      !this.protectedFrame(frame) &&
      !this.unsafeUrl(frame.url) &&
      !inherits(frame.url) &&
      frame.unreachableUrl === undefined
    ) {
      const owned = this.proofCommits.get(nav.targetId);
      if (owned?.url === `${frame.url}${frame.urlFragment ?? ''}`) {
        owned.accepted = true;
        nav.contextCommit = owned;
      }
    }
  }

  completeStopping(message) {
    const stopping = this.asked.get(requestKey(message));
    if (
      stopping?.method === 'Page.stopLoading' &&
      !message.error &&
      stopping.stopping?.length &&
      stopping.stopping.every(
        ([id, open]) => this.opening.get(id) === open || (!this.opening.has(id) && open.stopped)
      )
    ) {
      this.settleLoad(stopping.stopping, true);
      if (
        stopping.stopping.every(
          ([, open]) => open.url && !open.url.startsWith('chrome-error:') && !this.is.url(open.url)
        )
      )
        this.navs.get(this.scopeTarget(stopping.sessionId))?.wiped?.();
    }
  }

  debuggerEventHeld(message) {
    if (
      !message.method?.startsWith('Debugger.') ||
      message.id !== undefined ||
      (!['suspended', 'revoked'].includes(
        this.debuggerLeases.get(this.scopeTarget(message.sessionId))?.state
      ) &&
        !this.hidden(message.sessionId))
    )
      return false;
    if (message.method === 'Debugger.paused')
      void this.call('Debugger.resume', {}, message.sessionId);
    return true;
  }

  releasePendingDocument(message) {
    const { method, sessionId, params = {} } = message;
    const targetId = this.sessions.get(sessionId)?.targetId;
    const root = this.mainFrame(sessionId);
    if (
      method !== 'Fetch.requestPaused' ||
      params.resourceType !== 'Document' ||
      params.responseStatusCode !== undefined ||
      params.responseErrorReason !== undefined ||
      !targetId ||
      !root ||
      params.frameId === root ||
      !this.parents.has(params.frameId) ||
      this.privateSessions.has(sessionId) ||
      !this.sessions.get(sessionId)?.documentPattern?.accepted ||
      !this.sessions.get(sessionId)?.documentPattern?.catchAll ||
      ![...(this.contextChecks.get(sessionId)?.values() ?? [])].some((record) => !record.done)
    )
      return false;
    const url = params.request?.url;
    if (ORDINARY.test(url ?? '') && !this.unsafeUrl(url) && !this.is.url(url)) {
      this.release(message);
    } else {
      void this.failDocument(params, sessionId, targetId);
      this.failed(targetId, params);
    }
    return true;
  }

  noteListedEvent(message) {
    if (message.id === undefined) this.listedEvents++;
  }

  detachReceived(sessionId) {
    this.cancelBlockedBlankSession(sessionId);
    this.sessions.get(sessionId)?.popupNotice?.wake?.(false);
    const state = this.readiness.get(this.scopeTarget(sessionId));
    if (state && (state.sessionId === sessionId || state.nav?.session === sessionId)) {
      this.endReadiness(state, false);
      this.readiness.delete(state.target);
    }
    this.quarantined.delete(sessionId);
    this.blocked.add(sessionId);
    this.revokeWorkerOwner(sessionId);
    void this.finishWatch(sessionId);
    this.workerSlots.delete(sessionId);
    this.contextChecks.delete(sessionId);
    this.detachedSessions.add(sessionId);
    this.discardPending(sessionId);
  }

  consumeWireReply(key, wire, message) {
    if (wire.answered) return true;
    wire.answered = true;
    clearTimeout(wire.timer);
    const session = message.result?.sessionId;
    if (!message.error && !(typeof session === 'string' && session)) {
      this.fatalClose();
      return true;
    }
    if (!wire.cancelled) return false;
    this.asked.delete(key);
    void this.finishWireAttach(key, wire, session).then(() => this.finishAnswer(key, wire.command));
    return true;
  }

  async finishWireAttach(key, wire, session) {
    if (wire.cancelled && session && !this.closed && !this.published.has(session)) {
      kept(this.gone, session);
      await this.detachPrivate(session);
      if (this.shown.has(session))
        this.undoAdmission(session, wire.command.params.targetId, this.sessions.get(session));
      this.sessions.delete(session);
      this.shown.delete(session);
      this.watching.delete(session);
      this.workerSubjects.delete(session);
    }
    if (this.wireAttaches.get(key) === wire) this.wireAttaches.delete(key);
  }

  rememberClosingPage(command) {
    const targetId = command.params?.targetId,
      nav = this.navs.get(targetId);
    if (
      command.id === undefined ||
      command.sessionId !== undefined ||
      this.targets.get(targetId)?.type !== 'page' ||
      !nav?.session ||
      !nav.done ||
      nav.failed ||
      nav.retired ||
      this.navSessions.get(nav.session) !== nav ||
      !this.privateSessions.has(nav.session)
    )
      return;
    const prior = this.closingPages.get(targetId);
    if (prior) this.forgetClosingPage(prior);
    const { promise, resolve } = Promise.withResolvers();
    const ticket = { targetId, nav, session: nav.session, command, promise, resolve };
    this.closingPages.set(targetId, ticket);
    ticket.timer = setTimeout(() => this.forgetClosingPage(ticket), NAV_MS);
    ticket.timer.unref?.();
  }

  forgetClosingPage(ticket) {
    if (this.closingPages.get(ticket.targetId) !== ticket) return;
    clearTimeout(ticket.timer);
    this.closingPages.delete(ticket.targetId);
    ticket.resolve(false);
  }

  closingPageEvent({ method, sessionId, params = {} }) {
    if (!this.closingPages.size) return;
    if (method === 'Target.attachedToTarget' || method === 'Target.targetCreated') {
      for (const t of this.closingPages.values())
        if (params.sessionId === t.session || params.targetInfo?.targetId === t.targetId)
          this.forgetClosingPage(t);
    }
    if (method !== 'Target.targetDestroyed' || sessionId !== undefined) return;
    const ticket = this.closingPages.get(params.targetId);
    if (
      ticket &&
      this.navs.get(ticket.targetId) === ticket.nav &&
      !ticket.nav.retired &&
      this.navSessions.get(ticket.session) === ticket.nav &&
      ticket.nav.session === ticket.session
    )
      ticket.destroyed = true;
  }

  async closedGuardian(ticket, session) {
    if (
      !ticket.destroyed ||
      session !== ticket.session ||
      !ticket.nav.retired ||
      this.closingPages.get(ticket.targetId) !== ticket
    )
      return false;
    const confirmed = await this.answered(ticket.promise);
    return (
      confirmed === true &&
      !this.closed &&
      this.closingPages.get(ticket.targetId) === ticket &&
      this.retiredTargets.has(ticket.targetId) &&
      ticket.nav.session === session &&
      !this.navSessions.has(session) &&
      (!this.navs.has(ticket.targetId) || this.navs.get(ticket.targetId) === ticket.nav)
    );
  }

  namedWorkerReply(was, session) {
    const receipt = this.workerReceipts.get(was);
    if (receipt && this.targets.get(receipt.target)?.type === 'worker') {
      receipt.freshSlot = !this.workerSlots.has(session) && !this.sessions.has(session);
      receipt.slot = this.workerSlot(session, receipt.target);
      if (!receipt.slot) return;
      receipt.slot.named = true;
    }
    this.workerSubjects.set(session, was.params.targetId);
  }

  receivedEvidence(message, was) {
    if ((message.method ?? was?.method)?.startsWith('Target.'))
      this.recordWorkerMetadata(message, was);
    if (was?.method === 'Target.closeTarget') {
      const ticket = this.closingPages.get(was.params?.targetId);
      if (ticket?.command === was) {
        if (message.error || message.result?.success !== true) this.forgetClosingPage(ticket);
        else ticket.resolve(true);
      }
    }
    if (
      was?.method === 'Target.attachToTarget' &&
      message.result?.sessionId &&
      WORKER_TYPES.has(this.targets.get(was.params.targetId)?.type)
    )
      this.namedWorkerReply(was, message.result.sessionId);
    const tree = this.treeReads.get(was);
    if (
      TREES.has(was?.method) &&
      (!tree || tree.bare?.size) &&
      message.result?.frameTree &&
      !this.observeDocuments(
        this.scopeTarget(was.sessionId),
        message.result.frameTree,
        this.treeVersions.get(was),
        was.method === 'Page.getResourceTree' ? 'resourceTree' : 'frameTree'
      )
    )
      this.refuse(was);
  }

  noteTargetRemoval(message, targetId) {
    const published = this.publishedInfo.get(targetId)?.info;
    const info =
      this.hints.get(targetId)?.params.targetInfo ?? this.targets.get(targetId)?.info ?? published;
    if (this.needsEmbeddingOwner(info) && (!published || this.hiddenSrcdoc(info)))
      this.hiddenTargetRemovals.add(message);
    if (!WORKER_TYPES.has(info?.type)) return;
    const worker = this.workerFor(targetId);
    if (
      published?.type !== info.type ||
      this.privateWorker(targetId, info) ||
      (worker !== undefined && !(this.shown.has(worker) && this.workerOpen(worker))) ||
      this.workerAuthority(targetId).denied
    )
      this.hiddenTargetRemovals.add(message);
  }

  destroyed(message) {
    const targetId = message.params?.targetId;
    this.noteTargetRemoval(message, targetId);
    this.srcdocOwners.delete(targetId);
    for (const [id, entry] of this.sessions)
      if (entry.targetId === targetId) this.revokeWorkerOwner(id);
    for (const [id, slot] of this.workerSlots)
      if (slot.target === targetId) this.workerSlots.delete(id);
    this.dedicatedOwners.delete(targetId);
    const recovery = this.readiness.get(targetId);
    if (recovery) this.endReadiness(recovery, false);
    this.readiness.delete(targetId);
    this.refusedSetups.delete(targetId);
    this.reloadCandidates.delete(targetId);
    this.documentVersion++;
    this.retireProof(targetId);
    for (const command of this.attachments.keys())
      if (command.params.targetId === targetId) {
        this.cancelWireAttach(command);
        this.refuse(command);
      }
    forgetFlight(targetId);
    this.historyEntries.delete(targetId);
    this.hostDocuments.delete(targetId);
    this.tabs.delete(targetId);
    this.hints.delete(targetId);
    this.publishedInfo.delete(targetId);
    for (const [id, entry] of this.sessions)
      if (entry.targetId === targetId && this.quarantined.has(id)) this.cut(id);
  }

  interruptPlacedRemoval() {
    const interrupted = this.removalTurn;
    if (interrupted) this.removalTurn = undefined;
    return interrupted;
  }

  receivePlacedRemoval(message, interrupted) {
    if (
      this.removalKeys &&
      (message.method === 'Page.documentOpened' ||
        message.method === 'Inspector.detached' ||
        message.method === 'Inspector.targetCrashed' ||
        message.method === 'Target.targetCrashed')
    ) {
      const targetId = message.params?.targetId ?? this.scopeTarget(message.sessionId);
      this.forgetPageSubscription(this.navs.get(targetId));
    }
    let removal;
    if (this.removalKeys && message.method === 'Page.frameDetached') {
      if (!interrupted) removal = this.placedRemoval(message);
      const frameKey = 'frame:' + message.params?.frameId;
      if (this.removalKeys?.has(frameKey)) this.removalKeys.set(frameKey, null);
    }
    return removal;
  }

  castLeased({ method, sessionId }) {
    return method === 'Page.screencastFrame' && this.leaseHolds(this.leasedCasts.get(sessionId));
  }

  tracksGoneChild() {
    return this.releasesGoneChild() || this.framesLease;
  }

  loseLeasedCast({ method, sessionId }) {
    if (method !== LEASE_LOST || !this.leasedCasts.has(sessionId)) return;
    this.casts.delete(sessionId);
    this.privateCompositeCasts.delete(sessionId);
    this.leasedCasts.delete(sessionId);
  }

  receiveAggregateLifetime(message) {
    this.loseLeasedCast(message);
    if (aggregateEvents.has(message.method)) {
      this.aggregateArrivals.set(
        message,
        this.scopes.get(this.scopeTarget(message.sessionId))?.aggregateVersion
      );
      if (
        this.aggregateBlocked(
          message.sessionId,
          message.method === 'Page.screencastFrame' &&
            this.privateCompositeCasts.get(message.sessionId),
          false,
          undefined,
          this.castLeased(message)
        )
      )
        this.aggregateTaint.add(message);
    }
    if (message.method === 'Target.targetDestroyed') {
      for (const edge of [...(this.aggregateByChild.get(message.params?.targetId) ?? [])])
        this.endAggregateEdge(edge, true);
    }
    if (
      message.method === 'Page.frameDetached' &&
      message.id === undefined &&
      message.params?.reason !== 'swap' &&
      this.tracksGoneChild()
    ) {
      for (const edge of [...(this.aggregateByChild.get(message.params?.frameId) ?? [])])
        this.endAggregateEdge(edge, true);
    }
    if (message.method === 'Target.detachedFromTarget' && message.id === undefined) {
      const group = this.aggregateParents.get(this.scopeTarget(message.sessionId));
      if (group)
        for (const edge of group.edges.values()) {
          if (edge.outer === message.sessionId && edge.session === message.params?.sessionId)
            this.endAggregateEdge(edge, false, message.params.targetId);
        }
    }
  }

  updateFrameLinks(message) {
    if (
      message.method === 'Page.frameAttached' &&
      message.params?.frameId &&
      message.params.parentFrameId
    ) {
      this.parents.set(message.params.frameId, message.params.parentFrameId);
      this.taintContent();
    }
    if (message.method === 'Page.frameDetached' && message.params?.reason === 'remove') {
      this.documentVersion++;
      this.forgetDocument(this.scopeTarget(message.sessionId), message.params.frameId);
      this.ownOrigins.delete(message.params.frameId);
      this.contentErrors.delete(message.params.frameId);
      this.failedOriginReads.delete(message.params.frameId);
      this.retireProof(message.params.frameId);
      this.rememberUnsafe(message);
      this.blankErrors.delete(message.params.frameId);
      this.errorFrames.delete(message.params.frameId);
      this.errorUrls.delete(message.params.frameId);
      this.errorUrlLoaders.delete(message.params.frameId);
      this.replacedLoaders.delete(message.params.frameId);
      this.parents.delete(message.params.frameId);
    }
  }

  notePlacement(message, stamp) {
    if (!this.placement || !stamp) return;
    const record = this.subscriptionProof.get(this.scopeTarget(message.sessionId));
    if (
      record?.childProof?.opened &&
      stamp.framesRevision !== record.childProof.opened.framesRevision
    )
      delete record.childProof;
  }

  received(text, eligible, tabReceipt, stamp, original) {
    const message = parse(text);
    this.native?.receive(message, eligible);
    this.notePlacement(message, stamp);
    this.noteSrcdocRelease(message);
    if (
      typeof eligible === 'function' &&
      message.method === 'Target.attachedToTarget' &&
      message.sessionId === undefined &&
      message.params?.targetInfo?.type === 'page'
    ) {
      const nav = this.navs.get(message.params.targetInfo.targetId);
      this.inventoryNotices.set(message, { eligible, nav, document: nav?.inventoryDocument });
    }
    const interrupted = this.interruptPlacedRemoval();
    const frame = message.params?.frame;
    if (message.method === 'Page.frameNavigated' && this.obsoleteFrame(frame)) return;
    const removal = this.receivePlacedRemoval(message, interrupted);
    this.receiveAggregateLifetime(message);
    this.noteTurn(message);
    this.closingPageEvent(message);
    this.noteTargetMove(message);
    this.noteDocument(message);
    this.noteListedEvent(message);
    this.noteCookieSite(message);
    this.stamp(message);
    this.rememberFetchAnswer(message);
    this.loadingEvent(message);
    this.completeStopping(message);
    this.noteSubscription(message, stamp, original);
    const notice = this.receiveAttachment(message, tabReceipt);
    this.receiveFrame(message);
    this.receiveNavigation(message);
    this.receiveContext(message);
    this.signalProof(message);
    if (message.method === 'Target.targetCreated' || message.method === 'Target.targetInfoChanged')
      this.receiveHint(message);
    if (message.method === 'Target.targetDestroyed') this.destroyed(message);
    this.updateFrameLinks(message);
    this.rememberUnsafe(message);
    if (STRUCTURE.has(message.method)) this.scopeEvent(message);
    this.rememberMixedEvent(message);
    if (removal) this.finishPlacedRemoval(removal);
    return this.dispatchReceived(message, notice);
  }

  dispatchReceived(message, notice) {
    if (this.releasePendingDocument(message)) return;
    if (this.debuggerEventHeld(message)) return;
    if (this.internal.has(message.id)) {
      const resolve = this.internal.get(message.id);
      this.internal.delete(message.id);
      return resolve(message);
    }
    if (message.method === 'Target.detachedFromTarget' && message.params?.sessionId)
      this.detachReceived(message.params.sessionId);
    const key = requestKey(message);
    if (message.id !== undefined && !this.asked.has(key)) return;
    const was = message.id === undefined ? undefined : this.asked.get(key);
    const wire = was && this.wireAttaches.get(key);
    if (wire && this.consumeWireReply(key, wire, message)) return;
    this.receivedEvidence(message, was);
    this.receiveBinding(message, was);
    const revision = this.revisions.get(this.scopeTarget(message.sessionId));
    this.queueReadiness(
      message,
      was,
      async () => {
        if (this.asked.get(key) === was) this.asked.delete(key);
        if (message.id === undefined) {
          if (
            message.method?.startsWith('Debugger.') &&
            !(await this.debuggerEventReady(message, revision))
          )
            return;
          return notice ? this.dispatchIframeNotice(message, notice) : this.event(message);
        }
        this.answering.add(was);
        try {
          if (!wire?.cancelled) await this.answer(message, was);
        } finally {
          if (wire) await this.finishWireAttach(key, wire, message.result?.sessionId);
          this.answering.delete(was);
          this.blankReads.delete(key);
          this.finishAnswer(key, was);
        }
      },
      (error) => {
        console.warn(`the CDP guard dropped a message: ${error.message}`);
        if (was) this.refuse(was, FAILED);
      }
    );
  }

  finishAnswer(key, was) {
    if (this.finished.has(was) && this.callerIds.get(key) === was) {
      this.callerIds.delete(key);
      this.moved.delete(key);
      this.shots.delete(key);
    }
  }

  rememberMixedEvent(message) {
    if (
      message.method &&
      !this.navSessions.has(message.sessionId) &&
      !this.placements.has(message.sessionId) &&
      this.mixedEventBlocked(message)
    )
      this.mixedEvents.add(message);
  }

  stamp(message) {
    if (
      message.params?.targetInfo ||
      message.result?.targetInfo ||
      Array.isArray(message.result?.targetInfos)
    )
      this.infoOrder.set(message, ++this.infoClock);
    if (message.id === undefined) this.changed();
  }

  changed() {
    this.changes += 1;
    this.probes.clear();
  }

  shareable(hit) {
    return hit.changes === this.changes && Date.now() - hit.at <= SHARE_MS;
  }

  async reuse(key, arrived, run) {
    const hit = this.probes.get(key);
    if (arrived !== undefined && hit && hit.started > arrived && this.shareable(hit)) {
      const value = await hit.work.catch(() => null);
      if (value && this.shareable(hit)) return value;
    }
    const entry = { started: ++this.clock, changes: this.changes, at: Date.now() };
    entry.work = run();
    this.probes.set(key, entry);
    return entry.work;
  }

  queue(key, task, failed) {
    const next = (this.queues.get(key) ?? Promise.resolve()).then(task).catch(failed);
    this.queues.set(key, next);
    void next.then(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
  }

  standIn(message) {
    if (this.finished.has(message)) return;
    const { id, sessionId } = message;
    const key = requestKey(message);
    const release = this.asked.get(key) !== message && !this.answering.has(message);
    const result = TREES.has(message.method)
      ? { frameTree: { frame: { id: '0', url: ERROR_PAGE, securityOrigin: '://' } } }
      : {
          currentIndex: 0,
          entries: [{ id: 0, url: ERROR_PAGE, userTypedURL: ERROR_PAGE, title: '' }],
        };
    this.deliver({ id, sessionId, result }, release);
    this.finished.add(message);
    if (this.commands.get(key) === message) this.commands.delete(key);
    this.pendingContent.delete(message);
  }

  treeLocked(sessionId) {
    return (
      this.rootSealed(sessionId) ||
      this.pendingHistory.has(sessionId) ||
      this.pendingTarget(this.scopeTarget(sessionId)) ||
      this.uncommitted.has(sessionId)
    );
  }

  treeFacts(sessionId, frames) {
    const targetId = this.sessions.get(sessionId)?.targetId;
    const root = frames[0];
    if (
      !targetId ||
      !root?.id ||
      root.parentId ||
      this.targets.get(targetId)?.type !== 'page' ||
      !this.shown.has(sessionId) ||
      !this.published.has(sessionId) ||
      this.blocked.has(sessionId) ||
      this.gone.has(sessionId) ||
      this.privateSessions.has(sessionId) ||
      this.mainFrame(sessionId) !== root.id ||
      !root.loaderId
    )
      return null;
    const ids = new Set();
    for (const frame of frames) {
      if (!frame.id || ids.has(frame.id) || (frame !== root && !ids.has(frame.parentId)))
        return null;
      ids.add(frame.id);
    }
    const evidence = [];
    let generation = this.documentVersion;
    const placed = frames.map((frame) => {
      const saved = this.savedDocument(targetId, frame);
      const records = frame.loaderId
        ? [saved]
        : (this.hostDocuments.get(targetId)?.get(frame.id)?.values() ?? []);
      for (const record of records)
        if (record?.evidence) {
          evidence.push(record.evidence);
          generation = Math.max(generation, record.evidence.generation);
        }
      const error = this.contentErrors.get(frame.id);
      const failed =
        saved?.failed || (error && error.loaderId === frame.loaderId && error.unreachableUrl);
      return {
        id: frame.id,
        parentId: frame.parentId,
        loaderId: frame.loaderId,
        url: frame.url ?? '',
        securityOrigin: frame.securityOrigin,
        unreachableUrl: frame.unreachableUrl ?? (failed || undefined),
        ...(this.failedOriginReads.has(frame.id) ? { originRead: 'failed' } : {}),
      };
    });
    if (this.rootSealed(sessionId) && !this.is.frameClass(placed[0]).sealed) return null;
    const revision = String(this.documentVersion);
    const documentLocked = this.treeLocked(sessionId);
    const page = { frames: placed, evidence, protectedGeneration: generation, revision };
    const addressed = {
      sessionId,
      revision,
      documentLocked,
      level: 'page',
      visibility: 'public',
      boundFrames: [root.id],
      frame: { sessionId, revision, frameId: root.id, loaderId: root.loaderId },
    };
    return {
      page,
      addressed,
      targetId,
      revision: this.revisions.get(targetId),
      root: root.id,
      loader: root.loaderId,
    };
  }

  newTreeEvidence(was) {
    const at = this.treeVersions.get(was);
    const records = this.hostDocuments.get(this.scopeTarget(was.sessionId));
    if (records && at !== this.documentVersion)
      for (const loaders of records.values()) {
        for (const record of loaders.values()) if (record.evidence?.generation > at) return true;
      }
    return false;
  }

  treeNeedsEvidence(sessionId, frames) {
    const documents = this.hostDocuments.get(this.scopeTarget(sessionId));
    return (
      documents &&
      frames?.some(
        (frame) =>
          !this.frameLive(frame) &&
          (frame.loaderId
            ? documents.get(frame.id)?.get(frame.loaderId)?.evidence
            : documents.get(frame.id)?.size)
      )
    );
  }

  needsTreeProjection(sessionId, now) {
    return (
      this.treeLocked(sessionId) ||
      (!now.live && (now.painted || this.treeNeedsEvidence(sessionId, now.frames)))
    );
  }

  prepareTree(message, now) {
    const { sessionId, method, params = {} } = message;
    const facts = this.treeFacts(sessionId, now.frames);
    if (!facts) return false;
    const { page, addressed } = facts;
    const permission = this.is.command({ page, addressed, method, params });
    if (permission.action !== 'allow' || permission.replyFilter !== 'frameTree') return false;
    this.treeReads.set(message, {
      ...facts,
      frames: now.frames,
      bare: addressed.documentLocked
        ? undefined
        : new Map(now.frames.filter((f) => f.parentId && this.frameLive(f)).map((f) => [f.id, f])),
      observed: { revision: page.revision, mixed: this.is.page(page).mixed },
      observedGeneration: page.protectedGeneration,
    });
    return true;
  }

  treeAnswer(message, was) {
    const { result } = message;
    if (this.treeReads.has(was)) {
      if (!message.error && !result?.frameTree) return this.refuse(was);
      return this.projectTreeReply(message, was);
    }
    const frames = this.documentFrames(result?.frameTree);
    if (
      !frames ||
      message.error ||
      this.treeLocked(was.sessionId) ||
      this.newTreeEvidence(was) ||
      frames.some((frame) => this.protectedFrame(frame)) ||
      this.treeNeedsEvidence(was.sessionId, frames)
    )
      return this.refuse(was);
    return this.deliver({
      id: message.id,
      sessionId: message.sessionId,
      result: { frameTree: this.tree(result.frameTree, was.sessionId) },
    });
  }

  projectTreeReply(message, was) {
    const read = this.treeReads.get(was);
    const facts = this.treeFacts(was.sessionId, read.frames);
    if (
      !facts ||
      facts.targetId !== read.targetId ||
      facts.revision !== read.revision ||
      facts.root !== read.root ||
      facts.loader !== read.loader ||
      facts.addressed.documentLocked !== read.addressed.documentLocked
    )
      return this.refuse(was);
    const projection = this.is.reply({
      method: was.method,
      params: was.params ?? {},
      page: facts.page,
      addressed: facts.addressed,
      observed: read.observed,
      observedGeneration: read.observedGeneration,
      ...(message.error ? { backendError: message.error } : { result: message.result }),
    });
    if (!projection.result?.frameTree) return this.refuse(was);
    let result = projection.result;
    if (read.bare?.size) result = { frameTree: bareMixedTree(result.frameTree, read.bare) };
    this.deliver({ id: message.id, sessionId: message.sessionId, result });
  }

  async observing(message) {
    if (!OBSERVED.has(message.method)) return false;
    const { sessionId } = message;
    const lockedTree = TREES.has(message.method) && this.treeLocked(sessionId);
    if (
      !sessionId ||
      (this.pendingHistory.has(sessionId) && !lockedTree) ||
      (lockedTree && this.blocked.has(sessionId))
    ) {
      this.refuse(message);
      return true;
    }
    if (this.blocked.has(sessionId)) {
      this.standIn(message);
      return true;
    }
    const now = await this.reuse(`surface:${sessionId}`, this.arrivals.get(message), () =>
      this.surface(sessionId)
    );
    if (this.finished.has(message) || !this.owns(message)) return true;
    if (!now || now.pendingTree) {
      this.refuse(message);
      return true;
    }
    this.note(sessionId, now);
    if (await this.sessionReserved(now.info)) {
      this.refuseHeld(message);
      return true;
    }
    if (
      !now.frames[0]?.loaderId &&
      now.frames[0]?.url !== ERROR_PAGE &&
      this.is.url(now.frames[0]?.unreachableUrl)
    ) {
      this.refuse(message);
      return true;
    }
    if (TREES.has(message.method) && this.needsTreeProjection(sessionId, now)) {
      if (this.prepareTree(message, now)) return false;
      this.refuse(message);
      return true;
    }
    const blank = this.blankFrames(now) && !this.is.url(now.url) && !this.is.url(now.info?.url);
    if (!now.live || blank) return false;
    if (this.pageShown(now) && !now.probed) this.cut(sessionId);
    this.standIn(message);
    return true;
  }

  async recheck(message) {
    const recovery = this.recoveries.get(message);
    if (recovery && !this.fresh(recovery)) {
      this.refuse(message);
      return true;
    }
    if (recovery && message.method !== 'Page.navigateToHistoryEntry') return false;
    const move = this.moveFrom(message);
    if (move) {
      const now = await this.surface(message.sessionId);
      if (this.finished.has(message) || !this.owns(message)) return true;
      if (!now || (now.live && !recovery)) {
        if (now?.live) {
          this.note(message.sessionId, now);
          this.cut(message.sessionId);
        }
        this.refuse(message);
        return true;
      }
      if (!this.idle(move, now)) {
        this.pendingHistory.add(message.sessionId);
        this.uncommitted.add(message.sessionId);
        this.moved.add(requestKey(message));
        await this.pass(message);
        await this.untilSettled(message.sessionId, now);
        return true;
      }
    }
    if (await this.observing(message)) return true;
    if (this.finished.has(message) || !this.owns(message)) return true;
    if (!this.reaches(message.method)) return false;
    if (!message.sessionId) {
      this.refuse(message);
      return true;
    }
    const blocked = await this.confirmed(
      message.sessionId,
      message.method,
      this.arrivals.get(message)
    );
    if (this.finished.has(message) || !this.owns(message)) return true;
    if (!blocked) {
      await this.noteShot(message);
      return false;
    }
    this.refuse(message, blocked);
    return true;
  }

  logResizeRefusal(message, stage) {
    const { sessionId } = message;
    const entry = this.sessions.get(sessionId);
    const id = entry?.targetId;
    const flags = JSON.stringify({
      stage,
      shown: this.shown.has(sessionId),
      published: Boolean(entry?.published),
      page: this.targets.get(id)?.type === 'page',
      retired: this.retiredTargets.has(id),
      pendingTarget: this.pendingTarget(id),
      held: this.relatedHeld(id),
      unsafe: this.unsafeContent(message),
      failed: this.failedScope(sessionId),
      locked: this.locked(sessionId),
    });
    this.rateLimitedWarn(`resize:${flags}`, `the CDP guard refused a window resize: ${flags}`);
  }

  windowRequest({ method, params = {}, sessionId }, entry) {
    if (!entry || !this.publishing(sessionId, entry.targetId, entry)) return false;
    if (params.targetId !== undefined && params.targetId !== entry.targetId) return false;
    if (method !== 'Browser.getWindowForTarget' && !Number.isSafeInteger(params.windowId))
      return false;
    const { bounds } = params;
    return (
      this.targets.get(entry.targetId)?.type === 'page' &&
      !this.relatedHeld(entry.targetId) &&
      !this.pendingTarget(entry.targetId) &&
      (method !== 'Browser.setWindowBounds' ||
        (Number.isSafeInteger(bounds?.width) &&
          bounds.width > 0 &&
          Number.isSafeInteger(bounds.height) &&
          bounds.height > 0 &&
          Object.keys(bounds).length === 2))
    );
  }

  async windowPublication(message, entry) {
    if (!this.windowRequest(message, entry)) return 'publication-request';
    const { sessionId } = message;
    const { targetId } = entry;
    const { promise, resolve } = Promise.withResolvers();
    entry.onPublished = resolve;
    try {
      const published = await this.within(promise, NAV_MS);
      if (published === undefined) return 'publication-timeout';
      return published && this.publishing(sessionId, targetId, entry) ? null : 'publication-lost';
    } finally {
      delete entry.onPublished;
    }
  }

  async windowCommand(message, entry) {
    if (!this.windowRequest(message, entry))
      return this.refuse(message, PROTECTED, true, 'request');
    if (this.placementsPending.size) {
      const placed = await this.placed(message.sessionId);
      if (!placed) {
        const stage = placed === undefined ? 'placement-timeout' : 'placement';
        return this.refuse(message, PROTECTED, true, stage);
      }
    }
    return this.ownWindow(message, entry);
  }

  windowRevision(targetId, revision, first) {
    const latest = this.revisions.get(targetId);
    if (latest === revision) return true;
    if (first?.title !== '' || !latest?.blankTitle || latest.previous !== revision?.token)
      return false;
    return this.onlySkippableTargetChange(first, latest.blankTitle);
  }

  async ownWindow(message, entry) {
    const { id, method, params = {}, sessionId } = message;
    const byWindow = method !== 'Browser.getWindowForTarget';
    const resize = method === 'Browser.setWindowBounds';
    const { targetId } = entry;
    const revision = this.revisions.get(targetId);
    const first = resize && this.targets.get(targetId)?.info;
    const refuse = (stage) => {
      const latest = this.revisions.get(targetId);
      if (latest !== revision) stage += `:revision:${latest.event}`;
      return this.refuse(message, PROTECTED, true, stage);
    };
    const available = () =>
      entry.published &&
      this.owns(message) &&
      !this.finished.has(message) &&
      this.publishing(sessionId, targetId, entry) &&
      this.shown.has(sessionId) &&
      this.windowRevision(targetId, revision, first) &&
      this.targets.get(targetId)?.type === 'page' &&
      !this.retiredTargets.has(targetId) &&
      !this.relatedHeld(targetId) &&
      !this.pendingTarget(targetId) &&
      !this.unsafeContent(message) &&
      !this.failedScope(sessionId) &&
      !this.locked(sessionId);
    if (!available() || (await this.current(targetId)) || !available()) return refuse('current');
    const lookup = () => this.call('Browser.getWindowForTarget', { targetId }, sessionId);
    const { result, error } = await lookup();
    if (
      error ||
      !Number.isSafeInteger(result?.windowId) ||
      !result.bounds ||
      typeof result.bounds !== 'object' ||
      Array.isArray(result.bounds)
    )
      return refuse('lookup-result');
    if (byWindow && result.windowId !== params.windowId) return refuse('other-window');
    if (!available() || (await this.current(targetId)) || !available()) return refuse('lookup');
    const { windowId, bounds } = result;
    if (resize) {
      const latest = await lookup();
      if (latest.error || latest.result?.windowId !== windowId) return refuse('window-changed');
      if (!available()) return refuse('confirm');
      const reply = await this.call(method, { windowId, bounds: params.bounds }, sessionId);
      if (!available() || (!reply.error && !reply.result)) return refuse('reply');
      return this.deliver({
        id,
        sessionId,
        ...(reply.error ? { error: reply.error } : { result: {} }),
      });
    }
    this.deliver({ id, sessionId, result: byWindow ? { bounds } : { windowId, bounds } });
  }

  async sendChecked(message) {
    if (message.method === 'Runtime.enable' && this.primed.delete(message.sessionId)) {
      await this.call('Runtime.disable', {}, message.sessionId);
    }
    if (message.method === 'Target.createTarget' && typeof message.params?.url === 'string') {
      return this.create(message);
    }
    if (await this.recheck(message)) return;
    return this.pass(message);
  }

  ownedBlank(sessionId) {
    const owner = this.sessions.get(sessionId)?.targetId;
    return this.proofCommits.get(owner)?.url === BLANKED;
  }

  blanking(sessionId) {
    const nav = this.navs.get(this.sessions.get(sessionId)?.targetId);
    const ticket = nav?.blockedBlank;
    return ticket?.sent && ticket.owner[0] === sessionId ? ticket : undefined;
  }

  contentStillUnsafe(message) {
    return (
      this.unsafeContent(message) &&
      (this.errorDocument(message.sessionId, message.method) || !this.ownedBlank(message.sessionId))
    );
  }

  async refuseUnsafeContent(message) {
    const ticket = this.blockedBlankReads.get(message);
    if (ticket !== undefined) {
      const confirmed = ticket && (await this.within(ticket.done.promise, SCRUB_MS));
      if (this.finished.has(message) || !this.owns(message)) return true;
      const commit = ticket && this.proofCommits.get(ticket.nav.targetId);
      if (
        !confirmed ||
        commit?.guardian !== ticket.nav ||
        commit.loader !== ticket.blankLoader ||
        !this.publishing(message.sessionId, ticket.nav.targetId, ticket.owner[1])
      ) {
        this.refuse(message);
        return true;
      }
    }
    if (!this.contentStillUnsafe(message)) return false;
    this.refuse(message);
    return true;
  }

  fatalClose() {
    this.disconnect(UNGUARDED, true);
  }

  disconnect(why, fatal = false) {
    const { connection, guarded } = this;
    if (this.disconnected) return;
    this.disconnected = this.closing = this.closed = true;
    for (const entry of this.sessions.values()) entry.popupNotice?.wake?.(false);
    for (const ticket of this.closingPages.values()) this.forgetClosingPage(ticket);
    this.blankReads.clear();
    for (const entry of this.debuggerLeases.values()) clearTimeout(entry.timer);
    guarded.send = () => {};
    guarded.onmessage = null;
    for (const nav of this.navs.values()) nav.wiped?.();
    this.autoAttachments.clear();
    for (const state of this.readiness.values()) clearTimeout(state.timer);
    this.readiness.clear();
    this.landTurns();
    for (const wire of this.wireAttaches.values()) clearTimeout(wire.timer);
    this.wireAttaches.clear();
    for (const nav of this.navs.values()) {
      nav.retired = true;
      nav.settle(true);
    }
    for (const [id, answer] of this.internal)
      void answer({ id, error: { code: -32000, message: UNGUARDED } });
    for (const map of [
      this.aggregateBranches,
      this.aggregateByChild,
      this.aggregateParents,
      this.privateCompositeCasts,
      this.leasedCasts,
      this.internal,
      this.pendingAttachments,
      this.attachments,
      this.navs,
      this.navSessions,
      this.dedicatedOwners,
      this.workerSlots,
      this.srcdocOwners,
      this.srcdocReleases,
      this.privateSessions,
      this.commands,
      this.asked,
      this.callerIds,
      this.placements,
      this.placing,
      this.reloadCandidates,
      this.refusedSetups,
      this.sessions,
      this.shown,
      this.published,
      this.watching,
    ])
      map.clear();
    try {
      if (fatal) connection.close();
    } finally {
      guarded.onclose?.(why);
    }
  }

  keyInUse(key) {
    return this.callerIds.has(key) || this.wireAttaches.get(key)?.cancelled;
  }

  recordCommand(message, key) {
    if (message.id !== undefined) {
      if (this.keyInUse(key)) {
        this.refuse(message, FAILED, false);
        return false;
      }
      this.callerIds.set(key, message);
    }
    this.commands.set(key, message);
    if (this.removalKeys && message.method === 'Target.attachToTarget') {
      const frameKey = 'frame:' + message.params?.targetId;
      if (this.removalKeys.has(frameKey)) this.removalKeys.set(frameKey, null);
    }
    if (
      !this.device &&
      (message.method === 'Target.attachToTarget' ||
        (message.method === 'Target.getTargetInfo' &&
          this.dedicatedOwners.has(message.params?.targetId)))
    )
      this.workerReceipts.set(message, this.workerAuthority(message.params?.targetId));
    this.arrivals.set(message, ++this.clock);
    if (message.method === 'Page.captureScreenshot')
      for (const proof of this.pendingLocations)
        if (this.currentContextLocation(proof)) this.bindLocationShot(message, proof);
    if (this.unpublishedPopup(this.sessions.get(message.sessionId))) {
      this.refuse(message);
      return false;
    }
    return true;
  }

  async sendQueued(message, flight) {
    if (this.finished.has(message) || !this.owns(message)) return;
    if (flight?.active && (await this.flightPopup(flight, true)))
      return this.refuse(message, SIGNIN_HELD);
    if (this.heldCommand(message)) return this.refuseHeld(message);
    const tab = this.tabSessions.has(message.sessionId);
    if (neverForward(message.method))
      return this.refuse(message, tab ? TAB_ONLY : sticky(message.method) ? HEADERS : PROTECTED);
    if (tab) return this.tabCommand(message);
    if (reviving(message) && (await this.revive(message))) return;
    return this.forward(message);
  }

  start(watchPlacement) {
    const { connection, guarded } = this;
    if (typeof connection.captureGuard === 'function') connection.captureGuard(this);
    this.native = nativeSubscriptions(this);
    if (this.extensionFrames && typeof this.privateFrames === 'function' && watchPlacement)
      void watchPlacement(({ tabId }) => {
        const record = this.subscriptionProof.get(String(tabId));
        if (record?.childProof) delete record.childProof;
      })
        .then((placement) => {
          if (!this.closed && !this.closing) this.placement = placement;
        })
        .catch(() => {});
    connection.onmessage = (text, eligible, tabReceipt, stamp, original) => {
      if (!this.closed) return this.received(text, eligible, tabReceipt, stamp, original);
    };
    connection.onclose = (why) => this.disconnect(why);
    guarded.send = (text) => {
      if (this.closing || this.closed) return;
      this.interruptPlacedRemoval();
      const message = parse(text);
      const key = requestKey(message);
      if (!this.recordCommand(message, key)) return;
      this.cancelBlockedBlankCommand(message);
      const held = this.heldCommand(message);
      const flight = this.commandFlight(message);
      if (held && !flight) return this.refuseHeld(message);
      if (!this.beginComposite(message)) return this.refuse(message);
      if (this.unsafeAtReceipt(message)) this.unsafe.add(message);
      if (sealable(message.method)) this.pendingContent.add(message);
      if (
        (this.blocked.has(message.sessionId) || this.gone.has(message.sessionId)) &&
        !(
          this.blocked.has(message.sessionId) &&
          (OBSERVED.has(message.method) || message.method === 'Page.captureScreenshot')
        )
      )
        return this.refusePass(message, this.blocked.has(message.sessionId) ? 'blocked' : 'gone');
      this.queue(
        `send:${message.sessionId ?? ''}`,
        () => this.sendQueued(message, flight),
        (error) => {
          console.warn(`the CDP guard refused a command: ${error.message}`);
          this.refuse(message, FAILED);
        }
      );
    };
    guarded.close = () => {
      if (this.closing || this.closed) return;
      this.closing = true;
      for (const nav of this.navs.values()) nav.wiped?.();
      this.blankReads.clear();
      for (const entry of this.debuggerLeases.values()) clearTimeout(entry.timer);
      guarded.send = () => {};
      guarded.onmessage = null;
      this.landTurns();
      const pending = [...this.navs.values()].filter((nav) => nav.closeScrub);
      if (!pending.length && !this.evidence.size) {
        this.closed = true;
        return connection.close();
      }
      let timer;
      const finish = () => {
        if (this.closed) return;
        this.closed = true;
        clearTimeout(timer);
        for (const nav of this.navs.values()) nav.wiped?.();
        connection.close();
      };
      timer = setTimeout(finish, CLOSE_MS);
      timer.unref?.();
      const settled = () => {
        if (this.closed || !this.evidence.size) return finish();
        void Promise.allSettled([...this.evidence]).then(settled);
      };
      void Promise.allSettled(pending.map((nav) => nav.closeScrub?.())).then(settled);
    };
    return guarded;
  }
}

function narrowed(message, device) {
  const { method, params } = message;
  if (method === 'Page.createIsolatedWorld' && params) {
    const stripped = { ...params };
    delete stripped.grantUniveralAccess;
    delete stripped.grantUniversalAccess;
    delete stripped.contentSecurityPolicy;
    return { ...message, params: stripped };
  }
  if (
    device &&
    method === 'Target.setAutoAttach' &&
    params?.autoAttach &&
    params.filter === undefined
  )
    return { ...message, params: { ...params, filter: WORKERLESS_DEFAULT } };
  if (method === 'Target.setAutoAttach' && params?.autoAttach && wide(params, device)) {
    const browser = message.sessionId === undefined;
    const filter = browser
      ? admits(params.filter, 'tab')
        ? TAB_FILTER
        : PAGE_FILTER
      : FRAME_FILTER;
    return { ...message, params: { ...params, filter } };
  }
  return message;
}

function bareMixedTree({ frame, childFrames, resources }, hiddenFrames) {
  const hidden = hiddenFrames.get(frame.id);
  const safe = hidden
    ? { ...placeholder(hidden), id: frame.id, parentId: frame.parentId }
    : { ...frame };
  if (hiddenFrames.has(frame.parentId)) delete safe.name;
  return {
    frame: safe,
    ...(childFrames
      ? { childFrames: childFrames.map((child) => bareMixedTree(child, hiddenFrames)) }
      : {}),
    ...(resources ? { resources: hidden ? [] : resources } : {}),
  };
}

function documentLocation({ url, urlFragment }) {
  if (urlFragment === undefined || urlFragment === '') return url;
  if (
    typeof url === 'string' &&
    !url.includes('#') &&
    typeof urlFragment === 'string' &&
    urlFragment.startsWith('#')
  )
    return url + urlFragment;
}

const httpLocation = (value) => typeof value === 'string' && ANSWERABLE.test(value);

const matchingLocation = (a, b, redirect) =>
  a === b || (redirect && httpLocation(a) && httpLocation(b) && bare(a) === bare(b));

function hasRedirectLocation(value) {
  return (
    httpLocation(value) && value.includes('?') && URL.parse(value)?.searchParams.has('redirect_uri')
  );
}

function maskedRedirectLocation(value, is) {
  const query = value.indexOf('?');
  if (query < 0) return;
  const entries = value.slice(query + 1).split('&');
  const redirects = new URLSearchParams(value.slice(query + 1)).getAll('redirect_uri');
  const index = entries.findIndex((entry) => entry.startsWith('redirect_uri='));
  if (redirects.length !== 1 || index < 0) return;
  const encoded = entries[index].slice('redirect_uri='.length);
  if (/%(?![0-9a-f]{2})/i.test(encoded)) return;
  const redirect = URL.parse(redirects[0]);
  if (!redirect || !['https:', 'http:'].includes(redirect.protocol) || !is.url(redirect.href))
    return;
  entries[index] = 'redirect_uri=' + redirect.origin;
  return value.slice(0, query + 1) + entries.join('&');
}

const ordinaryFrame = (frame) =>
  frame?.kind === 'ordinary' || (frame?.kind === 'error' && frame.errorProtected === false);

const framed = (tree) =>
  tree?.frame ? [tree.frame, ...(tree.childFrames ?? []).flatMap((child) => framed(child))] : [];

export function originOnlyNoPathQueryOrFragment(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  return value === new URL(value).origin;
}

export function originOnlyRedirectHeader(isUrl, name, value) {
  if (typeof value !== 'string') return false;
  const key = name.toLowerCase();
  if (key === 'refresh') {
    const match = /^\s*\d*\s*;?\s*url\s*=\s*(.*)$/i.exec(value);
    return match ? originOnlyNoPathQueryOrFragment(match[1].trim()) : !isUrl(value);
  }
  if (key === 'link') {
    const uris = [...value.matchAll(/<([^>]+)>/g)].map((match) => match[1].trim());
    if (!uris.length) return !isUrl(value);
    return uris.every((uri) => originOnlyNoPathQueryOrFragment(uri));
  }
  return originOnlyNoPathQueryOrFragment(value);
}

export function unfoldSetCookieLines(value) {
  if (Array.isArray(value)) return value.flatMap((item) => unfoldSetCookieLines(item));
  if (typeof value !== 'string') return null;
  const lines = [];
  let current = '';
  for (const part of value.split(LINES)) {
    if (current.length && /^[ \t]/.test(part)) {
      current += part.trimStart();
      continue;
    }
    if (current.length) lines.push(current);
    current = part;
  }
  if (current.length) lines.push(current);
  return lines;
}

export function setCookieLinesFromHeaderText(text) {
  if (typeof text !== 'string') return [];
  const lines = [];
  let current = null;
  for (const raw of text.split(LINES)) {
    const trimmed = raw.trimStart();
    if (COOKIE_LINE.test(trimmed)) {
      if (current !== null) lines.push(current);
      current = trimmed.replace(/^(?:set-)?cookie2?\s*:\s*/i, '');
      continue;
    }
    if (current !== null && /^[ \t]/.test(raw)) {
      current += raw.trimStart();
      continue;
    }
    if (current !== null) {
      lines.push(current);
      current = null;
    }
  }
  if (current !== null) lines.push(current);
  return lines;
}

export function protectedSetCookieLine(guard, line) {
  const named = guard.lineDomains(line);
  if (named !== null) return named === true;
  return true;
}

export function noProtectedHostSetCookie(guard, value) {
  const lines = unfoldSetCookieLines(value);
  if (lines === null) return false;
  return !lines.some((line) => protectedSetCookieLine(guard, line));
}

export function noProtectedCookiePartitionKey(guard, key) {
  if (key === undefined || key === null) return true;
  const site = partitionSite(key);
  if (typeof key === 'object' && key !== null && site === undefined) return true;
  if (typeof site !== 'string') return false;
  if (site === '' || site === 'null') return true;
  return !guard.is.site(site);
}

function headerMap(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function headerName(name) {
  return typeof name === 'string' ? name.trim().toLowerCase() : '';
}

function noProtectedSetCookiesInHeaders(guard, headers) {
  const map = headerMap(headers);
  if (!map) return true;
  return Object.entries(map).every(([name, value]) => {
    const key = headerName(name);
    if (key !== 'set-cookie' && key !== 'set-cookie2') return true;
    return noProtectedHostSetCookie(guard, value);
  });
}

function originOnlyRedirectTargets(guard, headers, names) {
  const map = headerMap(headers);
  if (!map) return true;
  const isUrl = (url) => guard.is.url(url);
  return Object.entries(map).every(([name, value]) => {
    const key = headerName(name);
    if (!names.includes(key)) return true;
    return originOnlyRedirectHeader(isUrl, key, value);
  });
}

function noProtectedLinksInHeaderText(guard, text) {
  const isUrl = (url) => guard.is.url(url);
  return text.split(LINES).every((line) => {
    if (!/^\s*link\s*:/i.test(line)) return true;
    return originOnlyRedirectHeader(isUrl, 'link', line.replace(/^\s*link\s*:\s*/i, ''));
  });
}

function provenRedirectExtraHeaderTexts(guard, scrubbed, original) {
  for (const key of ['headersText', 'requestHeadersText']) {
    const scrubbedText = scrubbed[key];
    const originalText = original[key] ?? scrubbedText;
    if (typeof scrubbedText === 'string' && guard.redact({ [key]: scrubbedText }).changed.length)
      return false;
    if (typeof originalText !== 'string') continue;
    if (!noProtectedHostSetCookie(guard, setCookieLinesFromHeaderText(originalText))) return false;
    if (!noProtectedLinksInHeaderText(guard, originalText)) return false;
  }
  return true;
}

export function provenRedirectExtraNeverForwardsPathQueryFragmentOrProtectedSetCookieOrLocation(
  guard,
  scrubbed,
  original = scrubbed
) {
  if (guard.redact(scrubbed).changed.length) return false;
  if (
    !noProtectedCookiePartitionKey(guard, original.cookiePartitionKey) ||
    !noProtectedCookiePartitionKey(guard, scrubbed.cookiePartitionKey)
  )
    return false;
  const scrubbedHeaders = scrubbed.headers;
  const originalHeaders = original.headers ?? scrubbedHeaders;
  if (!noProtectedSetCookiesInHeaders(guard, originalHeaders)) return false;
  if (
    !originOnlyRedirectTargets(guard, scrubbedHeaders, ['location', 'content-location', 'refresh'])
  )
    return false;
  if (!originOnlyRedirectTargets(guard, originalHeaders, ['link'])) return false;
  return provenRedirectExtraHeaderTexts(guard, scrubbed, original);
}

export async function passGate(guard, message, method, sessionId) {
  if (!(await guard.admitContent(message))) return 'admitContent';
  if (guard.departing(message)) return 'departing';
  if (
    guard.blocked.has(sessionId) &&
    !(method === 'Page.captureScreenshot' && guard.shots.has(requestKey(message)))
  )
    return 'blocked';
  if (
    guard.scopedRead(method, sessionId) &&
    guard.locked(sessionId, method) &&
    !guard.blankAdmission(message)
  )
    return 'locked';
  return null;
}

export function guardProtected(
  connection,
  own,
  tabs = new Map(),
  route,
  privateFrames,
  caller,
  documentHost,
  watchPlacement
) {
  return new Guard(connection, own, tabs, route, privateFrames, caller, documentHost).start(
    watchPlacement
  );
}
