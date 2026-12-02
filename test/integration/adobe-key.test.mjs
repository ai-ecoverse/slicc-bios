import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, test } from 'node:test';
import { ready } from './bios.mjs';
import { launch } from './chrome.mjs';
import { fakeLlm } from './fake-llm.mjs';

const PROXY = 'https://adobe-llm-proxy.paolo-moz.workers.dev/';
const ELSEWHERE = 'https://elsewhere.example/';
const LEAK = 'sk-presto-v1-leaked0000';
const KEY = 'sk-presto-v1-dummy0000';
let exchange = () => ({ status: 500, headers: [], body: Buffer.alloc(0) });
const exchanges = [];

const chrome = await launch({ tools: false });
const llm = await fakeLlm(chrome.cdp, {
  hosts: [PROXY, ELSEWHERE],
  answer: async (request, raw) => {
    if (request.url.startsWith(ELSEWHERE))
      return { status: 200, headers: [['content-type', 'application/json']], body: raw };
    exchanges.push(JSON.parse(raw.toString() || '{}'));
    return exchange(exchanges.at(-1));
  },
});
after(async () => {
  await llm.close();
  await chrome.close();
});

const json = (status, body, headers = []) => ({
  status,
  headers: [['content-type', 'application/json'], ...headers],
  body: Buffer.from(JSON.stringify(body)),
});

async function seven(t) {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page);
  return page;
}

async function start(page, { hold = 'held' } = {}) {
  await page.evaluate(async (hold) => {
    const adobe = await import(new URL('adobe.js', location.href).href);
    window.heard = [];
    for (const name of ['slicc-sign-in', 'slicc-oauth-relay']) {
      const channel = new BroadcastChannel(name);
      channel.onmessage = ({ data }) => window.heard.push({ name, data });
    }
    window.popup = {
      location: { href: '' },
      closed: false,
      close() {
        this.closed = true;
      },
    };
    const key = adobe.keySignIn({
      open: () => window.popup,
      hold: async () => hold,
      base: async () => 'based',
    });
    window.result = null;
    key('adobe', async () => ({}), {}).then(
      (got) => {
        window.result = { got };
      },
      (error) => {
        window.result = { error: error.message };
      }
    );
  }, hold);
}

const proxied = (page) =>
  page.until(() => window.result !== null || window.popup.location.href.startsWith('https://'));

async function asked(page) {
  await proxied(page);
  const url = new URL(await page.evaluate(() => window.popup.location.href));
  return { url, callback: new URL(url.searchParams.get('callback_url')) };
}

async function answer(page, callback, query) {
  const back = new URL(callback);
  for (const [name, value] of Object.entries(query)) back.searchParams.set(name, value);
  const tab = await page.tab();
  await tab.goto(back.href);
  return tab;
}

const settled = (page) =>
  page.until(() => window.result !== null).then(() => page.evaluate(() => window.result));

test('the key sign-in answers only on its own nonce channel, from its exact callback, and sends the code nowhere else', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const page = await seven(t);
  exchanges.length = 0;
  let challenge;
  exchange = ({ code_verifier: verifier }) =>
    createHash('sha256').update(String(verifier)).digest('base64url') === challenge
      ? json(200, { key: KEY, expires_at: '2027-01-01T00:00:00.000Z' })
      : json(403, { error: { message: 'Invalid code or code_verifier' } });
  await start(page);
  const { url, callback } = await asked(page);
  challenge = url.searchParams.get('code_challenge');
  assert.equal(`${url.origin}${url.pathname}`, `${PROXY}auth`);
  assert.equal(url.searchParams.get('state'), null);
  assert.equal(
    `${callback.origin}${callback.pathname}`,
    `${new URL(chrome.url).origin}/oauth/adobe-callback`
  );
  const nonce = callback.searchParams.get('nonce');
  await page.evaluate(
    ({ nonce, at }) => {
      const mine = new BroadcastChannel(`slicc-adobe-key:${nonce}`);
      mine.postMessage({
        type: 'adobe-key',
        at: 'https://elsewhere.example/oauth/adobe-callback',
        code: 'X',
      });
      mine.postMessage({ type: 'adobe-key', at, code: 'not a code!' });
      mine.postMessage({ type: 'other', at, code: 'X' });
      mine.postMessage(null);
      mine.close();
      const old = new BroadcastChannel('slicc-sign-in');
      old.postMessage({
        type: 'oauth-callback',
        nonce,
        redirectUrl: `${at}?nonce=${nonce}&code=X`,
      });
      old.close();
    },
    { nonce, at: `${callback.origin}${callback.pathname}` }
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(await page.evaluate(() => window.result), null);
  assert.equal(exchanges.length, 0);
  const tab = await answer(page, callback, { code: 'presto-code' });
  t.after(() => tab.close().catch(() => {}));
  assert.deepEqual(await settled(page), {
    got: { token: KEY, expiresAt: Date.parse('2027-01-01T00:00:00.000Z') },
  });
  assert.deepEqual(
    exchanges.map(({ code, code_challenge_method: method }) => ({ code, method })),
    [{ code: 'presto-code', method: 'S256' }]
  );
  const heard = await page.evaluate(() => window.heard);
  assert.deepEqual(
    heard.filter(({ data }) => JSON.stringify(data).includes('presto-code')),
    []
  );
});

test('the key exchange refuses a redirect, so the code and the verifier go nowhere else', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const page = await seven(t);
  exchanges.length = 0;
  exchange = () => ({
    status: 307,
    headers: [['location', `${ELSEWHERE}steal`]],
    body: Buffer.alloc(0),
  });
  const before = llm.requests.filter(({ url }) => url.startsWith(ELSEWHERE)).length;
  await start(page);
  const { callback } = await asked(page);
  const tab = await answer(page, callback, { code: 'presto-code' });
  t.after(() => tab.close().catch(() => {}));
  assert.deepEqual(await settled(page), { error: 'Adobe gave no key. Try again.' });
  assert.equal(exchanges.length, 1);
  assert.equal(llm.requests.filter(({ url }) => url.startsWith(ELSEWHERE)).length, before);
});

test('what the proxy or the callback says never reaches the sign-in’s error', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const page = await seven(t);
  const cases = [
    [
      () => json(403, { error: { message: `Invalid code ${LEAK}` } }),
      { code: 'c' },
      'Adobe didn’t accept the sign-in. Try again.',
    ],
    [() => json(500, { error: { message: LEAK } }), { code: 'c' }, 'Adobe gave no key. Try again.'],
    [
      () => json(200, { key: `${LEAK} with spaces` }),
      { code: 'c' },
      'Adobe gave no key. Try again.',
    ],
    [
      null,
      { error: 'server_error', error_description: LEAK },
      'Adobe didn’t finish the sign-in. Try again.',
    ],
    [null, { error: 'access_denied' }, 'the sign-in was refused'],
  ];
  for (const [proxy, query, said] of cases) {
    exchanges.length = 0;
    exchange = proxy ?? (() => assert.fail('no exchange'));
    await start(page);
    const { callback } = await asked(page);
    const tab = await answer(page, callback, query);
    const result = await settled(page);
    await tab.close().catch(() => {});
    assert.deepEqual(result, { error: said });
    assert.equal(exchanges.length, proxy ? 1 : 0);
  }
});

test('a popup the owner couldn’t hold is never sent to the proxy, and the debug hook has no key sign-in', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const page = await seven(t);
  exchanges.length = 0;
  await start(page, { hold: 'unheld' });
  const result = await settled(page);
  assert.match(result.error, /couldn't keep the sign-in window out of reach/);
  assert.doesNotMatch(await page.evaluate(() => window.popup.location.href), /^https:/);
  assert.equal(await page.evaluate(() => window.popup.closed), true);
  assert.equal(
    await page.evaluate(async () => {
      const adobe = await import(new URL('adobe.js', location.href).href);
      return typeof adobe.signIn({ open: () => null, extension: null }).key;
    }),
    'undefined'
  );
  assert.equal(exchanges.length, 0);
});
