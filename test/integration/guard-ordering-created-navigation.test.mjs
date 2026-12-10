import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionConnection } from '../../src/seed/cdp.js';
import { ordinary, plainFrame, protectedOrigin } from './guard-ordering-fixture.mjs';
import { guardRoute } from './guard-route.mjs';

const { guardProtected, PROTECTED } = await import(
  process.env.GUARD_SOURCE ?? '../../src/seed/guard.js'
);

function createdProtocol(t, transport, securityOrigin, destination = ordinary) {
  const id = 'created-navigation';
  const listeners = new Set();
  const waiting = new Map();
  const delivered = [];
  let nextSession = 0;
  let next = 0;
  let timer;
  let finish;
  let begin;
  const navigating = new Promise((resolve) => {
    begin = resolve;
  });
  const committed = new Promise((resolve) => {
    finish = resolve;
  });
  let frame = { id, url: 'about:blank', securityOrigin: '://', loaderId: 'blank-document' };
  let url = frame.url;
  const cdp = {
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async send(method, params = {}, sessionId) {
      if (method === 'Target.createTarget') return { targetId: id };
      if (method === 'Target.getTargetInfo')
        return { targetInfo: { targetId: id, type: 'page', url } };
      if (method === 'Target.attachToTarget') {
        return { sessionId: `session-${++nextSession}` };
      }
      if (method === 'Page.navigate') {
        url = ordinary;
        frame = { id, url: '', securityOrigin };
        begin();
        if (destination === 'unanswered') return new Promise(() => {});
        if (destination === 'rejected') throw new Error('synthetic navigation failure');
        return new Promise((resolve) => {
          timer = setTimeout(() => {
            frame = {
              ...plainFrame(id),
              url: destination,
              securityOrigin: new URL(destination).origin,
              loaderId: 'ordinary-document',
            };
            url = destination;
            for (const listener of listeners)
              listener({ method: 'Page.frameNavigated', sessionId, params: { frame } });
            resolve({ frameId: id, loaderId: frame.loaderId });
            finish();
          }, 1200);
        });
      }
      if (method === 'Page.getFrameTree') return { frameTree: { frame } };
      if (method === 'Page.getNavigationHistory')
        return { currentIndex: 0, entries: [{ id: 1, url, title: 'ordinary' }] };
      if (method === 'DOM.getDocument')
        return { root: { nodeId: 1, nodeName: '#document', children: [] } };
      if (method === 'Runtime.evaluate')
        return {
          result: { value: params.expression === 'location.href' ? url : 'synthetic-content' },
        };
      return {};
    },
  };
  const raw = {
    send(text) {
      const { id, method, params, sessionId } = JSON.parse(text);
      const deliver = (answer) =>
        raw.onmessage(JSON.stringify({ id, ...(sessionId ? { sessionId } : {}), ...answer }));
      void cdp.send(method, params, sessionId).then(
        (result) => deliver({ result }),
        (error) => deliver({ error: { code: -32000, message: error.message } })
      );
    },
    close() {},
  };
  const off = cdp.on((message) => raw.onmessage?.(JSON.stringify(message)));
  const guard = guardProtected(
    transport === 'extension' ? extensionConnection(cdp) : raw,
    protectedOrigin,
    new Map(),
    guardRoute(transport === 'extension' ? 'extension' : 'devtools')
  );
  guard.onmessage = (text) => {
    const message = JSON.parse(text);
    delivered.push(message);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  };
  t.after(() => {
    clearTimeout(timer);
    guard.close();
    off();
  });
  return {
    committed,
    navigating,
    delivered,
    close: () => guard.close(),
    listen(callback) {
      guard.onmessage = callback;
    },
    send(method, params = {}, sessionId) {
      const id = ++next;
      const answer = new Promise((resolve) => waiting.set(id, resolve));
      guard.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      return answer;
    },
  };
}

async function attachedOrdinary(wire, targetId) {
  const attached = await wire.send('Target.attachToTarget', { targetId, flatten: true });
  assert.equal(attached.error, undefined, JSON.stringify(attached));
  const content = await wire.send(
    'Runtime.evaluate',
    { expression: 'document.title' },
    attached.result.sessionId
  );
  assert.equal(content.error, undefined, JSON.stringify(content));
}

for (const transport of ['direct', 'extension']) {
  test(`a closed guard does not publish a delayed created tab over ${transport}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const wire = createdProtocol(t, transport, '');
    void wire.send('Target.createTarget', { url: ordinary });
    await wire.navigating;
    wire.close();
    const late = [];
    wire.listen((text) => late.push(JSON.parse(text)));
    t.mock.timers.tick(10000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(late, [], 'closing suppresses every delayed create response');
  });

  for (const securityOrigin of ['', '://']) {
    test(`an ordinary created tab waits for its navigation answer with initial origin ${JSON.stringify(securityOrigin)} over ${transport}`, {
      timeout: 5000,
    }, async (t) => {
      const wire = createdProtocol(t, transport, securityOrigin);
      const created = await wire.send('Target.createTarget', { url: ordinary });
      assert.equal(created.error, undefined);
      const attached = await wire.send('Target.attachToTarget', {
        targetId: created.result.targetId,
        flatten: true,
      });
      assert.equal(
        attached.error,
        undefined,
        'the ordinary attachment is admitted on its first call'
      );
      await wire.committed;
      const content = await wire.send(
        'Runtime.evaluate',
        { expression: 'document.title' },
        attached.result.sessionId
      );
      assert.equal(content.error, undefined);
      assert.equal(content.result.result.value, 'synthetic-content');
    });
  }

  test(`a created tab is still published and attachable as ordinary when its navigation never answers over ${transport}`, {
    timeout: 30000,
  }, async (t) => {
    const wire = createdProtocol(t, transport, '', 'unanswered');
    const started = Date.now();
    const created = await wire.send('Target.createTarget', { url: ordinary });
    assert.equal(created.error, undefined);
    assert.equal(created.result.targetId, 'created-navigation');
    assert.ok(Date.now() - started < 12000, 'the existing navigation deadline bounds creation');
    await attachedOrdinary(wire, created.result.targetId);
  });

  test(`a created tab is still published and attachable as ordinary when its navigation answers with an error over ${transport}`, {
    timeout: 20000,
  }, async (t) => {
    const wire = createdProtocol(t, transport, '', 'rejected');
    const created = await wire.send('Target.createTarget', { url: ordinary });
    assert.equal(created.error, undefined);
    assert.equal(created.result.targetId, 'created-navigation');
    await attachedOrdinary(wire, created.result.targetId);
  });

  test(`a protected document committed by a created tab remains refused over ${transport}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = createdProtocol(t, transport, '', `${protectedOrigin}/private`);
    const created = await wire.send('Target.createTarget', { url: ordinary });
    assert.equal(created.error, undefined);
    await wire.committed;
    const attached = await wire.send('Target.attachToTarget', {
      targetId: created.result.targetId,
      flatten: true,
    });
    assert.match(attached.error?.message ?? '', /^slicc: refused:/);
    assert.equal(attached.result, undefined);
    assert.equal(
      wire.delivered.some((message) => message.result?.result?.value === 'synthetic-content'),
      false
    );
  });
}

const sevenSecret = `${protectedOrigin}/seven#session-secret`;
const routes = [
  { name: 'devtools', kind: guardRoute('devtools'), connection: 'direct' },
  { name: 'link', kind: { kind: 'link' }, connection: 'direct' },
  { name: 'extension', kind: { kind: 'extension' }, connection: 'extension' },
];

const openerUrls = {
  seven: `${protectedOrigin}/seven`,
  ordinary: `${new URL(ordinary).origin}/opener`,
};

function laggingCreated(t, route, { from = 'seven', inherited = false } = {}) {
  const id = `created-lag-${route.name}-${from}-${Math.random().toString(36).slice(2, 8)}`;
  const openerTarget = `${from}-opener-${id}`;
  const opener = {
    targetId: openerTarget,
    type: 'page',
    url: openerUrls[from],
  };
  const related = from === 'none' ? {} : { openerId: openerTarget, canAccessOpener: true };
  const listeners = new Set();
  const waiting = new Map();
  const delivered = [];
  let nextSession = 0;
  let next = 0;
  let guardian;
  const openerReads = [];
  let info = {
    targetId: id,
    type: 'page',
    url: 'about:blank',
  };
  let frame = { id, url: 'about:blank', securityOrigin: '://', loaderId: 'blank-document' };
  const blankWithOpener = (loaderId) => {
    info = {
      targetId: id,
      type: 'page',
      url: 'about:blank',
      ...related,
    };
    frame = {
      id,
      url: 'about:blank',
      securityOrigin: inherited && opener.url ? new URL(opener.url).origin : '://',
      loaderId,
    };
  };
  const cdp = {
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async send(method, params = {}, sessionId) {
      if (method === 'Target.createTarget') return { targetId: id };
      if (method === 'Target.getTargetInfo') {
        if (params.targetId === openerTarget) return { targetInfo: opener };
        return { targetInfo: { ...info } };
      }
      if (method === 'Target.attachToTarget') return { sessionId: `session-${++nextSession}` };
      if (method === 'Page.navigate') {
        guardian = sessionId;
        blankWithOpener('navigating');
        return { frameId: id, loaderId: 'navigating' };
      }
      if (method === 'Page.getFrameTree') return { frameTree: { frame } };
      if (method === 'Page.getNavigationHistory')
        return { currentIndex: 0, entries: [{ id: 1, url: info.url, title: 'lag' }] };
      if (method === 'DOM.getDocument')
        return { root: { nodeId: 1, nodeName: '#document', children: [] } };
      if (method === 'Runtime.evaluate') {
        if (params.expression === 'self.origin')
          return {
            result: { value: frame.securityOrigin === '://' ? 'null' : frame.securityOrigin },
          };
        if (params.expression === 'opener.location.href') {
          openerReads.push(sessionId);
          const open =
            info.canAccessOpener === true &&
            info.url === 'about:blank' &&
            frame.securityOrigin === new URL(opener.url).origin;
          const secret = from === 'seven' ? sevenSecret : opener.url;
          return { result: { value: open ? secret : null } };
        }
        return {
          result: {
            value: params.expression === 'location.href' ? info.url : 'synthetic-content',
          },
        };
      }
      return {};
    },
  };
  const raw = {
    send(text) {
      const { id, method, params, sessionId } = JSON.parse(text);
      const deliver = (answer) =>
        raw.onmessage(JSON.stringify({ id, ...(sessionId ? { sessionId } : {}), ...answer }));
      void cdp.send(method, params, sessionId).then(
        (result) => deliver({ result }),
        (error) => deliver({ error: { code: -32000, message: error.message } })
      );
    },
    close() {},
  };
  const off = cdp.on((message) => raw.onmessage?.(JSON.stringify(message)));
  const guard = guardProtected(
    route.connection === 'extension' ? extensionConnection(cdp) : raw,
    protectedOrigin,
    new Map(),
    route.kind
  );
  guard.onmessage = (text) => {
    const message = JSON.parse(text);
    delivered.push(message);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  };
  t.after(() => {
    guard.close();
    off();
  });
  const publishFrame = () => {
    assert.ok(guardian, 'the navigation was issued on the guardian');
    for (const listener of listeners)
      listener({ method: 'Page.frameNavigated', sessionId: guardian, params: { frame } });
  };
  return {
    id,
    delivered,
    openerReads,
    commit(url) {
      info = { ...info, url };
      frame = {
        ...frame,
        url,
        securityOrigin: new URL(url).origin,
        loaderId: 'committed-document',
      };
      publishFrame();
    },
    reblank(notify) {
      blankWithOpener('reblank-document');
      if (notify) publishFrame();
    },
    send(method, params = {}, sessionId) {
      const id = ++next;
      const answer = new Promise((resolve) => waiting.set(id, resolve));
      guard.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      return answer;
    },
  };
}

const attachCreated = (wire) =>
  wire.send('Target.attachToTarget', { targetId: wire.id, flatten: true });
const openerRead = (wire, session) =>
  wire.send('Runtime.evaluate', { expression: 'opener.location.href' }, session);

for (const route of routes) {
  for (const [from, inherited] of [
    ['seven', false],
    ['seven', true],
    ['ordinary', true],
    ['none', false],
  ]) {
    test(`a created blank before its first commit: ${from} opener, ${inherited ? 'inherited' : 'unknown'} origin over ${route.name}`, {
      timeout: 5000,
    }, async (t) => {
      const wire = laggingCreated(t, route, { from, inherited });
      const creating = wire.send('Target.createTarget', { url: ordinary });
      const early = await attachCreated(wire);
      const created = await creating;
      assert.equal(created.result?.targetId, wire.id, JSON.stringify(created));
      assert.ok(!wire.delivered.some((m) => m.method), 'no unsolicited attachment during creation');
      const refused = inherited && from === 'seven';
      for (const attached of [early, await attachCreated(wire)]) {
        if (refused) {
          assert.equal(attached.error?.message, PROTECTED);
          assert.equal(attached.result, undefined);
        } else {
          assert.equal(attached.error, undefined, JSON.stringify(attached));
          const session = attached.result.sessionId;
          const reply = await openerRead(wire, session);
          assert.equal(reply.error, undefined, JSON.stringify(reply));
          assert.equal(reply.result.result.value, inherited ? openerUrls.ordinary : null);
          assert.ok(wire.openerReads.includes(session));
        }
      }
      assert.ok(!JSON.stringify(wire.delivered).includes(sevenSecret));
      if (refused) assert.deepEqual(wire.openerReads, []);
    });
  }

  for (const destination of [ordinary, `${protectedOrigin}/final`]) {
    test(`a created tab is judged on the committed ${destination === ordinary ? 'ordinary' : 'protected'} replacement over ${route.name}`, {
      timeout: 5000,
    }, async (t) => {
      const wire = laggingCreated(t, route);
      const created = await wire.send('Target.createTarget', { url: ordinary });
      assert.equal(created.result?.targetId, wire.id);
      const before = await attachCreated(wire);
      assert.equal(
        before.error,
        undefined,
        'the pending blank has no protected origin or reservation'
      );
      wire.commit(destination);
      const after = await attachCreated(wire);
      const read = await wire.send(
        'Runtime.evaluate',
        { expression: 'document.title' },
        before.result.sessionId
      );
      if (destination === ordinary) {
        assert.equal(after.error, undefined, JSON.stringify(after));
        assert.equal(read.result?.result.value, 'synthetic-content');
      } else {
        assert.equal(after.error?.message, PROTECTED);
        assert.equal(read.error?.message, PROTECTED);
        assert.equal(read.result, undefined);
      }
    });
  }

  for (const notify of [false, true])
    for (const [from, inherited] of [
      ['seven', true],
      ['seven', false],
      ['ordinary', true],
    ]) {
      test(`a replacement blank after an ordinary commit: ${from} opener, ${inherited ? 'inherited' : 'opaque'} origin, ${notify ? 'event' : 'fresh read'} over ${route.name}`, {
        timeout: 5000,
      }, async (t) => {
        const wire = laggingCreated(t, route, { from, inherited });
        const created = await wire.send('Target.createTarget', { url: ordinary });
        assert.equal(created.result?.targetId, wire.id);
        wire.commit(ordinary);
        const before = await attachCreated(wire);
        assert.equal(before.error, undefined, JSON.stringify(before));
        wire.reblank(notify);
        const read = await openerRead(wire, before.result.sessionId);
        const fresh = await attachCreated(wire);
        if (from === 'seven' && inherited) {
          assert.equal(read.error?.message, PROTECTED);
          assert.equal(fresh.error?.message, PROTECTED);
          assert.deepEqual(
            wire.openerReads,
            [],
            'a protected inherited-origin read never reached the backend'
          );
        } else {
          assert.equal(read.error, undefined, JSON.stringify(read));
          assert.equal(read.result.result.value, inherited ? openerUrls.ordinary : null);
          assert.equal(fresh.error, undefined, JSON.stringify(fresh));
          assert.deepEqual(wire.openerReads, [before.result.sessionId]);
        }
        assert.ok(!JSON.stringify(wire.delivered).includes(sevenSecret));
      });
    }
}
