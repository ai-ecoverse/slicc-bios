import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { ready, run, shows } from './bios.mjs';
import { asked, chrome, NAMED, shown, transport } from './transport-fixture.mjs';

const stored = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('slicc-os');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction('transport').objectStore('transport').get('proxy');
          get.onsuccess = () => {
            open.result.close();
            resolve(get.result ?? null);
          };
        };
      })
  );

const keys = (page) =>
  page.evaluate(async () => {
    const local = Object.entries(localStorage).flat();
    const databases = (await indexedDB.databases()).map((db) => db.name);
    return { local, databases, address: location.href };
  });

test('a #proxy= and key= fragment is stripped before anything loads and never honoured: no request to the named port, no local-proxy transport, and the key is nowhere', async (t) => {
  const page = await chrome.page(t);
  const MARK = `MARK${randomBytes(8).toString('hex')}`;
  asked.length = 0;
  await page.goto(`/#${new URLSearchParams({ proxy: NAMED, key: MARK })}&keep=1`);
  await ready(page);
  assert.equal(await transport(page), 'page');
  assert.equal(
    await page.evaluate(() => location.href.replace(location.origin, '')),
    '/os/#keep=1'
  );
  assert.equal(await stored(page), null);
  await run(page, 'curl -sS https://unreachable.invalid/ > /dev/null 2>&1; echo "fetched-""done"');
  await shows(page, 'fetched-done');
  const seen = await keys(page);
  assert.ok(
    !JSON.stringify(seen).includes(MARK),
    `the key is held somewhere: ${JSON.stringify(seen)}`
  );
  assert.ok(!page.console.some((line) => line.includes(MARK)), 'the key reached the console');
  const status = await shown(page);
  assert.deepEqual([status.route, status.health, status.detail], ['page', 'limited', null]);
  assert.deepEqual(asked, [], 'seven contacted the port the fragment named');
  assert.deepEqual(page.errors, []);
});

test('a proxy an older seven kept in IndexedDB is deleted at boot and never contacted', async (t) => {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page);
  const MARK = `MARK${randomBytes(8).toString('hex')}`;
  await page.evaluate(
    ([url, key]) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('slicc-os');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const put = open.result
            .transaction('transport', 'readwrite')
            .objectStore('transport')
            .put({ url, key }, 'proxy');
          put.onsuccess = () => {
            open.result.close();
            resolve();
          };
          put.onerror = () => reject(put.error);
        };
      }),
    [NAMED, MARK]
  );
  assert.deepEqual(await stored(page), { url: NAMED, key: MARK });
  asked.length = 0;
  await page.reload();
  await ready(page);
  assert.equal(await transport(page), 'page');
  assert.equal(await stored(page), null);
  assert.deepEqual(asked, [], 'seven contacted a proxy an older seven kept');
  assert.deepEqual(page.errors, []);
});

test('the page fetch never names a User-Agent, which WebKit would preflight and npm refuses', async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    const send = globalThis.fetch.bind(globalThis);
    globalThis.fetchAgents = [];
    globalThis.fetch = (input, init) => {
      if (String(input).includes('/agent-probe'))
        globalThis.fetchAgents.push(new Headers(init?.headers).get('user-agent'));
      return send(input, init);
    };
  });
  await page.goto('/');
  await ready(page);
  await run(page, 'curl -s -A probe-agent https://unreachable.invalid/agent-probe; echo tried');
  await shows(page, 'tried');
  await page.until(() => globalThis.fetchAgents.length > 0);
  const agents = await page.evaluate(() => globalThis.fetchAgents);
  assert.deepEqual([...new Set(agents)], [null]);
});

test('without either, the page fetch is used', async (t) => {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page);
  assert.equal(await transport(page), 'page');
});
