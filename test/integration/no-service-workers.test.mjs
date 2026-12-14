import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { steps } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const LEAD = 'This browser doesn’t give websites service workers, and SLICC needs them to run.';

function withoutServiceWorkers() {
  delete Navigator.prototype.serviceWorker;
  window.copied = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text) => {
        window.copied.push(text);
      },
    },
  });
}

function crestWebView() {
  const agent =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
  Object.defineProperty(Navigator.prototype, 'userAgent', { configurable: true, get: () => agent });
  Object.defineProperty(Navigator.prototype, 'vendor', {
    configurable: true,
    get: () => 'Apple Computer, Inc.',
  });
  Object.defineProperty(window, 'webkit', {
    configurable: true,
    value: { messageHandlers: {} },
  });
}

function seen() {
  const stop = document.querySelector('.stop');
  return {
    path: location.pathname,
    state: document.querySelector('.splash')?.dataset.state ?? 'unset',
    verb: document.querySelector('.verb')?.textContent ?? 'none',
    detail: document.querySelector('.detail')?.textContent.slice(0, 200) ?? 'none',
    stop: stop ? (stop.hidden ? 'hidden' : 'shown') : 'absent',
    steps: Object.fromEntries(
      [...document.querySelectorAll('[data-step]')].map((item) => [
        item.dataset.step,
        `${item.dataset.state ?? 'pending'} ${item.querySelector('output').value.slice(0, 120)}`,
      ])
    ),
    workers: document.querySelector('[data-key="workers"]')?.textContent ?? 'none',
  };
}

async function waitFor(page, what, check) {
  try {
    await page.until(check);
  } catch (cause) {
    const shown = await page
      .evaluate(seen)
      .catch((error) => ({ unread: String(error.message).slice(0, 200) }));
    throw new Error(`${what} never came, and the page showed ${JSON.stringify(shown)}`, {
      cause,
    });
  }
}

async function stopped(page) {
  await page.goto('/');
  await waitFor(page, 'the service-worker stop', () => {
    const stop = document.querySelector('.stop');
    return Boolean(stop && !stop.hidden);
  });
  await waitFor(page, 'the diagnostics’ workers row', () =>
    document.querySelector('[data-key="workers"]')?.textContent.startsWith('unsupported')
  );
  await page.evaluate(() => document.querySelector('.copy').click());
  await waitFor(page, 'Copy diagnostics', () => window.copied.length > 0);
  const shown = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const stored = [];
    for await (const name of root.keys()) stored.push(name);
    const stop = document.querySelector('.stop');
    return {
      state: document.querySelector('.splash').dataset.state,
      verb: document.querySelector('.verb').textContent,
      detail: document.querySelector('.detail').textContent,
      headline: stop.querySelector('.headline').textContent,
      body: stop.querySelector('.body').textContent,
      story: getComputedStyle(document.querySelector('.story:not(.stop)')).visibility,
      retry: [...document.querySelectorAll('.retry')].some((button) => !button.hidden),
      started: [...document.querySelectorAll('[data-step][data-state]')].map(
        (item) => item.dataset.step
      ),
      stored,
      workers: document.querySelector('[data-key="workers"]').textContent,
      copied: window.copied[0],
    };
  });
  const requested = page.responses.map((response) => new URL(response.url));
  return { ...shown, requested };
}

function stopsBeforeAnything(shown, cause) {
  assert.equal(shown.state, 'failed');
  assert.equal(shown.verb, 'SLICC can’t run in this browser');
  assert.equal(shown.headline, 'SLICC can’t run in this browser');
  assert.equal(shown.detail, cause);
  assert.ok(shown.body.startsWith(LEAD), shown.body);
  assert.equal(shown.story, 'hidden');
  assert.equal(shown.retry, false);
  assert.deepEqual(shown.started, []);
  assert.deepEqual(shown.stored, []);
  assert.deepEqual(
    shown.requested
      .filter((url) => url.hostname === 'registry.npmjs.org' || url.pathname === '/installer.js')
      .map(String),
    []
  );
  assert.equal(shown.workers, `unsupported, ${cause}`);
  assert.match(shown.copied, new RegExp(`^workers: ${escape(`unsupported, ${cause}`)}$`, 'm'));
  assert.match(shown.copied, /\] info {2}bios {7}boot \(no service workers\) /);
  assert.match(shown.copied, /\] error bios {7}This browser doesn’t give websites service workers/);
  for (const step of steps) assert.match(shown.copied, new RegExp(`^pending {2}${step}: $`, 'm'));
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('a browser with no service workers stops before the first step and says so, in the card and the diagnostics', async (t) => {
  const page = await chrome.page(t);
  await page.init(withoutServiceWorkers);
  const shown = await stopped(page);
  const cause = 'turned off: a private window, a setting, a policy or an extension';
  stopsBeforeAnything(shown, cause);
  assert.match(shown.body, /Open SLICC in a normal window, or in another browser\.$/);
  assert.ok(
    page.errors.some((error) => error.includes(`bios: stopped before the first step, ${cause}`)),
    page.errors.join('\n')
  );
  await page.screenshot(new URL('no-service-workers.png', page.dir));
});

test('an iOS app’s web view without the browser entitlement is told why, not that the sandbox could not be sealed', async (t) => {
  const page = await chrome.page(t);
  await page.init(crestWebView);
  await page.init(withoutServiceWorkers);
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  const shown = await stopped(page);
  const cause = 'an app’s web view (WKWebView) without Apple’s browser entitlement';
  stopsBeforeAnything(shown, cause);
  assert.match(shown.body, /WKWebView/);
  assert.match(shown.body, /browser entitlement/);
  assert.match(shown.body, /Open SLICC in Safari/);
  assert.doesNotMatch(shown.copied, /getRegistration|seal the sandbox/);
  await page.screenshot(new URL('no-service-workers-web-view.png', page.dir));
  await page.send('Emulation.clearDeviceMetricsOverride');
});
