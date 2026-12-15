import assert from 'node:assert/strict';
import test from 'node:test';
import { guardProtected } from '../../src/seed/guard.js';
import { hold } from '../../src/seed/held.js';
import {
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';

async function subscription(t, id = 'page') {
  const p = protocol(t);
  const root = p.target(id, 'page', { ...plainFrame(id), loaderId: 'first' });
  const session = await p.attach(id);
  assert.equal((await p.send('Runtime.enable', {}, session)).error, undefined);
  assert.equal((await p.send('Network.enable', {}, session)).error, undefined);
  assert.equal(
    (await p.send('Fetch.enable', { patterns: [{ urlPattern: '*asset*' }] }, session)).error,
    undefined
  );
  const emit = (method, params) => p.emit({ method, params, sessionId: session });
  p.hold((m) => m.method === 'Runtime.evaluate' && m.params.uniqueContextId === 'first-world');
  const context = {
    id: 1,
    uniqueId: 'first-world',
    origin: new URL(ordinary).origin,
    name: '',
    auxData: { isDefault: true, type: 'default', frameId: id },
  };
  emit('Runtime.executionContextCreated', { context });
  await flush();
  const [probe] = p.held;
  assert.equal(probe?.params.uniqueContextId, context.uniqueId);
  const retire = () =>
    emit('Runtime.executionContextDestroyed', { executionContextId: context.id });
  const finish = () =>
    p.release(probe, { error: { code: -32000, message: 'fixture context retired' } });
  const commit = (loaderId, owner = `guard-${id}`, extra = {}) => {
    const frame = { ...plainFrame(id), loaderId, ...extra };
    root.tree.frame = frame;
    p.emit({ method: 'Page.frameNavigated', sessionId: owner, params: { frame } });
  };
  async function asset(requestId, disposition, owner = session, frameId = id, extra = {}) {
    const start = p.sent.length;
    const shown = p.delivered.length;
    const message = {
      method: 'Fetch.requestPaused',
      sessionId: owner,
      params: {
        requestId,
        frameId,
        resourceType: 'Stylesheet',
        request: { url: 'https://ordinary.invalid/asset' },
        ...extra,
      },
    };
    p.emit(message);
    await flush();
    assert.deepEqual(
      p.delivered.slice(shown).filter((m) => m.params?.requestId === requestId),
      disposition === 'offer' ? [message] : []
    );
    assert.deepEqual(
      p.sent
        .slice(start)
        .filter((m) => m.params?.requestId === requestId)
        .map(({ id, ...m }) => m),
      disposition === 'offer'
        ? []
        : [
            {
              method: disposition,
              sessionId: owner,
              params: {
                requestId,
                ...(disposition === 'Fetch.failRequest' ? { errorReason: 'BlockedByClient' } : {}),
              },
            },
          ]
    );
  }
  return { p, id, session, root, emit, commit, retire, finish, asset, context, probe };
}

for (const [label, securityOrigin, contextOrigin] of [
  ['confirmed opaque origin', '://', '://'],
  ['missing frame origin', undefined, '://'],
  ['conflicting context origin', '://', 'https://ordinary.invalid'],
])
  test(`extension: the first ordinary document pause from a blank tab: ${label}`, {
    timeout: 5000,
  }, async (t) => {
    const p = protocol(t, (raw, own) =>
      guardProtected(raw, own, new Map(), { kind: 'extension', version: '7.15.8' })
    );
    p.distinctSessions();
    const frame = { id: 'new-tab', url: 'about:blank', securityOrigin, loaderId: 'initial-blank' };
    p.target(frame.id, 'page', frame);
    const session = await p.attach(frame.id);
    const driver = await p.attach(frame.id);
    assert.equal(
      (
        await p.send(
          'Fetch.enable',
          { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] },
          session
        )
      ).error,
      undefined
    );
    assert.equal((await p.send('Runtime.enable', {}, session)).error, undefined);
    const uniqueId = 'blank-default-world';
    p.hold((m) => m.method === 'Runtime.evaluate' && m.params.uniqueContextId === uniqueId);
    p.emit({
      method: 'Runtime.executionContextCreated',
      sessionId: session,
      params: {
        context: {
          id: 7,
          uniqueId,
          name: '',
          origin: contextOrigin,
          auxData: { frameId: frame.id, type: 'default', isDefault: true },
        },
      },
    });
    await flush();
    const [probe] = p.held;
    assert.equal(probe?.params.expression, 'self.origin');
    p.release(probe, { result: { result: { type: 'string', value: 'null' } } });
    const navigate = (m) => m.method === 'Page.navigate' && m.sessionId === driver;
    p.hold(navigate);
    const pending = p.request('Page.navigate', { url: ordinary }, driver);
    await flush();
    const navigation = p.held.find(navigate);
    assert.ok(navigation, 'ordinary navigation reached the browser');
    p.hold(() => false);
    const params = {
      frameId: frame.id,
      url: ordinary,
      loaderId: 'seed',
      navigationType: 'differentDocument',
    };
    p.emit({ method: 'Page.frameStartedNavigating', sessionId: 'guard-' + frame.id, params });
    const requestId = 'seed-request';
    p.emit({
      method: 'Fetch.requestPaused',
      sessionId: session,
      params: {
        frameId: frame.id,
        requestId,
        resourceType: 'Document',
        request: { url: ordinary },
      },
    });
    await flush();
    const offered = p.delivered.some(
      (m) =>
        m.method === 'Fetch.requestPaused' &&
        m.sessionId === session &&
        m.params.requestId === requestId
    );
    assert.equal(
      offered,
      label === 'confirmed opaque origin',
      'the client subscription gets only its proved ordinary pause'
    );
    if (offered) {
      assert.equal(
        (await p.send('Fetch.continueRequest', { requestId }, session)).error,
        undefined
      );
    }
    assert.deepEqual(
      p.sent.filter((m) => m.params?.requestId === requestId).map((m) => [m.method, m.sessionId]),
      [[offered ? 'Fetch.continueRequest' : 'Fetch.failRequest', session]]
    );
    p.release(navigation, { result: { frameId: frame.id, loaderId: 'seed' } });
    assert.equal((await pending.answer).error, undefined);
  });

for (const late of [false, true])
  test(`an ordinary subscription survives a retired context answer ${late ? 'after' : 'before'} a verified replacement`, async (t) => {
    const row = await subscription(t);
    row.retire();
    if (!late) row.finish();
    row.commit('second');
    await flush();
    if (late) row.finish();
    await row.asset('replacement', 'offer');
    const request = {
      requestId: 'ordinary-style',
      frameId: row.id,
      documentURL: ordinary,
      request: { url: `${ordinary}/asset.css` },
    };
    row.emit('Network.requestWillBeSent', request);
    await flush();
    assert.ok(
      row.p.delivered.some(
        (m) => m.method === 'Network.requestWillBeSent' && m.params.requestId === request.requestId
      )
    );
    assert.equal(
      (await row.p.send('Fetch.continueRequest', { requestId: 'replacement' }, row.session)).error,
      undefined
    );
  });

test('retirement after the new document is placed does not revoke the subscription', async (t) => {
  const row = await subscription(t);
  row.emit('Fetch.requestPaused', {
    requestId: 'previous',
    frameId: row.id,
    resourceType: 'Stylesheet',
    request: { url: `${ordinary}/asset` },
  });
  row.commit('second');
  await flush();
  row.emit('Runtime.executionContextsCleared', {});
  row.finish();
  await row.asset('current', 'offer');
  assert.equal(
    row.p.delivered.some((m) => m.params?.requestId === 'previous'),
    false
  );
  assert.deepEqual(
    row.p.sent.filter((m) => m.params?.requestId === 'previous').map((m) => m.method),
    ['Fetch.failRequest']
  );
});

test('notifications received before placement stay withheld and another target keeps its own subscription', async (t) => {
  const row = await subscription(t);
  row.p.target('unrelated');
  const other = await row.p.attach('unrelated');
  assert.equal((await row.p.send('Fetch.enable', {}, other)).error, undefined);
  row.retire();
  row.finish();
  row.p.hold((m) => m.sessionId === 'guard-page' && m.method === 'Page.getFrameTree');
  row.commit('second');
  await row.asset('style', 'offer', other, 'unrelated');
  await row.asset('style', 'Fetch.failRequest');
  const [tree] = row.p.held;
  assert.equal(tree?.method, 'Page.getFrameTree');
  row.p.release(tree);
  await flush();
  await row.asset('after-placement', 'offer');
  assert.ok((await row.p.send('Fetch.continueRequest', { requestId: 'style' }, row.session)).error);
  assert.equal(
    (await row.p.send('Fetch.continueRequest', { requestId: 'style' }, other)).error,
    undefined
  );
  assert.deepEqual(
    row.p
      .clients()
      .filter((m) => m.params?.requestId === 'style')
      .map((m) => m.sessionId),
    [other]
  );
  assert.deepEqual(
    row.p.delivered.filter((m) => m.params?.requestId === 'style').map((m) => m.sessionId),
    [other]
  );
});

test('a detached session’s pending check does not affect a new attachment', async (t) => {
  const row = await subscription(t);
  row.p.emit({ method: 'Target.detachedFromTarget', params: { sessionId: row.session } });
  await flush();
  const session = await row.p.attach(row.id);
  assert.equal((await row.p.send('Fetch.enable', {}, session)).error, undefined);
  row.finish();
  await row.asset('reattached', 'offer', session);
});

test('a current context failure cannot be retired by another context’s late answer', async (t) => {
  const row = await subscription(t);
  row.p.hold((m) => m.method === 'Runtime.evaluate' && m.params.uniqueContextId === 'other-world');
  row.emit('Runtime.executionContextCreated', {
    context: { ...row.context, id: 2, uniqueId: 'other-world' },
  });
  await flush();
  row.p.release(
    row.p.held.find((m) => m.params.uniqueContextId === 'other-world'),
    { error: { code: -32000, message: 'fixture proof unavailable' } }
  );
  await flush();
  row.retire();
  row.commit('second');
  row.finish();
  await flush();
  await row.asset('failed-scope', 'Fetch.failRequest');
});

test('an unproved current context fails the client’s request-stage pause without offering it', async (t) => {
  const row = await subscription(t);
  row.p.release(row.probe, { error: { code: -32000, message: 'fixture context unavailable' } });
  await flush();
  await row.asset('unproved-style', 'Fetch.failRequest');
  await row.asset('response', 'Fetch.continueResponse', row.session, row.id, {
    responseStatusCode: 200,
  });
  await row.asset('private-document', 'Fetch.continueRequest', `guard-${row.id}`, row.id, {
    resourceType: 'Document',
  });
  await row.asset('protected-asset', 'Fetch.continueRequest', row.session, row.id, {
    networkId: 'protected-network',
    request: { url: `${protectedOrigin}/asset` },
  });
  assert.ok(
    (await row.p.send('Fetch.continueRequest', { requestId: 'unproved-style' }, row.session)).error
  );
  assert.deepEqual(
    row.p.clients().filter((m) => m.params?.requestId === 'unproved-style'),
    []
  );
});

for (const phase of ['before arrival', 'after arrival'])
  test(`a client cannot claim a withheld pause across re-enabling Fetch ${phase}`, async (t) => {
    const row = await subscription(t);
    row.p.hold((m) => m.method === 'Fetch.enable');
    const enable = () =>
      row.p.request('Fetch.enable', { patterns: [{ urlPattern: '*asset*' }] }, row.session);
    const request = phase === 'before arrival' ? enable() : undefined;
    await flush();
    row.emit('Fetch.requestPaused', {
      requestId: 'in-transition',
      frameId: row.id,
      resourceType: 'Stylesheet',
      request: { url: 'https://ordinary.invalid/asset' },
    });
    const pending = request ?? enable();
    await flush();
    row.p.release(row.p.held.find((m) => m.method === 'Fetch.enable'));
    row.retire();
    row.finish();
    assert.equal((await pending.answer).error, undefined);
    await flush();
    assert.equal(
      row.p.delivered.some((m) => m.params?.requestId === 'in-transition'),
      false
    );
    assert.deepEqual(
      row.p.sent
        .filter((m) => m.params?.requestId === 'in-transition')
        .map((m) => [m.sessionId, m.method]),
      [[row.session, 'Fetch.continueRequest']]
    );
  });

test('retirement during a context’s frame-tree check leaves the replacement proof intact', async (t) => {
  const row = await subscription(t);
  row.p.hold((m) => m.sessionId === 'guard-page' && m.method === 'Page.getFrameTree');
  row.p.release(row.probe, { result: { result: { value: `${ordinary}/old` } } });
  await flush();
  const [tree] = row.p.held;
  assert.equal(tree?.method, 'Page.getFrameTree');
  row.retire();
  row.p.hold(() => false);
  row.commit('second');
  await flush();
  row.p.release(tree, { error: { code: -32000, message: 'retired tree unavailable' } });
  await row.asset('current-tree', 'offer');
});

for (const state of [
  'client commit only',
  'same loader',
  'missing loader',
  'different tree loader',
  'protected child',
  'uncertain context',
  'held',
])
  test(`a retired context does not resume a subscription on ${state}`, async (t) => {
    const row = await subscription(t, `page-${state.replaceAll(' ', '-')}`);
    row.retire();
    row.finish();
    if (state === 'held') hold(row.id);
    if (state === 'uncertain context') {
      row.p.hold((m) => m.method === 'Runtime.evaluate');
      row.emit('Runtime.executionContextCreated', {
        context: { ...row.context, uniqueId: 'current-world' },
      });
      await flush();
      row.p.release(row.p.held[0], {
        error: { code: -32000, message: 'fixture world unavailable' },
      });
      await flush();
    }
    if (state === 'protected child')
      row.root.tree.childFrames = [
        {
          frame: {
            ...plainFrame('child', row.id),
            url: protectedOrigin,
            securityOrigin: protectedOrigin,
          },
        },
      ];
    row.commit(
      state === 'same loader' ? 'first' : state === 'missing loader' ? '' : 'second',
      state === 'client commit only' ? row.session : undefined
    );
    if (state === 'different tree loader')
      row.root.tree.frame = { ...row.root.tree.frame, loaderId: 'third' };
    await flush();
    await row.asset('withheld', state === 'held' ? 'Fetch.continueRequest' : 'Fetch.failRequest');
    if (state === 'protected child')
      await row.asset('child-style', 'Fetch.continueRequest', row.session, 'child');
  });
