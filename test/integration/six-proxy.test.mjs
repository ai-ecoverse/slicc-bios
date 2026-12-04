import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { booted, handedOff, ready, watch } from './bios.mjs';
import { launch, VAULT_KEY } from './chrome.mjs';
import { PROXY_ERROR, startWww } from './fake-six.mjs';

const chrome = await launch({ tools: false });
const www = await startWww(new URL(chrome.url));
const { origin, state } = www;
after(async () => {
  await www.close();
  await chrome.close();
});

const lock = JSON.parse(
  readFileSync(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
);
const tarball = lock.packages['node_modules/@ai-ecoverse/slicc-capture'].resolved;

async function open(t) {
  const page = await chrome.page(t);
  await page.init(
    `() => { if (location.origin === ${JSON.stringify(origin)} && !localStorage.getItem(${JSON.stringify(VAULT_KEY)})) localStorage.setItem(${JSON.stringify(VAULT_KEY)}, ${JSON.stringify(chrome.vault.origin)}); }`
  );
  return page;
}

async function sixTab(page) {
  await page.goto(`${origin}/six-tab.html`);
  await page.until(() => document.getElementById('six')?.dataset.proxied === 'yes');
}

function probe(page, url = tarball) {
  return page.evaluate(async (url) => {
    const response = await fetch(url, { cache: 'no-store' });
    const body = response.type === 'cors' ? null : await response.text();
    return { status: response.status, type: response.type, body };
  }, url);
}

function keepInstaller(page) {
  return page.evaluate(async () => {
    window.kept = new SharedWorker('/7/installer.js', 'slicc-installer');
    window.kept.port.start();
    return navigator.serviceWorker.controller?.scriptURL;
  });
}

const steps = (page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('[data-step]')].map((item) => [
        item.dataset.step,
        { state: item.dataset.state ?? null, text: item.querySelector('output').value },
      ])
    )
  );

const registered = (page) =>
  page.evaluate(async () =>
    (await navigator.serviceWorker.getRegistrations()).map((registration) => ({
      scope: new URL(registration.scope).pathname,
      script: new URL(registration.active?.scriptURL ?? 'about:blank').pathname,
    }))
  );

test("SLICC 6's proxy worker answers a cross-origin download with its 404 under npm's URL", async (t) => {
  state.proxy = 'old';
  const page = await open(t);
  await sixTab(page);
  assert.deepEqual(await probe(page), {
    status: 404,
    type: 'basic',
    body: JSON.stringify({ error: PROXY_ERROR }),
  });
});

test('an old SLICC 6 worker that ignores the disarm message is unregistered before the installer starts, so seven downloads from npm and boots', async (t) => {
  state.proxy = 'old';
  const page = await open(t);
  await sixTab(page);
  const bios = await watch(page);
  await page.goto(`${origin}/7/`);
  await ready(page, undefined, { tools: false });
  assert.deepEqual(bios.states(), booted);
  assert.deepEqual(bios.texts('installer'), [
    "connection #1, SLICC 6's service worker unregistered",
  ]);
  assert.equal(
    await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL),
    `${origin}/7/sw.js`
  );
  assert.deepEqual(await registered(page), [{ scope: '/', script: '/7/sw.js' }]);
});

test('a SLICC 6 worker that knows the disarm message stops answering for every client it controls, the installer a six tab started included, and seven boots', async (t) => {
  state.proxy = 'new';
  const holder = await open(t);
  await sixTab(holder);
  assert.equal((await probe(holder)).status, 404);
  assert.equal(await keepInstaller(holder), `${origin}/llm-proxy-sw.js`);

  const page = await holder.tab();
  const bios = await watch(page);
  await page.goto(`${origin}/7/`);
  await ready(page, undefined, { tools: false });
  assert.deepEqual(bios.states(), booted);
  assert.deepEqual(bios.texts('installer'), ["connection #2, SLICC 6's service worker disarmed"]);
  assert.match(bios.texts('packages').at(-1), /^\d+\/\d+ downloaded from npm/);

  const after = await probe(holder);
  assert.equal(after.type, 'cors');
  assert.equal(after.status, 200);
  assert.deepEqual(await registered(page), [{ scope: '/', script: '/7/sw.js' }]);
});

test('without SLICC 6 the installer step says nothing about it', async (t) => {
  const page = await open(t);
  const bios = await watch(page);
  await page.goto(`${origin}/7/`);
  await ready(page, undefined, { tools: false });
  assert.deepEqual(bios.texts('installer'), ['connection #1']);
});

for (const { proxy, why, full = false } of [
  { proxy: 'old', why: 'a service worker answered its downloads' },
  { proxy: 'old', why: 'a service worker answered its downloads', full: true },
  { proxy: 'hang', why: 'its downloads got no answer in 10 s' },
]) {
  const outcome = full
    ? 'answers npm with its 404 is replaced and the BIOS hands off with full localStorage and future cutover vetoed'
    : proxy === 'old'
      ? 'answers npm with its 404 is replaced by a new one, and seven boots'
      : 'never answers is replaced by a new one, which installs the packages';
  test(`an installer already running under a SLICC 6 worker that ${outcome}`, async (t) => {
    state.proxy = proxy;
    const holder = await open(t);
    await sixTab(holder);
    assert.equal(await keepInstaller(holder), `${origin}/llm-proxy-sw.js`);
    if (full) {
      const quota = await holder.evaluate(() => {
        let used = '';
        for (let size = 8 * 1024 * 1024; size >= 1; size /= 2) {
          const next = used + 'q'.repeat(size);
          try {
            localStorage.setItem('test.quota', next);
            used = next;
          } catch (error) {
            if (error.name !== 'QuotaExceededError') throw error;
          }
        }
        try {
          localStorage.setItem('test.no-room', '1');
          return 'not full';
        } catch (error) {
          return error.name;
        }
      });
      assert.equal(quota, 'QuotaExceededError');
    }
    if (proxy === 'hang') {
      await holder.evaluate(() => {
        window.kept.port.onmessage = ({ data }) => {
          if (!('progress' in data)) window.ended = data;
        };
        window.kept.port.postMessage({
          id: 8,
          op: 'packages',
          args: { from: new URL('/7/packages/package-lock.json', location.href).href },
        });
      });
    }

    const page = await holder.tab();
    const bios = await watch(page);
    await page.goto(`${origin}/7/`);
    if (proxy === 'hang') {
      await page.until(
        () => document.querySelector('[data-step="packages"]')?.dataset.state === 'done'
      );
    } else {
      await handedOff(page);
      assert.deepEqual(bios.states(), booted);
      if (full) {
        assert.deepEqual(
          await page.evaluate(async () => {
            let quota = null;
            try {
              localStorage.setItem('test.no-room', '1');
              localStorage.removeItem('test.no-room');
            } catch (error) {
              quota = error.name;
            }
            return {
              debug: globalThis.sliccKernelDebug === true,
              quota,
              unknown: (await indexedDB.databases()).some(
                ({ name }) => name === 'slicc-bios.unsettled'
              ),
            };
          }),
          { debug: false, quota: 'QuotaExceededError', unknown: true }
        );
        t.diagnostic(
          'The full-store check ends at BIOS handoff; shell layout persistence: https://github.com/ai-ecoverse/slicc-spectrum/issues/1132'
        );
      } else await ready(page, undefined, { tools: false });
    }
    assert.deepEqual(
      bios.texts('installer').filter((text) => !/, nothing new for \d+ s$/.test(text)),
      [
        `connection #2: ${why}, starting a new installer`,
        `connection #1, replaced the installer (${why}), SLICC 6's service worker unregistered`,
      ]
    );
    assert.match(bios.texts('packages').at(-1), /^\d+\/\d+ downloaded from npm/);
    if (proxy === 'old') {
      assert.equal(
        await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL),
        `${origin}/7/sw.js`
      );
      assert.deepEqual(await registered(page), [{ scope: '/', script: '/7/sw.js' }]);
    } else {
      assert.deepEqual(await holder.until(() => window.ended), {
        id: 8,
        error: `the installer stopped: seven's BIOS replaced it: ${why}`,
      });
    }
  });
}
