import assert from 'node:assert/strict';
import { test } from 'node:test';
import vectors from '@ai-ecoverse/slicc-browsers/protected.json' with { type: 'json' };
import { PROTECTED, protection, redacting, signsIn, UNSEEN } from '../../src/seed/guard.js';
import { NTFY } from '../../src/seed/ntfy.js';
import { refusesBoot } from '../../src/seed/seven-host.js';
import { flush, ORDINARY, OTHER, OWN, passed, refused, SEVEN } from './guard-fake.mjs';
import { attached, cookie } from './guard-network-fixture.mjs';

test('cookie reads leave out protected cookies and writes to them are refused', async (t) => {
  const { browser, target, session } = await attached(t);
  target.cookies = [
    cookie('ordinary', 'ordinary.example'),
    cookie('seven', 'seven.sliccy.ai'),
    cookie('apex', '.sliccy.ai'),
    cookie('vault', 'vault.sliccy.ai'),
    cookie('get', 'get.sliccy.ai'),
    { name: 'bare', value: 'v' },
    {
      ...cookie('partitioned', 'ordinary.example'),
      partitionKey: { topLevelSite: 'https://sliccy.ai' },
    },
  ];
  const names = (reply) => reply.result.cookies.map((c) => c.name).sort();
  const shown = ['bare', 'get', 'ordinary'];
  assert.deepEqual(names(await passed(browser, 'Network.getAllCookies', {}, session)), shown);
  assert.deepEqual(names(await passed(browser, 'Storage.getCookies', {})), shown);
  for (const params of [
    { name: 'x', value: 'y', domain: '.sliccy.ai' },
    { name: 'x', value: 'y', url: SEVEN },
    { name: 'x', value: 'y' },
  ])
    await refused(browser, 'Network.setCookie', params, session, PROTECTED);
  await refused(browser, 'Network.deleteCookies', { name: 'session' }, session, PROTECTED);
  await refused(
    browser,
    'Network.setCookies',
    { cookies: [cookie('a', 'ordinary.example'), cookie('b', 'seven.sliccy.ai')] },
    session,
    PROTECTED
  );
  await refused(
    browser,
    'Storage.setCookies',
    { cookies: [cookie('b', 'localhost')] },
    undefined,
    PROTECTED
  );
  await passed(
    browser,
    'Network.setCookie',
    { name: 'x', value: 'y', domain: 'ordinary.example' },
    session
  );
  await passed(browser, 'Network.deleteCookies', { name: 'x', url: ORDINARY }, session);
});

test('the ntfy gateway is not a seven UI host, but its page, cookies and storage stay protected', async (t) => {
  const { browser, session } = await attached(t);
  const url = `${NTFY}/docs`;
  browser.page('gateway', url);
  const listed = await passed(browser, 'Target.getTargets');
  assert.deepEqual(
    listed.result.targetInfos.map((info) => info.targetId),
    ['ordinary']
  );
  await refused(browser, 'Page.navigate', { url }, session, PROTECTED);

  const gateway = cookie('gateway', new URL(url).hostname);
  const ordinary = cookie('ordinary', new URL(ORDINARY).hostname);
  browser.replies.set('Network.getCookies', () => ({ cookies: [gateway, ordinary] }));
  const jar = await passed(browser, 'Network.getCookies', { urls: [url, ORDINARY] }, session);
  assert.deepEqual(jar.result.cookies, [ordinary]);
  for (const scope of [{ domain: gateway.domain }, { url }])
    await refused(
      browser,
      'Network.setCookie',
      { name: 'x', value: 'y', ...scope },
      session,
      PROTECTED
    );

  await refused(browser, 'Storage.getUsageAndQuota', { origin: NTFY }, session, PROTECTED);
  await refused(
    browser,
    'IndexedDB.requestDatabaseNames',
    { storageKey: `${NTFY}/` },
    session,
    PROTECTED
  );
  assert.equal(refusesBoot(new URL(url)), true, 'the BIOS does not start on the gateway');
});

test('storage commands need an ordinary origin and protected storage events stay hidden', async (t) => {
  const { browser, session } = await attached(t);
  for (const [method, params] of [
    ['Storage.clearDataForOrigin', { origin: 'https://seven.sliccy.ai', storageTypes: 'all' }],
    [
      'Storage.clearDataForStorageKey',
      { storageKey: 'https://vault.sliccy.ai/', storageTypes: 'all' },
    ],
    ['Storage.getUsageAndQuota', { origin: OWN }],
    ['Storage.runBounceTrackingMitigations', {}],
    ['IndexedDB.requestDatabaseNames', { securityOrigin: 'https://seven.sliccy.ai' }],
    [
      'DOMStorage.getDOMStorageItems',
      { storageId: { securityOrigin: 'https://seven.sliccy.ai', isLocalStorage: true } },
    ],
    ['CacheStorage.requestEntries', { cacheId: 'opaque' }],
    ['ServiceWorker.unregister', { scopeURL: 'https://seven.sliccy.ai/' }],
  ])
    await refused(browser, method, params, session, PROTECTED);
  await passed(
    browser,
    'Storage.clearDataForOrigin',
    { origin: 'https://ordinary.example', storageTypes: 'all' },
    session
  );
  await passed(
    browser,
    'IndexedDB.requestDatabaseNames',
    { storageKey: 'https://ordinary.example/' },
    session
  );
  await passed(browser, 'DOMStorage.enable', {}, session);
  for (const securityOrigin of ['https://seven.sliccy.ai', 'https://ordinary.example'])
    browser.emit({
      method: 'DOMStorage.domStorageItemAdded',
      sessionId: session,
      params: { storageId: { securityOrigin, isLocalStorage: true }, key: 'k', newValue: 'v' },
    });
  await flush();
  const shown = browser
    .events('DOMStorage.domStorageItemAdded')
    .map((m) => m.params.storageId.securityOrigin);
  assert.deepEqual(shown, ['https://ordinary.example']);
});

test('network events about protected requests stay hidden and their bodies unreadable', async (t) => {
  const { browser, session } = await attached(t);
  const sent = (requestId, url, extra = {}) =>
    browser.emit({
      method: 'Network.requestWillBeSent',
      sessionId: session,
      params: {
        requestId,
        request: { url, method: 'GET', headers: {} },
        documentURL: ORDINARY,
        ...extra,
      },
    });
  sent('seven', `${SEVEN}/api`);
  sent('hop', OTHER, {
    redirectResponse: { url: 'https://vault.sliccy.ai/r', status: 302, headers: {} },
  });
  sent('ordinary', OTHER);
  sent('moved', OTHER);
  sent('moved', `${SEVEN}/after`, { redirectResponse: { url: OTHER, status: 302, headers: {} } });
  for (const requestId of ['seven', 'ordinary'])
    browser.emit({ method: 'Network.loadingFinished', sessionId: session, params: { requestId } });
  browser.emit({
    method: 'Network.requestWillBeSentExtraInfo',
    sessionId: session,
    params: {
      requestId: 'ordinary',
      headers: { Cookie: 'sid=1', Accept: '*/*' },
      headersText: 'GET / HTTP/1.1\nCookie: sid=1\nAccept: */*',
      associatedCookies: [
        { blockedReasons: [], cookie: cookie('apex', '.sliccy.ai') },
        { blockedReasons: [], cookie: cookie('sid', 'other.example') },
      ],
    },
  });
  sent('get', 'https://get.sliccy.ai/x');
  for (const [requestId, headers] of [
    ['get', { Cookie: 'apex=1' }],
    ['unknown', { Cookie: 'sid=1' }],
    ['ordinary', { X: '1' }],
  ])
    browser.emit({
      method: 'Network.responseReceivedExtraInfo',
      sessionId: session,
      params: { requestId, headers: { ...headers, 'Set-Cookie': 'a=b; Domain=.sliccy.ai' } },
    });
  await flush();
  const ids = (method) => browser.events(method).map((m) => m.params.requestId);
  assert.deepEqual(ids('Network.requestWillBeSent'), ['ordinary', 'moved', 'get']);
  assert.deepEqual(ids('Network.loadingFinished'), ['ordinary']);
  assert.deepEqual(ids('Network.loadingFailed'), ['moved'], 'a hop into seven ends its request');
  const extra = browser.events('Network.requestWillBeSentExtraInfo')[0].params;
  assert.deepEqual(extra.headers, { Cookie: 'sid=1', Accept: '*/*' });
  assert.equal(extra.headersText, 'GET / HTTP/1.1\nCookie: sid=1\nAccept: */*');
  assert.deepEqual(
    extra.associatedCookies.map((e) => e.cookie.name),
    ['sid']
  );
  const responses = browser
    .events('Network.responseReceivedExtraInfo')
    .map((m) => m.params.headers);
  assert.deepEqual(responses, [{}, { X: '1' }], 'an extra info for an unseen request waits');
  browser.emit({
    method: 'Network.responseReceivedExtraInfo',
    sessionId: session,
    params: { requestId: 'ordinary', headers: { 'Set-Cookie': 'a=b\nc=d; Domain=other.example' } },
  });
  await flush();
  assert.deepEqual(browser.events('Network.responseReceivedExtraInfo').at(-1).params.headers, {
    'Set-Cookie': 'a=b\nc=d; Domain=other.example',
  });
  await refused(browser, 'Network.getResponseBody', { requestId: 'seven' }, session, UNSEEN);
  await refused(browser, 'Network.getResponseBody', { requestId: 'guessed' }, session, UNSEEN);
  await refused(browser, 'Network.getResponseBody', { requestId: 'moved' }, session, UNSEEN);
  await passed(browser, 'Network.getResponseBody', { requestId: 'ordinary' }, session);
});

test('the client’s own Fetch never sees or changes a protected request', async (t) => {
  const { browser, session } = await attached(t);
  await passed(browser, 'Fetch.enable', { patterns: [{ urlPattern: '*' }] }, session);
  const paused = (requestId, url) =>
    browser.emit({
      method: 'Fetch.requestPaused',
      sessionId: session,
      params: {
        requestId,
        request: { url, method: 'GET', headers: {} },
        resourceType: 'Fetch',
        frameId: 'ordinary',
      },
    });
  paused('seven', `${SEVEN}/token`);
  paused('ordinary', OTHER);
  paused('second', OTHER);
  await flush();
  assert.deepEqual(
    browser.events('Fetch.requestPaused').map((m) => m.params.requestId),
    ['ordinary', 'second']
  );
  assert.deepEqual(
    browser
      .internal('Fetch.continueRequest')
      .filter((m) => m.sessionId === session)
      .map((m) => m.params.requestId),
    ['seven']
  );
  await refused(
    browser,
    'Fetch.fulfillRequest',
    { requestId: 'seven', responseCode: 200 },
    session,
    UNSEEN
  );
  await refused(
    browser,
    'Fetch.continueRequest',
    { requestId: 'ordinary', url: SEVEN },
    session,
    PROTECTED
  );
  await refused(
    browser,
    'Fetch.fulfillRequest',
    {
      requestId: 'ordinary',
      responseCode: 200,
      responseHeaders: [{ name: 'Set-Cookie', value: 'sid=x; Domain=sliccy.ai' }],
    },
    session,
    PROTECTED
  );
  const binary = btoa('Content-Type: text/html\r\nSet-Cookie: sid=x; domain=.sliccy.ai\r\n');
  await refused(
    browser,
    'Fetch.continueResponse',
    { requestId: 'second', binaryResponseHeaders: binary },
    session,
    PROTECTED
  );
  await passed(
    browser,
    'Fetch.fulfillRequest',
    {
      requestId: 'ordinary',
      responseCode: 200,
      responseHeaders: [{ name: 'Set-Cookie', value: 'a=b' }],
    },
    session
  );
  await refused(browser, 'Fetch.continueRequest', { requestId: 'ordinary' }, session, UNSEEN);
});

test('protected URLs in anything the client sees keep only their origin', async (t) => {
  const { browser, session } = await attached(t);
  browser.emit({
    method: 'Runtime.consoleAPICalled',
    sessionId: session,
    params: {
      type: 'log',
      args: [
        {
          type: 'string',
          value: `see ${SEVEN}?token=abc and https%3A%2F%2Fvault.sliccy.ai%2Fsecret ok`,
        },
        { type: 'string', value: `${OTHER}?next=1` },
      ],
      executionContextId: 1,
    },
  });
  await flush();
  const [first, second] = browser
    .events('Runtime.consoleAPICalled')[0]
    .params.args.map((a) => a.value);
  assert.equal(first, 'see https://seven.sliccy.ai and https%3A%2F%2Fvault.sliccy.ai ok');
  assert.equal(second, `${OTHER}?next=1`);
  const redact = redacting(protection(OWN));
  assert.deepEqual(redact({ url: `${OWN}/os/x?y`, list: ['chrome://settings/passwords'] }), {
    url: OWN,
    list: ['chrome://settings'],
  });
});

test('seven applies the published origin decisions and holds sealed targets and frames', (t) => {
  const is = protection(vectors.origins);
  const checks = {
    urls: (v) => [is.url(v.url, { readOnly: v.readOnly }), v.protected],
    targets: (v) => [is.target(v), v.protected || v.sealed === true],
    frames: (v) => [is.frame(v), v.protected || v.sealed === true],
    cookieDomains: (v) => [is.cookieDomain(v.domain), v.protected],
    storageKeys: (v) => [is.storageKey(v.key), v.protected],
    foreignWorlds: (v) => [is.foreignWorld(v.origin), v.foreign],
    inheritingUrls: (v) => [is.inheriting(v.url), v.inheriting],
  };
  for (const [group, check] of Object.entries(checks)) {
    for (const [index, row] of vectors[group].entries()) {
      const [actual, expected] = check(row);
      assert.equal(actual, expected, `${group}[${index}]`);
    }
    t.diagnostic(`${group}: ${vectors[group].length} decisions`);
  }
});

test('protection covers sign-in URLs, websockets, storage keys and extension worlds', () => {
  const is = protection(OWN, { cut: true });
  assert.equal(
    is.url(
      'https://ims.example/authorize?client_id=x&redirect_uri=https%3A%2F%2Fwww.sliccy.ai%2Fauth%2Fcallback'
    ),
    true
  );
  const named = 'https://ordinary.example/?to=www.sliccy.ai&x=1';
  assert.equal(is.url(named), true, 'a cut link route refuses a URL naming the callback host');
  assert.equal(protection(OWN).url(named), false);
  assert.equal(is.url('wss://seven.sliccy.ai/socket'), true);
  assert.equal(is.url(ORDINARY), false);
  assert.equal(is.storageKey('https://ordinary.example/^0https://seven.sliccy.ai'), true);
  assert.equal(is.storageKey('https://ordinary.example/'), false);
  assert.equal(is.frame({ url: 'about:blank', securityOrigin: 'https://seven.sliccy.ai' }), true);
  assert.equal(is.frame({ url: 'about:srcdoc', securityOrigin: 'null' }), false);
  assert.equal(is.frame({ url: 'about:blank', contextOrigin: OWN }), true);
  assert.equal(is.foreignWorld('chrome-extension://abc'), true);
  assert.equal(is.site('https://sliccy.ai'), true);
});

test('protection fails closed on what it can’t read', () => {
  const is = protection(OWN);
  assert.equal(is.target(null), true);
  assert.equal(is.storageKey(undefined), true);
  let deep = 'x';
  for (let i = 0; i < 7; i += 1) deep = encodeURIComponent(`%${deep}`);
  assert.equal(signsIn(`https://ordinary.example/?q=${deep}`), true);
  assert.equal(signsIn('https://ordinary.example/?q=%E0%A4%A'), false);
  assert.equal(signsIn('ftp://www.sliccy.ai/auth/callback'), false);
  assert.equal(
    signsIn('https://ims.example/authorize?redirect_uri=https://www.sliccy.ai./other'),
    true
  );
});
