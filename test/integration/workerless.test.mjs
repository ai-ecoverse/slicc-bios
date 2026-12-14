import assert from 'node:assert/strict';
import { test } from 'node:test';
import { showWorkerless, TITLE, workerless, workersLine } from '../../src/sw/workerless.js';

const APPLE = 'Apple Computer, Inc.';
const WEB_VIEW =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:139.0) Gecko/20100101 Firefox/139.0';
const CHROME =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const LEAD = 'This browser doesn’t give websites service workers, and SLICC needs them to run.';

const scope = ({ userAgent, vendor = '', secure = true, webkit, serviceWorker } = {}) => ({
  isSecureContext: secure,
  webkit,
  navigator: { userAgent, vendor, serviceWorker },
});

test('a browser that gives the page a service worker container is not stopped', () => {
  assert.equal(workerless(scope({ userAgent: CHROME, serviceWorker: {} })), null);
  assert.equal(workerless(scope({ userAgent: WEB_VIEW, vendor: APPLE, serviceWorker: {} })), null);
});

test('without service workers, the stop says why where the browser lets it tell', () => {
  const rows = [
    [
      'an app web view with script message handlers',
      { userAgent: WEB_VIEW, vendor: APPLE, webkit: { messageHandlers: {} } },
      'webview',
    ],
    [
      'an app web view with WebKit’s default user agent',
      { userAgent: WEB_VIEW, vendor: APPLE },
      'webview',
    ],
    [
      'an app web view that says Safari but has message handlers',
      { userAgent: SAFARI, vendor: APPLE, webkit: { messageHandlers: {} } },
      'webview',
    ],
    ['Safari', { userAgent: SAFARI, vendor: APPLE }, 'webkit'],
    ['Firefox', { userAgent: FIREFOX }, 'firefox'],
    ['Chrome', { userAgent: CHROME, vendor: 'Google Inc.' }, 'off'],
    ['a browser that names nothing', {}, 'off'],
    [
      'a page that is not a secure context',
      { userAgent: WEB_VIEW, vendor: APPLE, secure: false },
      'insecure',
    ],
  ];
  for (const [what, given, kind] of rows) {
    const found = workerless(scope(given));
    assert.equal(found?.kind, kind, what);
    assert.match(found.body, /service workers/, what);
    assert.match(found.body, /SLICC needs them to run\./, what);
    if (kind !== 'insecure') assert.ok(found.body.startsWith(LEAD), what);
  }
});

test('each cause names what the person can change, and the workers row says the same', () => {
  const crest = workerless(
    scope({ userAgent: WEB_VIEW, vendor: APPLE, webkit: { messageHandlers: {} } })
  );
  assert.match(crest.body, /WKWebView/);
  assert.match(crest.body, /browser entitlement/);
  assert.match(crest.body, /Open SLICC in Safari/);
  assert.equal(
    workersLine(crest),
    'unsupported, an app’s web view (WKWebView) without Apple’s browser entitlement'
  );

  const safari = workerless(scope({ userAgent: SAFARI, vendor: APPLE }));
  assert.match(safari.body, /Lockdown Mode/);
  assert.match(safari.body, /default web browser entitlement/);

  const firefox = workerless(scope({ userAgent: FIREFOX }));
  assert.match(firefox.body, /private windows/);
  assert.match(firefox.body, /dom\.serviceWorkers\.enabled/);
  assert.equal(
    workersLine(firefox),
    'unsupported, Firefox: a private window, or dom.serviceWorkers.enabled off'
  );

  const other = workerless(scope({ userAgent: CHROME, vendor: 'Google Inc.' }));
  assert.match(
    other.body,
    /private window, a browser setting, an administrator’s policy or an extension/
  );

  const insecure = workerless(scope({ secure: false }));
  assert.match(insecure.body, /https:\/\//);
  assert.equal(workersLine(insecure), 'unsupported, not a secure context');
});

function element() {
  const children = new Map();
  return {
    dataset: {},
    hidden: true,
    textContent: '',
    children,
    querySelector: (selector) => {
      if (!children.has(selector)) children.set(selector, element());
      return children.get(selector);
    },
  };
}

test('the stop fills the card’s message and its status line, and touches nothing else', () => {
  const doc = element();
  const found = workerless(scope({ userAgent: WEB_VIEW, vendor: APPLE }));
  showWorkerless(found, doc);
  const card = doc.querySelector('.splash');
  const stop = doc.querySelector('.stop');
  assert.deepEqual(card.dataset, { state: 'failed', stop: 'webview' });
  assert.equal(doc.querySelector('.verb').textContent, TITLE);
  assert.equal(doc.querySelector('.detail').textContent, found.cause);
  assert.equal(stop.hidden, false);
  assert.equal(stop.querySelector('.headline').textContent, 'SLICC can’t run in this browser');
  assert.equal(stop.querySelector('.body').textContent, found.body);
  assert.deepEqual([...doc.children.keys()], ['.splash', '.verb', '.detail', '.stop']);
});
