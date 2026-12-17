import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED, protection, redacting, signsIn, UNSEEN } from '../../src/seed/guard.js';
import { fakeBrowser, flush, ORDINARY, OTHER, OWN, passed, refused, SEVEN } from './guard-fake.mjs';

async function attached(t) {
  const browser = fakeBrowser(t);
  const target = browser.page('ordinary', ORDINARY);
  return { browser, target, session: await browser.attach('ordinary') };
}

const cookie = (name, domain) => ({ name, value: `${name}-value`, domain, path: '/' });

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

test('a redirect whose Location names seven is shown, its bodies and a replay of its URL are refused', async (t) => {
  const { browser, session } = await attached(t);
  const response = { requestStage: 'Response' };
  await passed(browser, 'Fetch.enable', { patterns: [{ urlPattern: '*', ...response }] }, session);
  const emit = (method, params) => browser.emit({ method, sessionId: session, params });
  emit('Network.requestWillBeSent', { requestId: 'net-1', request: { url: OTHER } });
  emit('Fetch.requestPaused', {
    requestId: 'fetch-1',
    networkId: 'net-1',
    request: { url: OTHER },
    responseStatusCode: 302,
    responseHeaders: [{ name: 'Location', value: `${SEVEN}/?code=secret` }],
  });
  emit('Network.requestWillBeSentExtraInfo', { requestId: 'early', headers: { Cookie: 'sid=1' } });
  emit('Network.requestWillBeSent', { requestId: 'early', request: { url: OTHER } });
  await flush();
  const [pause] = browser.events('Fetch.requestPaused');
  assert.deepEqual(pause.params.responseHeaders, [
    { name: 'Location', value: 'https://seven.sliccy.ai' },
  ]);
  await refused(browser, 'Network.getResponseBody', { requestId: 'net-1' }, session, PROTECTED);
  await refused(browser, 'Fetch.getResponseBody', { requestId: 'fetch-1' }, session, PROTECTED);
  const replay = { requestId: 'fetch-1', url: OTHER };
  await refused(browser, 'Fetch.continueRequest', replay, session, PROTECTED);
  await refused(browser, 'Page.navigate', { url: `${OTHER}#again` }, session, PROTECTED);
  browser.page('second', ORDINARY);
  const other = await browser.attach('second');
  await passed(browser, 'Page.navigate', { url: OTHER }, other);
  await passed(browser, 'Fetch.continueRequest', { requestId: 'fetch-1' }, session);
  emit('Network.requestWillBeSent', {
    requestId: 'net-1',
    request: { url: SEVEN },
    redirectResponse: { url: OTHER, status: 302 },
  });
  await flush();
  assert.deepEqual(
    browser.events('Network.loadingFailed').map((m) => m.params.requestId),
    ['net-1']
  );
  const methods = browser.got.filter((m) => m.params?.requestId === 'early').map((m) => m.method);
  assert.deepEqual(methods, ['Network.requestWillBeSent', 'Network.requestWillBeSentExtraInfo']);
  assert.deepEqual(browser.events('Network.requestWillBeSentExtraInfo').at(-1).params.headers, {
    Cookie: 'sid=1',
  });
  browser.navigate('ordinary', `${ORDINARY}/elsewhere`);
  await flush();
  await passed(browser, 'Page.navigate', { url: OTHER }, session);
});

test('a cookie read naming an unparseable URL is refused; one naming seven is filtered', async (t) => {
  const { browser, session } = await attached(t);
  const malformed = { urls: [ORDINARY, 'http://xn--a.sliccy.ai:8080/doc'] };
  await refused(browser, 'Network.getCookies', malformed, session, PROTECTED);
  await refused(
    browser,
    'Network.getCookies',
    { urls: ['http://xn--a_b.sliccy.ai/'] },
    session,
    PROTECTED
  );
  await refused(
    browser,
    'Network.getCookies',
    { urls: ['http://xn--zz.sliccy.ai/', 'http://xn--a_b.sliccy.ai/'] },
    session,
    PROTECTED
  );
  await passed(
    browser,
    'Network.getCookies',
    { urls: [ORDINARY, 'https://xn--bcher-kva.sliccy.ai/'] },
    session
  );
  await passed(browser, 'Network.getCookies', { urls: ['https://xn--a.example/'] }, session);
  await refused(browser, 'Network.getCookies', { urls: [7] }, session, PROTECTED);
  await passed(
    browser,
    'Network.getCookies',
    { urls: ['https://xn--bcher-kva.example/'] },
    session
  );
  await refused(
    browser,
    'Network.getCookies',
    { urls: ['http://exa%20mple.sliccy.ai:8080/doc'] },
    session,
    PROTECTED
  );
  await passed(browser, 'Network.getCookies', { urls: [ORDINARY, SEVEN] }, session);
});

test('sign-in cookies on a host under a protected cookie domain pass; protected ones are cut out', async (t) => {
  const { browser, session } = await attached(t);
  const host = 'https://echo.sliccy.ai';
  const emit = (method, params) => browser.emit({ method, sessionId: session, params });
  emit('Network.requestWillBeSent', { requestId: 'r', request: { url: `${host}/login` } });
  emit('Network.requestWillBeSentExtraInfo', {
    requestId: 'r',
    headers: { Cookie: 'own=1; shared=2', Accept: '*/*' },
    associatedCookies: [
      { cookie: cookie('own', 'echo.sliccy.ai'), blockedReasons: [] },
      { cookie: cookie('shared', '.sliccy.ai'), blockedReasons: [] },
    ],
  });
  emit('Network.responseReceivedExtraInfo', {
    requestId: 'r',
    headers: { 'Set-Cookie': 'back=3; Path=/\nleak=4; Domain=.sliccy.ai' },
    headersText: 'HTTP/1.1 200\r\nSet-Cookie: back=3',
    blockedCookies: [{ cookieLine: 'x=1; Domain=.sliccy.ai', blockedReasons: [] }],
    cookiePartitionKey: 'k',
  });
  emit('Network.requestWillBeSentExtraInfo', { requestId: 'r', headers: { Cookie: 'shared=2' } });
  await flush();
  const [sent, again] = browser.events('Network.requestWillBeSentExtraInfo').map((m) => m.params);
  assert.deepEqual(sent.headers, { Cookie: 'own=1', Accept: '*/*' });
  assert.deepEqual(
    sent.associatedCookies.map((e) => e.cookie.name),
    ['own']
  );
  assert.deepEqual(again.headers, {});
  const [back] = browser.events('Network.responseReceivedExtraInfo').map((m) => m.params);
  assert.deepEqual(back.headers, { 'Set-Cookie': 'back=3; Path=/' });
  assert.deepEqual(
    [back.blockedCookies, back.headersText, back.cookiePartitionKey],
    [[], 'HTTP/1.1 200\r', undefined]
  );
});

test('a redirect on an ordinary host whose suffix also covers the client keeps its header text, minus cookie lines', async (t) => {
  const browser = fakeBrowser(t, { own: 'http://client.example.test:4000' });
  browser.page('ordinary', 'http://ordinary.test:4000/doc');
  const session = await browser.attach('ordinary');
  const emit = (method, params) => browser.emit({ method, sessionId: session, params });
  const from = 'http://ordinary.test:4000/go';
  emit('Network.requestWillBeSent', { requestId: 'r', request: { url: from } });
  const text = `HTTP/1.1 302 Found\r\nlocation: ${SEVEN}/x\r\nSet-Cookie: a=1\r\n\r\n`;
  emit('Network.responseReceivedExtraInfo', {
    requestId: 'r',
    statusCode: 302,
    headers: { location: `${SEVEN}/x` },
    headersText: text,
  });
  await flush();
  const [extra] = browser.events('Network.responseReceivedExtraInfo').map((m) => m.params);
  assert.equal(
    extra.headersText,
    'HTTP/1.1 302 Found\r\nlocation: https://seven.sliccy.ai\r\n\r\n'
  );
});

test('the redirect extra info that arrives after its hop into seven is shown once; the protected response after it is not', async (t) => {
  const { browser, session } = await attached(t);
  const emit = (method, params) => browser.emit({ method, sessionId: session, params });
  emit('Network.requestWillBeSent', { requestId: 'r', request: { url: `${OTHER}/go` } });
  emit('Network.requestWillBeSent', {
    requestId: 'r',
    request: { url: `${SEVEN}/next` },
    redirectResponse: { url: `${OTHER}/go`, status: 302 },
  });
  const extra = (statusCode, headers) =>
    emit('Network.responseReceivedExtraInfo', { requestId: 'r', statusCode, headers });
  extra(302, { Location: '/elsewhere' });
  extra(302, { Location: `${SEVEN}/next#part`, 'Set-Cookie': 'a=1; Domain=.sliccy.ai' });
  extra(302, { Location: `${SEVEN}/next` });
  extra(200, { 'Content-Type': 'text/html' });
  await flush();
  const shown = browser.events('Network.responseReceivedExtraInfo').map((m) => m.params.headers);
  assert.deepEqual(shown, [{ Location: 'https://seven.sliccy.ai' }]);
});

test('a redirect hop into seven first seen as the client’s Fetch pause still shows its trailing extra info once', async (t) => {
  const { browser, session } = await attached(t);
  const response = { requestStage: 'Request' };
  await passed(browser, 'Fetch.enable', { patterns: [{ urlPattern: '*', ...response }] }, session);
  const emit = (method, params) => browser.emit({ method, sessionId: session, params });
  emit('Network.requestWillBeSent', { requestId: 'n', request: { url: `${OTHER}/go` } });
  emit('Fetch.requestPaused', {
    requestId: 'f',
    networkId: 'n',
    redirectedRequestId: 'n',
    request: { url: `${SEVEN}/next` },
  });
  const extra = (order) =>
    emit('Network.responseReceivedExtraInfo', {
      requestId: 'n',
      statusCode: 302,
      headers: { Location: `${SEVEN}/next`, Order: order },
    });
  extra('before');
  emit('Network.requestWillBeSent', {
    requestId: 'n',
    request: { url: `${SEVEN}/next` },
    redirectResponse: { url: `${OTHER}/go`, status: 302 },
  });
  extra('after');
  await flush();
  const shown = browser.events('Network.responseReceivedExtraInfo').map((m) => m.params.headers);
  assert.deepEqual(shown, [{ Location: 'https://seven.sliccy.ai', Order: 'before' }]);
  assert.equal(browser.events('Fetch.requestPaused').length, 0);
  assert.ok(browser.internal('Fetch.continueRequest').some((m) => m.params.requestId === 'f'));
});
