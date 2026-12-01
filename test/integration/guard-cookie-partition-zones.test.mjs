import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import { zoneProtocol } from './guard-catalog-zones-fixture.mjs';
import { flush, ordinary } from './guard-state-fixture.mjs';

const apex = 'https://sliccy.ai';
const seven = 'https://seven.sliccy.ai';
const example = 'https://example.com';
const sites = [example, apex, seven];
const partition = (topLevelSite) => ({ topLevelSite, hasCrossSiteAncestor: true });
const cookiesUnder = (site) =>
  [site, partition(site)].map((partitionKey) => ({
    name: 'partitioned',
    domain: 'ordinary.invalid',
    path: '/',
    value: 'synthetic',
    partitionKey,
  }));
const visible = cookiesUnder(example);
const cookies = [...visible, ...cookiesUnder(apex), ...cookiesUnder(seven)];

async function apexPage(t) {
  const wire = zoneProtocol(t);
  wire.target('apex', 'page', { id: 'apex', url: `${apex}/`, securityOrigin: apex });
  const sessionId = await wire.attach('apex');
  return { wire, sessionId };
}

for (const method of ['Network.getCookies', 'Storage.getCookies']) {
  test(`${method}: an ordinary apex page does not expose apex or Seven partitions`, async (t) => {
    const { wire, sessionId } = await apexPage(t);
    wire.hold((message) => message.method === method);
    const read =
      method === 'Network.getCookies'
        ? wire.request(method, { urls: [`${apex}/`] }, sessionId)
        : wire.request(method);
    await flush();
    wire.release(
      wire.held.find((message) => message.id === read.id),
      { result: { cookies } }
    );
    assert.deepEqual((await read.answer).result, { cookies: visible });
  });
}

test('cookie ExtraInfo lists on an ordinary request keep only ordinary partitions', async (t) => {
  const { wire, sessionId } = await apexPage(t);
  await wire.send('Network.enable', {}, sessionId);
  const emit = (method, params) =>
    wire.emit({ method, sessionId, params: { requestId: 'r', ...params } });
  emit('Network.requestWillBeSent', {
    request: { url: ordinary },
    documentURL: `${apex}/`,
    frameId: 'apex',
  });
  await flush();
  const entries = cookies.map((cookie) => ({ cookie }));
  emit('Network.requestWillBeSentExtraInfo', { headers: {}, associatedCookies: entries });
  emit('Network.responseReceivedExtraInfo', {
    headers: {},
    statusCode: 200,
    blockedCookies: entries,
    exemptedCookies: entries,
  });
  await flush();
  for (const field of ['associatedCookies', 'blockedCookies', 'exemptedCookies'])
    assert.deepEqual(
      wire.delivered.find((event) => event.params?.[field])?.params[field],
      visible.map((cookie) => ({ cookie })),
      field
    );
});

for (const [method, params] of [
  [
    'Network.setCookie',
    (site) => ({ url: ordinary, name: 'x', value: 'y', partitionKey: partition(site) }),
  ],
  [
    'Network.deleteCookies',
    (site) => ({ url: ordinary, name: 'x', partitionKey: partition(site) }),
  ],
  [
    'Storage.setCookies',
    (site) => ({
      cookies: [{ domain: 'ordinary.invalid', name: 'x', value: 'y', partitionKey: site }],
    }),
  ],
  ['Storage.getSharedStorageEntries', (site) => ({ ownerSite: site })],
  ['IndexedDB.requestDatabaseNames', (site) => ({ storageKey: `${apex}/^0${site}` })],
  ['CacheStorage.requestEntries', (site) => ({ cacheId: `${apex}/^0${site}|cache` })],
]) {
  test(`${method}: a named partition is a site, not a page`, async (t) => {
    const wire = zoneProtocol(t);
    for (const site of sites) {
      const args = params(site);
      const mark = wire.sent.length;
      const answer = await wire.send(method, args);
      assert.equal(answer.error?.message, site === example ? undefined : PROTECTED, site);
      assert.deepEqual(
        wire.clients(mark).map((message) => message.params),
        site === example ? [args] : []
      );
    }
  });
}

test('redirect ExtraInfo only forwards Set-Cookie for an ordinary named partition', async (t) => {
  const { wire, sessionId } = await apexPage(t);
  await wire.send('Network.enable', {}, sessionId);
  for (const [index, site] of sites.entries()) {
    const requestId = `redirect-${index}`;
    const emit = (method, params) =>
      wire.emit({ method, sessionId, params: { requestId, ...params } });
    const frame = { type: 'Document', frameId: 'apex', documentURL: `${apex}/` };
    emit('Network.requestWillBeSent', { ...frame, request: { url: ordinary } });
    await flush();
    emit('Network.requestWillBeSent', {
      ...frame,
      request: { url: `${seven}/next` },
      redirectResponse: { url: ordinary, status: 302, headers: { Location: `${seven}/next` } },
    });
    await flush();
    const headers = {
      Location: example,
      'Set-Cookie': 'x=y; Domain=ordinary.invalid; Secure; Partitioned',
    };
    emit('Network.responseReceivedExtraInfo', {
      statusCode: 302,
      headers,
      cookiePartitionKey: partition(site),
    });
    await flush();
    const extra = wire.delivered.find(
      (event) =>
        event.method === 'Network.responseReceivedExtraInfo' && event.params.requestId === requestId
    );
    assert.deepEqual(extra?.params.headers, site === example ? headers : undefined);
  }
});
