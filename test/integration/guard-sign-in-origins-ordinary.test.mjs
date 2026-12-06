import assert from 'node:assert/strict';
import { test } from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { flush, protocol } from './guard-ordering-fixture.mjs';

const { guardProtected, PROTECTED } = await import(
  process.env.GUARD_SOURCE ?? '../../src/seed/guard.js'
);

const IDP = 'https://ims-na1.adobelogin.com';
const STAGE = 'https://ims-na1-stg1.adobelogin.com';
const PAGE = `${IDP}/ims/login?locale=en`;
const ORDINARY = 'https://ordinary.example';
const SEVEN = 'https://www.sliccy.ai';
const VAULT = 'https://vault.sliccy.ai';
const SECRET = 'synthetic-protected-secret';
const SIGNED = 'synthetic-sign-in-value';

const routes = [
  ['devtools', { kind: 'devtools' }],
  ['link', { kind: 'link', version: '1.60.0' }],
  ['extension', { kind: 'extension', version: '7.12.0' }],
];

const frames = async () => [];
const wired = (t, route) =>
  protocol(t, (raw, own) => guardProtected(raw, own, new Map(), route, frames));

async function answered(wire, method, params, sessionId, result) {
  wire.hold((message) => message.id < 2 ** 30 && message.method === method);
  const read = wire.request(method, params, sessionId);
  let answer;
  void read.answer.then((value) => {
    answer = value;
  });
  for (let turn = 0; turn < 200 && !answer; turn += 1) {
    const held = wire.held.find((message) => message.id === read.id);
    if (held) {
      wire.hold(() => false);
      wire.release(held, { result });
      return read.answer;
    }
    await flush();
  }
  wire.hold(() => false);
  return read.answer;
}

const forwarded = (wire, mark, method) =>
  wire.clients(mark).filter((message) => message.method === method);

async function refused(wire, method, params, sessionId) {
  const mark = wire.sent.length;
  const answer = await wire.send(method, params, sessionId);
  assert.equal(answer.error?.message, PROTECTED, `${method} ${JSON.stringify(params)}`);
  assert.equal(answer.result, undefined);
  assert.deepEqual(forwarded(wire, mark, method), [], `${method} reached the browser`);
}

async function passed(wire, method, params, sessionId) {
  const mark = wire.sent.length;
  const answer = await wire.send(method, params, sessionId);
  assert.equal(answer.error, undefined, `${method} ${JSON.stringify(params)}`);
  assert.equal(forwarded(wire, mark, method).length, 1, `${method} didn't reach the browser`);
  return answer;
}

async function page(wire, id, url) {
  wire.target(id, 'page', { id, url, securityOrigin: new URL(url).origin });
  return wire.attach(id);
}

const settle = async (turns = 40) => {
  for (let turn = 0; turn < turns; turn += 1) await flush();
};

const protectedCookies = [
  { name: 'own', value: SECRET, domain: 'protected.invalid', path: '/' },
  { name: 'seven', value: SECRET, domain: 'www.sliccy.ai', path: '/' },
  { name: 'vault', value: SECRET, domain: 'vault.sliccy.ai', path: '/' },
  { name: 'parent', value: SECRET, domain: '.sliccy.ai', path: '/' },
  { name: 'bare-parent', value: SECRET, domain: 'sliccy.ai', path: '/' },
  {
    name: 'under-seven',
    value: SECRET,
    domain: 'ordinary.example',
    path: '/',
    partitionKey: { topLevelSite: 'https://sliccy.ai', hasCrossSiteAncestor: true },
  },
  { name: 'url-seven', value: SECRET, domain: 'ordinary.example', url: `${SEVEN}/` },
  { name: 'nameless', value: SECRET, path: '/' },
  {
    name: 'hostless-partition',
    value: SECRET,
    domain: 'ordinary.example',
    path: '/',
    partitionKey: 'sliccy',
  },
  {
    name: 'hostless-site',
    value: SECRET,
    domain: 'ordinary.example',
    path: '/',
    partitionKey: { topLevelSite: 'file:///', hasCrossSiteAncestor: true },
  },
];
const signInCookies = [
  { name: 'host', value: SIGNED, domain: 'ims-na1.adobelogin.com', path: '/' },
  { name: 'idp-parent', value: SIGNED, domain: '.adobelogin.com', path: '/' },
  { name: 'stage', value: SIGNED, domain: 'IMS-NA1-STG1.adobelogin.com.', path: '/' },
  {
    name: 'under-idp',
    value: SIGNED,
    domain: 'ordinary.example',
    path: '/',
    partitionKey: { topLevelSite: 'https://adobelogin.com', hasCrossSiteAncestor: true },
  },
  {
    name: 'under-idp-text',
    value: SIGNED,
    domain: 'ordinary.example',
    path: '/',
    partitionKey: 'https://adobelogin.com',
  },
];
const ordinaryCookies = [
  { name: 'ordinary', value: 'visible', domain: 'ordinary.example', path: '/' },
  { name: 'adobe', value: 'visible', domain: '.adobe.com', path: '/' },
  { name: 'lookalike', value: 'visible', domain: 'sliccy.ai.evil.example', path: '/' },
];
const names = (answer) => answer.result?.cookies?.map((cookie) => cookie.name);
const reads = (session) => [
  ['Network.getAllCookies', {}, undefined],
  ['Network.getCookies', {}, session],
  ['Network.getCookies', { urls: [`${IDP}/`] }, session],
  ['Network.getCookies', { urls: [`${ORDINARY}/`, `${STAGE}/`] }, session],
  ['Storage.getCookies', {}, undefined],
  ['Storage.getCookies', { browserContextId: 'context-1' }, undefined],
  ['Page.getCookies', {}, session],
];

const storageCommands = (origin) => {
  const key = `${origin}/`;
  return [
    ['Storage.getUsageAndQuota', { origin }],
    ['Storage.clearDataForOrigin', { origin, storageTypes: 'all' }],
    ['Storage.clearDataForStorageKey', { storageKey: key, storageTypes: 'all' }],
    ['Storage.getSharedStorageEntries', { ownerOrigin: origin }],
    ['Storage.trackIndexedDBForStorageKey', { storageKey: key }],
    ['Storage.deleteStorageBucket', { bucket: { storageKey: key, name: 'b' } }],
    ['IndexedDB.requestDatabaseNames', { securityOrigin: origin }],
    ['IndexedDB.requestDatabaseNames', { storageKey: key }],
    ['IndexedDB.requestDatabaseNames', { storageBucket: { storageKey: key, name: 'default' } }],
    ['IndexedDB.deleteDatabase', { storageKey: key, databaseName: 'tokens' }],
    ['CacheStorage.requestCacheNames', { securityOrigin: origin }],
    ['CacheStorage.requestEntries', { cacheId: `${key}|tokens`, skipCount: 0, pageSize: 10 }],
    [
      'DOMStorage.getDOMStorageItems',
      { storageId: { securityOrigin: origin, isLocalStorage: true } },
    ],
    [
      'DOMStorage.setDOMStorageItem',
      { storageId: { storageKey: key, isLocalStorage: true }, key: 'k', value: 'v' },
    ],
    [
      'FileSystem.getDirectory',
      { bucketFileSystemLocator: { storageKey: key, bucketName: 'b', pathComponents: [] } },
    ],
  ];
};

const cookieWrites = (url, domain) => {
  const cookie = { name: 'planted', value: 'x' };
  return [
    ['Network.setCookie', { ...cookie, url: `${url}/` }],
    ['Network.setCookie', { ...cookie, url: `${ORDINARY}/`, domain }],
    ['Network.setCookie', { ...cookie, url: `${ORDINARY}/`, partitionKey: { topLevelSite: url } }],
    [
      'Network.setCookies',
      {
        cookies: [
          { ...cookie, url: `${ORDINARY}/` },
          { ...cookie, url: `${url}/` },
        ],
      },
    ],
    ['Network.deleteCookies', { name: 'host', url: `${url}/` }],
    ['Network.deleteCookies', { name: 'parent', domain }],
    ['Storage.setCookies', { cookies: [{ ...cookie, domain }] }],
    [
      'Storage.setCookies',
      { cookies: [{ ...cookie, url: `${url}/` }], browserContextId: 'context-1' },
    ],
  ];
};

const requestEvents = (emit, id, url, value, frameId) => {
  emit('Network.requestWillBeSent', {
    requestId: id,
    loaderId: 'loader',
    documentURL: url,
    frameId,
    type: 'XHR',
    request: { url, method: 'GET', headers: { Cookie: `p=${value}` } },
  });
  emit('Network.requestWillBeSentExtraInfo', {
    requestId: id,
    associatedCookies: [
      { cookie: { name: 'p', value, domain: new URL(url).hostname }, blockedReasons: [] },
    ],
    headers: { Cookie: `p=${value}`, Accept: 'text/html' },
  });
  emit('Network.responseReceivedExtraInfo', {
    requestId: id,
    statusCode: 200,
    headers: { 'set-cookie': `host=${value}`, 'content-type': 'text/html' },
    headersText: `HTTP/1.1 200 OK\r\nSet-Cookie: host=${value}\r\nContent-Type: text/html\r\n\r\n`,
    blockedCookies: [{ blockedReasons: ['SecureOnly'], cookieLine: `host=${value}` }],
    exemptedCookies: [
      {
        cookie: { name: 'host', value, domain: new URL(url).hostname },
        cookieLine: `host=${value}`,
        exemptionReason: 'None',
      },
    ],
  });
  emit('Network.responseReceived', {
    requestId: id,
    loaderId: 'loader',
    frameId,
    type: 'XHR',
    response: {
      url,
      status: 200,
      headers: { 'Set-Cookie': `host=${value}`, 'Content-Type': 'text/html' },
      requestHeaders: { Cookie: `p=${value}` },
      headersText: `HTTP/1.1 200 OK\nset-cookie: host=${value}\n`,
      requestHeadersText: `GET / HTTP/1.1\nCookie: p=${value}\n`,
    },
  });
};

for (const [label, route] of routes) {
  test(`protected: seven's, the vault's and bios's own cookies are left out of every cookie read on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'plain', `${ORDINARY}/`);
    for (const [method, params, at] of reads(session)) {
      const answer = await answered(wire, method, params, at, {
        cookies: [...protectedCookies, ...ordinaryCookies],
      });
      assert.equal(answer.error, undefined, method);
      assert.deepEqual(
        names(answer),
        ordinaryCookies.map((cookie) => cookie.name),
        `${method} ${JSON.stringify(params)}`
      );
      assert.ok(!JSON.stringify(answer).includes(SECRET), method);
    }
    for (const url of [SEVEN, VAULT])
      await refused(wire, 'Network.getCookies', { urls: [`${url}/`] }, session);
    const check = catalog.protectedOrigins.zones ? passed : refused;
    for (const urls of [['https://sliccy.ai/'], [`${VAULT}/`, 'https://sliccy.ai/']])
      await check(wire, 'Network.getCookies', { urls }, session);
  });

  test(`protected: cookie writes and storage naming seven, the vault or a parent domain are refused on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'plain', `${ORDINARY}/`);
    for (const [url, domain] of [
      [SEVEN, '.sliccy.ai'],
      [VAULT, 'sliccy.ai'],
      ['https://protected.invalid', 'protected.invalid'],
    ]) {
      for (const [method, params] of cookieWrites(url, domain)) await refused(wire, method, params);
      await refused(wire, 'Page.deleteCookie', { cookieName: 'host', url: `${url}/` }, session);
      for (const [method, params] of storageCommands(url)) await refused(wire, method, params);
    }
    await refused(wire, 'Network.setCookie', {
      name: 'x',
      value: 'y',
      url: `${IDP}/`,
      domain: 'sliccy.ai',
    });
    for (const [method, params] of [
      ['Storage.getUsageAndQuota', { origin: 'not a url' }],
      ['IndexedDB.requestDatabaseNames', { storageKey: 'not a url' }],
      ['IndexedDB.requestDatabaseNames', { storageKey: `${ORDINARY}/^0sliccy` }],
      ['CacheStorage.requestEntries', { cacheId: 'not a url|c', skipCount: 0, pageSize: 1 }],
      ['Storage.getSharedStorageEntries', { ownerSite: 'sliccy' }],
      [
        'Network.setCookie',
        { name: 'x', value: 'y', url: `${ORDINARY}/`, partitionKey: { topLevelSite: 'sliccy' } },
      ],
    ])
      await refused(wire, method, params);
    await refused(wire, 'Network.clearBrowserCookies', {});
    await refused(wire, 'Storage.clearCookies', {});
  });

  test(`protected: storage and cookie-write params nested too deep to read are refused on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    let deep = { securityOrigin: ORDINARY };
    for (let depth = 0; depth < 8; depth += 1) deep = { inner: deep };
    await refused(wire, 'IndexedDB.requestDatabaseNames', deep);
    await refused(wire, 'Network.setCookie', {
      name: 'x',
      value: 'y',
      url: `${ORDINARY}/`,
      ...deep,
    });
    const mark = wire.delivered.length;
    wire.emit({ method: 'Storage.indexedDBListUpdated', params: { origin: ORDINARY, ...deep } });
    await settle(20);
    assert.deepEqual(wire.delivered.slice(mark), []);
  });

  test(`protected: storage events naming seven or the vault are dropped on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'plain', `${ORDINARY}/`);
    const mark = wire.delivered.length;
    for (const origin of [SEVEN, VAULT]) {
      wire.emit({
        method: 'Storage.cacheStorageContentUpdated',
        params: { origin, storageKey: `${origin}/`, cacheName: 'c' },
      });
      wire.emit({
        method: 'DOMStorage.domStorageItemAdded',
        sessionId: session,
        params: {
          storageId: { securityOrigin: origin, isLocalStorage: true },
          key: 'k',
          newValue: SECRET,
        },
      });
    }
    await settle(20);
    assert.ok(!JSON.stringify(wire.delivered.slice(mark)).includes(SECRET));
    assert.deepEqual(wire.delivered.slice(mark), []);
  });

  test(`protected: seven's and the vault's cookie lines and objects are left out of ExtraInfo lists of ordinary and sign-in requests on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'plain', `${ORDINARY}/`);
    await wire.send('Network.enable', {}, session);
    const hidden = (name, more) => ({ name, value: SECRET, path: '/', ...more });
    const withheld = [
      { cookie: hidden('seven', { domain: '.sliccy.ai' }) },
      { cookie: hidden('own', { domain: 'protected.invalid' }) },
      { cookie: hidden('vault', { domain: 'vault.sliccy.ai' }), cookieLine: `v=${SECRET}` },
      {
        cookie: hidden('under-seven', {
          domain: 'ordinary.example',
          partitionKey: { topLevelSite: 'https://sliccy.ai', hasCrossSiteAncestor: true },
        }),
      },
      { cookie: hidden('domainless', {}) },
      {
        cookie: { name: 'line', value: SECRET, domain: 'ordinary.example' },
        cookieLine: `x=${SECRET}; Domain="sliccy.ai"`,
      },
      { cookieLine: `x=${SECRET}; Domain=.sliccy.ai` },
      { cookieLine: `x=${SECRET}; Domain=` },
      { exemptionReason: 'None', secret: SECRET },
    ];
    const kept = [
      { cookie: { name: 'plain', value: 'visible', domain: 'ordinary.example', path: '/' } },
      { cookieLine: 'plain=visible; Domain=ordinary.example' },
      { cookieLine: 'plain=visible; Path=/' },
    ];
    const entries = [...withheld, ...kept];
    const mark = wire.delivered.length;
    const emit = (method, params) => wire.emit({ method, sessionId: session, params });
    for (const [id, url] of [
      ['plain-1', `${ORDINARY}/api`],
      ['idp-1', `${IDP}/ims/check`],
    ]) {
      emit('Network.requestWillBeSent', {
        requestId: id,
        loaderId: 'loader',
        documentURL: `${ORDINARY}/`,
        frameId: 'plain',
        type: 'XHR',
        request: { url, method: 'GET', headers: {} },
      });
      emit('Network.requestWillBeSentExtraInfo', {
        requestId: id,
        associatedCookies: entries,
        headers: {},
      });
      emit('Network.responseReceivedExtraInfo', {
        requestId: id,
        statusCode: 200,
        headers: {},
        blockedCookies: entries,
        exemptedCookies: entries,
      });
    }
    await settle();
    const seen = wire.delivered.slice(mark);
    assert.ok(!JSON.stringify(seen).includes(SECRET), JSON.stringify(seen));
    for (const id of ['plain-1', 'idp-1']) {
      const request = seen.find(
        (message) =>
          message.method === 'Network.requestWillBeSentExtraInfo' && message.params.requestId === id
      );
      const response = seen.find(
        (message) =>
          message.method === 'Network.responseReceivedExtraInfo' && message.params.requestId === id
      );
      for (const list of [
        request?.params.associatedCookies,
        response?.params.blockedCookies,
        response?.params.exemptedCookies,
      ])
        assert.deepEqual(list, kept, id);
    }
  });

  test(`protected: cookie issues naming seven, the vault or an unreadable origin are dropped on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'plain', `${ORDINARY}/`);
    await wire.send('Audits.enable', {}, session);
    const base = { cookieWarningReasons: [], cookieExclusionReasons: [], operation: 'SetCookie' };
    const dropped = [
      { request: { requestId: 'x-2', url: `${SEVEN}/api` } },
      { cookie: { name: 'seven', domain: 'sliccy.ai', path: '/' } },
      { cookieUrl: `${VAULT}/api`, rawCookieLine: `v=${SECRET}` },
      { cookieUrl: 'not a url', rawCookieLine: `a=${SECRET}` },
      { rawCookieLine: `seven=${SECRET}; domain=.sliccy.ai; Path=/; SameSite=Lax` },
      { rawCookieLine: `host=${SECRET}; Domain="sliccy.ai"` },
      { rawCookieLine: `nowhere=${SECRET}; Path=/` },
      { rawCookieLine: `host=${SECRET}; Domain=` },
    ];
    const mark = wire.delivered.length;
    for (const details of dropped)
      wire.emit({
        method: 'Audits.issueAdded',
        sessionId: session,
        params: {
          issue: { code: 'CookieIssue', details: { cookieIssueDetails: { ...base, ...details } } },
        },
      });
    await settle();
    const seen = wire.delivered
      .slice(mark)
      .filter((message) => message.method === 'Audits.issueAdded');
    assert.deepEqual(seen, []);
  });

  for (const method of ['Fetch.fulfillRequest', 'Fetch.continueResponse'])
    test(`protected: ${method} refuses a reply that sets a protected cookie or answers an unseen request on the ${label} route`, async (t) => {
      const wire = wired(t, route);
      const session = await page(wire, 'plain', `${ORDINARY}/`);
      let next = 0;
      const pause = async (url) => {
        const requestId = `pause-${++next}`;
        wire.emit({
          method: 'Fetch.requestPaused',
          sessionId: session,
          params: {
            requestId,
            networkId: `net-${next}`,
            request: { url, method: 'GET', headers: {} },
            resourceType: 'XHR',
            responseStatusCode: 200,
            responseHeaders: [],
          },
        });
        await settle(20);
        return requestId;
      };
      const reply = async (params, url) => {
        const requestId = url ? await pause(url) : 'never-paused';
        const mark = wire.sent.length;
        const answer = await wire.send(
          method,
          { requestId, responseCode: 200, ...params },
          session
        );
        return { answer, sent: forwarded(wire, mark, method) };
      };
      const one = (value) => ({ responseHeaders: [{ name: 'Set-Cookie', value }] });
      for (const [params, url] of [
        [one('sid=x; Domain=.sliccy.ai; Path=/'), `${ORDINARY}/api`],
        [one('sid=x; Domain="vault.sliccy.ai"'), `${IDP}/ims/check`],
        [one('sid=x; Domain=protected.invalid'), `${ORDINARY}/api`],
        [one('sid=x; Path=/'), undefined],
      ]) {
        const { answer, sent } = await reply(params, url);
        assert.equal(answer.error?.message, PROTECTED, `${JSON.stringify(params)} ${url}`);
        assert.deepEqual(sent, []);
      }
    });

  test(`protected: an ExtraInfo whose request URL the guard has not seen keeps no cookie headers on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'plain', `${ORDINARY}/`);
    await wire.send('Network.enable', {}, session);
    const mark = wire.delivered.length;
    wire.emit({
      method: 'Network.requestWillBeSentExtraInfo',
      sessionId: session,
      params: {
        requestId: 'early-1',
        associatedCookies: [
          { cookie: { name: 'p', value: SECRET, domain: 'www.sliccy.ai' }, blockedReasons: [] },
        ],
        headers: { Cookie: `p=${SECRET}`, Accept: 'text/html' },
      },
    });
    await settle();
    const seen = wire.delivered.slice(mark);
    assert.ok(!JSON.stringify(seen).includes(SECRET), JSON.stringify(seen));
    const extra = seen.find((message) => message.method === 'Network.requestWillBeSentExtraInfo');
    if (extra) {
      assert.deepEqual(extra.params.headers, { Accept: 'text/html' });
      assert.deepEqual(extra.params.associatedCookies, []);
    }
  });

  test(`protected: a request whose URL the guard has forgotten keeps no cookie headers on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'plain', `${ORDINARY}/`);
    await wire.send('Network.enable', {}, session);
    wire.emit({
      method: 'Network.webSocketCreated',
      sessionId: session,
      params: { requestId: 'socket-0', url: 'wss://ordinary.example/0' },
    });
    await settle(20);
    for (let index = 1; index <= 10000; index += 1)
      wire.emit({
        method: 'Network.responseReceived',
        sessionId: session,
        params: {
          requestId: `stray-${index}`,
          type: 'Other',
          response: { url: `https://ordinary.example/${index}`, status: 200, headers: {} },
        },
      });
    await settle(20);
    const mark = wire.delivered.length;
    wire.emit({
      method: 'Network.webSocketWillSendHandshakeRequest',
      sessionId: session,
      params: {
        requestId: 'socket-0',
        timestamp: 1,
        wallTime: 1,
        request: { headers: { Cookie: `plain=${SECRET}`, Upgrade: 'websocket' } },
      },
    });
    await settle();
    const shake = wire.delivered
      .slice(mark)
      .find((message) => message.method === 'Network.webSocketWillSendHandshakeRequest');
    assert.deepEqual(shake?.params.request.headers, { Upgrade: 'websocket' });
  });

  test(`differential reads: sign-in cookies are returned with their values by every cookie read on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'idp', PAGE);
    for (const [method, params, at] of reads(session)) {
      const answer = await answered(wire, method, params, at, {
        cookies: [...signInCookies, ...protectedCookies, ...ordinaryCookies],
      });
      assert.equal(answer.error, undefined, method);
      assert.deepEqual(
        answer.result.cookies,
        [...signInCookies, ...ordinaryCookies],
        `${method} ${JSON.stringify(params)}`
      );
    }
    const affected = await answered(
      wire,
      'Storage.getAffectedUrlsForThirdPartyCookieMetadata',
      { firstPartyUrl: `${ORDINARY}/`, thirdPartyUrls: [`${IDP}/x`, 'https://cdn.example/'] },
      undefined,
      { matchedUrls: [`${IDP}/x`, `${STAGE}/y`, 'not a url', 'https://cdn.example/'] }
    );
    assert.deepEqual(affected.result.matchedUrls, [
      `${IDP}/x`,
      `${STAGE}/y`,
      'https://cdn.example/',
    ]);
  });

  test(`differential events: sign-in Cookie and Set-Cookie headers and cookie lists arrive with their values on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'idp', PAGE);
    await wire.send('Network.enable', {}, session);
    await wire.send('Audits.enable', {}, session);
    const mark = wire.delivered.length;
    const emit = (method, params) => wire.emit({ method, sessionId: session, params });
    requestEvents(emit, 'idp-1', `${IDP}/ims/check`, SIGNED, 'idp');
    requestEvents(emit, 'stage-1', `${STAGE}/ims/check`, SIGNED, 'idp');
    emit('Network.requestWillBeSent', {
      requestId: 'hop-1',
      loaderId: 'loader',
      documentURL: PAGE,
      frameId: 'idp',
      type: 'Document',
      request: { url: `${ORDINARY}/callback`, method: 'GET', headers: {} },
      redirectResponse: {
        url: `${IDP}/ims/authorize`,
        status: 302,
        headers: { 'Set-Cookie': `host=${SIGNED}`, Location: `${ORDINARY}/callback` },
      },
    });
    emit('Audits.issueAdded', {
      issue: {
        code: 'CookieIssue',
        details: {
          cookieIssueDetails: {
            rawCookieLine: `host=${SIGNED}; Domain=.adobelogin.com`,
            cookieWarningReasons: [],
            cookieExclusionReasons: [],
            operation: 'SetCookie',
            cookieUrl: `${IDP}/ims/check`,
            request: { requestId: 'idp-1', url: `${IDP}/ims/check` },
          },
        },
      },
    });
    await settle();
    const seen = wire.delivered.slice(mark);
    for (const id of ['idp-1', 'stage-1']) {
      const of = (method) =>
        seen.find((message) => message.method === method && message.params.requestId === id);
      const extra = of('Network.requestWillBeSentExtraInfo');
      assert.equal(extra?.params.headers.Cookie, `p=${SIGNED}`, id);
      assert.equal(extra?.params.associatedCookies[0]?.cookie.value, SIGNED);
      const response = of('Network.responseReceivedExtraInfo');
      assert.equal(response?.params.headers['set-cookie'], `host=${SIGNED}`);
      assert.ok(response?.params.headersText.includes(`Set-Cookie: host=${SIGNED}`));
      assert.equal(response?.params.blockedCookies[0]?.cookieLine, `host=${SIGNED}`);
      assert.equal(response?.params.exemptedCookies[0]?.cookie.value, SIGNED);
      const received = of('Network.responseReceived');
      assert.equal(received?.params.response.headers['Set-Cookie'], `host=${SIGNED}`);
      assert.equal(received?.params.response.requestHeaders.Cookie, `p=${SIGNED}`);
      assert.ok(received?.params.response.requestHeadersText.includes(`Cookie: p=${SIGNED}`));
    }
    const hop = seen.find((message) => message.params?.requestId === 'hop-1');
    assert.equal(hop?.params.redirectResponse.headers['Set-Cookie'], `host=${SIGNED}`);
    const issue = seen.find((message) => message.method === 'Audits.issueAdded');
    assert.equal(
      issue?.params.issue.details.cookieIssueDetails.rawCookieLine,
      `host=${SIGNED}; Domain=.adobelogin.com`
    );
  });

  test(`differential events: a Fetch pause of a sign-in request keeps its cookie headers on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'idp', PAGE);
    await wire.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, session);
    const mark = wire.delivered.length;
    wire.emit({
      method: 'Fetch.requestPaused',
      sessionId: session,
      params: {
        requestId: 'interception-1',
        networkId: 'idp-net-1',
        frameId: 'idp',
        resourceType: 'XHR',
        request: { url: `${IDP}/ims/check`, method: 'GET', headers: { Cookie: `p=${SIGNED}` } },
        responseStatusCode: 200,
        responseHeaders: [{ name: 'Set-Cookie', value: `host=${SIGNED}` }],
      },
    });
    await settle();
    const paused = wire.delivered
      .slice(mark)
      .find((message) => message.method === 'Fetch.requestPaused');
    assert.deepEqual(paused?.params.request.headers, { Cookie: `p=${SIGNED}` });
    assert.deepEqual(paused?.params.responseHeaders, [
      { name: 'Set-Cookie', value: `host=${SIGNED}` },
    ]);
  });

  test(`differential write: cookie writes and deletes naming a sign-in origin reach the browser on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'idp', PAGE);
    for (const [url, domain] of [
      [IDP, '.adobelogin.com'],
      [STAGE, 'ims-na1-stg1.adobelogin.com'],
    ]) {
      for (const [method, params] of cookieWrites(url, domain)) await passed(wire, method, params);
      await passed(wire, 'Page.deleteCookie', { cookieName: 'host', url: `${url}/` }, session);
    }
    for (const method of ['Fetch.fulfillRequest', 'Fetch.continueResponse']) {
      wire.emit({
        method: 'Fetch.requestPaused',
        sessionId: session,
        params: {
          requestId: `idp-${method}`,
          networkId: `idp-net-${method}`,
          request: { url: `${IDP}/ims/check`, method: 'GET', headers: {} },
          resourceType: 'XHR',
          responseStatusCode: 200,
          responseHeaders: [],
        },
      });
      await settle(20);
      await passed(
        wire,
        method,
        {
          requestId: `idp-${method}`,
          responseCode: 200,
          responseHeaders: [
            { name: 'Set-Cookie', value: 'sid=1; Path=/; HttpOnly' },
            { name: 'Set-Cookie', value: 'sid=2; Domain=.adobelogin.com' },
          ],
        },
        session
      );
    }
  });

  test(`differential storage: storage commands and events naming a sign-in origin pass on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'idp', PAGE);
    for (const origin of [IDP, STAGE])
      for (const [method, params] of storageCommands(origin)) await passed(wire, method, params);
    await passed(wire, 'IndexedDB.requestDatabaseNames', {
      storageKey: `${ORDINARY}/^0https://adobelogin.com`,
    });
    await passed(wire, 'Storage.getSharedStorageEntries', { ownerSite: 'https://adobelogin.com' });
    const mark = wire.delivered.length;
    wire.emit({
      method: 'Storage.cacheStorageContentUpdated',
      params: { origin: IDP, storageKey: `${IDP}/`, cacheName: 'c' },
    });
    wire.emit({
      method: 'DOMStorage.domStorageItemAdded',
      sessionId: session,
      params: {
        storageId: { securityOrigin: IDP, isLocalStorage: true },
        key: 'k',
        newValue: SIGNED,
      },
    });
    await settle(20);
    const seen = wire.delivered.slice(mark);
    assert.deepEqual(seen.map((message) => message.method).sort(), [
      'DOMStorage.domStorageItemAdded',
      'Storage.cacheStorageContentUpdated',
    ]);
    assert.ok(JSON.stringify(seen).includes(SIGNED));
  });

  test(`a sign-in origin page stays drivable on the ${label} route`, async (t) => {
    const wire = wired(t, route);
    const session = await page(wire, 'idp', PAGE);
    await passed(wire, 'Page.enable', {}, session);
    await passed(
      wire,
      'Runtime.evaluate',
      { expression: 'document.title', returnByValue: true },
      session
    );
    await passed(wire, 'Input.insertText', { text: 'person@example.test' }, session);
    await passed(wire, 'Page.navigate', { url: `${STAGE}/ims/login` }, session);
  });
}
