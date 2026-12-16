import assert from 'node:assert/strict';
import test from 'node:test';
import { guardProtected } from '../../src/seed/guard.js';
import { showBlockedNavigation } from '../../src/seed/notices.js';
import { noticeOwner } from './guard-notice-fixture.mjs';
import { flush, ordinary, protocol } from './guard-ordering-fixture.mjs';

const destination =
  'https://fixture-user:fixture-pass@vault.sliccy.ai:8443/private-path?fixture-query#fixture-fragment';
const body = 'Seven’s guard blocked navigation to vault.sliccy.ai (protected).';

const guarded = (route, notify) => (raw, own) =>
  guardProtected(raw, own, new Map(), route, undefined, undefined, undefined, notify);

async function fixture(t, route, notify = showBlockedNavigation) {
  const ui = noticeOwner(t);
  const p = protocol(t, guarded(route, notify));
  p.target('tab');
  const client = await p.attach('tab');
  const pause = (sessionId, requestId, fields = {}) =>
    p.emit({
      method: 'Fetch.requestPaused',
      sessionId,
      params: {
        frameId: 'tab',
        resourceType: 'Document',
        request: { method: 'GET', url: destination },
        requestId,
        ...fields,
      },
    });
  const raw = (id) =>
    p.sent.filter((m) => m.params?.requestId === id || m.params?.interceptionId === id);
  return { ...ui, p, client, pause, raw };
}

for (const route of [
  undefined,
  { kind: 'link', version: '1.94.0' },
  { kind: 'extension', version: '7.19.1' },
])
  test(`a protected document refusal on ${route?.kind ?? 'devtools'} reaches only Seven's notice surface after acknowledgement`, {
    timeout: 5000,
  }, async (t) => {
    const { p, pause, notices, shown, writes, raw } = await fixture(t, route);
    p.hold((m) => m.method === 'Fetch.failRequest');
    pause('guard-tab', 'fixture-pause');
    await flush();
    assert.deepEqual(
      raw('fixture-pause').map(({ method, params }) => [method, params]),
      [['Fetch.failRequest', { requestId: 'fixture-pause', errorReason: 'BlockedByClient' }]]
    );
    assert.deepEqual(shown, []);
    p.release(p.held[0]);
    await flush();
    assert.deepEqual(shown, [[body]]);
    assert.equal(notices.list()[0].tone, 'warning');
    assert.doesNotMatch(
      JSON.stringify(notices.list()),
      /fixture-|8443|private-path|https:|sessionId|requestId/
    );
    assert.doesNotMatch(
      JSON.stringify(p.delivered),
      /fixture-pause|vault\.sliccy\.ai|guard-navigation/
    );
    notices.dismiss('guard-navigation');
    assert.deepEqual(writes, []);
  });

test('a private interception before the first frame tree uses the page target’s root, never an unidentified frame', {
  timeout: 5000,
}, async (t) => {
  const { shown } = noticeOwner(t);
  const p = protocol(t, guarded(undefined, showBlockedNavigation));
  p.target('tab');
  p.hold((m) => m.method === 'Fetch.enable');
  p.request('Target.attachToTarget', { targetId: 'tab', flatten: true });
  await flush();
  assert.ok(p.sent.some((m) => m.method === 'Fetch.enable' && m.sessionId === 'guard-tab'));
  const pause = (frameId) =>
    p.emit({
      method: 'Fetch.requestPaused',
      sessionId: 'guard-tab',
      params: {
        requestId: `fixture-${frameId}`,
        frameId,
        resourceType: 'Document',
        request: { url: destination, method: 'GET' },
      },
    });
  pause('another');
  await flush();
  assert.deepEqual(shown, []);
  pause('tab');
  await flush();
  assert.deepEqual(shown, [[body]]);
  p.hold(() => false);
  for (const m of [...p.held]) p.release(m);
  await flush();
});

for (const [url, reason] of [
  ['file:///fixture-private-path', 'protected'],
  ['unclassified fixture destination', 'unknown-destination'],
])
  test(`an undisplayable ${reason} destination has no identifying hostname in the notice`, {
    timeout: 5000,
  }, async (t) => {
    const { pause, shown } = await fixture(t);
    pause('guard-tab', 'opaque', { request: { url } });
    await flush();
    assert.deepEqual(shown, [
      [`Seven’s guard blocked navigation to an unknown destination (${reason}).`],
    ]);
  });

test('a rejected legacy Network block is unconfirmed and reveals no backend error', {
  timeout: 5000,
}, async (t) => {
  const { p, client, shown, raw } = await fixture(t);
  p.hold((m) => m.method === 'Network.continueInterceptedRequest');
  p.emit({
    method: 'Network.requestIntercepted',
    sessionId: client,
    params: {
      interceptionId: 'intercepted',
      resourceType: 'Document',
      frameId: 'tab',
      isNavigationRequest: true,
      request: { url: destination, method: 'GET' },
    },
  });
  await flush();
  assert.deepEqual(
    raw('intercepted').map((m) => m.params),
    [{ interceptionId: 'intercepted', errorReason: 'BlockedByClient' }]
  );
  assert.deepEqual(shown, []);
  p.release(p.held[0], { error: { code: -32000, message: 'private fixture error' } });
  await flush();
  assert.deepEqual(shown, [
    [
      'Seven’s guard asked to block navigation to vault.sliccy.ai (protected), but the browser did not confirm it.',
    ],
  ]);
});

test('children, assets, continued requests, caller refusals and foreign error events produce no guard notice', {
  timeout: 5000,
}, async (t) => {
  const { p, client, pause, raw, shown } = await fixture(t);
  pause('guard-tab', 'child', { frameId: 'child' });
  pause('guard-tab', 'asset', { resourceType: 'Stylesheet' });
  pause('guard-tab', 'continued', { request: { url: ordinary } });
  assert.equal((await p.send('Fetch.enable', {}, client)).error, undefined);
  pause(client, 'offered', { request: { url: ordinary } });
  await flush();
  assert.equal(
    (
      await p.send(
        'Fetch.failRequest',
        { requestId: 'offered', errorReason: 'BlockedByClient' },
        client
      )
    ).error,
    undefined
  );
  p.emit({
    method: 'Network.loadingFailed',
    sessionId: client,
    params: {
      requestId: 'browser-failure',
      type: 'Document',
      errorText: 'net::ERR_BLOCKED_BY_CLIENT',
      blockedReason: 'inspector',
    },
  });
  await flush();
  assert.deepEqual(
    ['child', 'asset', 'continued', 'offered'].map((id) => raw(id).map((m) => m.method)),
    [
      ['Fetch.failRequest'],
      ['Fetch.continueRequest'],
      ['Fetch.continueRequest'],
      ['Fetch.failRequest'],
    ]
  );
  assert.deepEqual(shown, []);
});

test('a burst gets one transient card, coalesces to the last hostname and expires without writing', {
  timeout: 5000,
}, async (t) => {
  const { p, client, notices, shown, writes } = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [i, host] of ['vault.sliccy.ai', 'vault.sliccy.ai', 'seven.sliccy.ai'].entries())
    p.emit({
      method: 'Network.requestIntercepted',
      sessionId: client,
      params: {
        interceptionId: `n${i}`,
        resourceType: 'Document',
        frameId: 'tab',
        isNavigationRequest: true,
        request: { url: `https://${host}/page`, method: 'GET' },
      },
    });
  await flush();
  assert.deepEqual(shown, [[body]]);
  t.mock.timers.tick(6000);
  assert.deepEqual(shown, [[body], [body.replace('vault.', 'seven.')]]);
  assert.equal(notices.list().length, 1);
  t.mock.timers.tick(6000);
  assert.deepEqual(notices.list(), []);
  assert.deepEqual(writes, []);
});

test('a headless guard blocks the document without consulting a Seven notice surface', {
  timeout: 5000,
}, async (t) => {
  const { pause, raw, shown } = await fixture(t, undefined, null);
  pause('guard-tab', 'refusal');
  await flush();
  assert.deepEqual(
    raw('refusal').map((m) => m.method),
    ['Fetch.failRequest']
  );
  assert.deepEqual(shown, []);
});

test('an unavailable notices panel cannot interfere with the terminal command', {
  timeout: 5000,
}, async (t) => {
  const { pause, notices, raw } = await fixture(t);
  t.mock.method(notices, 'show', () => {
    throw new Error('fixture panel unavailable');
  });
  pause('guard-tab', 'refusal');
  await flush();
  assert.deepEqual(
    raw('refusal').map((m) => m.method),
    ['Fetch.failRequest']
  );
});
