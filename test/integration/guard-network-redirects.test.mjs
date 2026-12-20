import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import {
  fakeBrowser,
  flush,
  IDNA_ZONE,
  ORDINARY,
  OTHER,
  passed,
  refused,
  SEVEN,
} from './guard-fake.mjs';
import { attached, cookie } from './guard-network-fixture.mjs';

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
  await refused(
    browser,
    'Network.getCookies',
    { urls: ['https://xn--a.example/'] },
    session,
    PROTECTED
  );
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

for (const { host, origin } of IDNA_ZONE) {
  test(`one-label zone hosts that fail IDNA: targets, navigation, cookies and storage at ${origin}`, async (t) => {
    const { browser, session, target } = await attached(t);
    const url = `${origin}/`;
    browser.page('zone', url);
    const listed = await passed(browser, 'Target.getTargets');
    assert.deepEqual(
      listed.result.targetInfos.map((info) => info.targetId),
      ['ordinary']
    );
    await refused(browser, 'Page.navigate', { url }, session, PROTECTED);

    const ordinary = cookie('ordinary', 'ordinary.example');
    target.cookies = [
      ordinary,
      cookie('domain', host),
      { ...ordinary, url },
      { ...ordinary, partitionKey: { topLevelSite: origin } },
    ];
    await refused(browser, 'Network.getCookies', { urls: [ORDINARY, url] }, session, PROTECTED);
    const jar = await passed(browser, 'Network.getAllCookies', {}, session);
    assert.deepEqual(jar.result.cookies, [ordinary]);
    for (const scope of [{ domain: host }, { url }])
      await refused(
        browser,
        'Network.setCookie',
        { name: 'x', value: 'y', ...scope },
        session,
        PROTECTED
      );

    await refused(browser, 'Storage.getUsageAndQuota', { origin }, session, PROTECTED);
    await refused(
      browser,
      'IndexedDB.requestDatabaseNames',
      { storageKey: url },
      session,
      PROTECTED
    );
  });
}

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
