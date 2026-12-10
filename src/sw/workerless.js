export const TITLE = 'SLICC can’t run in this browser';

const LEAD = 'This browser doesn’t give websites service workers, and SLICC needs them to run.';

const CAUSES = {
  insecure: {
    cause: 'not a secure context',
    body: 'Browsers give service workers only to secure pages, and SLICC needs them to run. Open SLICC at its https:// address.',
  },
  webview: {
    cause: 'an app’s web view (WKWebView) without Apple’s browser entitlement',
    body: `${LEAD} This looks like an app’s built-in web view (WKWebView). Apple gives those service workers only in an app it lets be a default web browser, with its browser entitlement. Open SLICC in Safari, or in a browser app that can be your default browser.`,
  },
  webkit: {
    cause: 'Apple WebKit: Lockdown Mode, or an app without Apple’s browser entitlement',
    body: `${LEAD} Safari turns them off in Lockdown Mode, and an app other than Safari gets them only with Apple’s default web browser entitlement. Turn Lockdown Mode off for this site, or open SLICC in Safari.`,
  },
  firefox: {
    cause: 'Firefox: a private window, or dom.serviceWorkers.enabled off',
    body: `${LEAD} Some versions of Firefox turn them off in private windows, and every version does when dom.serviceWorkers.enabled is false in about:config. Open SLICC in a normal window, or set that preference back to true.`,
  },
  off: {
    cause: 'turned off: a private window, a setting, a policy or an extension',
    body: `${LEAD} A private window, a browser setting, an administrator’s policy or an extension may have turned them off. Open SLICC in a normal window, or in another browser.`,
  },
};

const APPLE = 'Apple Computer, Inc.';

function kindOf(scope) {
  const nav = scope.navigator;
  if (scope.isSecureContext === false) return 'insecure';
  const agent = String(nav?.userAgent ?? '');
  if (nav?.vendor === APPLE) {
    const app = Boolean(scope.webkit?.messageHandlers) || !/\bSafari\//.test(agent);
    return app ? 'webview' : 'webkit';
  }
  if (/\bFirefox\//.test(agent)) return 'firefox';
  return 'off';
}

export function workerless(scope = globalThis) {
  if (scope.navigator?.serviceWorker) return null;
  const kind = kindOf(scope);
  return { kind, ...CAUSES[kind] };
}

export const workersLine = (found) => `unsupported, ${found.cause}`;

export function showWorkerless(found, doc = globalThis.document) {
  const card = doc.querySelector('.splash');
  card.dataset.state = 'failed';
  card.dataset.stop = found.kind;
  doc.querySelector('.verb').textContent = TITLE;
  doc.querySelector('.detail').textContent = found.cause;
  const stop = doc.querySelector('.stop');
  stop.querySelector('.headline').textContent = TITLE;
  stop.querySelector('.body').textContent = found.body;
  stop.hidden = false;
}
