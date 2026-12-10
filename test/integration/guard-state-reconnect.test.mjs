import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionConnection } from '../../src/seed/cdp.js';
import { BLANKED, INHERITED, PROTECTED } from '../../src/seed/guard.js';
import { ownerSnapshot, treeDocument } from './guard-owner-snapshot.mjs';
import { guardRoute } from './guard-route.mjs';
import {
  errorFrame,
  flush,
  guardProtected,
  ordinary,
  plainFrame,
  protectedOrigin,
} from './guard-state-fixture.mjs';

function catalogProtocol(t) {
  const sessions = new Map();
  const observers = new Set();
  const calls = [];
  const connections = new Set();
  const targetId = '37';
  let serial = 0;
  let loader = 0;
  let frame = { ...plainFrame('physical-catalog-root'), loaderId: 'initial' };
  let info = { targetId, type: 'page', url: ordinary, title: 'ordinary' };
  const emit = (message) => {
    for (const observer of observers) observer(message);
  };
  const commit = (url) => {
    frame = {
      ...plainFrame('physical-catalog-root'),
      url,
      securityOrigin: new URL(url).origin,
      loaderId: 'document-' + ++loader,
    };
    info = { ...info, url, title: url === BLANKED ? 'blocked' : 'recovered' };
    for (const sessionId of sessions.keys())
      emit({ method: 'Page.frameNavigated', sessionId, params: { frame } });
    emit({ method: 'Target.targetInfoChanged', params: { targetInfo: info } });
  };
  const cdp = {
    on(observer) {
      observers.add(observer);
      return () => observers.delete(observer);
    },
    async send(method, params = {}, sessionId) {
      calls.push({ method, params, sessionId });
      if (method === 'Target.getTargets') return { targetInfos: [info] };
      if (method === 'Target.getTargetInfo') return { targetInfo: info };
      if (method === 'Target.attachToTarget') {
        const attached = `catalog-session-${++serial}`;
        sessions.set(attached, targetId);
        return { sessionId: attached };
      }
      if (method === 'Target.detachFromTarget') sessions.delete(params.sessionId);
      if (method === 'Page.getFrameTree') return { frameTree: { frame } };
      if (method === 'Page.getNavigationHistory')
        return { currentIndex: 0, entries: [{ id: 1, url: info.url, title: info.title }] };
      if (method === 'DOMSnapshot.captureSnapshot')
        return ownerSnapshot(treeDocument({ frame }), frame.id);
      if (method === 'DOM.getDocument')
        return { root: { nodeId: 1, nodeName: '#document', children: [] } };
      if (method === 'Page.navigate') {
        commit(params.url);
        return { frameId: frame.id, loaderId: frame.loaderId };
      }
      if (method === 'Runtime.evaluate')
        return { result: { type: 'string', value: `${info.url} ${info.title}` } };
      if (method === 'Accessibility.getFullAXTree')
        return {
          nodes: [{ nodeId: '1', role: { value: 'heading' }, name: { value: info.title } }],
        };
      return {};
    },
  };
  function connect() {
    const connection = guardProtected(
      extensionConnection(cdp),
      'https://protected.invalid',
      new Map(),
      guardRoute('extension')
    );
    connections.add(connection);
    const pending = new Map();
    let next = 0;
    connection.onmessage = (text) => {
      const message = JSON.parse(text);
      pending.get(message.id)?.(message);
    };
    return {
      close() {
        connection.close();
        connections.delete(connection);
      },
      send(method, params = {}, sessionId) {
        return new Promise((resolve, reject) => {
          const id = ++next;
          const timer = setTimeout(
            () => reject(new Error(`${method} has no protocol answer`)),
            1000
          );
          pending.set(id, (message) => {
            clearTimeout(timer);
            pending.delete(id);
            resolve(message);
          });
          connection.send(JSON.stringify({ id, method, params, sessionId }));
        });
      },
    };
  }
  t.after(() => {
    for (const connection of connections) connection.close();
  });
  return {
    connect,
    calls,
    targetId,
    sessions,
    block({ failure, reported } = {}) {
      frame = { ...errorFrame('physical-catalog-root'), loaderId: 'document-' + ++loader };
      if (failure) frame.unreachableUrl = failure;
      info = { ...info, url: reported ?? frame.url, title: '' };
      for (const sessionId of sessions.keys())
        emit({ method: 'Page.frameNavigated', sessionId, params: { frame } });
      emit({ method: 'Target.targetInfoChanged', params: { targetInfo: info } });
    },
  };
}

test('state catalog reconnect after an internally blocked hop retains ordinary recovery', async (t) => {
  const wire = catalogProtocol(t);
  const original = wire.connect();
  assert.equal(
    (await original.send('Target.attachToTarget', { targetId: wire.targetId, flatten: true }))
      .error,
    undefined
  );
  original.close();
  await flush();
  wire.block();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hopped = wire.connect();
  const listed = (await hopped.send('Target.getTargets')).result.targetInfos[0];
  assert.deepEqual(
    { type: listed.type, url: listed.url, origin: new URL(listed.url).origin, title: listed.title },
    {
      type: 'page',
      url: protectedOrigin,
      origin: protectedOrigin,
      title: '',
    }
  );
  const attachment = await hopped.send('Target.attachToTarget', {
    targetId: wire.targetId,
    flatten: true,
  });
  assert.equal(attachment.error, undefined);
  assert.equal(
    (await hopped.send('DOM.getDocument', {}, attachment.result.sessionId)).error?.message,
    PROTECTED
  );
  t.mock.timers.tick(5000);
  await flush();
  hopped.close();
  await flush();
  const recovered = wire.connect();
  const attached = await recovered.send('Target.attachToTarget', {
    targetId: wire.targetId,
    flatten: true,
  });
  assert.equal(attached.error, undefined, JSON.stringify(attached));
  const sessionId = attached.result.sessionId;
  assert.equal(
    (await recovered.send('Page.navigate', { url: 'about:blank' }, sessionId)).error.message,
    INHERITED
  );
  assert.equal(
    (await recovered.send('Page.navigate', { url: ' about:blank' }, sessionId)).error.message,
    INHERITED
  );
  const destination = `${ordinary}?recovered`;
  assert.equal(
    (await recovered.send('Page.navigate', { url: destination }, sessionId)).error,
    undefined
  );
  const reading = await recovered.send(
    'Runtime.evaluate',
    { expression: 'location.href' },
    sessionId
  );
  assert.equal(reading.error, undefined);
  assert.equal(reading.result.result.value, `${destination} recovered`);
  const snapshot = await recovered.send('Accessibility.getFullAXTree', {}, sessionId);
  assert.equal(snapshot.error, undefined);
  assert.equal(snapshot.result.nodes[0].name.value, 'recovered');
  const current = (await recovered.send('Target.getTargets')).result.targetInfos[0];
  assert.deepEqual(current, {
    targetId: wire.targetId,
    type: 'page',
    url: destination,
    title: 'recovered',
  });
  assert.ok(
    !wire.calls.some(({ method, params }) => method === 'Page.navigate' && params.url === BLANKED)
  );
});

for (const changed of [false, true])
  test(`a retained top does not navigate itself, and closing its client releases the guardian: new ordinary failed document ${changed}`, async (t) => {
    const wire = catalogProtocol(t);
    wire.block();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const client = wire.connect();
    const answer = await client.send('Target.attachToTarget', {
      targetId: wire.targetId,
      flatten: true,
    });
    assert.equal(answer.error, undefined);
    const session = answer.result.sessionId;
    assert.equal((await client.send('Runtime.evaluate', {}, session)).error?.message, PROTECTED);
    const guard = wire.calls.find((m) => m.method === 'Fetch.enable').sessionId;
    assert.ok(wire.sessions.has(guard));
    if (changed) wire.block({ failure: ordinary });
    t.mock.timers.tick(5000);
    await flush();
    assert.equal(
      wire.calls.filter((m) => m.method === 'Page.navigate' && m.params.url === BLANKED).length,
      0
    );
    assert.equal(
      (await client.send('Runtime.evaluate', {}, session)).error?.message,
      changed ? undefined : PROTECTED
    );
    client.close();
    t.mock.timers.tick(5000);
    await flush();
    assert.equal(wire.sessions.has(guard), false);
  });

test('state a speculative attach on an ordinary descriptor does not own an error scrub', async (t) => {
  const wire = catalogProtocol(t);
  wire.block({ reported: ordinary });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = wire.connect();
  const reply = await client.send('Target.attachToTarget', {
    targetId: wire.targetId,
    flatten: true,
  });
  assert.equal(reply.error, undefined);
  assert.equal(
    (await client.send('DOM.getDocument', {}, reply.result.sessionId)).error?.message,
    PROTECTED
  );
  const guard = wire.calls.find((call) => call.method === 'Fetch.enable').sessionId;
  client.close();
  await flush();
  assert.equal(wire.sessions.has(guard), false);
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(
    wire.calls.some((call) => call.method === 'Page.navigate'),
    false
  );
});

test('a catalog error is readable only after an explicitly requested ordinary document commits', async (t) => {
  const wire = catalogProtocol(t);
  wire.block();
  const connection = wire.connect();
  const attachment = await connection.send('Target.attachToTarget', {
    targetId: wire.targetId,
    flatten: true,
  });
  assert.equal(attachment.error, undefined);
  const wipes = wire.calls.filter(
    ({ method, params }) => method === 'Page.navigate' && params.url === BLANKED
  );
  assert.equal(wipes.length, 0);
  const session = attachment.result.sessionId;
  const read = await connection.send('Runtime.evaluate', {}, session);
  assert.equal(read.error.message, PROTECTED);
  assert.equal(
    wire.calls.some(({ method }) => method === 'Runtime.evaluate'),
    false
  );
  assert.equal(
    (await connection.send('Page.navigate', { url: BLANKED }, session)).error,
    undefined
  );
  await flush();
  const listing = await connection.send('Target.getTargets');
  assert.equal(listing.result.targetInfos[0].url, BLANKED);
  assert.equal(listing.result.targetInfos[0].title, 'blocked');
  assert.equal((await connection.send('Runtime.evaluate', {}, session)).error, undefined);
  assert.equal(
    wire.calls.filter((m) => m.method === 'Page.navigate' && m.params.url === BLANKED).length,
    1
  );
});
