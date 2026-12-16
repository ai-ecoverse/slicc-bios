import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { protectedOrigins } from '@ai-ecoverse/slicc-browsers/protected.mjs';
import { protectedOrigins as engineOrigins } from '@ai-ecoverse/slicc-browsers-engine/protected.mjs';
import { RELAY, SIGN_IN_CLIENTS } from './adobe.js';
import { DEBUGGER_ROUTE_UPDATE, debuggerAdmitted, debuggerRouteSupported } from './debugger.js';
import { crossOriginPage, emptyNoAccess, hold, inFlight, isHeld } from './held.js';
import { nativeSubscriptions } from './link-child-proof.js';

export const PROTECTED =
  'slicc: refused: seven’s own pages and the vault are out of reach of browser automation';
const TAINTED = Symbol('tainted');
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
export const UNANSWERED = `${UNGUARDED}: the page isn’t answering, and a dialog may be waiting in it`;
const EXTENSION_UNANSWERED =
  "slicc: refused: this tab's page isn't answering, so the guard couldn't check its frames; a dialog may be waiting in the tab";
export const DIALOG_GONE =
  'slicc: refused: the dialog this answer was meant for may be gone: the tab started loading another page, or another answer or dialog came first; wait for the next Page.javascriptDialogOpening and answer that one';
export const DIALOG_UNSEEN =
  'slicc: refused: this session wasn’t shown a dialog that is still open in this tab, so the guard doesn’t answer one';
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

export const HEADERS =
  'slicc: refused: settings for a whole session (headers, user agent, locale, time zone, cache, network conditions, blocked URLs, emulation) could reach seven’s pages or the vault, so the guard doesn’t allow them; change a request through Fetch instead';
export const WORLD = 'slicc: refused: that execution context belongs to a browser extension';
export const UNSEEN_CONTEXT =
  'slicc: refused: that execution context or object is not exposed to browser automation';
export const PROFILED =
  'slicc: refused: a browser extension runs scripts in this page, and profiling it would expose them';
export const DEBUGGER =
  'slicc: refused: breakpoints could run in seven’s pages or the vault, so the guard doesn’t offer the Debugger domains';
export const EXTENSION_FRAME =
  "slicc: refused: another browser extension has a frame in this tab, and Chrome doesn't let one extension debug another's frames; reload the tab, which clears that frame until the extension adds it again, or drive the tab through the linked slicc CLI";
const FOREIGN_FRAME = /chrome-extension:\/\/ URL of different extension/i;
const foreignFrame = (message) =>
  message === EXTENSION_FRAME || FOREIGN_FRAME.test(typeof message === 'string' ? message : '');
const KEPT_CAUSES = new Set([
  PROTECTED,
  catalog.protectedOrigins.refusal,
  catalog.protectedOrigins.unparseableRefusal,
]);

const EXTENSION_FRAMES = catalog.protectedOrigins.extensionFrames;
export const SHOWN_REFUSAL = EXTENSION_FRAMES.shownRefusal;
export const PRESENT_REFUSAL = EXTENSION_FRAMES.presentRefusal;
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
const ERROR_PAGE = 'chrome-error://chromewebdata/';
const bare = (url) => url.split('#')[0];
const unanswered = (answer) =>
  !answer
    ? 'timeout'
    : answer.error
      ? `error ${answer.error.message}`
      : answer.result?.exceptionDetails
        ? 'exception'
        : 'verdict';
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
const CREATOR_FRESH_MS = 1000;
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
export const NO_WORKERS =
  'slicc: refused: workers are out of reach of browser automation through slicc; auto-attach pages or frames instead';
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
export const TAB_FOREIGN =
  'slicc: refused: a tab session reads only its own target; ask the browser session about other targets';
export const TAB_ONLY =
  'slicc: refused: a tab session only takes Target.setAutoAttach, Runtime.runIfWaitingForDebugger and Target.getTargetInfo; send the rest on the page session under it';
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
const RENDERED = new Set([
  'Page.printToPDF',
  'Page.startScreencast',
  'Page.screencastFrame',
  'HeadlessExperimental.beginFrame',
]);
const contentRead = (method = '') =>
  debuggerAdmitted(method) ||
  method.startsWith('Debugger.') ||
  CONTENTS.has(method) ||
  TREED.has(method) ||
  RENDERED.has(method) ||
  /^(?:Runtime|DOM|DOMSnapshot|Accessibility|CSS|LayerTree)\.|^Page\.capture/.test(method);
const STREAMED = new Set([
  'Network.streamResourceContent',
  'Fetch.takeResponseBodyAsStream',
  'Network.takeResponseBodyForInterceptionAsStream',
]);
const SEARCHES = {
  'Network.searchInResponseBody': ({ requestId }) => ['Network.getResponseBody', { requestId }],
  'Page.searchInResource': ({ frameId, url }) => ['Page.getResourceContent', { frameId, url }],
};
export const STREAMING =
  'slicc: refused: a streamed body can’t be checked for seven’s or the vault’s URLs, so the guard doesn’t stream bodies; read the whole body instead';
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
const EXTENSIONS = /^(chrome-extension|moz-extension|safari-web-extension|ms-browser-extension):/i;
const CONTEXT_KEYS = new Set(['contextId', 'executionContextId']);
const UNIQUE_KEYS = new Set(['uniqueContextId', 'executionContextUniqueId']);
const objectKey = (key) => key === 'objectId' || key.endsWith('ObjectId');
const PROBE =
  "typeof chrome === 'object' && chrome !== null && Boolean(chrome.runtime && chrome.runtime.id)";
const OBJECT_ID = /^-?\d+\.(\d+)\.\d+$/;
const LISTED_FRAME = /^(?:https?:\/\/[^/?#]|about:(?:blank|srcdoc)(?:[?#]|$))/i;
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
const FRAME_CHILDREN = [{ type: 'iframe', exclude: false }, { exclude: true }];
export const NO_AUTO_ATTACH =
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

const owned = (own) => [own ?? []].flat().filter(Boolean);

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
  const checked = new Map();
  const check = (url) =>
    checked.has(url) ? checked.get(url) : boundedEntry(checked, url, is.url(url), 128);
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
    return (URL.canParse(http) && check(http)) || (URL.canParse(https) && check(https));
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
      checked.clear();
    }
  };
}

const kept = (set, value) => {
  set.add(value);
  if (set.size > REMEMBERED) set.delete(set.values().next().value);
};

const INHERITING = /^(?:$|about:|javascript:)/i;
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
const SIMPLE_EXTRA = /^(?:https?|chrome-extension|moz-extension):\/\/[a-z0-9.-]+(?::[0-9]+)?\/?$/;
const SIMPLE_DOMAIN = /^\.?(?:[a-z0-9-]+\.)*[a-z0-9-]+\.?$/i;

const bindings = new WeakMap();
function sharedBinding(rules, origins) {
  let configs = bindings.get(rules);
  if (!configs) {
    configs = new Map();
    bindings.set(rules, configs);
  }
  const key = JSON.stringify(origins);
  if (configs.has(key)) return configs.get(key);
  return boundedEntry(
    configs,
    key,
    { matcher: engineOrigins(rules, origins), url: [new Map(), new Map()] },
    8
  );
}

function sharedOrigin(text, cache) {
  const origin = SIMPLE_AUTHORITY.exec(text)?.[1];
  if (!origin || origin.length > AUTHORITY || origin.includes('xn--')) return null;
  if (cache?.has(origin)) return origin;
  const canonical = URL.parse(origin)?.origin;
  return canonical === origin ? canonical : null;
}

export function protection(own, { cut = false } = {}) {
  const origins = owned(own);
  const matcher = protectedOrigins(catalog.protectedOrigins, origins);
  const compatible =
    origins.length <= 32 &&
    origins.every(
      (origin) =>
        typeof origin === 'string' &&
        origin.length <= AUTHORITY &&
        SIMPLE_EXTRA.test(origin) &&
        !origin.includes('xn--') &&
        URL.canParse(origin)
    );
  let shared;
  if (compatible) {
    try {
      shared = sharedBinding(catalog.protectedOrigins, origins);
    } catch {}
  }
  const matched = (method, input, original = input, options, cache) => {
    if (cache?.has(input)) return cache.get(input);
    if (shared) {
      try {
        const answer = shared.matcher[method](input, options);
        if (typeof answer === 'boolean')
          return cache ? boundedEntry(cache, input, answer, 128) : answer;
      } catch {}
    }
    try {
      return matcher[method](original, options) !== false;
    } catch {
      return true;
    }
  };
  const web = (url, options) => {
    if (typeof url !== 'string') return false;
    const text = url.replace(/^ws(s?):/i, 'http$1:');
    const cache = text.length <= AUTHORITY ? shared?.url[options?.readOnly ? 1 : 0] : undefined;
    const origin = sharedOrigin(text, cache);
    return (
      (origin ? matched('url', origin, text, options, cache) : matcher.url(text, options)) ||
      signsIn(url, { cut })
    );
  };
  const target = (info) =>
    matcher.target(info) || (!info.type?.endsWith('worker') && signsIn(info.url, { cut }));
  const contextOrigin = (origin) => {
    if (origin === '://' || origin === 'about://') return false;
    if (typeof origin === 'string' && origin.toLowerCase().startsWith('about:')) return true;
    return web(origin);
  };
  const cookieDomain = (domain) =>
    typeof domain === 'string' && SIMPLE_DOMAIN.test(domain)
      ? matched('cookieDomain', domain)
      : matcher.cookieDomain(domain);
  const siteDomain = (text) =>
    typeof text === 'string' && cookieDomain(URL.parse(text)?.hostname ?? '');
  const site = (text, options) => web(text, options) || siteDomain(text);
  const storageKey = (key) => {
    const origin = !key.includes('^') && sharedOrigin(key);
    if (origin) return matched('storageKey', origin, key);
    return (
      matcher.storageKey(key) ||
      key
        .split('^')
        .slice(1)
        .some((part) => part.startsWith('0') && siteDomain(part.slice(1)))
    );
  };
  return {
    ...matcher,
    url: web,
    target,
    contextOrigin,
    site,
    cookieDomain,
    storageKey,
    extensionFrame: (value) => matched('extensionFrame', value),
  };
}

export function ordinaryFailedUrl(failed, is) {
  if (typeof failed !== 'string' || !failed) return false;
  if (/[\t\n\r\\]/.test(failed)) return false;
  if (!URL.canParse(failed)) return false;
  const parsed = new URL(failed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (!parsed.hostname) return false;
  if (parsed.username || parsed.password) return false;
  return !is.url(failed);
}

class Guard {
  constructor(connection, own, tabs, route, privateFrames, caller) {
    this.device = caller?.kind === 'device';
    this.privateFrames = route?.kind === 'extension' ? privateFrames : undefined;
    this.extensionFrames = route?.kind === 'extension';
    this.route = typeof route?.kind === 'string' && route.kind ? route.kind : 'devtools';
    this.debuggerLeases = new Map();
    this.debuggerSupported = debuggerRouteSupported(route);
    this.connection = connection;
    this.tabs = tabs;
    this.recalled = new Set();
    this.closing = false;
    this.closed = false;
    this.is = protection(own, { cut: this.route === 'link' });
    this.ownUrl = protectedOrigins(catalog.protectedOrigins, owned(own)).url;
    this.redact = redacting(this.is);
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
    this.privateSessions = new Set();
    this.retiredTargets = new Set();
    this.failedProof = new Map();
    this.proofNeeded = new Set();
    this.dropLogSeen = new Set();
    this.dropLogAt = 0;
    this.dropLogLines = 0;
    this.dropLogHeld = 0;
    this.contextChecks = new Map();
    this.contextOwners = new WeakMap();
    this.subscriptionArrivals = new WeakMap();
    this.fencedPauses = new WeakSet();
    this.proofCommits = new Map();
    this.proofEpoch = new Map();
    this.errored = new Map();
    this.contexts = new Set();
    this.worlds = new Map();
    this.bindingEvents = new WeakMap();
    this.probeContexts = new Map();
    this.frameLoaders = new Map();
    this.runtimes = new Set();
    this.primed = new Set();
    this.targets = new Map();
    this.sessions = new Map();
    this.shown = new Set();
    this.clientAttached = new Set();
    this.pendingClientAttaches = new Map();
    this.blocked = new Set();
    this.quarantined = new Map();
    this.hints = new Map();
    this.shots = new Set();
    this.gone = new Set();
    this.detachedSessions = new Set();
    this.pages = new Set();
    this.frames = new Map();
    this.errorFrames = new Set();
    this.errorUrls = new Map();
    this.errorUrlLoaders = new Map();
    this.frameRoots = new Map();
    this.estimated = new Set();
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
    this.creatorReads = new Map();
    this.creatorFailed = new Map();
    this.workerVerdicts = new Map();
    this.workerStates = new Map();
    this.workerTargetsCut = new Set();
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
    this.destroyedTargets = new Set();
    this.listedCache = { at: 0, infos: null };
    this.listedBag = undefined;
    this._listedInfos = undefined;
    this._listing = false;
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

  metadataEvent(message, proof) {
    const { method, sessionId, params = {} } = message;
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
                ...(method === 'Target.attachedToTarget' &&
                params.targetInfo.type !== 'tab' &&
                this.fresh(proof) &&
                this.is.url(params.targetInfo.url)
                  ? {
                      url: new URL(params.targetInfo.url).origin,
                      title: new URL(params.targetInfo.url).origin,
                    }
                  : {}),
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
    if (message.id !== undefined && !message.error && caller && this.finished.has(caller)) return;
    if (message.id !== undefined && !message.error && caller?.locked) return this.refuse(caller);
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
    if (message.id === undefined && (this.unsafe.has(source) || this.eventError(source))) {
      if (!ERROR_METADATA.has(message.method)) return this.discardEvent(message);
      message = this.metadataEvent(message, proof);
    }
    message = this.workerless(message);
    if (message === null) return;
    message = this.uncookied(message);
    if (message === null) return;
    if (!this.device) {
      message = this.workerGate(message);
      if (message === null) return;
    }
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
    this.publish(message, caller, source);
  }

  publish(message, caller, source) {
    if (message.method?.startsWith('Runtime.executionContext')) {
      const owner = this.contextOwners.get(source);
      if (
        !owner ||
        this.contextOwner(source)?.entry !== owner.entry ||
        (owner.current && !owner.current())
      )
        return;
    }
    const notification = message.method === 'Target.attachedToTarget';
    if (notification || (caller?.method === 'Target.attachToTarget' && message.result?.sessionId)) {
      const entry = this.sessions.get(
        notification ? message.params.sessionId : message.result.sessionId
      );
      const targetId = notification ? message.params.targetInfo?.targetId : caller.params.targetId;
      if (entry && entry.targetId === targetId) {
        if (!notification) entry.blankContextLoader = entry.provedBlankLoader;
        entry.published = true;
        entry.onPublished?.(true);
      }
    }
    try {
      this.guarded.onmessage?.(JSON.stringify(message));
    } catch (error) {
      console.warn(`a CDP client failed on a message: ${error.message}`);
    }
  }

  call(method, params, sessionId, deadline, current, observe = true) {
    if (this.closed || this.gone.has(sessionId))
      return Promise.resolve({ error: { code: -32000, message: UNGUARDED } });
    const placement = this.placements.get(sessionId);
    const placementRevision = this.revisions.get(placement);
    const nav = this.navSessions.get(sessionId);
    const revision = this.revisions.get(nav?.targetId);
    const scrub = observe && method === 'Page.getFrameTree' ? nav?.scrubTicket : null;
    const until = Date.now() + ANSWER_MS;
    const work = new Promise((resolve) => {
      const id = ++this.next;
      let timer;
      const answer = async (message) => {
        clearTimeout(timer);
        if (!observe || (current && !current())) return resolve(message);
        if (!this.closed && method === 'Page.getFrameTree' && !message.error) {
          const tree = message.result?.frameTree;
          if (nav?.session === sessionId) this.recordDocument(nav.targetId, tree?.frame);
          this.rememberTreeError(tree, sessionId, nav, revision);
          if (!nav) await this.rememberExistingNavError(message.result?.frameTree, sessionId);
          if (scrub) scrub.observe(message, until);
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
      this.connection.send(
        JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })
      );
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

  learn(info) {
    if (!info?.targetId) return;
    this.destroyedTargets.delete(info.targetId);
    const known = this.targets.get(info.targetId);
    const remembered = this.tabs.get(info.targetId)?.error;
    if (remembered && !this.errorFrames.has(remembered.id)) {
      this.recalled.add(info.targetId);
      this.frameRoots.set(info.targetId, remembered.id);
      this.errorFrames.add(remembered.id);
      this.errorUrls.set(remembered.id, remembered.url);
      this.errored.set(info.targetId, remembered.url);
    }
    const failedUrl = this.errorFailedRecord(this.errored.get(info.targetId))?.url;
    const failed = info.url !== undefined && failedUrl === bare(info.url);
    const openerId =
      typeof info.openerId === 'string' && info.openerId.length > 0
        ? info.openerId
        : known?.openerId;
    this.targets.set(info.targetId, {
      url: failed ? ERROR_PAGE : (info.url ?? ''),
      type: info.type ?? known?.type,
      openerId,
      openerVerdict: this.recordedOpenerVerdict(openerId, known?.openerVerdict),
      parentId: info.parentId ?? known?.parentId,
      parentFrameId: info.parentFrameId ?? known?.parentFrameId,
      was: known?.was || known?.guarded || false,
      guarded: known?.guarded || false,
      real: known?.real || false,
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

  async opener(openerId, depth, seen, fresh = false, bag = { infos: undefined }) {
    if (!openerId) return undefined;
    if (fresh) {
      const known = this.targets.get(openerId)?.info;
      const info = await this.openerInfo(openerId);
      if (!info) return 'unknown';
      const observed = this.targets.get(openerId)?.info;
      if (observed && !this.sameTarget(observed, known) && !this.sameTarget(observed, info))
        return 'unknown';
      this.learn(info);
    } else if (!(await this.lookup(openerId))) return 'unknown';
    return (await this.target(openerId, depth + 1, seen, false, bag)) ? 'protected' : 'unprotected';
  }

  async openerInfo(targetId) {
    const answer = await this.within(this.call('Target.getTargetInfo', { targetId }), ANSWER_MS);
    const info = answer?.result?.targetInfo;
    return !answer?.error &&
      info?.targetId === targetId &&
      typeof info.type === 'string' &&
      typeof info.url === 'string'
      ? info
      : null;
  }

  sameTarget(a, b) {
    return ['targetId', 'type', 'url', 'openerId', 'parentId', 'browserContextId'].every(
      (key) => a?.[key] === b?.[key]
    );
  }

  onlySkippableTargetChange(before, after) {
    if (!before || !after) return false;
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (SKIPPABLE_TARGET_INFO.has(key)) continue;
      if (before[key] !== after[key]) return false;
    }
    return true;
  }

  async heldAncestry(info, seen = new Set()) {
    if (isHeld(info.targetId)) return true;
    if (seen.has(info.targetId) || seen.size > 8) return null;
    const known = this.targets.get(info.targetId)?.info;
    seen.add(info.targetId);
    let opener;
    for (const relation of ['parentId', 'openerId']) {
      const id = info[relation];
      if (!id) continue;
      const ancestor = isHeld(id) ? true : await this.openerInfo(id);
      if (!ancestor) return null;
      const held = ancestor === true ? true : await this.heldAncestry(ancestor, new Set(seen));
      if (held === null) return null;
      if (held) {
        hold(info.targetId);
        return true;
      }
      if (relation === 'openerId') opener = this.ancestryOpener(info, ancestor);
    }
    const current = this.targets.get(info.targetId)?.info;
    if (current && !this.sameTarget(current, known) && !this.sameTarget(current, info)) return null;
    this.learn(info);
    const found = this.targets.get(info.targetId);
    if (opener === 'protected' && info.type === 'page' && !emptyNoAccess(info)) {
      hold(info.targetId);
      found.guarded = true;
      return true;
    }
    this.classifyTarget(info.targetId, found, opener);
    return false;
  }

  ancestryOpener(info, ancestor) {
    const cross =
      ancestor.type === 'page' &&
      /^https?:/i.test(ancestor.url) &&
      this.ownUrl(ancestor.url) &&
      crossOriginPage(info, ancestor.url);
    if (cross) return undefined;
    const found = this.targets.get(ancestor.targetId);
    return found?.guarded || this.recalled.has(ancestor.targetId) ? 'protected' : 'unprotected';
  }

  recordedOpenerVerdict(openerId, prior) {
    if (!openerId) return prior;
    const opener = this.targets.get(openerId);
    if (!opener) return prior;
    if (isHeld(openerId) || opener.guarded || this.is.target(opener)) return 'protected';
    if (ORDINARY.test(opener.url) && !this.is.url(opener.url)) return 'unprotected';
    return prior;
  }

  openerGoneUnsettled(found, blank = false) {
    return (
      blank ||
      this.errorPageUrl(found.url) ||
      INHERITING.test(found.url) ||
      !ORDINARY.test(found.url) ||
      this.is.url(found.url)
    );
  }

  boundDestroyedTargets() {
    if (this.destroyedTargets.size <= 256) return;
    const kept = new Set();
    for (const [, found] of this.targets) {
      if (found.openerId && this.destroyedTargets.has(found.openerId)) kept.add(found.openerId);
    }
    for (const id of this.destroyedTargets) {
      if (kept.has(id)) continue;
      this.destroyedTargets.delete(id);
      if (this.destroyedTargets.size <= 256) break;
    }
  }

  async listedTargets(bag) {
    if (this._listedInfos !== undefined) {
      if (bag) bag.infos = this._listedInfos;
      return this._listedInfos;
    }
    if (bag && bag.infos !== undefined) {
      this._listedInfos = bag.infos;
      return bag.infos;
    }
    const now = Date.now();
    const fresh =
      Array.isArray(this.listedCache.infos) && now - this.listedCache.at < LISTED_FRESH_MS;
    if (fresh) {
      this._listedInfos = this.listedCache.infos;
      if (bag) bag.infos = this.listedCache.infos;
      return this.listedCache.infos;
    }
    const answer = await this.within(this.call('Target.getTargets'), ANSWER_MS);
    const infos = answer?.error ? null : answer?.result?.targetInfos;
    if (Array.isArray(infos)) {
      this.listedCache = { at: now, infos };
      for (const info of infos) if (info?.targetId) this.destroyedTargets.delete(info.targetId);
    }
    const listed = Array.isArray(infos) ? infos : null;
    this._listedInfos = listed;
    if (bag) bag.infos = listed;
    return listed;
  }

  async openerReallyGone(openerId, bag) {
    if (!openerId) return false;
    const infos = await this.listedTargets(bag);
    if (Array.isArray(infos) && infos.some((info) => info?.targetId === openerId)) {
      this.destroyedTargets.delete(openerId);
      return false;
    }
    if (this.destroyedTargets.has(openerId)) return true;
    if (!Array.isArray(infos)) return false;
    const answer = await this.within(
      this.call('Target.getTargetInfo', { targetId: openerId }),
      ANSWER_MS
    );
    if (!this.noSuchTarget(answer)) {
      const info = answer?.result?.targetInfo;
      if (
        !answer?.error &&
        info?.targetId === openerId &&
        typeof info.type === 'string' &&
        typeof info.url === 'string'
      ) {
        this.learn(info);
        this.destroyedTargets.delete(openerId);
      }
      return false;
    }
    return true;
  }

  async crossOpener(targetId, found, bag) {
    if (!found.openerId || found.type !== 'page' || !/^https?:/i.test(found.url)) return false;
    const previous = this.targets.get(found.openerId);
    const known = previous?.info;
    const first = await this.openerInfo(found.openerId);
    if (!first) {
      if (!(await this.openerReallyGone(found.openerId, bag)))
        return previous && (previous.guarded || this.is.target(previous)) ? null : false;
      return false;
    }
    if (first.type !== 'page' || !/^https?:/i.test(first.url) || !this.ownUrl(first.url)) {
      this.learn(first);
      return false;
    }
    const observed = this.targets.get(found.openerId)?.info;
    if (observed && !this.sameTarget(observed, known) && !this.sameTarget(observed, first))
      return null;
    this.learn(first);
    this.classifyTarget(first.targetId, this.targets.get(first.targetId));
    const child = await this.openerInfo(targetId);
    const ancestry = await this.heldAncestry(first, new Set([targetId]));
    const last = await this.openerInfo(found.openerId);
    const remembered = this.targets.get(found.openerId)?.info;
    if (
      !child ||
      !last ||
      ancestry === null ||
      !this.sameTarget(first, last) ||
      !this.sameTarget(found.info, child) ||
      !this.sameTarget(this.targets.get(targetId)?.info, found.info) ||
      (remembered && !this.sameTarget(remembered, known) && !this.sameTarget(remembered, last))
    )
      return null;
    this.learn(last);
    return (
      last.type === 'page' &&
      /^https?:/i.test(last.url) &&
      this.ownUrl(last.url) &&
      !ancestry &&
      !isHeld(last.targetId) &&
      crossOriginPage(child, last.url)
    );
  }

  async target(targetId, depth = 0, seen = new Set(), framedBlank = false, bag) {
    const rooted = depth === 0;
    const ownsListing = rooted && !this._listing;
    if (ownsListing) {
      this._listing = true;
      this._listedInfos = undefined;
      this.listedBag = bag ?? { infos: undefined };
    }
    if (rooted) {
      if (!this.listedBag) this.listedBag = bag ?? { infos: undefined };
      bag = this.listedBag;
    } else bag = bag ?? this.listedBag ?? { infos: undefined };
    try {
      return await this.judgeTarget(targetId, depth, seen, framedBlank, bag);
    } finally {
      if (ownsListing) {
        this._listing = false;
        this.listedBag = undefined;
        this._listedInfos = undefined;
      }
    }
  }

  async judgeTarget(targetId, depth, seen, framedBlank, bag) {
    if (seen.has(targetId)) return true;
    const found = await this.lookup(targetId);
    if (!found) return true;
    seen = new Set(seen);
    seen.add(targetId);
    if (isHeld(targetId) || isHeld(found.openerId)) {
      hold(targetId);
      found.guarded = true;
      return true;
    }
    const cross = await this.crossOpener(targetId, found, bag);
    if (
      cross === null ||
      isHeld(found.openerId) ||
      (cross &&
        inFlight(Date.now, globalThis.localStorage, ['link', 'extension'].includes(this.route)))
    ) {
      hold(targetId);
      found.guarded = true;
      return true;
    }
    if (depth > 64) return true;
    let refused = false;
    if (found.type === 'iframe') {
      if (await this.frameAncestry(targetId, found, depth, seen)) return true;
    } else if (found.parentId && found.parentId !== targetId) {
      refused = await this.target(found.parentId, depth + 1, seen, framedBlank, bag);
      if (isHeld(found.parentId)) {
        hold(targetId);
        found.guarded = true;
        return true;
      }
      if (refused && !this.targets.get(found.parentId)?.guarded) return true;
      refused = refused || (await this.createdOwner(found.parentId));
    }
    return (
      (await this.openerVerdict(targetId, found, cross, depth, seen, framedBlank, bag)) || refused
    );
  }

  inheritingBlank(found, framedBlank) {
    return (
      found.type === 'page' &&
      Boolean(found.openerId) &&
      found.info?.canAccessOpener !== false &&
      (framedBlank || INHERITING.test(found.url))
    );
  }

  rememberOpenerVerdict(targetId, found, opener) {
    if (opener !== 'protected' && opener !== 'unprotected') return;
    found.openerVerdict = opener;
    const entry = this.targets.get(targetId);
    if (entry) entry.openerVerdict = opener;
  }

  goneOpenerVerdict(found, blank) {
    return this.openerGoneUnsettled(found, blank) && found.openerVerdict !== 'unprotected'
      ? 'protected'
      : 'unprotected';
  }

  unreadOpenerVerdict(found) {
    if (found.openerVerdict === 'unprotected') return 'unprotected';
    if (found.openerVerdict === 'protected') return 'protected';
    return undefined;
  }

  noSuchTarget(answer) {
    const message = answer?.error?.message;
    return typeof message === 'string' && /^No target\b/i.test(message);
  }

  async openerVerdict(targetId, found, cross, depth, seen, framedBlank, bag) {
    const blank = this.inheritingBlank(found, framedBlank);
    const crossed = cross && !blank;
    let opener;
    if (crossed) opener = undefined;
    else if (found.openerId) {
      if (blank) {
        opener = await this.opener(found.openerId, depth, seen, true, bag);
        if (opener === 'unknown')
          opener = (await this.openerReallyGone(found.openerId, bag))
            ? this.goneOpenerVerdict(found, blank)
            : 'protected';
        else this.rememberOpenerVerdict(targetId, found, opener);
      } else {
        const live = await this.openerInfo(found.openerId);
        if (live) {
          this.learn(live);
          opener = await this.opener(found.openerId, depth, seen, false, bag);
          this.rememberOpenerVerdict(targetId, found, opener);
        } else if (await this.openerReallyGone(found.openerId, bag))
          opener = this.goneOpenerVerdict(found, blank);
        else opener = this.unreadOpenerVerdict(found);
      }
    }
    const lent = found.type === 'page' && !crossed && !emptyNoAccess(found.info);
    if (isHeld(found.openerId) || (opener === 'protected' && lent)) {
      hold(targetId);
      found.guarded = true;
      return true;
    }
    if (blank && opener !== 'unprotected') return true;
    return this.classifyTarget(targetId, found, opener);
  }

  sessionTarget(sessionId) {
    return this.sessions.get(sessionId)?.targetId ?? this.navSessions.get(sessionId)?.targetId;
  }

  frameOwner(targetId) {
    const seen = new Set([targetId]);
    let frame = this.targets.get(targetId)?.parentFrameId ?? this.parents.get(targetId);
    while (frame && !seen.has(frame) && seen.size < 64) {
      seen.add(frame);
      if (this.is.url(this.frames.get(frame))) return TAINTED;
      const owner = this.frameTarget(frame);
      if (owner) return owner;
      frame = this.parents.get(frame);
    }
    return undefined;
  }

  frameTarget(frame) {
    if (this.targets.has(frame)) return frame;
    for (const [targetId, root] of this.frameRoots) if (root === frame) return targetId;
    return undefined;
  }

  frameParents(targetId) {
    const known = this.targets.get(targetId);
    const parents = new Set();
    const reported = known?.info?.parentId ?? known?.parentId;
    if (reported && reported !== targetId) parents.add(reported);
    for (const entry of this.sessions.values()) {
      if (entry.targetId !== targetId || entry.parent === undefined) continue;
      const owner = this.sessionTarget(entry.parent);
      if (owner) parents.add(owner);
    }
    const framed = this.frameOwner(targetId);
    if (framed) parents.add(framed);
    return parents;
  }

  frameLineage(targetId) {
    const lineage = [];
    const seen = new Set([targetId]);
    let next = [targetId];
    while (next.length && seen.size < 64) {
      const parents = next.flatMap((id) => [...this.frameParents(id)]);
      next = [];
      for (const id of parents) {
        if (seen.has(id) || id === TAINTED) continue;
        seen.add(id);
        lineage.push(id);
        if (this.targets.get(id)?.type === 'iframe') next.push(id);
      }
    }
    return lineage;
  }

  async frameAncestry(targetId, found, depth, seen) {
    const parents = this.frameParents(targetId);
    if (parents.size !== 1) return true;
    const [parent] = parents;
    if (parent === TAINTED) return true;
    if (isHeld(parent)) {
      hold(targetId);
      found.guarded = true;
      return true;
    }
    return (await this.target(parent, depth + 1, seen)) || this.createdOwner(parent);
  }

  frameHinted(targetId, depth = 0) {
    const parents = this.frameParents(targetId);
    if (parents.size !== 1 || depth > 16) return true;
    const [parent] = parents;
    const known = this.targets.get(parent);
    return (
      parent === TAINTED ||
      this.relatedHeld(parent) ||
      known.guarded ||
      this.is.target(known) ||
      (known.type === 'iframe' && this.frameHinted(parent, depth + 1))
    );
  }

  async frameRefused(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (this.targets.get(entry?.targetId)?.type !== 'iframe') return false;
    if (
      entry.parent !== undefined &&
      (this.blocked.has(entry.parent) || this.gone.has(entry.parent))
    )
      return true;
    return this.current(entry.targetId);
  }

  async freshFrames(targetId, limit, chain = new Set([targetId])) {
    for (const id of this.frameParents(targetId)) {
      if (id === TAINTED || chain.has(id) || chain.size > 64) return true;
      if (await this.current(id, limit, undefined, new Set(chain).add(id))) return true;
    }
    return false;
  }

  classifyTarget(targetId, found, opener) {
    if ((found.was || found.guarded) && this.proofCommits.get(targetId)?.url === BLANKED) {
      found.guarded = true;
      return true;
    }
    if (this.recalled.has(targetId)) return true;
    const verdict = this.is.target({
      url: found.url,
      type: found.type,
      previous: found.was,
      opener,
    });
    if (verdict && !INHERITING.test(found.url)) found.real = true;
    if (!found.real && ORDINARY.test(found.url) && !this.is.url(found.url)) {
      if (found.url === BLANKED && (found.was || found.guarded)) {
        found.was = true;
        found.guarded = false;
      } else {
        found.guarded = false;
        found.was = false;
      }
    }
    found.guarded = found.guarded || verdict;
    return found.guarded;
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
    const sticky = known.was || known.guarded;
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

  holdClientAttachEvent(targetId, message, parent, sessionId, viaBlank = false) {
    let pending = this.pendingClientAttaches.get(targetId);
    if (!pending) {
      pending = {
        held: [],
        timer: setTimeout(() => this.expireClientAttachHold(targetId), ANSWER_MS),
      };
      pending.timer.unref?.();
      this.pendingClientAttaches.set(targetId, pending);
    }
    pending.held.push({ message, parent, sessionId, viaBlank });
  }

  async resumeClientAttachEvent(item, replySessionId) {
    if (item.sessionId !== replySessionId) {
      this.cut(item.sessionId, item.parent, false);
      return;
    }
    const { message, parent } = item;
    if (item.viaBlank) {
      await this.blank(message, true);
      return;
    }
    const info = message.params?.targetInfo ?? {};
    if (await this.watch(item.sessionId, info.targetId, parent, info))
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

  suppressReplacedBlankAttach(sessionId, info, parent, message, viaBlank = false) {
    if (!this.replacedBlank(info)) return false;
    if (this.clientAttached.has(sessionId)) return false;
    if (this.clientAttachPending(info.targetId)) {
      this.holdClientAttachEvent(info.targetId, message, parent, sessionId, viaBlank);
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
        frames.filter((frame) => frame.url.startsWith('chrome-error:')).map((frame) => frame.id)
      ),
    };
  }

  errorReady(targetId, scope, view) {
    if (
      !scope?.tree ||
      !scope.setup ||
      view?.targetId !== targetId ||
      !view.root ||
      view.root !== scope.root ||
      scope.treeFrames.size !== 1 ||
      scope.pending ||
      scope.owners.size ||
      scope.remoteOwners.size ||
      scope.attachedFrames.size ||
      scope.protectedOwner ||
      this.relatedFrames(scope.frames).size !== 1
    )
      return false;
    const roots = new Set([targetId, scope.root]);
    for (const [id, child] of this.scopes)
      if (id !== targetId && roots.has(child.parent)) return false;
    for (const [id, child] of this.targets) {
      if (id === targetId || child.type !== 'iframe') continue;
      const parent = child.parentId ?? this.scopes.get(id)?.parent ?? this.parents.get(id);
      if (!parent || roots.has(parent)) return false;
    }
    return true;
  }

  scopeReady(targetId, scope, view) {
    return Boolean(scope?.ready || this.errorReady(targetId, scope, view));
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
    if (
      !this.extensionFrames ||
      typeof this.privateFrames !== 'function' ||
      !(scope.remoteBackendOwners?.size ?? scope.remoteOwners.size)
    )
      return;
    scope.privatePlaced = false;
    const revision = this.revisions.get(targetId);
    const loader = scope.loader;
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
      scope.privatePlacement = {
        outcome: 'suspended',
        framesRevision: list?.revision,
        tabRevision: revision,
      };
      return;
    }
    const frames = list?.frames;
    if (Array.isArray(frames) && frames.some((frame) => frame?.kind === 'protected')) {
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
      scope.privatePlacement = {
        outcome: 'suspended',
        framesRevision: list?.revision,
        tabRevision: revision,
      };
      this.replaceDebuggerLease(targetId, 'suspended');
      return;
    }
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
    const rooted = Boolean(complete && this.rootedPrivateFrames(frames));
    if (rooted) {
      for (const owner of list.remoteOwners)
        this.recordOwner(scope, {
          ...scope.remoteBackendOwners.get(owner.backendNodeId),
          frameId: owner.frameId,
        });
    }
    scope.privatePlaced = rooted;
    scope.privatePlacement = {
      outcome: rooted ? 'rooted' : 'suspended',
      framesRevision: list.revision,
      tabRevision: revision,
    };
    this.replaceDebuggerLease(targetId, rooted ? 'placed' : 'suspended');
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

  unavailableFrame(frameId, url, view) {
    return url === undefined || url === '' || (this.errorFrames.has(frameId) && !view);
  }

  holding(targetId) {
    const nav = this.navs.get(targetId);
    return nav?.holds === true && !nav.failed;
  }

  childLocked(id, scope, holds, seen, view) {
    if (id === scope.root) return false;
    if (
      scope.extensionOwners?.has(id) &&
      !this.is.url(this.frames.get(id)) &&
      !this.errorFrames.has(id)
    )
      return false;
    if (holds && !LISTED_FRAME.test(this.frames.get(id))) return true;
    if (
      !holds &&
      (scope.remoteOwners.has(id) || this.targets.get(id)?.type === 'iframe') &&
      this.pageLocked(id, new Set(seen), false, view)
    )
      return true;
    return !this.parents.has(id) || !this.frames.has(this.parents.get(id));
  }

  pageLocked(targetId, seen = new Set(), blankRoot = false, view) {
    if (!targetId || seen.has(targetId)) return true;
    seen.add(targetId);
    const scope = this.scopes.get(targetId);
    if (!this.scopeReady(targetId, scope, view) || (view && scope.committed)) return true;
    for (const [child, entry] of this.scopes) {
      if (entry.parent === targetId && this.pageLocked(child, new Set(seen), false, view))
        return true;
    }
    if (scope.privatePlaced) return Boolean(view);
    if (scope.remoteBackendOwners?.size) return true;
    const holds = this.holding(targetId);
    for (const id of this.relatedFrames(scope.frames)) {
      const url = this.frames.get(id);
      const marked =
        scope.extensionOwners?.has(id) && !this.is.url(url) && !this.errorFrames.has(id);
      if (this.unavailableFrame(id, url, view) && !marked) return true;
      if (this.is.url(url) && !(blankRoot && id === scope.root) && !view?.errors.has(id))
        return true;
      if (this.childLocked(id, scope, holds, seen, view)) return true;
    }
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

  locked(sessionId, blankRoot = false) {
    const targetId = this.scopeTarget(sessionId);
    if (!targetId) return true;
    const seen = new Set();
    let id = targetId;
    while (id) {
      if (seen.has(id) || this.pageLocked(id, new Set(), blankRoot && id === targetId)) return true;
      seen.add(id);
      id = this.scopes.get(id)?.parent;
    }
    return false;
  }

  blankAdmission(message) {
    return (
      message?.method === 'Page.captureScreenshot' &&
      this.shots.has(requestKey(message)) &&
      !this.locked(message.sessionId, true)
    );
  }

  shouldStopCast(sessionId) {
    const targetId = this.scopeTarget(sessionId);
    return this.locked(sessionId) || Boolean(targetId && this.extensionPresent(targetId));
  }

  forgetCast(sessionId) {
    if (!this.casts.has(sessionId)) return false;
    this.casts.delete(sessionId);
    void this.call('Page.stopScreencast', {}, sessionId);
    return true;
  }

  stopCasts() {
    for (const message of new Set([...this.asked.values(), ...this.answering])) {
      if (
        pageScoped(message.method) &&
        this.locked(message.sessionId) &&
        !this.blankAdmission(message)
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
    scope.treeFrames = new Set(all.map((frame) => frame.id));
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
    if (this.targets.get(targetId)?.type === 'iframe' && !scope.parent) scope.ready = false;
    for (const frame of all) {
      const url = this.framed(frame);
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
    if (!node.contentDocument) scope.remoteOwners.add(node.frameId);
    scope.frames.add(node.frameId);
    if (!this.frames.has(node.frameId)) this.frames.set(node.frameId, '');
    if (!this.parents.has(node.frameId)) this.parents.set(node.frameId, scope.root);
    const marker = this.extensionFrameMarker(node.sliccExtensionFrame);
    if (marker) {
      this.noteExtensionMarker(scope, node.frameId, marker);
      return;
    }
    const source = (node.attributes ?? []).indexOf('src');
    const evidence = [
      source < 0 ? undefined : node.attributes[source + 1],
      node.contentDocument?.documentURL,
    ];
    if (scope.attachedFrames.has(node.frameId) && evidence.some((url) => this.is.url(url))) {
      scope.protectedOwner = true;
      scope.knownProtectedOwner ||= evidence.some((url) => !inherits(url) && this.is.url(url));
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
    this.stopCasts();
    const entry = { sessionId, again: false };
    this.placementsPending.set(targetId, entry);
    entry.promise = Promise.resolve().then(() => this.placeNext(targetId, entry));
    this.placing.set(targetId, entry.promise);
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
      attached.error && attached.error.message !== NO_AUTO_ATTACH && { error: attached.error },
      cleanupFailed && { error: disabled.error },
    ].filter(Boolean);
    const { soft, broken } = await this.markSetupRefusal(targetId, setupErrors);
    scope.setup = Boolean(
      (!enabled.error || soft) &&
        (!attached.error || attached.error.message === NO_AUTO_ATTACH || soft)
    );
    const provenErrorPage = soft;
    if (provenErrorPage) scope.ownersReady = true;
    await this.placePrivateFrames(targetId, deadline);
    const late = deadline !== undefined && Date.now() >= deadline;
    const moved = deadline !== undefined && this.revisions.get(targetId) !== revision;
    scope.failed = (soft ? false : broken) || !scope.ownersReady || late || moved;
    scope.ready = Boolean(scope.tree && !scope.failed && !scope.pending);
    if (this.targets.get(targetId)?.type === 'iframe' && !scope.parent) scope.ready = false;
    if (!this.pageLocked(targetId) && this.debuggerLeases.get(targetId)?.state === 'suspended')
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
    if (this.scopes.has(info.targetId) && this.is.url(info.url))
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

  scopeFrames({ method, params = {} }, targetId) {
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
      params.context?.auxData?.type === 'isolated' && EXTENSIONS.test(params.context?.origin ?? '');
    if (
      method === 'Runtime.executionContextCreated' &&
      !foreign &&
      this.is.contextOrigin(params.context?.origin)
    ) {
      this.commitScope(targetId);
      const id = params.context.auxData?.frameId;
      if (id) {
        this.scope(targetId).frames.add(id);
        this.frames.set(id, params.context.origin);
      } else this.scope(targetId).ready = false;
    }
    if (method === 'Page.frameDetached') {
      if (params.reason === 'swap') {
        this.frames.set(params.frameId, '');
        for (const [id, scope] of this.scopes) if (scope.root === params.frameId) this.refresh(id);
      } else this.removeFrame(params.frameId);
      this.refresh(targetId);
    }
  }

  scopeNavigated(frame, targetId) {
    this.forgetBindings(frame.id, frame.parentId ? undefined : targetId);
    const scope = this.scope(targetId);
    const priorRoot = this.frameRoots.get(targetId);
    if (!frame.parentId && priorRoot && priorRoot !== frame.id) this.forgetFailedUrl(targetId);
    if (frame.id === scope.root || frame.id === priorRoot || (!frame.parentId && !scope.root)) {
      if (scope.root && frame.id !== scope.root) {
        this.frames.delete(scope.root);
        this.parents.delete(scope.root);
      } else {
        for (const id of scope.frames) if (id !== targetId) this.removeFrame(id);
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
    if (typeof frame.loaderId === 'string' && frame.loaderId) {
      const previous = this.frameLoaders.get(frame.id);
      this.frameLoaders.set(frame.id, frame.loaderId);
      if (previous !== undefined && previous !== frame.loaderId) {
        this.forgetProbeFrame(frame.id);
        this.forgetFailedUrl(targetId);
      }
    }
    if (frame.parentId) {
      this.parents.set(frame.id, frame.parentId);
      this.refresh(targetId);
    }
  }

  removeFrame(frameId) {
    const gone = new Set([frameId]);
    for (let size = 0; size !== gone.size; ) {
      size = gone.size;
      for (const [id, parent] of this.parents) if (gone.has(parent)) gone.add(id);
      for (const [id, scope] of this.scopes) if (gone.has(scope.parent)) gone.add(id);
    }
    this.forgetBindings(frameId, undefined, gone);
    for (const id of gone) {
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
        this.strandable(proof.targetId, proof.nav)
    );
  }

  fresh(proof) {
    return (
      this.currentProof(proof) && !this.pageLocked(proof.targetId, new Set(), false, proof.view)
    );
  }

  async stranded(targetId) {
    let nav = this.navs.get(targetId);
    if (
      !nav &&
      this.tabs.get(targetId)?.admitted &&
      this.tabs.get(targetId)?.error &&
      !this.relatedHeld(targetId)
    ) {
      this.touch(targetId);
      nav = this.navs.get(targetId);
      if (nav) await nav.ready;
    }
    if (!this.strandable(targetId, nav)) return null;
    if (!(await this.placed(nav.session)) || !this.strandable(targetId, nav)) return null;
    const proof = { targetId, nav, revision: this.revisions.get(targetId) };
    const answer = await this.answered(this.call('Page.getFrameTree', {}, nav.session));
    if (!this.currentProof(proof)) return null;
    const frames = answer && !answer.error ? this.documentFrames(answer.result?.frameTree) : null;
    if (!frames || frames[0].parentId) return null;
    if (frames.some((frame) => this.frameLive(frame))) {
      this.commitScope(targetId);
      return null;
    }
    proof.view = this.errorView(targetId, frames);
    if (!this.fresh(proof)) return null;
    for (const frame of frames) this.noteError(frame, nav.session);
    if (frames[0].url === ERROR_PAGE && this.protectedFrame(frames[0]) && !nav.scrub) {
      if (!this.declinedBlank(nav, frames[0])) nav.scrub = this.scrubbing(nav, frames[0]);
      nav.erred = true;
    }
    this.targets.get(targetId).real = false;
    if (this.is.url(this.targets.get(targetId).reported))
      for (const [id, entry] of this.sessions)
        if (entry.targetId === targetId && !this.quarantined.has(id))
          this.quarantine(id, this.hints.get(targetId) ?? {});
    return proof;
  }

  async frame(frameId, strict = false) {
    if (frameId === undefined) return false;
    if (this.errorFrames.has(frameId)) return true;
    for (const scope of this.scopes.values()) {
      if (scope.extensionOwners?.has(frameId)) return true;
    }
    if (this.targets.has(frameId)) return this.target(frameId);
    if (this.frames.has(frameId)) {
      const url = this.frames.get(frameId);
      if (this.is.url(url)) return true;
      return strict && (url === '' || inherits(url)) && (await this.inherited(frameId, 0));
    }
    if (await this.lookup(frameId)) return this.target(frameId);
    if (strict) return true;
    this.frames.set(frameId, '');
    return false;
  }

  async inherited(frameId, depth) {
    const parent = this.parents.get(frameId);
    if (parent === undefined || depth > 16) return true;
    if (this.targets.has(parent)) return this.target(parent);
    if (!this.frames.has(parent)) return true;
    const url = this.frames.get(parent);
    if (this.is.url(url)) return true;
    if (url === '' || inherits(url)) return this.inherited(parent, depth + 1);
    return false;
  }

  hidden(sessionId) {
    return sessionId !== undefined && (this.blocked.has(sessionId) || !this.shown.has(sessionId));
  }

  refusePending(sessionId) {
    if (sessionId === undefined) return;
    this.autoAttachments.delete(sessionId);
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
    this.blocked.add(sessionId);
    this.refusePending(sessionId);
    const entry = this.sessions.get(sessionId);
    const targetId = entry?.targetId;
    for (const [child, owned] of this.sessions)
      if (
        child !== sessionId &&
        this.targets.get(owned.targetId)?.type === 'iframe' &&
        (owned.parent === sessionId ||
          (targetId && this.frameLineage(owned.targetId).includes(targetId)))
      )
        this.cut(child, undefined, guardTarget);
    this.decide(targetId);
    if (targetId && guardTarget) {
      const known = this.targets.get(targetId) ?? { url: '' };
      this.targets.set(targetId, { ...known, was: true, guarded: true });
    }
    const outer = parent ?? entry?.parent;
    if (entry && this.shown.has(sessionId)) {
      entry.cutNotified = true;
      this.deliver({
        method: 'Target.detachedFromTarget',
        params: { sessionId },
        ...(outer ? { sessionId: outer } : {}),
      });
    }
    if (entry && this.tabSessions.has(sessionId) && targetId && !outer)
      this.deliver({ method: 'Target.targetDestroyed', params: { targetId } });
    if (this.pausedSessions.delete(sessionId))
      void this.call('Runtime.runIfWaitingForDebugger', {}, sessionId);
    void this.call('Target.detachFromTarget', { sessionId }, outer);
    if (this.tabPages.get(outer)?.session === sessionId)
      this.cut(outer, this.sessions.get(outer)?.parent, false);
    this.cutWorkersOf(sessionId, targetId);
  }

  cutWorkersOf(sessionId, targetId) {
    if (this.device) return;
    const cut = [];
    for (const [worker, creator] of this.workerCreators) {
      const info = creator.params?.targetInfo ?? {};
      if (
        creator.sessionId === sessionId ||
        (targetId !== undefined && (info.parentId === targetId || info.openerId === targetId))
      )
        cut.push(worker);
    }
    for (const worker of cut) this.dropWorker(worker);
  }

  markWorkerTarget(targetId) {
    if (targetId !== undefined) kept(this.workerTargetsCut, targetId);
  }

  clearWorkerTarget(targetId) {
    if (targetId !== undefined) this.workerTargetsCut.delete(targetId);
  }

  workerCutHonored(info, parent) {
    if (!this.workerTargetsCut.has(info.targetId)) return false;
    if (this.creatorSessionAlive(info, parent)) {
      this.clearWorkerTarget(info.targetId);
      return false;
    }
    return true;
  }

  creatorSessionAlive(info, parent) {
    if (
      parent !== undefined &&
      this.sessions.has(parent) &&
      this.shown.has(parent) &&
      !this.blocked.has(parent)
    )
      return true;
    for (const id of [info.parentId, info.openerId]) {
      if (!id) continue;
      for (const [session, entry] of this.sessions) {
        if (entry.targetId === id && this.shown.has(session) && !this.blocked.has(session))
          return true;
      }
    }
    return false;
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
    const targetId = entry?.targetId ?? creator?.params?.targetInfo?.targetId;
    if (this.workerCutPermanent(worker)) this.markWorkerTarget(targetId);
    if (entry && this.gone.has(creator?.sessionId)) entry.parent = undefined;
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
    if (worker !== undefined && !this.workerOpen(worker)) {
      if (this.workerCutPermanent(worker)) this.closeWorker(worker);
      if (next.id === undefined) return null;
      return {
        id: next.id,
        sessionId: next.sessionId,
        error: { code: -32000, message: PROTECTED },
      };
    }
    return this.discoveredWorker(next, worker) ? null : next;
  }

  shownWorker(targetId) {
    const worker = this.workerFor(targetId);
    if (worker === undefined) return false;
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

  discoveredWorker(message, worker) {
    if (!DISCOVERY_EVENTS.has(message.method)) return false;
    const params = message.params ?? {};
    const targetId = params.targetInfo?.targetId ?? params.targetId;
    const type = params.targetInfo?.type ?? this.targets.get(targetId)?.type;
    if (!WORKER_TYPES.has(type)) return false;
    return worker === undefined || !this.shownWorker(targetId);
  }

  workerChain(creator) {
    const info = creator?.params?.targetInfo ?? {};
    const chain = new Set();
    const pending = [
      [this.sessions.get(creator?.sessionId)?.targetId, 0],
      [info.parentId, 0],
      [info.openerId, 0],
    ];
    while (pending.length) {
      const [id, depth] = pending.pop();
      if (id === undefined || chain.has(id)) continue;
      if (depth > 8) return null;
      chain.add(id);
      const known = this.targets.get(id);
      for (const next of [known?.openerId, known?.parentId, known?.info?.openerId])
        pending.push([next, depth + 1]);
      for (const [, ancestry] of this.workerCreators) {
        if (ancestry.params?.targetInfo?.targetId !== id) continue;
        const parent = ancestry.sessionId;
        pending.push([this.sessions.get(parent)?.targetId, depth + 1]);
        const parentInfo = ancestry.params?.targetInfo ?? {};
        pending.push([parentInfo.parentId, depth + 1]);
        pending.push([parentInfo.openerId, depth + 1]);
        if (this.workerCreators.has(parent))
          pending.push([this.workerCreators.get(parent)?.params?.targetInfo?.targetId, depth + 1]);
      }
    }
    return chain;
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
      current = this.workerCreators.has(parent) ? parent : undefined;
    }
    const chain = this.workerChain(this.workerCreators.get(worker));
    if (!chain) return true;
    for (const id of chain) {
      const known = this.targets.get(id);
      if (
        isHeld(id) ||
        this.creatorFailed.has(id) ||
        known?.guarded === true ||
        this.is.url(known?.url) ||
        this.createdPending(known?.info, id)
      )
        return true;
    }
    return false;
  }

  rejudgeWorkers(targetId) {
    if (targetId === undefined || this.device) return;
    for (const [worker, creator] of this.workerCreators) {
      const chain = this.workerChain(creator);
      if (!chain || chain.has(targetId)) void this.judgeWorker(worker, creator);
    }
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
          if (!unsafe) this.clearWorkerTarget(creator.params?.targetInfo?.targetId);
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

  async withheld(sessionId, foreign) {
    return this.hidden(sessionId) || foreign || (await this.creatorTurned(sessionId));
  }

  async creatorTurned(sessionId) {
    if (!this.workerCreators.has(sessionId)) return false;
    await this.freshCreators(sessionId);
    if ((await this.settledWorker(sessionId)) === 'safe' && !this.workerTurnedNow(sessionId))
      return false;
    this.closeWorker(sessionId);
    return true;
  }

  async freshCreators(worker) {
    const creator = this.workerCreators.get(worker);
    const chain = creator && this.workerChain(creator);
    if (!chain) return;
    const { failed, moved } = await this.freshChain(chain);
    if (failed) {
      this.workerVerdicts.set(worker, Promise.resolve(true));
      this.workerStates.set(worker, 'failed');
      return;
    }
    for (const id of moved) this.rejudgeWorkers(id);
  }

  async freshChain(chain) {
    const now = Date.now();
    const stale = [...chain].filter(
      (id) =>
        this.creatorFailed.has(id) ||
        (this.targets.has(id) && now - this.targets.get(id).at >= CREATOR_FRESH_MS)
    );
    const reads = await Promise.all(stale.map((id) => this.creatorRead(id)));
    return {
      failed: reads.includes(null),
      moved: stale.filter((_, index) => reads[index]),
    };
  }

  creatorRead(targetId) {
    if (this.creatorReads.has(targetId)) return this.creatorReads.get(targetId);
    const failed = this.creatorFailed.get(targetId);
    if (failed !== undefined && Date.now() - failed < CREATOR_FRESH_MS)
      return Promise.resolve(null);
    const before = this.targets.get(targetId)?.info;
    const read = this.openerInfo(targetId).then((info) => {
      this.creatorReads.delete(targetId);
      if (!info) {
        this.creatorFailed.set(targetId, Date.now());
        return null;
      }
      this.creatorFailed.delete(targetId);
      this.learn(info);
      return failed !== undefined || !this.sameTarget(before, info);
    });
    this.creatorReads.set(targetId, read);
    return read;
  }

  createdUnset(info) {
    const url = info?.url;
    return typeof url !== 'string' || url === '' || inherits(url) || !URL.canParse(url);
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

  errorOrdinaryFailed(failed) {
    return ordinaryFailedUrl(failed, this.is);
  }

  rememberFailedUrl(targetId, failed, frameId, loaderId) {
    if (typeof failed !== 'string' || !failed || !targetId) return;
    const root = frameId ?? this.frameRoots.get(targetId);
    const loader = loaderId ?? (root ? this.frameLoaders.get(root) : undefined);
    const current = root ? this.frameLoaders.get(root) : undefined;
    if (loader && current && loader !== current) return;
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

  errorLoaderMoved(root, loaderAtStart) {
    const loaderNow = root ? this.frameLoaders.get(root) : undefined;
    return Boolean(loaderAtStart && loaderNow && loaderAtStart !== loaderNow);
  }

  errorFailedSame(targetId, frame) {
    const record = this.errorFailedRecord(this.errored.get(targetId));
    return record && frame.loaderId && record.loader === frame.loaderId ? record.url : undefined;
  }

  async errorFailedUrl(targetId) {
    const root = this.frameRoots.get(targetId);
    const loaderAtStart = root ? this.frameLoaders.get(root) : undefined;
    const session = this.navs.get(targetId)?.session;
    if (!session) return undefined;
    const tree = await this.answered(this.call('Page.getFrameTree', {}, session));
    const frame = tree?.result?.frameTree?.frame;
    if (this.errorLoaderMoved(root, loaderAtStart) || !this.errorPageUrl(frame?.url))
      return undefined;
    if (typeof frame.unreachableUrl === 'string' && frame.unreachableUrl) {
      this.rememberFailedUrl(targetId, frame.unreachableUrl, frame.id, frame.loaderId);
      return frame.unreachableUrl;
    }
    return this.errorFailedSame(targetId, frame);
  }

  popupShaped(info, targetId = info?.targetId) {
    const id = targetId ?? info?.targetId;
    if (!id) return false;
    const openerId = info?.openerId ?? this.targets.get(id)?.openerId;
    return typeof openerId === 'string' && openerId.length > 0;
  }

  async errorUnproven(info, targetId = info?.targetId) {
    if (!this.errorPageUrl(info?.url)) return false;
    if (!this.popupShaped(info, targetId)) return false;
    return !this.errorOrdinaryFailed(await this.errorFailedUrl(targetId));
  }

  createdPending(info, targetId = info?.targetId) {
    const nav = this.navs.get(targetId);
    if (!nav?.created || nav.failed || inherits(nav.created) || this.is.url(nav.created))
      return false;
    if (!this.createdUnset(info)) {
      nav.created = undefined;
      return false;
    }
    return Boolean(info?.openerId) || info?.canAccessOpener === true;
  }

  async createdReady(targetId, limit = PROBE_WAIT) {
    const nav = this.navs.get(targetId);
    if (!nav?.created || nav.failed || inherits(nav.created) || this.is.url(nav.created)) return;
    const deadline = Date.now() + limit;
    while (Date.now() < deadline) {
      const left = deadline - Date.now();
      if (left <= 0) return;
      const answer = await this.within(
        this.call('Target.getTargetInfo', { targetId }),
        Math.min(ANSWER_MS, left)
      );
      const info = answer?.result?.targetInfo;
      if (!answer || answer.error || info?.targetId !== targetId || typeof info.type !== 'string')
        return;
      this.learn(info);
      if (!this.createdPending(info, targetId)) return;
      await pause(POLL_MS);
    }
  }

  async createdOwner(targetId) {
    if (!this.navs.get(targetId)?.created) return false;
    const { answer, raw } = await this.createdTargetInfo(targetId);
    if (!answer || answer.error || raw?.targetId !== targetId) return true;
    this.learn(raw);
    return this.createdPending(raw, targetId);
  }

  async currentInfo(targetId, limit = ANSWER_MS, ...rest) {
    const prefetched = rest.length > 0;
    const early = rest[0];
    if (prefetched && early?.listedReject !== undefined) throw early.listedReject;
    const useEarly =
      prefetched &&
      typeof early?.arrivedAt === 'number' &&
      early.events === this.listedEvents &&
      Date.now() - early.arrivedAt <= LISTED_FRESH_MS;
    const answer = useEarly
      ? early.answer
      : await this.within(this.call('Target.getTargetInfo', { targetId }), limit);
    let info = answer?.result?.targetInfo;
    if (!answer || answer.error || info?.targetId !== targetId || typeof info.type !== 'string')
      return undefined;
    this.learn(info);
    if (info.type === 'iframe' && (await this.freshFrames(targetId, limit, rest[1])))
      return undefined;
    if (this.createdPending(info, targetId)) {
      ({ raw: info } = await this.createdTargetInfo(targetId));
      if (!info || info.targetId !== targetId || this.createdUnset(info)) return undefined;
      this.learn(info);
    }
    return info;
  }

  async current(targetId, limit = ANSWER_MS, ...rest) {
    const info = await this.currentInfo(targetId, limit, ...rest);
    if (!info) return true;
    const bag = { infos: undefined };
    this.listedBag = bag;
    this._listing = true;
    this._listedInfos = undefined;
    try {
      if (await this.target(targetId, 0, new Set(), false, bag)) return true;
    } finally {
      this._listing = false;
      this.listedBag = undefined;
      this._listedInfos = undefined;
    }
    if (!URL.canParse(info.url)) {
      if (info.url === '' && info.type === 'tab') return false;
      if (info.url !== '' || !NAV_TYPES.has(info.type)) return true;
      this.touch(targetId);
      const nav = this.navs.get(targetId);
      if (!nav) return true;
      await nav.ready;
      if (nav.failed || !(await this.verify(nav.session))) return true;
      this.learn({ ...info, url: this.frames.get(this.frameRoots.get(targetId)) });
    }
    this.listedBag = bag;
    this._listing = true;
    try {
      return await this.target(targetId, 0, new Set(), false, bag);
    } finally {
      this._listing = false;
      this.listedBag = undefined;
      this._listedInfos = undefined;
    }
  }

  relatedProof(owner, targetId) {
    const seen = new Set();
    for (let id = targetId; id && !seen.has(id); id = this.targets.get(id)?.parentId) {
      if (id === owner) return true;
      seen.add(id);
    }
    return false;
  }

  uncertainProof(targetId, uncertain = true, cause = 'unverified') {
    if (!targetId || this.retiredTargets.has(targetId)) return false;
    if (uncertain) {
      if (!this.failedProof.has(targetId) || cause !== 'attaching iframe')
        this.failedProof.set(targetId, cause);
      this.proofNeeded.add(targetId);
      this.proofEpoch.set(targetId, (this.proofEpoch.get(targetId) ?? 0) + 1);
      this.proofCommits.delete(targetId);
    }
    for (const command of this.pendingContent)
      if (this.relatedProof(this.sessions.get(command.sessionId)?.targetId, targetId))
        this.unsafe.add(command);
    return false;
  }

  async proveContent(message) {
    if (!message.sessionId || !contentRead(message.method)) return true;
    const owner = this.sessions.get(message.sessionId)?.targetId;
    for (const record of this.contextChecks.get(message.sessionId)?.values() ?? [])
      if (!record.done && (await this.answered(record.promise)) !== true) return false;
    const needed = [...this.proofNeeded].filter((id) => {
      const root = this.frameRoots.get(id) ?? this.scopes.get(id)?.root ?? id;
      return (
        this.relatedProof(owner, id) &&
        !(id !== owner && this.targets.get(id)?.type === 'iframe' && this.errorFrames.has(root))
      );
    });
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
          ? this.inspect(session, id, entry.parent)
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
    const witness = this.failedProof.get(entry?.targetId)?.childProof;
    const commit = entry?.contextTurn && this.navs.get(entry.targetId)?.contextCommit;
    const failed = this.failedScope(message.sessionId, commit);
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
      this.failedScope(sessionId, arrival?.commit)
    );
  }

  failedScope(sessionId, commit, except) {
    const entry = this.sessions.get(sessionId);
    for (const [id, cause] of this.failedProof) {
      if (cause === except || !this.relatedProof(entry?.targetId, id)) continue;
      if (
        commit &&
        commit === cause.nav?.contextCommit &&
        cause.entry === entry &&
        cause.epoch === this.proofEpoch.get(id) &&
        this.verifiedReplacement(cause, this.navs.get(id))
      )
        continue;
      return true;
    }
    return false;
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

  bindingPlaced({ sessionId, params }, binding) {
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
      if (frame === scope.root) {
        if (!scope.parent) return true;
        target = scope.parent;
      }
      seen.add(frame);
    }
    return false;
  }

  rememberBindingRequest(message) {
    if (message.method !== 'Page.createIsolatedWorld') return;
    const session = this.sessions.get(message.sessionId);
    if (session)
      (session.bindings ??= new Map()).set(message, { frameId: message.params?.frameId });
  }

  receiveBinding(message, was) {
    const { sessionId, method, params = {}, result } = message;
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (method === 'Runtime.bindingCalled') {
      const binding = session.bindings?.get(params.executionContextId);
      if (this.bindingPlaced(message, binding)) this.bindingEvents.set(message, binding);
    }
    if (method === 'Runtime.executionContextsCleared') delete session.bindings;
    if (method === 'Runtime.executionContextDestroyed')
      session.bindings?.delete(params.executionContextId);
    if (method === 'Runtime.executionContextCreated' && params.context) {
      const { id, auxData } = params.context;
      if (auxData?.type === 'isolated' && typeof auxData.frameId === 'string' && auxData.frameId)
        (session.bindings ??= new Map()).set(id, { frameId: auxData.frameId });
      else session.bindings?.delete(id);
    }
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
    }
    if (method === 'Runtime.executionContextDestroyed') {
      this.retireContext(previous?.get(params.executionContextId));
      previous?.delete(params.executionContextId);
    }
    const context = params.context;
    if (
      method !== 'Runtime.executionContextCreated' ||
      !context?.auxData?.isDefault ||
      (!this.runtimes.has(sessionId) && !this.primed.has(sessionId))
    )
      return;
    const records = previous ?? new Map();
    this.retireContext(records.get(context.id));
    this.contextChecks.set(sessionId, records);
    const entry = this.sessions.get(sessionId);
    const targetId = entry?.targetId;
    const nav = this.navs.get(targetId);
    const loader = nav?.contextCommit?.loader ?? this.scopes.get(targetId)?.loader;
    const record = { message, entry, nav, targetId, loader, done: false };
    const root = this.frameRoots.get(targetId);
    const frame = context.auxData.frameId;
    if (
      (this.native || this.placement) &&
      entry &&
      this.contextOwners.get(message)?.entry === entry &&
      typeof context.uniqueId === 'string' &&
      context.uniqueId &&
      !this.failedScope(sessionId) &&
      frame !== root &&
      this.scopes.get(targetId)?.treeFrames?.has(frame) &&
      !this.locked(sessionId) &&
      !this.contextRetryBlocked(record)
    ) {
      const url = this.targets.get(targetId)?.url;
      if (this.native && nav && loader && root) record.child = { root, url };
      else if (this.placement) record.childRoot = { id: root, url };
    }
    records.set(context.id, record);
    record.promise = this.checkContext(record).finally(() => {
      record.done = true;
    });
  }

  maskedLocation(frameId, value) {
    const url = bare(value);
    const parsed = URL.parse(url);
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) return false;
    const query = url.indexOf('?');
    if (query < 0) return false;
    const matches = [...url.slice(query).matchAll(/[?&]redirect_uri=([^&#]*)/g)];
    if (matches.length !== 1) return false;
    let redirect;
    try {
      redirect = URL.parse(decodeURIComponent(matches[0][1]));
    } catch {
      return false;
    }
    if (
      !redirect ||
      !['http:', 'https:'].includes(redirect.protocol) ||
      !this.is.url(redirect.href)
    )
      return false;
    const match = matches[0];
    const start = query + match.index + match[0].indexOf('=') + 1;
    const projected = `${url.slice(0, start)}${redirect.origin}${url.slice(start + match[1].length)}`;
    return projected === bare(this.frames.get(frameId) ?? '');
  }

  contextRetryBlocked(record) {
    const context = record.message.params.context;
    return (
      this.is.contextOrigin(context.origin) ||
      this.is.url(this.frames.get(context.auxData.frameId)) ||
      this.errorFrames.has(context.auxData.frameId) ||
      Boolean(this.scopes.get(record.targetId)?.knownProtectedOwner)
    );
  }

  async retryContext(record) {
    const scope = this.scopes.get(record.targetId);
    if (this.contextRetryBlocked(record) || (!record.deadline && !scope)) return false;
    record.deadline ??= Date.now() + 1000;
    const left = record.deadline - Date.now();
    if (left <= 0) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, left)));
    return Date.now() < record.deadline && !this.contextRetryBlocked(record);
  }

  contextAnswer(record, where) {
    return this.within(
      this.call(
        'Runtime.evaluate',
        { expression: 'location.href', returnByValue: true, silent: true, ...where },
        record.message.sessionId
      ),
      record.deadline ? Math.max(0, Math.min(ANSWER_MS, record.deadline - Date.now())) : ANSWER_MS
    );
  }

  unconfirmedContext(record, started, why) {
    record.unconfirmed = `${why}, ${Date.now() - started} ms of ${ANSWER_MS} ms`;
    console.warn(
      `the CDP guard could not confirm a context: target ${record.targetId}, context ${record.message.params.context.id}, ${record.unconfirmed}`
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
    const failed = this.failedProof.get(targetId);
    if (failed && (!failed.entry || (failed.entry === entry && failed.loader === record.loader)))
      return;
    if (!this.verifiedReplacement(record, this.navs.get(targetId))) {
      this.uncertainProof(targetId, true, failed ? 'unverified' : record);
      record.epoch = this.proofEpoch.get(targetId);
      if (!failed && record.child) this.native.retired(record);
      if (!failed && record.childRoot) this.startChildCheck(record);
    }
  }

  startChildCheck(record) {
    const { targetId, nav, entry, loader } = record;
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
      this.failedProof.get(targetId) === record &&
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
      this.scopes.get(targetId)?.loader === record.loader &&
      this.frames.get(root) === url &&
      this.targets.get(targetId)?.url === url &&
      !this.unsafeUrl(url) &&
      !this.locked(sessionId) &&
      [...(this.contextChecks.get(sessionId)?.values() ?? [])].every(
        (item) => item.done || item === record
      ) &&
      !this.failedScope(sessionId, undefined, record)
    );
  }

  rootInventory(list, { root, record }) {
    return (
      list?.version === 2 &&
      Number.isSafeInteger(list.revision) &&
      list.revision >= 0 &&
      list.rootFrameId === root &&
      list.rootLoaderId === record.loader &&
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
      record: { nav, targetId, loader },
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
      !this.sameTarget(target, this.targets.get(targetId)?.info) ||
      target.type !== 'page' ||
      target.url !== url ||
      target.parentId ||
      target.openerId ||
      this.hinted(target) ||
      this.recalled.has(targetId) ||
      this.createdPending(target, targetId)
    )
      return;
    const tree = await this.call('Page.getFrameTree', {}, nav.session, deadline, current, false);
    const frames = !tree.error && this.documentFrames(tree.result?.frameTree);
    if (!current() || frames?.length !== 1 || !this.ordinaryRoot(frames[0], root, url, loader))
      return;
    const owners = await this.call(
      'DOMSnapshot.captureSnapshot',
      { computedStyles: [], includeDOMRects: false, includePaintOrder: false },
      nav.session,
      deadline,
      current,
      false
    );
    if (
      !current() ||
      owners.error ||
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

  ordinaryRoot(frame, root, url, loader) {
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

  staleContext(answer, record, started) {
    if (!answer || answer.error)
      this.unconfirmedContext(record, started, `stale, ${unanswered(answer)}`);
    return false;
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
    const started = Date.now();
    const answer = await this.contextAnswer(record, where);
    const targetId = record.targetId;
    if (!current()) return this.staleContext(answer, record, started);
    if (
      answer?.error?.message === catalog.protectedOrigins.refusal &&
      (await this.retryContext(record))
    ) {
      if (!current()) return false;
      return this.checkContext(record);
    }
    if (!current()) return false;
    const value =
      answer?.error || answer?.result?.exceptionDetails ? undefined : answer?.result?.result?.value;
    if (
      typeof value !== 'string' ||
      !URL.canParse(value) ||
      this.unsafeUrl(value) ||
      this.is.url(value) ||
      URL.parse(value)?.protocol === 'chrome-error:'
    ) {
      const world = this.world(sessionId);
      if (world.main === context.uniqueId) delete world.main;
      world.ids.set(context.id, true);
      if (context.uniqueId) world.uniques.set(context.uniqueId, true);
      this.unconfirmedContext(record, started, unanswered(answer));
      return this.uncertainProof(targetId);
    }
    return this.checkContextFrame(record, current, value, started);
  }

  async checkContextFrame(record, current, value, started) {
    const {
      targetId,
      message: {
        params: { context },
      },
    } = record;
    let verified = false;
    if (bare(this.frames.get(context.auxData.frameId) ?? '') !== bare(value)) {
      const nav = this.navs.get(targetId);
      if (!nav?.session || !(await this.verify(nav.session, undefined, true, current))) {
        if (!current()) return false;
        this.unconfirmedContext(record, started, 'frame differs, unverified');
        return this.uncertainProof(targetId);
      }
      verified = true;
    }
    if (!current()) return false;
    if (bare(this.frames.get(context.auxData.frameId) ?? '') === bare(value)) return true;
    return (
      verified &&
      (this.isolateLoadingContext(record, context, value) ||
        this.maskedLocation(context.auxData.frameId, value))
    );
  }

  isolateLoadingContext(record, context, value) {
    const frameId = context.auxData.frameId;
    if (
      value !== 'about:blank' ||
      frameId === this.frameRoots.get(record.targetId) ||
      this.frames.get(frameId) !== '' ||
      !this.parents.has(frameId)
    )
      return false;
    const world = this.world(record.message.sessionId);
    if (world.main === context.uniqueId) delete world.main;
    world.ids.set(context.id, true);
    if (context.uniqueId) world.uniques.set(context.uniqueId, true);
    record.loading = true;
    return true;
  }

  async privateAttachment(targetId, sessionId) {
    if (this.privateSessions.has(sessionId)) return true;
    for (const pending of this.pendingAttachments)
      if (pending.targetId === targetId && (await pending.attaching) === sessionId) return true;
    const nav = this.navs.get(targetId);
    return Boolean(nav && (await nav.attaching) === sessionId);
  }

  receiveAttachment(message) {
    if (message.method !== 'Target.attachedToTarget') return;
    const info = message.params?.targetInfo;
    if (!info?.targetId || this.privateSessions.has(message.params.sessionId)) return;
    const owner = this.sessionTarget(message.sessionId);
    const parentId = info.type === 'iframe' ? (info.parentId ?? owner) : undefined;
    this.learn({ ...info, ...(parentId ? { parentId } : {}) });
    if (info.url?.startsWith('chrome-error:') || this.is.target(info) || !URL.canParse(info.url))
      this.uncertainProof(
        info.targetId,
        true,
        parentId && info.url === '' ? 'attaching iframe' : 'unverified'
      );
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
    const commit = this.proofCommits.get(targetId);
    const root = this.frameRoots.get(targetId);
    if (this.protectedFrame(frame))
      this.uncertainProof(targetId, !root || !this.containedError(frame, root));
    else if (
      commit &&
      (commit.id !== frame.id ||
        commit.loader !== frame.loaderId ||
        commit.url !== this.framed(frame))
    )
      this.proofCommits.delete(targetId);
    if (
      nav &&
      (root === frame.id || !frame.parentId) &&
      typeof frame.loaderId === 'string' &&
      frame.loaderId &&
      !frame.url.startsWith('chrome-error:') &&
      !this.protectedFrame(frame)
    )
      this.proofCommits.set(targetId, {
        id: frame.id,
        loader: frame.loaderId,
        url: this.framed(frame),
        epoch: this.proofEpoch.get(targetId),
      });
    this.rememberError(frame, sessionId, targetId, nav);
    this.noteError(
      frame,
      sessionId,
      Boolean(nav) &&
        !frame.url?.startsWith('chrome-error:') &&
        !this.unsafeUrl(frame.url) &&
        !this.protectedFrame(frame)
    );
  }

  retireProof(frameId) {
    const ids = [
      frameId,
      ...[...this.frameRoots].filter(([, root]) => root === frameId).map(([id]) => id),
    ];
    for (const id of ids) {
      this.retiredTargets.add(id);
      this.failedProof.delete(id);
      this.proofNeeded.delete(id);
      this.proofCommits.delete(id);
      const nav = this.navs.get(id);
      if (!nav) continue;
      nav.retired = true;
      nav.settle(true);
      this.navs.delete(id);
      if (nav.session) {
        this.navSessions.delete(nav.session);
        void this.call('Target.detachFromTarget', { sessionId: nav.session });
      }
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

  touch(targetId, held = false) {
    if (!targetId) return;
    const known = this.navs.get(targetId);
    if (known) {
      if (!held) known.held = false;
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
    this.navs.set(targetId, nav);
    this.pendingAttachments.add(nav);
    nav.attaching = this.call('Target.attachToTarget', { targetId, flatten: true }).then(
      (answer) => {
        nav.waiting.delete('Target.attachToTarget');
        if (answer.error) nav.cause = answer.error.message;
        return answer.result?.sessionId ?? null;
      }
    );
    void nav.attaching.then(async (session) => {
      if (session) {
        this.gone.delete(session);
        this.privateSessions.add(session);
      }
      this.pendingAttachments.delete(nav);
      await this.arm(nav, session);
      nav.setupDone(false);
      nav.ended = true;
    });
  }

  renew(targetId) {
    const nav = this.navs.get(targetId);
    if (
      !nav?.done ||
      !nav.failed ||
      !nav.ended ||
      nav.retired ||
      nav.scrub ||
      nav.erred ||
      nav.taken ||
      KEPT_CAUSES.has(nav.cause)
    )
      return;
    nav.retired = true;
    this.navs.delete(targetId);
    if (!nav.session) return;
    this.navSessions.delete(nav.session);
    void this.call('Target.detachFromTarget', { sessionId: nav.session });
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
    const nav = typeof targetId === 'string' ? this.navs.get(targetId) : undefined;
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
    const answer = await this.reloadUnder(message, targetId, nav, flight.until);
    this.turnFlights.delete(key);
    flight.land(answer?.result !== undefined);
    if (answer) this.deliver({ id: message.id, ...answer });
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
    if (refusal || this.finished.has(message) || !this.owns(message)) {
      if (refusal) this.refuse(message, refusal);
      return null;
    }
    nav.revived = true;
    const { ignoreCache } = message.params;
    const answer = await this.call(
      'Page.reload',
      { ...(ignoreCache === undefined ? {} : { ignoreCache }), loaderId: record.loaderId },
      nav.session,
      until
    );
    nav.retired = true;
    nav.settle(true);
    if (this.navs.get(targetId) === nav) this.navs.delete(targetId);
    this.navSessions.delete(nav.session);
    void this.call('Target.detachFromTarget', { sessionId: nav.session });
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
    if (!nav?.unanswered || !nav.session || nav.retired || nav.revived) return false;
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
    return this.navs.get(targetId) === nav && !nav.retired ? { record } : { refusal: UNANSWERED };
  }

  noteDocument({ id, method, params = {}, sessionId }) {
    if (id !== undefined) return;
    if (method === 'Target.targetDestroyed' && sessionId === undefined)
      return keepDocument(params.targetId);
    if (sessionId === undefined) return;
    const nav = this.navSessions.get(sessionId);
    if (method === 'Page.frameStartedNavigating' && nav) nav.navigating = true;
    const targetId = this.scopeTarget(sessionId);
    if (method === 'Page.frameNavigated') this.recordDocument(targetId, params.frame);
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

  noteTargetMove({ id, method, params = {}, sessionId }) {
    if (id !== undefined || typeof method !== 'string') return;
    const targetId = params.targetInfo?.targetId ?? params.targetId ?? this.scopeTarget(sessionId);
    if (targetId === undefined) return;
    this.targetMoves.delete(targetId);
    this.targetMoves.set(targetId, ++this.moveClock);
    if (this.targetMoves.size > TURNS_KEPT)
      this.targetMoves.delete(this.targetMoves.keys().next().value);
  }

  async forward(message) {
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
    const refusal = this.unguarded(nav);
    if (refusal !== UNANSWERED) return refusal;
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
          this.rememberTreeError(
            tree.result?.frameTree,
            nav.session,
            nav,
            this.revisions.get(targetId)
          );
          if (this.errorPageByProof(targetId, tree.result?.frameTree)) return true;
        }
      }
    }
    return this.errorPageByProof(targetId);
  }

  async freshErrorPageTree(targetId, nav = this.navs.get(targetId)) {
    if (!nav?.session) return false;
    const tree = await this.within(this.call('Page.getFrameTree', {}, nav.session), ANSWER_MS);
    return Boolean(tree && !tree.error && this.errorPageByProof(targetId, tree.result?.frameTree));
  }

  async markSetupRefusal(targetId, errors) {
    const nav = this.navs.get(targetId);
    const history = this.route === 'link' && this.historyRestoreRefusal(errors);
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
    if (nav) {
      if (history && !soft) nav.setupRefused = true;
      if (soft) nav.setupRefused = false;
    }
    return {
      soft,
      broken: errors.length > 0 && !soft,
    };
  }

  linkSetupRefusalBlocks(targetId, nav = this.navs.get(targetId)) {
    return Boolean(nav?.setupRefused && !nav.admitted && !this.errorPageByProof(targetId));
  }

  async arm(nav, session) {
    if (nav.retired) {
      if (session) void this.call('Target.detachFromTarget', { sessionId: session });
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
    void fetching.then((answer) => nav.fetch(!answer.error));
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
    nav.holds = steps[0].result?.holdsDocuments === true;
    nav.setupDone(
      TIMEOUTS.has(steps[3]) && steps.every((step) => !step.error || TIMEOUTS.has(step))
    );
    const errors = steps.filter((step) => step.error);
    nav.cause ??= errors[0]?.error.message;
    await this.focusCreated(nav);
    if (nav.revived) return nav.settle(true);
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
    const denied = this.failDocument(params, nav.session, nav.targetId);
    this.failed(nav.targetId, params, denied);
  }

  lost(session) {
    const nav = this.navSessions.get(session);
    this.navSessions.delete(session);
    nav.session = null;
    nav.settle(true);
    nav.failed = true;
  }

  async guarding(method, sessionId) {
    if (sessionId === undefined || UNWAITED.has(method)) return null;
    const targetId = this.sessions.get(sessionId)?.targetId;
    const nav = this.navs.get(targetId);
    if (!nav) return null;
    await nav.ready;
    if (nav.scrub && !RECOVERS.has(method)) await nav.scrub;
    if (nav.failed || this.linkSetupRefusalBlocks(targetId, nav))
      return this.unguardedNow(targetId, nav);
    return null;
  }

  async verify(sessionId, proof, loading = false, current) {
    const placed = this.placements.has(sessionId)
      ? { targetId: this.placements.get(sessionId) }
      : undefined;
    const entry = this.sessions.get(sessionId) ?? this.navSessions.get(sessionId) ?? placed;
    const epoch = this.proofEpoch.get(entry?.targetId);
    void this.call('Page.enable', {}, sessionId);
    const answer = await this.proofTree(sessionId, loading, current);
    if (epoch !== this.proofEpoch.get(entry?.targetId) || current?.() === false) return false;
    const tree = answer?.result?.frameTree;
    if (
      answer &&
      (answer.error || !tree?.frame) &&
      WORKER_TYPES.has(this.targets.get(entry?.targetId)?.type)
    )
      return !this.errorDocument(sessionId);
    const all = answer && !answer.error && this.proofFrames(tree, proof);
    if (!all) return this.uncertainProof(entry?.targetId);
    const nav = this.navs.get(entry?.targetId);
    if (
      nav?.session &&
      !proof &&
      !nav.held &&
      !nav.scrub &&
      this.targets.get(entry.targetId)?.type === 'page' &&
      !tree?.frame?.parentId &&
      tree?.frame?.url?.startsWith('chrome-error:') &&
      this.protectedFrame(tree.frame)
    ) {
      if (!this.declinedBlank(nav, tree.frame)) nav.scrub = this.scrubbing(nav, tree.frame);
      nav.erred = true;
    }
    if (!proof && this.errorDocument(sessionId)) return false;
    if (!tree?.frame && this.targets.get(entry?.targetId)?.url?.startsWith('chrome-error:'))
      return false;
    if (entry && tree?.frame?.id) {
      entry.frameId = tree.frame.id;
      this.frameRoots.set(entry.targetId, tree.frame.id);
    }
    if (proof) {
      for (const frame of all) this.noteError(frame, sessionId);
      return this.fresh(proof) && !all.some((frame) => this.frameLive(frame));
    }
    if (
      all.some(
        (frame) =>
          (this.protectedFrame(frame) && !this.containedError(frame, tree.frame.id)) ||
          (frame.id === tree.frame.id && this.errorFrames.has(frame.id))
      )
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
    return Boolean(tree?.frame) || WORKER_TYPES.has(this.targets.get(entry?.targetId)?.type);
  }

  completeProof(sessionId, entry, tree) {
    if (entry)
      entry.provedBlankLoader = tree?.frame?.url === BLANKED ? tree.frame.loaderId : undefined;
    this.failedProof.delete(entry?.targetId);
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

  async attachmentProof(sessionId, targetId, raw, guarded, recoverable) {
    const errorPage = this.errorPageByProof(targetId);
    const error =
      this.navs.get(targetId)?.admitted &&
      (this.targets.get(targetId)?.url?.startsWith('chrome-error:') || errorPage);
    return recoverable &&
      (guarded || error || (this.route === 'link' && errorPage)) &&
      (this.is.url(raw.url) ||
        this.errorDocument(sessionId) ||
        this.recalled.has(targetId) ||
        (this.route === 'link' && errorPage))
      ? this.stranded(targetId)
      : null;
  }

  async createdTargetInfo(targetId) {
    let answer = await this.answered(this.call('Target.getTargetInfo', { targetId }));
    let raw = answer?.result?.targetInfo;
    if (raw?.targetId === targetId && this.createdPending(raw, targetId)) {
      await this.createdReady(targetId, PROBE_WAIT);
      answer = await this.answered(this.call('Target.getTargetInfo', { targetId }));
      raw = answer?.result?.targetInfo;
    }
    return { answer, raw };
  }

  async placedTarget(targetId, info) {
    if (info.type === 'iframe' && (await this.freshFrames(targetId, ANSWER_MS))) return true;
    return this.target(targetId);
  }

  async treeEstimate(info, sessionId) {
    const owners = this.frameParents(info.targetId);
    if (
      info.type !== 'iframe' ||
      owners.size !== 1 ||
      !owners.has(this.sessionTarget(sessionId)) ||
      [...this.frameRoots.values()].includes(info.targetId)
    )
      return '';
    const answer = await this.answered(this.call('Page.getFrameTree', {}, sessionId));
    const frames = framed(answer?.result?.frameTree);
    const found = frames.filter((frame) => frame.id === info.targetId);
    const url = found.length === 1 ? this.framed(found[0]) : '';
    return ORDINARY.test(url) ? url : '';
  }

  receiveEstimate({ method, params = {}, sessionId }) {
    const targetId =
      method === 'Target.targetInfoChanged'
        ? params.targetInfo?.targetId
        : method === 'Page.frameNavigated' && this.sessionTarget(sessionId);
    if (this.estimated.delete(targetId)) this.uncertainProof(targetId);
  }

  async proofInfo(raw, targetId, parent) {
    if (raw?.url !== '' || !NAV_TYPES.has(raw.type)) return { info: raw };
    const estimate = !this.frameRoots.has(targetId) && (await this.treeEstimate(raw, parent));
    const url = estimate || this.frames.get(this.frameRoots.get(targetId)) || '';
    return { info: { ...raw, url }, estimate };
  }

  async inspect(sessionId, targetId, parent, recoverable = false) {
    if (this.privateSessions.has(sessionId) || this.retiredTargets.has(targetId)) return false;
    const { answer, raw } = await this.createdTargetInfo(targetId);
    const { info, estimate } = await this.proofInfo(raw, targetId, parent);
    if (
      !answer ||
      answer.error ||
      info?.targetId !== targetId ||
      typeof info.type !== 'string' ||
      !URL.canParse(info.url) ||
      this.createdPending(info, targetId) ||
      (await this.errorUnproven(info, targetId))
    )
      return this.uncertainProof(targetId);
    this.learn(info);
    const guarded = await this.placedTarget(targetId, info);
    const proof = await this.attachmentProof(sessionId, targetId, raw, guarded, recoverable);
    if (guarded && !proof) {
      if (await this.retainedBlank(sessionId, raw)) return true;
      this.cut(sessionId, parent);
      return false;
    }
    if (!(await this.verify(sessionId, proof))) return this.uncertainProof(targetId);
    if (!WORKER_TYPES.has(info.type)) {
      const previous = this.navs.get(targetId);
      if (previous?.failed && !previous.retired) this.navs.delete(targetId);
      this.touch(targetId);
      const nav = this.navs.get(targetId);
      if (!nav) return this.uncertainProof(targetId);
      if (
        (await this.answered(nav.ready.then(() => !nav.failed))) !== true ||
        nav.retired ||
        !(await this.verify(nav.session, proof))
      )
        return this.uncertainProof(targetId);
    }
    if (!(await this.attachAdmissible(sessionId, targetId))) return false;
    this.failedProof.delete(targetId);
    if (estimate) this.estimated.add(targetId);
    this.blocked.delete(sessionId);
    this.shown.add(sessionId);
    const nav = this.navs.get(targetId);
    if (nav) {
      nav.admitted = true;
      nav.setupRefused = false;
      this.rememberTab(targetId);
    }
    if (proof) this.quarantine(sessionId, this.hints.get(targetId) ?? {});
    return true;
  }

  async attachAdmissible(sessionId, targetId) {
    const entry = this.sessions.get(sessionId);
    if (entry?.attachInfo && (await this.errorUnproven(entry.attachInfo, targetId))) {
      if (!(await this.healthyNow(targetId))) return false;
      entry.attachInfo = undefined;
    }
    return Boolean(
      entry &&
        this.sessions.get(sessionId) === entry &&
        entry.targetId === targetId &&
        !this.detachedSessions.has(sessionId)
    );
  }

  async healthyNow(targetId) {
    const session = this.navs.get(targetId)?.session;
    if (!session) return false;
    const tree = await this.answered(this.call('Page.getFrameTree', {}, session));
    const frame = tree?.result?.frameTree?.frame;
    const url = frame && this.framed(frame);
    return frame &&
      !frame.parentId &&
      /^https?:/i.test(url) &&
      !this.protectedFrame(frame) &&
      !this.is.url(url)
      ? url
      : undefined;
  }

  async publishable(info) {
    if (!this.errorPageUrl(info.url)) return info;
    if (!(await this.errorUnproven(info, info.targetId)) && (await this.errorNow(info.targetId)))
      return info;
    const healthy = await this.healthyNow(info.targetId);
    if (!healthy) return null;
    const answer = await this.answered(
      this.call('Target.getTargetInfo', { targetId: info.targetId })
    );
    const fresh = answer?.result?.targetInfo;
    if (fresh?.targetId === info.targetId && /^https?:/i.test(fresh.url)) return fresh;
    return { ...info, url: healthy, title: healthy };
  }

  async errorNow(targetId) {
    const session = this.navs.get(targetId)?.session;
    if (!session) return false;
    const tree = await this.answered(this.call('Page.getFrameTree', {}, session));
    return this.errorPageUrl(tree?.result?.frameTree?.frame?.url);
  }

  undoAdmission(sessionId, targetId, entry) {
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

  heldAttachInfo(targetId, sessionId) {
    const held = this.pendingClientAttaches.get(targetId)?.held ?? [];
    return held.find((item) => item.sessionId === sessionId)?.message.params?.targetInfo;
  }

  watch(sessionId, targetId, parent, attachInfo) {
    this.gone.delete(sessionId);
    if (!this.sessions.has(sessionId)) this.sessions.set(sessionId, { targetId, parent });
    if (attachInfo && !this.clientAttached.has(sessionId))
      this.sessions.get(sessionId).attachInfo = attachInfo;
    if (this.pendingTarget(targetId)) {
      this.cut(sessionId, parent, false);
      return Promise.resolve(false);
    }
    if (!this.watching.has(sessionId)) {
      const proof = this.inspect(sessionId, targetId, parent, true).then((ok) => {
        if (!ok && this.watching.get(sessionId) === proof) this.watching.delete(sessionId);
        return ok;
      });
      this.watching.set(sessionId, proof);
    }
    return this.watching.get(sessionId);
  }

  async named(targetId) {
    let errorInfo;
    for (let waited = 0; waited < BLANK_MS; waited += POLL_MS) {
      const info = (await this.call('Target.getTargetInfo', { targetId })).result?.targetInfo;
      if (!info) return null;
      if (info.url) {
        if (await this.errorUnproven(info, targetId)) {
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
          continue;
        }
        const openerId = info.openerId ?? this.targets.get(targetId)?.openerId;
        if (this.errorPageUrl(info.url) && !(typeof openerId === 'string' && openerId.length > 0)) {
          errorInfo = info;
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
          continue;
        }
        return info;
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    if (errorInfo && (await this.errorUnproven(errorInfo, targetId))) return null;
    return errorInfo ?? null;
  }

  async blank(message, admitted = false) {
    const { params, sessionId: parent } = message;
    const { sessionId, targetInfo } = params;
    const { targetId } = targetInfo;
    this.sessions.set(sessionId, { targetId, parent });
    this.learn(targetInfo);
    this.touch(targetId, true);
    const nav = this.navs.get(targetId);
    await nav?.ready;
    const info = await this.named(targetId);
    if (!info || nav?.taken || nav?.failed) return this.cut(sessionId, parent);
    const prior = this.targets.get(info.targetId);
    this.targets.delete(info.targetId);
    this.learn(info);
    if (prior?.was || prior?.guarded) {
      const entry = this.targets.get(info.targetId);
      if (entry) entry.was = true;
    }
    if (
      !admitted &&
      this.suppressReplacedBlankAttach(
        sessionId,
        info,
        parent,
        { ...message, params: { ...params, targetInfo: info } },
        true
      )
    )
      return;
    if (await this.watch(sessionId, info.targetId, parent, targetInfo)) {
      const guarded = await this.target(info.targetId);
      if (guarded || nav?.taken || nav?.failed || (await this.errorUnproven(info, info.targetId)))
        return this.cut(sessionId, parent);
      if (nav) nav.held = false;
      await this.showAttachment(
        { ...message, params: { ...params, targetInfo: info, waitingForDebugger: false } },
        info
      );
    } else {
      void this.reprove({
        ...message,
        params: { ...params, targetInfo: { ...info, attached: true }, waitingForDebugger: false },
      });
    }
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
    this.remember(requestId, false);
    if (entry) (entry.offered ??= new Set()).add(requestId);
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
    return denialAcknowledged(answer, sessionId);
  }

  failed(targetId, { frameId, request, loaderId }, denied) {
    const root = this.frameRoots.get(targetId) ?? this.scopes.get(targetId)?.root ?? targetId;
    if (!targetId || frameId !== root) return;
    this.rememberFailedUrl(targetId, bare(request.url), frameId, loaderId);
    const nav = this.navs.get(targetId);
    if (!nav?.session) return;
    const denial = { url: bare(request.url) };
    void denied?.then(
      (ok) => {
        denial.ok = ok;
      },
      () => {}
    );
    if (nav.scrubTicket?.denial) nav.scrubTicket.denial = denial;
    if (nav.scrub) return;
    nav.scrub = this.scrubbing(nav, nav.document, denial);
    if (nav.last?.startsWith('chrome-error:')) nav.erred = true;
  }

  async scrubTree(nav) {
    if (!nav.session || !(await this.placed(nav.session))) return null;
    return this.answered(this.call('Page.getFrameTree', {}, nav.session));
  }

  scrubbing(nav, frame = nav.document, denial) {
    const ticket = { denial };
    nav.scrubTicket = ticket;
    nav.scrubDocument = frame?.url?.startsWith('chrome-error:') ? frame : null;
    return new Promise((resolve) => {
      const done = (confirmed) => {
        if (nav.scrubTicket !== ticket) return;
        if (ticket.denial && confirmed !== true && nav.scrubDocument?.loaderId)
          nav.declinedBlank = nav.scrubDocument.loaderId;
        clearTimeout(nav.scrubTimer);
        nav.scrubTicket = null;
        nav.closeScrub = null;
        nav.wiped = null;
        nav.scrub = null;
        nav.retried = false;
        resolve(confirmed === true);
      };
      const sameDocument = (frame) => {
        const previous = nav.scrubDocument;
        return Boolean(
          previous &&
            typeof previous.loaderId === 'string' &&
            previous.loaderId &&
            previous.id === frame?.id &&
            previous.loaderId === frame?.loaderId &&
            !frame?.parentId &&
            previous.url === frame?.url &&
            this.protectedFrame(previous) &&
            this.protectedFrame(frame)
        );
      };
      const sealedDocument = (frame) => {
        const sealed = nav.scrubDocument;
        return Boolean(
          sealed &&
            sealed.id === frame.id &&
            !frame.parentId &&
            sealed.loaderId === frame.loaderId &&
            sealed.url === frame.url &&
            sealed.unreachableUrl === frame.unreachableUrl &&
            this.protectedFrame(frame)
        );
      };
      const refused = () => {
        const failed = nav.scrubDocument?.unreachableUrl;
        return (
          ticket.denial.ok === true && typeof failed === 'string' && ticket.denial.url === bare(failed)
        );
      };
      const proved = (answer, frames) => {
        const frame = frames?.[0];
        return Boolean(
          (!ticket.denial || refused()) &&
            answer?.sessionId === nav.session &&
            frame?.url.startsWith('chrome-error:') &&
            sealedDocument(frame) &&
            !frames.some((each) => this.frameLive(each)) &&
            this.strandable(nav.targetId, nav, false) &&
            !this.pageLocked(nav.targetId, new Set(), false, this.errorView(nav.targetId, frames))
        );
      };
      const blank = async () => {
        nav.retried = true;
        const session = nav.session;
        ticket.blank = this.call('Page.navigate', { url: BLANKED }, session);
        if (ticket.closing) {
          await this.answered(ticket.blank);
          return done();
        }
        nav.scrubTimer = setTimeout(() => {
          if (nav.scrubTicket !== ticket) return;
          done();
          this.cutTarget(nav.targetId);
        }, SCRUB_MS);
        nav.scrubTimer.unref?.();
        const moved = await ticket.blank;
        if (nav.scrubTicket !== ticket || ticket.closing) return;
        if (!blankAcknowledged(moved, session, nav.scrubDocument.id)) {
          done();
          return this.cutTarget(nav.targetId);
        }
        ticket.ack = moved.result;
        if (ticket.committed)
          done(ticket.ack.loaderId === undefined || ticket.ack.loaderId === ticket.committed);
      };
      ticket.commit = (frame, session) => {
        if (frame.url !== BLANKED || frame.unreachableUrl !== undefined) return false;
        if (session !== nav.session) return true;
        if (
          frame.id !== nav.scrubDocument.id ||
          typeof frame.loaderId !== 'string' ||
          !frame.loaderId ||
          frame.loaderId === nav.scrubDocument.loaderId
        )
          return false;
        ticket.committed = frame.loaderId;
        if (ticket.ack)
          done(ticket.ack.loaderId === undefined || ticket.ack.loaderId === frame.loaderId);
        return true;
      };
      ticket.observe = (answer, until) => {
        if (
          nav.scrubTicket !== ticket ||
          !ticket.denial ||
          ticket.moved ||
          ticket.checking ||
          nav.retried ||
          Date.now() >= until
        )
          return;
        if (!proved(answer, this.documentFrames(answer.result?.frameTree))) return;
        clearTimeout(nav.scrubTimer);
        void blank();
      };
      const probe = async () => {
        const answer = await this.scrubTree(nav);
        if (nav.scrubTicket !== ticket) return;
        const frames =
          answer && !answer.error ? this.documentFrames(answer.result?.frameTree) : null;
        if (frames?.some((frame) => this.frameLive(frame))) this.commitScope(nav.targetId);
        const frame = frames?.[0];
        if (ticket.closing && !sameDocument(frame)) return done();
        if (frame && !frame.url.startsWith('chrome-error:') && !this.is.url(frame.url))
          return done();
        if (!nav.retried && proved(answer, frames)) return blank();
        done();
        this.cutTarget(nav.targetId);
      };
      const expire = () => {
        if (ticket.closing && nav.retried) return Promise.resolve(done());
        ticket.checking ??= probe().finally(() => {
          ticket.checking = null;
        });
        return ticket.checking;
      };
      nav.scrubTimer = setTimeout(expire, SCRUB_MS);
      nav.scrubTimer.unref?.();
      nav.wiped = done;
      nav.closeScrub = () => {
        clearTimeout(nav.scrubTimer);
        ticket.closing = true;
        return expire().then(() => ticket.blank && this.answered(ticket.blank));
      };
    });
  }

  declinedBlank(nav, frame) {
    return typeof frame?.loaderId === 'string' && frame.loaderId === nav.declinedBlank;
  }

  scrubCommand({ method, sessionId, params = {} }) {
    const close = method === 'Target.closeTarget' && sessionId === undefined;
    if (!close && (!MOVES.has(method) || !this.shown.has(sessionId))) return;
    const nav = this.navs.get(close ? params.targetId : this.sessions.get(sessionId)?.targetId);
    if (!nav?.scrubTicket?.denial) return;
    if (params.frameId === undefined || params.frameId === nav.scrubDocument?.id)
      nav.scrubTicket.moved = true;
  }

  wiping(nav, frame, sessionId) {
    if (!nav?.wiped || frame.parentId) return;
    if (nav.retried && nav.scrubTicket?.commit(frame, sessionId)) return;
    if (
      !frame.url?.startsWith('chrome-error:') ||
      (nav.scrubDocument?.loaderId &&
        frame.loaderId &&
        nav.scrubDocument.loaderId !== frame.loaderId)
    ) {
      nav.wiped();
      if (this.protectedFrame(frame) && !this.frameLive(frame))
        nav.scrub = this.scrubbing(nav, frame);
      return;
    }
    nav.scrubDocument ??= frame;
    nav.erred = true;
  }

  release({ method, params = {}, sessionId }) {
    const { requestId } = params;
    if (
      method === 'Fetch.requestPaused' &&
      params.resourceType === 'Document' &&
      this.is.url(params.request?.url)
    ) {
      const targetId = this.sessions.get(sessionId)?.targetId;
      const denied = this.failDocument(params, sessionId, targetId);
      this.failed(targetId, params, denied);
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
      this.asked.delete(requestKey(command));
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

  relatedHeld(targetId, depth = 0) {
    if (!targetId) return false;
    if (isHeld(targetId) || depth > 8) return true;
    const known = this.targets.get(targetId);
    if (!known) return true;
    if (known.parentId && this.relatedHeld(known.parentId, depth + 1)) return true;
    if (!known.openerId) return false;
    if (this.relatedHeld(known.openerId, depth + 1)) return true;
    const opener = this.targets.get(known.openerId);
    return Boolean(known.type === 'page' && (opener?.guarded || this.is.target(opener)));
  }

  hinted(info) {
    const known = this.targets.get(info.targetId);
    return (
      known?.guarded ||
      isHeld(info.targetId) ||
      this.relatedHeld(info.openerId) ||
      this.relatedHeld(info.parentId ?? known?.parentId) ||
      ((info.type ?? known?.type) === 'iframe' && this.frameHinted(info.targetId)) ||
      (info.openerId &&
        (this.targets.get(info.openerId)?.guarded ||
          this.is.target(this.targets.get(info.openerId)))) ||
      this.is.target({
        url: info.url ?? known?.url,
        type: info.type ?? known?.type,
        previous: known?.was,
        opener: info.openerId ? 'unknown' : undefined,
      })
    );
  }

  receiveHint(message) {
    const info = message.params?.targetInfo;
    if (!info?.targetId) return;
    const known = this.targets.get(info.targetId);
    const opener = this.targets.get(info.openerId);
    if (
      (info.type ?? known?.type) === 'page' &&
      typeof info.url === 'string' &&
      opener &&
      (isHeld(info.openerId) ||
        (!emptyNoAccess(info) &&
          !crossOriginPage(info, opener.url) &&
          (opener.guarded || this.is.target(opener))))
    )
      hold(info.targetId);
    this.hints.set(info.targetId, message);
    const guarded = this.hinted(info);
    for (const [id, entry] of this.sessions)
      if (
        entry.targetId === info.targetId &&
        !this.blocked.has(id) &&
        (guarded || this.quarantined.has(id))
      )
        this.quarantine(id, message);
  }

  proofFrames(tree, proof) {
    return this.documentFrames(tree) || (!proof && this.loadingChildren(tree));
  }

  loadingChildren(tree, frames = this.documentFrames(tree, true)) {
    const root = frames?.[0];
    return root &&
      !root.parentId &&
      /^https?:\/\//.test(root.url) &&
      /^https?:\/\//.test(root.securityOrigin) &&
      typeof root.loaderId === 'string' &&
      root.loaderId !== '' &&
      frames.slice(1).some((frame) => frame.url === '') &&
      frames.every(
        (frame) =>
          !this.protectedFrame(frame) &&
          !this.errorFrames.has(frame.id) &&
          !frame.url.startsWith('chrome-error:') &&
          !frame.unreachableUrl
      )
      ? frames
      : null;
  }

  async proofTree(sessionId, partial = false, current) {
    const started = Date.now();
    let bound = ANSWER_MS;
    let pending;
    for (
      let attempt = 0;
      attempt < Math.ceil(bound / HISTORY_POLL) && Date.now() < started + bound;
      attempt += 1
    ) {
      if (current && !current()) return;
      const answer = await this.within(
        this.call('Page.getFrameTree', {}, sessionId, undefined, current),
        Math.max(1, started + bound - Date.now())
      );
      const tree = answer?.result?.frameTree;
      const loading = this.documentFrames(tree, true);
      if (!answer || answer.error || this.documentFrames(tree) || !loading) return answer;
      const children = this.loadingChildren(tree, loading);
      if (partial && children) return answer;
      if (attempt === 0 && children) bound = 3 * ANSWER_MS;
      if (bound > ANSWER_MS && !children) return answer;
      pending = children ? answer : undefined;
      await pause(HISTORY_POLL);
    }
    return pending;
  }

  documentFrames(tree, loading = false) {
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
        typeof frame.url !== 'string' ||
        (!URL.canParse(frame.url) &&
          !(
            loading &&
            frame.url === '' &&
            (parent !== undefined ||
              ['', '://', 'null'].includes(frame.securityOrigin) ||
              (/^https?:\/\//.test(frame.securityOrigin) &&
                URL.canParse(frame.securityOrigin) &&
                !this.is.url(frame.securityOrigin)))
          )) ||
        typeof frame.securityOrigin !== 'string' ||
        (!URL.canParse(frame.securityOrigin) &&
          !['null', '://'].includes(frame.securityOrigin) &&
          !(
            loading &&
            frame.securityOrigin === '' &&
            (frame.url === '' ||
              (parent === undefined &&
                !frame.parentId &&
                (frame.url === 'about:blank' ||
                  (/^https?:\/\//.test(frame.url) && !this.is.url(frame.url)))))
          )) ||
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
    const frames = tree ? (this.documentFrames(tree) ?? this.loadingChildren(tree)) : null;
    if (!frames || frames.some((frame) => this.frameLive(frame)) || isHeld(entry.targetId))
      return this.cut(sessionId);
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
    this.quarantined.delete(sessionId);
    this.refresh(entry.targetId);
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
      if (this.frameLive(message.params.frame)) this.cut(id);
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
        )
          next.commit = { id: frame.id, url: frame.url, loaderId: frame.loaderId };
        this.startHint(id, next);
      }
    }
  }

  hintCurrent(info) {
    if (this.hinted(info) || this.is.url(info?.url))
      return this.answered(this.current(info?.targetId));
    return this.within(this.current(info?.targetId, HINT_MS), HINT_MS + ANSWER_MS);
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
    const guarded = await this.hintCurrent(info);
    if (this.hints.get(targetId) !== message) return;
    const unproven = await this.errorUnproven(info, targetId);
    if (guarded === false && !this.is.url(info?.url)) {
      let pending = false;
      for (const [id, ticket] of this.quarantined) {
        if (ticket.hint !== message) continue;
        pending = true;
        this.startHint(id, ticket);
      }
      const current = !this.errorPageUrl(info?.url) || this.hints.get(targetId) === message;
      if (!pending && !unproven && current) this.shownTarget(message, info);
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
    if (this.hints.get(targetId) === message && this.fresh(proof) && !unproven)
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
      if (!info.url && (info.type === 'page' || info.type === 'iframe')) {
        void this.blank(message);
        return true;
      }
      this.learn(info);
      if (this.suppressReplacedBlankAttach(params.sessionId, info, sessionId, message)) return true;
      if (await this.watch(params.sessionId, info.targetId, sessionId, info))
        await this.showAttachment(message, info);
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
      this.destroyedTargets.add(params.targetId);
      this.boundDestroyedTargets();
      this.forgetClientAttachesForTarget(params.targetId);
      this.boundClientAttached();
      if (nav?.session) this.navSessions.delete(nav.session);
      this.clearWorkerTarget(params.targetId);
      return this.targets.get(params.targetId)?.guarded === true;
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

  async showAttachment(message, info) {
    const { sessionId } = message.params;
    const entry = this.sessions.get(sessionId);
    if (entry?.announced) return;
    if (entry) entry.announced = true;
    this.touch(info.targetId);
    const shown = await this.publishable(info);
    const proof = shown && this.is.url(shown.url) ? await this.stranded(shown.targetId) : null;
    if (!shown || !this.publishing(sessionId, info.targetId, entry)) {
      if (this.clientAttached.has(sessionId)) return;
      this.undoAdmission(sessionId, info.targetId, entry);
      if (!shown && this.live(sessionId, info.targetId)) void this.reprove(message);
      return;
    }
    const published =
      message.params.targetInfo === shown
        ? message
        : { ...message, params: { ...message.params, targetInfo: shown } };
    this.shownTarget(published, shown, published, proof);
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

  proofSignal(targetId, ms) {
    return new Promise((resolve) => {
      const waiting = this.proofSignals.get(targetId) ?? new Set();
      const done = (signalled) => {
        clearTimeout(timer);
        waiting.delete(done);
        if (!waiting.size && this.proofSignals.get(targetId) === waiting)
          this.proofSignals.delete(targetId);
        resolve(signalled);
      };
      const timer = setTimeout(() => done(false), Math.max(0, ms));
      timer.unref?.();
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
      if (await this.watch(sessionId, targetId, parent, params.targetInfo))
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
    this.cut(sessionId, parent, false);
    if (
      ![...this.sessions].some(
        ([id, entry]) => entry.targetId === targetId && this.shown.has(id) && !this.blocked.has(id)
      )
    )
      this.deliver({ method: 'Target.targetDestroyed', params: { targetId } });
  }

  async skippedAttachment(message) {
    const { params } = message;
    const info = params.targetInfo ?? {};
    if (await this.privateAttachment(info.targetId, params.sessionId)) return true;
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
      return this.is.url(params.frame.url) || this.is.url(params.frame.securityOrigin);
    }
    if (method === 'Page.frameAttached' && params.frameId) {
      if (!this.frames.has(params.frameId)) this.frames.set(params.frameId, '');
      if (params.parentFrameId) this.parents.set(params.frameId, params.parentFrameId);
    }
    if (NAVIGATED.has(method)) return !this.armed(sessionId) && this.is.url(params.url);
    if (method === 'Network.requestWillBeSent' && params.type === 'Document') {
      return !this.armed(sessionId) && this.is.url(params.request?.url);
    }
    return (
      method === 'Runtime.executionContextCreated' && this.is.contextOrigin(params.context?.origin)
    );
  }

  world(sessionId) {
    let world = this.worlds.get(sessionId);
    if (!world) {
      world = { ids: new Map(), uniques: new Map(), names: new Set(), isolated: new Set() };
      this.worlds.set(sessionId, world);
    }
    return world;
  }

  foreign({ method, params = {}, sessionId }) {
    if (method === 'Runtime.executionContextsCleared') {
      this.worlds.delete(sessionId);
      this.forgetProbeSession(sessionId);
      return false;
    }
    if (method === 'Runtime.executionContextCreated' && params.context) {
      const { id, uniqueId, name, origin, auxData } = params.context;
      const hidden =
        name === EXTENSION_WORLD ||
        (auxData?.type === 'isolated' && EXTENSIONS.test(origin ?? '')) ||
        this.errorFrames.has(auxData?.frameId);
      const world = this.world(sessionId);
      world.ids.set(id, hidden);
      if (uniqueId !== undefined) world.uniques.set(uniqueId, hidden);
      if (hidden && name) world.names.add(name);
      const judgedMain =
        !hidden &&
        !this.is.contextOrigin(origin) &&
        uniqueId &&
        !world.main &&
        (auxData?.isDefault === true || (auxData?.type === 'default' && !name));
      if (judgedMain) world.main = uniqueId;
      if (hidden) return true;
      if (auxData?.type === 'isolated' && !this.is.contextOrigin(origin)) world.isolated.add(id);
    }
    if (method === 'Runtime.executionContextDestroyed')
      this.worlds.get(sessionId)?.isolated.delete(params.executionContextId);
    const world = this.worlds.get(sessionId);
    if (method === 'Runtime.bindingCalled') return !world?.isolated.has(params.executionContextId);
    if (!world || !method.startsWith('Runtime.')) return false;
    return mentioned(params).some(([kind, value]) => world[kind]?.get(value) === true);
  }

  verdict(found, sessionId) {
    const world = this.worlds.get(sessionId);
    const known = found.map(([kind, value]) => world?.[kind]?.get(value));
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
      return [...(await this.learned(sessionId)).ids.values()].includes(true) ? PROFILED : null;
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
      if (typeof extension === 'boolean' && !probed.result.exceptionDetails)
        world[kind].set(value, extension);
    }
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
    await this.probe(found, sessionId);
    return this.verdict(found, sessionId);
  }

  hides(entry) {
    return this.is.url(entry.url) || this.is.url(entry.userTypedURL);
  }

  protectedFrame(frame) {
    const failed = frame.unreachableUrl ?? this.errorUrls.get(frame.id);
    return (
      this.is.url(frame.url) ||
      this.is.url(frame.securityOrigin) ||
      (typeof frame.url === 'string' &&
        frame.url.startsWith('chrome-error:') &&
        this.unsafeUrl(failed))
    );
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
    if (!targetId || this.protectedFrame(frame) || this.unsafeUrl(frame.url) || inherits(frame.url))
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
    if (!target.real && frame.url !== BLANKED) {
      target.guarded = false;
      target.was = false;
    }
  }

  async rememberExistingNavError(tree, sessionId) {
    const frames = this.documentFrames(tree);
    const frame = frames?.length === 1 ? frames[0] : undefined;
    if (!frame || frame.parentId || frame.url !== ERROR_PAGE || !this.protectedFrame(frame)) return;
    const targetId = this.sessions.get(sessionId)?.targetId;
    const nav = this.navs.get(targetId);
    if (
      this.targets.get(targetId)?.type !== 'page' ||
      !this.tabs.get(targetId)?.admitted ||
      !nav?.admitted ||
      !nav.done ||
      nav.failed ||
      nav.retired ||
      !nav.session ||
      this.navSessions.get(nav.session) !== nav ||
      this.relatedHeld(targetId)
    )
      return;
    await this.answered(this.call('Page.getFrameTree', {}, nav.session));
  }

  rememberTreeError(tree, sessionId, nav, revision) {
    if (
      !nav ||
      this.navs.get(nav.targetId) !== nav ||
      this.revisions.get(nav.targetId) !== revision
    )
      return;
    const frames = this.documentFrames(tree);
    const frame = frames?.length === 1 ? frames[0] : undefined;
    if (
      !frame ||
      frame.parentId ||
      frame.url !== ERROR_PAGE ||
      typeof frame.unreachableUrl !== 'string' ||
      !URL.canParse(frame.unreachableUrl) ||
      !this.is.url(frame.unreachableUrl)
    )
      return;
    const origin = new URL(frame.unreachableUrl).origin;
    if (origin === 'null' || !this.is.url(origin)) return;
    this.rememberError({ ...frame, unreachableUrl: origin }, sessionId, nav.targetId, nav);
  }

  rememberError(frame, sessionId, targetId, nav) {
    const record = this.tabs.get(targetId);
    if (
      record?.admitted &&
      nav &&
      this.navSessions.get(sessionId) === nav &&
      this.targets.get(targetId)?.type === 'page' &&
      !frame.parentId &&
      this.protectedFrame(frame) &&
      frame.url?.startsWith('chrome-error:')
    ) {
      record.error = { id: frame.id, url: frame.unreachableUrl ?? ERROR_PAGE };
    }
  }

  markErrorFrame(frame, nav, committed) {
    if (this.protectedFrame(frame) && frame.url?.startsWith('chrome-error:')) {
      this.errorFrames.add(frame.id);
      this.errorUrls.set(frame.id, frame.unreachableUrl);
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
          typeof frame.unreachableUrl === 'string' && URL.canParse(frame.unreachableUrl)
            ? frame.unreachableUrl
            : ERROR_PAGE,
          frame.id,
          frame.loaderId
        );
    }
    if (frame.parentId) this.parents.set(frame.id, frame.parentId);
    this.taintContent();
  }

  taintContent() {
    for (const command of this.pendingContent)
      if (contentRead(command.method) && this.errorDocument(command.sessionId, command.method))
        this.unsafe.add(command);
  }

  errorDocument(sessionId, method = '') {
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    const known = this.frameRoots.get(entry.targetId);
    if (
      (!known || this.targets.get(entry.targetId)?.type === 'iframe') &&
      [...(this.navs.get(entry.targetId)?.errors ?? [])].some((frame) =>
        this.errorFrames.has(frame)
      )
    )
      return true;
    const root = known ?? entry.frameId ?? entry.targetId;
    if (this.errorFrames.has(root)) return true;
    if (
      !RENDERED.has(method) &&
      !/^(?:DOM|DOMSnapshot|Accessibility|CSS|LayerTree|Log)\.|^Page\.capture/.test(method)
    )
      return false;
    for (const frame of this.errorFrames) {
      const seen = new Set();
      let id = frame;
      while (id && !seen.has(id)) {
        if (id === root) return true;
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

  eventFrames(method) {
    if (
      !/^Page\.(?:javascriptDialogOpening|javascriptDialogClosed|windowOpen|downloadWillBegin)$/.test(
        method
      )
    )
      return this.errorFrames;
    return new Set([
      ...this.errorFrames,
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

  rememberUnsafe(message) {
    if (message.id !== undefined || this.navSessions.has(message.sessionId)) return;
    const named = this.frameError(
      message.params,
      message.sessionId,
      this.eventFrames(message.method)
    );
    if (named && message.method === 'Runtime.executionContextCreated') this.foreign(message);
    if (
      this.quarantined.has(message.sessionId) ||
      named ||
      this.errorDocument(message.sessionId, message.method)
    )
      this.unsafe.add(message);
  }

  entry(entry) {
    if (!this.unsafeUrl(entry.url) && !this.hides(entry) && !entry.url.startsWith('chrome-error:'))
      return entry;
    return { ...entry, url: ERROR_PAGE, userTypedURL: ERROR_PAGE, title: '' };
  }

  framed(frame) {
    const named = [frame.unreachableUrl, frame.securityOrigin].find((url) => this.is.url(url));
    return named ?? frame.url ?? '';
  }

  tree({ frame, childFrames, resources, ...rest }, sessionId) {
    if (frame.id !== undefined && !this.targets.has(frame.id)) {
      this.frames.set(frame.id, this.framed(frame));
      if (frame.parentId) this.parents.set(frame.id, frame.parentId);
    }
    const hidden = this.errorFrames.has(frame.id) || this.protectedFrame(frame);
    const { unreachableUrl, urlFragment, ...shown } = frame;
    return {
      ...rest,
      frame: hidden
        ? {
            ...shown,
            url: ERROR_PAGE,
            securityOrigin: '://',
            ...(typeof shown.name === 'string' ? { name: '' } : {}),
          }
        : frame,
      ...(childFrames
        ? { childFrames: childFrames.map((child) => this.tree(child, sessionId)) }
        : {}),
      ...(resources
        ? {
            resources: hidden
              ? []
              : resources.filter(
                  (item) => !this.frameError(item, sessionId) && !this.is.url(item.url)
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

  racedTree(sessionId) {
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(undefined), FRAME_MS);
    });
    const tree = this.call('Page.getFrameTree', {}, sessionId);
    const raced = Promise.race([
      tree.then((value) => {
        clearTimeout(timer);
        return value;
      }),
      late,
    ]);
    return { tree, raced };
  }

  view(info, frames, history) {
    const entries = history.result.entries ?? [];
    const index = history.result.currentIndex;
    const entry = entries[index];
    const infoUrl = info.result?.targetInfo?.url;
    const hinted = [entry?.userTypedURL];
    for (const frame of frames) hinted.push(frame.unreachableUrl);
    const visible = [infoUrl, ...frames.flatMap((frame) => [frame.url, frame.securityOrigin])].some(
      (url) => this.is.url(url)
    );
    const live = visible || this.is.url(entry?.url);
    return {
      url: infoUrl || frames[0]?.url || '',
      index,
      length: entries.length,
      live,
      visible,
      protected:
        live ||
        hinted.some((url) => this.is.url(url)) ||
        frames.some((frame) => this.protectedFrame(frame)),
      frames,
      info: info.result?.targetInfo,
    };
  }

  lateTree(sessionId, tree) {
    if (tree.error) return;
    const frames = framed(tree.result?.frameTree);
    for (const frame of frames) this.noteError(frame, sessionId);
    const hidden = frames.some((frame) => this.frameLive(frame));
    if (!hidden) return;
    this.note(sessionId, { frames, info: null });
    this.cut(sessionId);
  }

  frameLive(frame) {
    return this.is.url(frame.url) || this.is.url(frame.securityOrigin);
  }

  pageShown(now) {
    return (now?.frames ?? []).some((frame) => this.frameLive(frame));
  }

  async openDocument(sessionId) {
    const tree = await this.answered(this.call('Page.getFrameTree', {}, sessionId));
    const frames = tree && !tree.error ? framed(tree.result?.frameTree) : [];
    return frames.length > 0 && !frames.some((frame) => this.frameLive(frame));
  }

  blankHistory() {
    return { result: { currentIndex: 0, entries: [] } };
  }

  unattached(info, frames, treeNow) {
    const child = info.result?.targetInfo?.type === 'iframe';
    const readable = child && treeNow && !treeNow.error && frames.length;
    const history = this.blankHistory();
    if (child && !readable) return null;
    if (readable) {
      if (frames.some((frame) => this.frameLive(frame))) {
        return { ...this.view(info, frames, history), probed: true };
      }
      if (!frames.some((frame) => /^https?:/i.test(frame.url ?? ''))) return null;
      return this.view(info, frames, history);
    }
    const infoUrl = info.result?.targetInfo?.url ?? '';
    if (frames.some((frame) => this.frameLive(frame)) || this.is.url(infoUrl)) {
      return { ...this.view(info, frames, history), probed: true };
    }
    return undefined;
  }

  async once(sessionId, budget) {
    const targetId = this.sessions.get(sessionId)?.targetId;
    const { tree, raced } = this.racedTree(sessionId);
    const limit = Math.max(0, budget);
    const [info, treeNow, history] = await Promise.all([
      targetId
        ? this.within(this.call('Target.getTargetInfo', { targetId }), Math.min(PROBE_WAIT, limit))
        : Promise.resolve(null),
      raced,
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
    if (treeNow === undefined) return this.slowTree(sessionId, info, history, tree);
    if (treeNow.error || !frames.length) return undefined;
    return this.view(info, frames, history);
  }

  async surface(sessionId) {
    const started = Date.now();
    let now;
    for (let attempt = 0; attempt < PROBE_TRIES; attempt += 1) {
      const left = PROBE_BUDGET - (Date.now() - started);
      if (left <= 0) break;
      now = await this.once(sessionId, left);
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

  async slowTree(sessionId, info, history, tree) {
    const preview = this.view(info, [], history);
    if (preview.protected) return preview;
    if (this.uncommitted.has(sessionId)) return { ...preview, pendingTree: true };
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(undefined), TREE_WAIT);
    });
    const arrived = await Promise.race([
      tree.then((value) => {
        clearTimeout(timer);
        return value;
      }),
      late,
    ]);
    const frames = arrived && !arrived.error ? framed(arrived.result?.frameTree) : [];
    if (!frames.length) return { ...preview, pendingTree: true };
    const now = this.view(info, frames, history);
    if (now.protected) return now;
    if (frames.some((frame) => /^https?:/i.test(frame.url ?? ''))) return now;
    return { ...preview, pendingTree: true };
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

  async workerSession(sessionId) {
    const targetId = this.sessions.get(sessionId)?.targetId;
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
    if (!(await this.judgeWorker(params.sessionId, message))) return false;
    this.sessions.set(params.sessionId, { targetId: info.targetId, parent: sessionId });
    this.markWorkerTarget(info.targetId);
    if (params.waitingForDebugger) this.pausedSessions.add(params.sessionId);
    this.cut(params.sessionId, sessionId);
    return true;
  }

  async unsafeCreator(targetId) {
    return Boolean(
      targetId &&
        (isHeld(targetId) ||
          this.targets.get(targetId)?.guarded ||
          (await this.target(targetId)) ||
          (await this.createdOwner(targetId)))
    );
  }

  priorWorkerPoisoned(sessionId, targetId) {
    for (const [worker, creator] of this.workerCreators) {
      if (worker === sessionId) continue;
      if (creator.params?.targetInfo?.targetId !== targetId) continue;
      if (this.workerCutPermanent(worker)) return true;
    }
    return false;
  }

  async unsafeWorkerParent(parent) {
    if (parent === undefined) return false;
    if (!this.sessions.has(parent) || this.blocked.has(parent) || !this.shown.has(parent))
      return true;
    if (await this.unsafeCreator(this.sessions.get(parent).targetId)) return true;
    return (
      this.workerCreators.has(parent) && (await this.unsafeWorker(this.workerCreators.get(parent)))
    );
  }

  async unsafeWorker(message) {
    const { params = {}, sessionId: parent } = message;
    const info = params.targetInfo ?? {};
    this.workerCreators.set(params.sessionId, message);
    if (this.workerCutHonored(info, parent)) return true;
    const chain = this.workerChain(message);
    if (!chain || (await this.freshChain(chain)).failed) return true;
    if (
      !this.creatorSessionAlive(info, parent) &&
      this.priorWorkerPoisoned(params.sessionId, info.targetId)
    )
      return true;
    if (await this.unsafeWorkerParent(parent)) return true;
    for (const id of [info.parentId, info.openerId]) if (await this.unsafeCreator(id)) return true;
    for (const frameId of [info.parentFrameId, info.openerFrameId])
      if (frameId !== undefined && (await this.frame(frameId, true))) return true;
    return false;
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

  async surfaceOpener(info, frames = []) {
    if (info?.type !== 'page') return false;
    if (isHeld(info.targetId)) return true;
    if (!info.openerId) return info.canAccessOpener === true;
    this.learn(info);
    const root = frames.find((frame) => !frame?.parentId);
    return this.target(info.targetId, 0, new Set(), Boolean(root) && INHERITING.test(root.url));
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
    const now = await this.reuse(`surface:${sessionId}`, arrived, () => this.surface(sessionId));
    const navigating = NAVIGATES.has(method);
    if (!now) return navigating && (await this.openDocument(sessionId)) ? null : PROTECTED;
    if (await this.surfaceOpener(now.info, now.frames)) return PROTECTED;
    if (now.pendingTree) return navigating ? null : PROTECTED;
    this.note(sessionId, now);
    if (!now.protected) return null;
    if (shot && this.blankFrames(now)) return null;
    if (this.pageShown(now) && !now.probed) this.cut(sessionId);
    if (!now.live && navigating) return null;
    if (!now.live && shot && this.blankShown(now)) return null;
    return PROTECTED;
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

  shownTarget(message, info, source = message, proof) {
    if (this.heldInfo(info)) {
      if (message.method === 'Target.attachedToTarget') {
        const session = message.params.sessionId;
        if (!this.sessions.get(session)?.published) this.shown.delete(session);
        this.cut(session, message.sessionId);
      }
      return;
    }
    if (message.method === 'Target.attachedToTarget') this.attachmentShown(message, info);
    if (this.unsafe.has(source) || this.eventError(source)) {
      this.deliver(this.metadataEvent(message, proof), true, source, proof);
      return;
    }
    const raw = info ?? {};
    const originOnly = message.method === 'Target.attachedToTarget' && this.fresh(proof);
    const shown = this.masked(raw, originOnly);
    const names = (value) =>
      typeof value === 'string' && value.includes('://') && this.is.url(value);
    const origin = originOnly && this.is.url(raw.url) && shown.url === shown.title;
    if ([raw.url, raw.title, shown.url, shown.title].some(names) && !origin) return;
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

  masking(info, stranded = false, fresh = false) {
    if (
      info.type === 'tab' &&
      !(fresh && this.ordinaryTab(info.targetId) && !this.is.url(info.url) && !this.is.target(info))
    ) {
      const { openerId, openerFrameId, ...bare } = info;
      return { ...bare, url: '', title: '' };
    }
    if (stranded && this.is.url(info.url) && URL.canParse(info.url)) {
      const { origin } = new URL(info.url);
      return { ...info, url: origin, title: origin };
    }
    const failed = this.errorFailedKnown(info.targetId);
    const entries = [...this.sessions.values()].filter((entry) => entry.targetId === info.targetId);
    const error =
      this.errorFrames.has(this.frameRoots.get(info.targetId)) ||
      entries.some((entry) => this.errorFrames.has(entry.frameId));
    const frameOnError = entries.some((entry) =>
      this.frames.get(entry.frameId)?.startsWith('chrome-error:')
    );
    if (this.errorPageUrl(info.url)) {
      if (error || frameOnError) return { ...info, url: ERROR_PAGE, title: ERROR_PAGE };
      if (info.title === undefined) return { ...info, url: ERROR_PAGE };
      return { ...info, url: ERROR_PAGE, title: '' };
    }
    if (error) return { ...info, url: ERROR_PAGE, title: ERROR_PAGE };
    if (info.url === undefined || failed === undefined) return info;
    if (![failed, '', ERROR_PAGE].includes(bare(info.url))) return info;
    const origin =
      !this.is.url(failed) && URL.canParse(failed) ? new URL(failed).origin : ERROR_PAGE;
    return { ...info, url: origin, title: origin };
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

  async confirmedPageWorld(message) {
    const {
      sessionId,
      params: { context },
    } = message;
    const arrival = this.contextOwners.get(message);
    const owner = arrival?.entry;
    const targetId = owner?.targetId;
    const frame = context?.auxData?.frameId;
    const url = this.frames.get(frame);
    const loader = this.frameLoaders.get(frame);
    const epoch = this.proofEpoch.get(targetId);
    const attributed = () =>
      this.contextOwner(message)?.entry === owner &&
      [...this.failedProof].every(
        ([id, cause]) =>
          !this.relatedProof(targetId, id) || (id !== targetId && cause === 'attaching iframe')
      );
    if (
      this.route !== 'extension' ||
      !owner ||
      !attributed() ||
      this.targets.get(targetId)?.type !== 'page' ||
      !frame ||
      frame !== this.frameRoots.get(targetId) ||
      !loader ||
      !/^https?:/.test(url) ||
      !this.sameDocumentOrdinary(url) ||
      URL.parse(url)?.origin !== context.origin ||
      typeof context.uniqueId !== 'string' ||
      !context.uniqueId
    )
      return false;
    const token = () =>
      context.auxData.isDefault
        ? this.contextChecks.get(sessionId)?.get(context.id)
        : owner.bindings?.get(context.id);
    const world = token();
    if (!world || (world.message && world.message !== message)) return false;
    arrival.current = () =>
      token() === world &&
      this.frameLoaders.get(frame) === loader &&
      this.frames.get(frame) === url &&
      this.targets.get(targetId)?.url === url &&
      this.proofEpoch.get(targetId) === epoch &&
      attributed();
    const [answer, protectedPage] = await Promise.all([
      this.contextAnswer({ message }, { uniqueContextId: context.uniqueId }),
      this.answered(this.current(targetId)),
    ]);
    return (
      protectedPage === false &&
      !answer?.error &&
      !answer?.result?.exceptionDetails &&
      answer?.result?.result?.value === url &&
      arrival.current()
    );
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
    const dropped = this.failedScope(message.sessionId) && contentRead(message.method);
    if (dropped && message.method.startsWith('Runtime.')) {
      const owner = this.sessions.get(message.sessionId)?.targetId;
      const failed = [...this.failedProof.keys()].find((id) => this.relatedProof(owner, id));
      if (
        message.method === 'Runtime.executionContextCreated' &&
        failed !== owner &&
        (await this.confirmedPageWorld(message))
      )
        return false;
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
      !this.locked(sessionId) &&
      !this.hidden(sessionId)
    )
      return true;
    if (method === 'Debugger.paused') void this.call('Debugger.resume', {}, sessionId);
    return false;
  }

  async event(message) {
    const method = message.method ?? '';
    const { sessionId } = message;
    const foreign = this.foreign({ ...message, method });
    if (this.navSessions.has(sessionId))
      return this.navEvent(message, this.navSessions.get(sessionId));
    if (this.placements.has(sessionId)) return;
    this.noteDomEventMarkers(method, sessionId, message.params);
    if (await this.settledRecoveryLoad(message))
      return this.deliver({ method, sessionId, params: { timestamp: message.params.timestamp } });
    if (method.startsWith('Target.') && (await this.targetEvent(message))) return;
    if (this.deferredStyle(message)) return;
    if (this.locked(sessionId) && (pageScoped(method) || method === 'Page.screencastFrame')) return;
    if (this.blocked.has(sessionId) && PAUSES.has(method)) return this.release(message);
    if (await this.withheld(sessionId, foreign)) return;
    if (await this.contentEvent(message)) return;
    if (this.walked({ ...message, method })) return this.cut(sessionId);
    if (sessionId && method.startsWith('Runtime.') && !this.runtimes.has(sessionId)) return;
    if (await this.swallowed(message)) return;
    if (this.unreadableStored(message)) return;
    if (this.stored(message)) return;
    if (sessionId && this.naming({ ...message, method })) return;
    if (sessionId && method.startsWith('Page.') && !this.pages.has(sessionId)) return;
    if (PAUSES.has(method)) return this.offerPause(message);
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

  async listed(message, result) {
    const infos = result.targetInfos;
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
        (await this.current(info.targetId, ANSWER_MS, early[index])) || this.is.url(info.url);
      const proof = guarded ? await this.stranded(info.targetId) : null;
      if (!guarded || proof) candidates.push({ info, proof });
    }
    const targetInfos = candidates
      .filter(({ info, proof }) => !this.heldInfo(info) && (!proof || this.fresh(proof)))
      .map(({ info, proof }) => this.masked(info, Boolean(proof)));
    return this.deliver({ ...message, result: { ...result, targetInfos } });
  }

  pageAnswer(was) {
    if (
      !pageScoped(was?.method) ||
      (!was.locked && (!this.locked(was.sessionId) || this.blankAdmission(was)))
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
      (contentRead(message.method) && this.errorDocument(message.sessionId, message.method))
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
    return Boolean(now && !now.protected && !now.pendingTree);
  }

  async shotAnswer(message, was) {
    if (await this.keptShot(was)) {
      if (await this.extensionGate('Page.captureScreenshot', was.sessionId))
        return this.refuse(was, SHOWN_REFUSAL);
      return this.deliver(message);
    }
    if (this.sealed(was) || !(await this.openShot(was))) return this.refuse(was);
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
      if (!world.ids.has(result.executionContextId) || hidden)
        world.ids.set(result.executionContextId, hidden);
      if (hidden) world.names.add(EXTENSION_WORLD);
      else if (world.ids.get(result.executionContextId) === false)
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

  targetAnswer(message, was) {
    const proof = this.recoveries.get(was);
    const info = message.result.targetInfo;
    const requested = was.params?.targetId ?? this.sessionTarget(was.sessionId) ?? info.targetId;
    if (requested !== info.targetId || this.heldInfo(info)) return this.refuse(was);
    const known = this.targets.get(info.targetId);
    if (
      proof
        ? !this.fresh(proof)
        : this.is.target(info) || known?.guarded || (known && this.is.target(known))
    )
      return this.refuse(was);
    this.deliver({
      ...message,
      result: {
        targetInfo: this.masked(
          message.result.targetInfo,
          Boolean(proof),
          this.freshReads.delete(was)
        ),
      },
    });
  }

  async answer(message, was) {
    await this.finishRecovery(was);
    await this.freshCreators(was?.sessionId);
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
    if (method === 'Target.attachToTarget' && result?.sessionId) {
      const ok = await this.watch(
        result.sessionId,
        params.targetId,
        undefined,
        this.heldAttachInfo(params.targetId, result.sessionId)
      );
      if (!ok) return this.refuse(was);
      this.touch(params.targetId);
      this.clientAttached.add(result.sessionId);
      this.boundClientAttached();
      this.releaseClientAttachHold(params.targetId, result.sessionId);
      return this.deliver(message);
    }
    if (method === 'Target.getTargets' && Array.isArray(result?.targetInfos)) {
      return this.listed(message, result);
    }
    if (HISTORY.has(method) && Array.isArray(result?.entries)) {
      const entries = result.entries.map((entry) => this.entry(entry));
      return this.deliver({ ...message, result: { ...result, entries } });
    }
    if (TREES.has(method) && result?.frameTree) {
      return this.deliver({
        ...message,
        result: { ...result, frameTree: this.tree(result.frameTree, message.sessionId) },
      });
    }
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
      message.error?.message === NO_AUTO_ATTACH &&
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

  unseen(method, params, sessionId) {
    if (!BODIES.has(method) && !REQUESTS.has(method)) return null;
    const id = params.requestId ?? params.interceptionId;
    if (this.redirected.has(id) && BODIES.has(method)) return PROTECTED;
    if (!this.requests.has(id)) return UNSEEN;
    if (this.requests.get(id)) return PROTECTED;
    if (!REQUESTS.has(method)) return null;
    if (!this.sessions.get(sessionId)?.offered?.delete(id)) return UNSEEN;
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
      if (!latest) return false;
      if ([...latest].every(([id, promise]) => pending.get(id) === promise)) return true;
      pending = latest;
    }
  }

  async placed(sessionId) {
    const pending = this.placementPromises(sessionId);
    if (!pending) return false;
    if (!pending.size) return true;
    let timer;
    const expired = new Promise((resolve) => {
      timer = setTimeout(resolve, NAV_MS);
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
    const loaderId = this.frameLoaders.get(parent) ?? '';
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
    if (world.error || !Number.isSafeInteger(context)) return null;
    const book = this.world(guard);
    book.ids.set(context, true);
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
    if (!pageScoped(method)) return null;
    const unguarded = await this.guarding(method, sessionId);
    if (unguarded) return unguarded;
    if (!(await this.placed(sessionId))) return UNGUARDED;
    if (!(await this.reread(sessionId))) return UNGUARDED;
    if (method === 'Page.captureScreenshot') {
      if (this.locked(sessionId, true)) {
        this.logPageLockRefusal(sessionId, method);
        return PROTECTED;
      }
    } else if (this.locked(sessionId)) {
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
      if (info?.type !== 'page' || (await this.surfaceOpener(info))) return PROTECTED;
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

  async check(message) {
    const { method, params = {}, sessionId } = message;
    if (typeof method !== 'string') return null;
    const early = await this.precheck(message);
    if (early) return early;
    if (method.startsWith('Fetch.') && sessionId === undefined) return FETCH;
    if (this.device && (await this.workersAsked(method, params))) return NO_WORKERS;
    const later = await this.later(method, params, sessionId);
    if (later) return later;
    if (method === 'Page.navigate' && inherits(params.url)) return INHERITED;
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

  async reachTarget(message) {
    const { method, params = {} } = message;
    if (params.targetId === undefined) return false;
    const limit =
      method === 'Target.attachToTarget' && this.navs.get(params.targetId)?.admitted
        ? PROBE_WAIT
        : ANSWER_MS;
    const guarded = await this.current(params.targetId, limit);
    const target = this.targets.get(params.targetId);
    if (target?.type === 'tab' && !this.ordinaryTab(params.targetId)) return true;
    if (method === 'Target.attachToTarget' && !guarded) {
      this.renew(params.targetId);
      this.touch(params.targetId);
      await this.navs.get(params.targetId)?.ready;
    }
    const nav = this.navs.get(params.targetId);
    const error =
      STRANDED.has(method) &&
      nav?.admitted &&
      (target?.url?.startsWith('chrome-error:') || nav.scrub);
    if (!guarded && !error) return false;
    const proof = STRANDED.has(method) ? await this.stranded(params.targetId) : null;
    if (!proof) return true;
    this.recoveries.set(message, proof);
    return false;
  }

  async reaching(method, params, sessionId, message) {
    if (!WINDOW_COMMANDS.has(method) && (await this.reachTarget(message))) return PROTECTED;
    const proof = this.recoveries.get(message);
    if (method === 'Target.attachToTarget') {
      this.touch(params.targetId);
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
      (await this.frame(params.frameId, true))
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
      const navigated = await this.call('Page.navigate', { url: params.url }, nav.session);
      if (!navigated?.error) await this.createdReady(targetId);
    }
    await this.attachDecided(targetId);
    if (this.finished.has(message) || !this.owns(message)) return;
    this.deliver({ id, ...(sessionId ? { sessionId } : {}), result: answer.result });
  }

  notePageUnderTab({ params = {}, sessionId }) {
    if (!this.tabSessions.has(sessionId) || params.targetInfo?.type !== 'page') return;
    this.tabPages.set(sessionId, {
      targetId: params.targetInfo.targetId,
      session: params.sessionId,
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
    this.cutWorkersOf(sessionId, this.sessions.get(sessionId)?.targetId);
    this.workerCreators.delete(sessionId);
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
    if (!uniqueContextId) return message;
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
    if (method === 'Page.startScreencast') this.casts.add(sessionId);
    if (method === 'Page.stopScreencast') this.casts.delete(sessionId);
    if (sessionId && method === 'Runtime.enable') this.runtimes.add(sessionId);
    if (sessionId && method === 'Runtime.disable') {
      this.runtimes.delete(sessionId);
      this.worlds.delete(sessionId);
      this.forgetProbeSession(sessionId);
    }
    if (sessionId && method === 'Page.enable') this.pages.add(sessionId);
    if (sessionId && method === 'Page.disable' && this.shown.has(sessionId)) {
      this.pages.delete(sessionId);
      return this.deliver({ id, sessionId, result: {} });
    }
    this.rememberFetchPattern(message, outgoing);
    this.rememberBindingRequest(message);
    this.asked.set(requestKey(message), message);
    if (contentRead(method)) this.pendingContent.add(message);
    if (!QUIET.has(method)) this.changed();
    this.takeTurn(message);
    this.connection.send(JSON.stringify(outgoing));
    this.nudgePendingShot(message);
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
        pageScoped(message.method) &&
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
      if (!this.sameDocumentOrdinary(url) || this.pageLocked(targetId)) {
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

  receiveNavigation(message) {
    const committed = this.noteNavigation(message.sessionId, message.method, message.params);
    const targetId =
      message.params?.targetInfo?.targetId ??
      message.params?.targetId ??
      this.scopeTarget(message.sessionId);
    if (
      targetId &&
      (message.method?.startsWith('Target.target') ||
        NAVIGATED.has(message.method) ||
        STRUCTURE.has(message.method))
    )
      this.revisions.set(targetId, {
        token: Symbol(),
        previous: this.revisions.get(targetId)?.token,
        blankTitle: this.blankTitleUpdate(message),
        event:
          STRUCTURE.has(message.method) || NAVIGATED.has(message.method)
            ? message.method
            : 'target',
      });
    if (targetId) this.reviseDebuggerLease(targetId, message.method, message.params);
    if (message.method === 'Page.frameStartedNavigating') this.scrubMoved(message);
    if (message.method !== 'Page.frameNavigated' || !message.params?.frame) return;
    const { frame } = message.params;
    const nav = this.navs.get(targetId);
    const privateRoot = nav && this.navSessions.get(message.sessionId) === nav && !frame.parentId;
    if (privateRoot) delete nav.contextCommit;
    if (
      privateRoot &&
      committed?.has(message.sessionId) &&
      typeof frame.id === 'string' &&
      frame.id &&
      !this.protectedFrame(frame) &&
      !this.unsafeUrl(frame.url) &&
      !inherits(frame.url) &&
      frame.unreachableUrl === undefined
    ) {
      this.recalled.delete(targetId);
      const owned = this.proofCommits.get(targetId);
      if (owned?.url === `${frame.url}${frame.urlFragment ?? ''}`) {
        owned.accepted = true;
        nav.contextCommit = owned;
      }
      const record = this.tabs.get(targetId);
      if (record) delete record.error;
    }
    this.wiping(nav, frame, message.sessionId);
    if (nav && !frame.parentId) nav.document = frame;
    if (targetId && this.frameLive(frame)) this.commitScope(targetId);
    this.refreshHint(message, committed);
  }

  scrubMoved({ sessionId, params = {} }) {
    const nav = this.navSessions.get(sessionId);
    if (!nav?.wiped || !nav.scrubDocument || params.frameId !== nav.scrubDocument.id) return;
    if (!nav.retried || params.url !== BLANKED) nav.wiped();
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
      const denied = this.failDocument(params, sessionId, targetId);
      this.failed(targetId, params, denied);
    }
    return true;
  }

  noteListedEvent(message) {
    if (message.id === undefined) this.listedEvents++;
  }

  detachReceived(sessionId) {
    this.quarantined.delete(sessionId);
    this.blocked.add(sessionId);
    this.contextChecks.delete(sessionId);
    this.detachedSessions.add(sessionId);
    this.discardPending(sessionId);
  }

  notePlacement(message, stamp) {
    if (!this.placement || !stamp) return;
    const record = this.failedProof.get(this.scopeTarget(message.sessionId));
    if (
      record?.childProof?.opened &&
      stamp.framesRevision !== record.childProof.opened.framesRevision
    )
      delete record.childProof;
  }

  received(text, stamp, original) {
    const message = parse(text);
    this.native?.receive(message, stamp);
    this.notePlacement(message, stamp);
    this.noteTurn(message);
    this.noteTargetMove(message);
    this.noteDocument(message);
    this.noteListedEvent(message);
    this.noteCookieSite(message);
    this.stamp(message);
    this.rememberFetchAnswer(message);
    this.loadingEvent(message);
    this.completeStopping(message);
    this.noteSubscription(message, stamp, original);
    this.receiveContext(message);
    this.receiveAttachment(message);
    this.receiveFrame(message);
    this.receiveEstimate(message);
    this.receiveNavigation(message);
    this.signalProof(message);
    if (message.method === 'Target.targetCreated' || message.method === 'Target.targetInfoChanged')
      this.receiveHint(message);
    if (message.method === 'Target.targetDestroyed') {
      this.retireProof(message.params?.targetId);
      this.tabs.delete(message.params?.targetId);
      this.hints.delete(message.params?.targetId);
      for (const [id, entry] of this.sessions)
        if (entry.targetId === message.params?.targetId && this.quarantined.has(id)) this.cut(id);
    }
    if (
      message.method === 'Page.frameAttached' &&
      message.params?.frameId &&
      message.params.parentFrameId
    ) {
      this.parents.set(message.params.frameId, message.params.parentFrameId);
      this.taintContent();
    }
    if (message.method === 'Page.frameDetached' && message.params?.reason === 'remove') {
      this.retireProof(message.params.frameId);
      this.rememberUnsafe(message);
      this.errorFrames.delete(message.params.frameId);
      this.errorUrls.delete(message.params.frameId);
      this.parents.delete(message.params.frameId);
    }
    this.rememberUnsafe(message);
    if (STRUCTURE.has(message.method)) this.scopeEvent(message);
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
    this.receiveBinding(message, was);
    const revision = this.revisions.get(this.scopeTarget(message.sessionId));
    this.queue(
      message.sessionId ?? was?.sessionId ?? '',
      async () => {
        if (this.asked.get(key) === was) this.asked.delete(key);
        if (message.id === undefined) {
          if (
            message.method?.startsWith('Debugger.') &&
            !(await this.debuggerEventReady(message, revision))
          )
            return;
          return this.event(message);
        }
        this.answering.add(was);
        try {
          await this.answer(message, was);
        } finally {
          this.answering.delete(was);
          this.blankReads.delete(key);
          if (this.finished.has(was) && this.callerIds.get(key) === was) {
            this.callerIds.delete(key);
            this.moved.delete(key);
            this.shots.delete(key);
          }
        }
      },
      (error) => {
        console.warn(`the CDP guard dropped a message: ${error.message}`);
        if (was) this.refuse(was, FAILED);
      }
    );
  }

  stamp(message) {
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

  async observing(message) {
    if (!OBSERVED.has(message.method)) return false;
    const { sessionId } = message;
    if (!sessionId || this.pendingHistory.has(sessionId)) {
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
    if (await this.surfaceOpener(now.info, now.frames)) {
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
    return nav?.scrub && nav.retried && nav.scrubTicket ? nav : undefined;
  }

  contentStillUnsafe(message) {
    return (
      this.unsafeContent(message) &&
      (this.errorDocument(message.sessionId, message.method) || !this.ownedBlank(message.sessionId))
    );
  }

  async refuseUnsafeContent(message) {
    if (!this.contentStillUnsafe(message)) return false;
    const nav =
      contentRead(message.method) &&
      this.errorDocument(message.sessionId, message.method) &&
      !this.ownedBlank(message.sessionId) &&
      this.blanking(message.sessionId);
    if (nav) {
      const ticket = nav.scrubTicket;
      const confirmed = await this.within(nav.scrub, SCRUB_MS);
      if (this.finished.has(message) || !this.owns(message)) return true;
      if (
        confirmed === true &&
        this.proofCommits.get(nav.targetId)?.loader === ticket.committed &&
        !this.contentStillUnsafe(message)
      )
        return false;
    }
    this.refuse(message);
    return true;
  }

  start(watchPlacement) {
    const { connection, guarded } = this;
    if (typeof connection.captureGuard === 'function') connection.captureGuard(this);
    this.native = nativeSubscriptions(this);
    connection.onmessage = (text, stamp, original) => this.received(text, stamp, original);
    if (this.extensionFrames && typeof this.privateFrames === 'function' && watchPlacement)
      void watchPlacement(({ tabId }) => {
        const record = this.failedProof.get(String(tabId));
        if (record?.childProof) delete record.childProof;
      })
        .then((placement) => {
          if (!this.closed && !this.closing) this.placement = placement;
        })
        .catch(() => {});
    connection.onclose = (why) => {
      this.closing = true;
      this.closed = true;
      this.blankReads.clear();
      for (const entry of this.debuggerLeases.values()) clearTimeout(entry.timer);
      guarded.send = () => {};
      guarded.onmessage = null;
      for (const nav of this.navs.values()) nav.wiped?.();
      this.autoAttachments.clear();
      this.landTurns();
      guarded.onclose?.(why);
    };
    guarded.send = (text) => {
      if (this.closing || this.closed) return;
      const message = parse(text);
      const key = requestKey(message);
      if (message.id !== undefined) {
        if (this.callerIds.has(key)) return this.refuse(message, FAILED, false);
        this.callerIds.set(key, message);
      }
      this.commands.set(key, message);
      this.arrivals.set(message, ++this.clock);
      this.scrubCommand(message);
      if (
        (this.quarantined.has(message.sessionId) && !RECOVERS.has(message.method)) ||
        (contentRead(message.method) && this.errorDocument(message.sessionId, message.method))
      )
        this.unsafe.add(message);
      if (contentRead(message.method)) this.pendingContent.add(message);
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
        async () => {
          if (this.finished.has(message) || !this.owns(message)) return;
          const tab = this.tabSessions.has(message.sessionId);
          if (neverForward(message.method))
            return this.refuse(
              message,
              tab ? TAB_ONLY : sticky(message.method) ? HEADERS : PROTECTED
            );
          if (tab) return this.tabCommand(message);
          if (reviving(message) && (await this.revive(message))) return;
          return this.forward(message);
        },
        (error) => {
          console.warn(`the CDP guard refused a command: ${error.message}`);
          this.refuse(message, FAILED);
        }
      );
    };
    guarded.close = () => {
      if (this.closing || this.closed) return;
      this.closing = true;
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

function denialAcknowledged(answer, sessionId) {
  const result = answer?.result;
  return Boolean(
    !answer.error &&
      answer.sessionId === sessionId &&
      result &&
      typeof result === 'object' &&
      !Array.isArray(result) &&
      Object.keys(result).length === 0
  );
}

function blankAcknowledged(moved, sessionId, frameId) {
  const result = moved?.result;
  return Boolean(
    !moved.error &&
      moved.sessionId === sessionId &&
      result &&
      typeof result === 'object' &&
      !Array.isArray(result) &&
      !result.errorText &&
      !result.isDownload &&
      (result.frameId === undefined || result.frameId === frameId)
  );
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
  if (pageScoped(method) && guard.locked(sessionId) && !guard.blankAdmission(message))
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
  watchPlacement
) {
  return new Guard(connection, own, tabs, route, privateFrames, caller).start(watchPlacement);
}
