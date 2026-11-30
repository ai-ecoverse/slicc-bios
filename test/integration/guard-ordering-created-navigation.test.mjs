import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionConnection } from '../../src/seed/cdp.js';
import { ordinary, plainFrame, protectedOrigin } from './guard-ordering-fixture.mjs';
import { guardRoute } from './guard-route.mjs';

const { guardProtected } = await import(process.env.GUARD_SOURCE ?? '../../src/seed/guard.js');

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
  { name: 'devtools', kind: undefined, connection: 'direct' },
  { name: 'link', kind: { kind: 'link' }, connection: 'direct' },
  { name: 'extension', kind: { kind: 'extension' }, connection: 'extension' },
];

const openerUrls = {
  seven: `${protectedOrigin}/seven`,
  ordinary: `${new URL(ordinary).origin}/opener`,
};

function laggingCreated(t, route, { commit, openerId, lag = 400, settle = true, from = 'seven' }) {
  const id = `created-lag-${route.name}-${commit ?? 'pending'}-${Math.random().toString(36).slice(2, 8)}`;
  const openerTarget = openerId ?? `${from}-opener-${id}`;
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
  let timer;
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
      securityOrigin: '://',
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
        return new Promise((resolve) => {
          timer = setTimeout(() => {
            blankWithOpener('navigating');
            resolve({ frameId: id, loaderId: 'navigating' });
            if (!settle || !commit) return;
            setTimeout(() => {
              info = {
                targetId: id,
                type: 'page',
                url: commit,
                ...related,
              };
              frame = {
                id,
                url: commit,
                securityOrigin: new URL(commit).origin,
                loaderId: 'committed-document',
              };
              for (const listener of listeners)
                listener({ method: 'Page.frameNavigated', sessionId, params: { frame } });
            }, lag);
          }, 20);
        });
      }
      if (method === 'Page.getFrameTree') return { frameTree: { frame } };
      if (method === 'Page.getNavigationHistory')
        return { currentIndex: 0, entries: [{ id: 1, url: info.url, title: 'lag' }] };
      if (method === 'DOM.getDocument')
        return { root: { nodeId: 1, nodeName: '#document', children: [] } };
      if (method === 'Runtime.evaluate') {
        if (params.expression === 'opener.location.href') {
          const open =
            info.canAccessOpener === true &&
            (info.url === '' || info.url === 'about:blank' || info.url.startsWith('about:'));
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
    clearTimeout(timer);
    guard.close();
    off();
  });
  return {
    id,
    delivered,
    reblank() {
      blankWithOpener('reblank-document');
    },
    emit(message) {
      raw.onmessage?.(JSON.stringify(message));
    },
    send(method, params = {}, sessionId) {
      const id = ++next;
      const answer = new Promise((resolve) => waiting.set(id, resolve));
      guard.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      return answer;
    },
  };
}

async function admittedCreated(t, route, options = {}) {
  const wire = laggingCreated(t, route, { commit: ordinary, lag: 50, ...options });
  const before = wire.delivered.length;
  const created = await wire.send('Target.createTarget', { url: ordinary });
  assert.equal(created.error, undefined);
  assert.equal(
    wire.delivered.slice(before).some((message) => message.method),
    false,
    'no events or auto-attach delivered during the create wait'
  );
  const attached = await wire.send('Target.attachToTarget', {
    targetId: created.result.targetId,
    flatten: true,
  });
  assert.equal(attached.error, undefined);
  return { wire, sessionId: attached.result.sessionId };
}

for (const route of routes) {
  test(`an ordinary createTarget waits out a lagging blank getTargetInfo before attach over ${route.name}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = laggingCreated(t, route, { commit: ordinary });
    const created = await wire.send('Target.createTarget', { url: ordinary });
    assert.equal(created.error, undefined);
    const attached = await wire.send('Target.attachToTarget', {
      targetId: created.result.targetId,
      flatten: true,
    });
    assert.equal(
      attached.error,
      undefined,
      'attach is admitted once the created tab leaves its protected opener blank'
    );
    const content = await wire.send(
      'Runtime.evaluate',
      { expression: 'document.title' },
      attached.result.sessionId
    );
    assert.equal(content.error, undefined);
  });

  test(`a createTarget still loading after navigate stays refused over ${route.name}`, {
    timeout: 8000,
  }, async (t) => {
    const wire = laggingCreated(t, route, { commit: ordinary, settle: false });
    const before = wire.delivered.length;
    const created = await wire.send('Target.createTarget', { url: ordinary });
    assert.equal(created.error, undefined);
    assert.equal(
      wire.delivered.slice(before).some((message) => message.method),
      false,
      'no events or auto-attach delivered while the created tab stays blank'
    );
    const attached = await wire.send('Target.attachToTarget', {
      targetId: created.result.targetId,
      flatten: true,
    });
    assert.match(attached.error?.message ?? '', /^slicc: refused:/);
    assert.equal(attached.result, undefined);
  });

  test(`a createTarget that ends on a protected URL stays refused over ${route.name}`, {
    timeout: 5000,
  }, async (t) => {
    const protectedPage = `${protectedOrigin}/final`;
    const wire = laggingCreated(t, route, {
      commit: protectedPage,
      lag: 50,
    });
    const created = await wire.send('Target.createTarget', { url: ordinary });
    assert.equal(created.error, undefined);
    const attached = await wire.send('Target.attachToTarget', {
      targetId: created.result.targetId,
      flatten: true,
    });
    assert.match(attached.error?.message ?? '', /^slicc: refused:/);
    assert.equal(attached.result, undefined);
  });

  test(`a createTarget that commits after the create answer is refused while still blank under its seven opener over ${route.name}`, {
    timeout: 8000,
  }, async (t) => {
    const wire = laggingCreated(t, route, { commit: ordinary, lag: 2500 });
    const created = await wire.send('Target.createTarget', { url: ordinary });
    assert.equal(created.error, undefined);
    const attached = await wire.send('Target.attachToTarget', {
      targetId: created.result.targetId,
      flatten: true,
    });
    assert.match(attached.error?.message ?? '', /^slicc: refused:/);
    assert.equal(attached.result, undefined);
  });

  test(`a createTarget that commits after the create answer still attaches once it commits over ${route.name}`, {
    timeout: 8000,
  }, async (t) => {
    const wire = laggingCreated(t, route, { commit: ordinary, lag: 2500 });
    const created = await wire.send('Target.createTarget', { url: ordinary });
    assert.equal(created.error, undefined);
    await new Promise((resolve) => setTimeout(resolve, 2600));
    const attached = await wire.send('Target.attachToTarget', {
      targetId: created.result.targetId,
      flatten: true,
    });
    assert.equal(attached.error, undefined, JSON.stringify(attached));
  });

  test(`a steady re-blank after an ordinary createTarget refuses opener.location.href over ${route.name}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, sessionId } = await admittedCreated(t, route);
    wire.reblank();
    const evaluated = await wire.send(
      'Runtime.evaluate',
      { expression: 'opener.location.href' },
      sessionId
    );
    assert.match(
      evaluated.error?.message ?? '',
      /^slicc: refused: seven.s own pages and the vault are out of reach of browser automation$/
    );
    assert.notEqual(evaluated.result?.result?.value, sevenSecret);
  });

  test(`a Page.frameNavigated re-blank after an ordinary createTarget refuses opener.location.href over ${route.name}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, sessionId } = await admittedCreated(t, route);
    wire.reblank();
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId,
      params: {
        frame: {
          id: wire.id,
          url: 'about:blank',
          securityOrigin: '://',
          loaderId: 'reblank-frame',
        },
      },
    });
    const evaluated = await wire.send(
      'Runtime.evaluate',
      { expression: 'opener.location.href' },
      sessionId
    );
    assert.match(
      evaluated.error?.message ?? '',
      /^slicc: refused: seven.s own pages and the vault are out of reach of browser automation$/
    );
    assert.notEqual(evaluated.result?.result?.value, sevenSecret);
  });
}

for (const route of routes) {
  test(`a createTarget without an opener that never commits is admitted as on main over ${route.name}`, {
    timeout: 10000,
  }, async (t) => {
    const wire = laggingCreated(t, route, { from: 'none' });
    const created = await wire.send('Target.createTarget', { url: `${ordinary}/no-content` });
    assert.equal(created.error, undefined);
    const attached = await wire.send('Target.attachToTarget', {
      targetId: created.result.targetId,
      flatten: true,
    });
    assert.equal(attached.error, undefined, JSON.stringify(attached));
    assert.ok(attached.result.sessionId);
  });

  for (const [from, refused] of [
    ['seven', true],
    ['ordinary', false],
  ]) {
    test(`a createTarget with a${refused ? ' seven opener that never commits stays refused' : 'n ordinary opener that never commits is admitted'} for the whole wait over ${route.name}`, {
      timeout: 20000,
    }, async (t) => {
      const wire = laggingCreated(t, route, { from });
      const before = wire.delivered.length;
      const started = Date.now();
      const creating = wire.send('Target.createTarget', { url: `${ordinary}/no-content` });
      const early = await wire.send('Target.attachToTarget', { targetId: wire.id, flatten: true });
      const created = await creating;
      assert.equal(created.error, undefined);
      assert.ok(Date.now() - started >= 1500, 'createTarget waits for the first commit');
      assert.equal(
        wire.delivered.slice(before).some((message) => message.method),
        false,
        'no events or auto-attach delivered while the created tab stays blank'
      );
      const answers = [early];
      for (let n = 0; n < 2; n++)
        answers.push(
          await wire.send('Target.attachToTarget', {
            targetId: created.result.targetId,
            flatten: true,
          })
        );
      for (const attached of answers) {
        if (refused) {
          assert.match(
            attached.error?.message ?? '',
            /^slicc: refused: seven.s own pages and the vault are out of reach of browser automation$/,
            JSON.stringify(attached)
          );
          assert.equal(attached.result, undefined);
        } else assert.equal(attached.error, undefined, JSON.stringify(attached));
      }
      assert.equal(
        wire.delivered.some((message) => JSON.stringify(message).includes('session-secret')),
        false
      );
    });
  }

  test(`a createTarget with an ordinary opener that commits attaches as before over ${route.name}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, sessionId } = await admittedCreated(t, route, { from: 'ordinary' });
    const content = await wire.send(
      'Runtime.evaluate',
      { expression: 'document.title' },
      sessionId
    );
    assert.equal(content.error, undefined, JSON.stringify(content));
  });

  for (const [from, admitted] of [
    ['ordinary', true],
    ['seven', false],
  ]) {
    test(`after its first commit a created tab with a${from === 'ordinary' ? 'n ordinary' : ' seven'} opener that re-blanks is judged by its opener over ${route.name}`, {
      timeout: 5000,
    }, async (t) => {
      const { wire } = await admittedCreated(t, route, { from });
      wire.reblank();
      const again = await wire.send('Target.attachToTarget', { targetId: wire.id, flatten: true });
      if (admitted) {
        assert.equal(again.error, undefined, JSON.stringify(again));
        assert.ok(again.result.sessionId);
      } else {
        assert.match(
          again.error?.message ?? '',
          /^slicc: refused: seven.s own pages and the vault are out of reach of browser automation$/
        );
        assert.equal(again.result, undefined);
      }
    });
  }
}
