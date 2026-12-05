import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionConnection } from '../../src/seed/cdp.js';
import { guardProtected, NO_AUTO_ATTACH, TRANSPORT_NO_AUTO_ATTACH } from '../../src/seed/guard.js';
import { hold } from '../../src/seed/held.js';
import { eventually } from './bios.mjs';
import {
  errorFrame,
  failed,
  ordinary,
  plainFrame,
  protectedOrigin,
} from './guard-state-fixture.mjs';

const AUTO = { autoAttach: true, flatten: true, waitForDebuggerOnStart: true };
const ATTACH = 'Target.attachedToTarget';

function endpoint(spelling = 'failed URL') {
  const pages = new Map();
  const owners = new Map();
  const listeners = new Set();
  const reads = [];
  const cuts = [];
  let count = 0;
  const emit = (event) => {
    for (const listener of listeners) listener(event);
  };
  function document(targetId, state, { witnessed = true, generation = state } = {}) {
    const root = 'frame-' + targetId;
    const frame = state === 'sealed' ? errorFrame(root) : plainFrame(root);
    if (state === 'live') Object.assign(frame, { url: failed, securityOrigin: protectedOrigin });
    frame.loaderId = generation + '-' + targetId;
    const info = {
      targetId,
      type: 'page',
      url:
        state === 'sealed' && spelling === 'error URL'
          ? frame.url
          : state === 'ordinary'
            ? ordinary
            : failed,
      title: '',
      browserContextId: 'default',
    };
    pages.set(targetId, { frame, info });
    for (const [sessionId, owner] of owners)
      if (witnessed && owner === targetId)
        emit({ method: 'Page.frameNavigated', sessionId, params: { frame } });
    return frame;
  }
  const announce = (sessionId) =>
    emit({
      method: ATTACH,
      params: {
        sessionId,
        targetInfo: pages.get(owners.get(sessionId)).info,
        waitingForDebugger: false,
      },
    });
  const cdp = {
    announceBeforeReply: true,
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async send(method, params = {}, sessionId) {
      const target = pages.get(params.targetId ?? owners.get(sessionId));
      if (method === 'Target.getTargets')
        return { targetInfos: [...pages.values()].map((p) => p.info) };
      if (method === 'Target.getTargetInfo') return { targetInfo: target.info };
      if (method === 'Target.attachToTarget') {
        const sessionId = 'physical-' + ++count;
        owners.set(sessionId, params.targetId);
        if (cdp.announceBeforeReply) announce(sessionId);
        return { sessionId };
      }
      if (method === 'Target.detachFromTarget') {
        cuts.push(params.sessionId);
        const targetId = owners.get(params.sessionId);
        owners.delete(params.sessionId);
        emit({
          method: 'Target.detachedFromTarget',
          params: { sessionId: params.sessionId, targetId },
        });
        return {};
      }
      if (method === 'Target.setAutoAttach') throw new Error(TRANSPORT_NO_AUTO_ATTACH);
      if (method === 'Page.getFrameTree') {
        reads.push({ sessionId, targetId: owners.get(sessionId), frame: { ...target.frame } });
        return { frameTree: { frame: target.frame } };
      }
      if (method === 'Page.getNavigationHistory')
        return { currentIndex: 0, entries: [{ id: 1, url: target.info.url, title: '' }] };
      if (method === 'DOM.getDocument')
        return { root: { nodeId: 1, nodeName: '#document', children: [] } };
      if (method === 'DOMSnapshot.captureSnapshot') return { documents: [], strings: [] };
      return {};
    },
  };
  return { cdp, reads, cuts, document, announce, emit, tabs: new Map() };
}

function client(t, env) {
  const raw = [],
    got = [];
  const transport = extensionConnection(env.cdp, 60000);
  let inner;
  transport.captureGuard = (g) => {
    inner = g;
  };
  const guard = guardProtected(
    transport,
    [protectedOrigin],
    env.tabs,
    { kind: 'extension', version: '8.0.0' },
    undefined,
    { kind: 'device' }
  );
  const receive = transport.onmessage;
  transport.onmessage = (text, ...source) => {
    raw.push(JSON.parse(text));
    receive(text, ...source);
  };
  guard.onmessage = (text) => got.push(JSON.parse(text));
  t.after(() => guard.close());
  let next = 0;
  const send = (method, params = {}, sessionId) => {
    const id = ++next;
    guard.send(JSON.stringify({ id, method, params, sessionId }));
    return eventually(() => {
      const reply = got.find((m) => m.id === id);
      assert.ok(
        reply,
        method +
          ' #' +
          id +
          ' on ' +
          (sessionId ?? 'root') +
          '; saw ' +
          got.map((m) => m.id ?? m.method)
      );
      return reply;
    });
  };
  const attach = async (targetId) => {
    const answer = await send('Target.attachToTarget', { targetId, flatten: true });
    assert.ok(answer.result?.sessionId, JSON.stringify(answer));
    return answer.result.sessionId;
  };
  const attached = (messages, targetId) =>
    messages.filter((m) => m.method === ATTACH && m.params.targetInfo.targetId === targetId);
  async function publication(targetId, start = 0) {
    const [event] = attached(raw.slice(start), targetId);
    assert.ok(
      event,
      'the extension transport announced ' +
        targetId +
        '; saw ' +
        raw.slice(start).map((m) => m.method ?? m.id)
    );
    const { sessionId } = event.params;
    await eventually(() =>
      assert.ok(
        env.cuts.includes(sessionId) ||
          attached(got, targetId).some((m) => m.params.sessionId === sessionId),
        'waiting for a decision on ' + sessionId + '; cuts: ' + env.cuts
      )
    );
    return {
      sessionId,
      announcements: attached(got, targetId).filter((m) => m.params.sessionId === sessionId),
    };
  }
  return { raw, got, send, attach, attached, publication, inner };
}

function placed(env, sessionId, frame) {
  assert.ok(
    env.reads.some(
      (r) =>
        r.sessionId === sessionId &&
        r.targetId === 'subject' &&
        r.frame.id === frame.id &&
        r.frame.url === frame.url &&
        r.frame.loaderId === frame.loaderId
    ),
    'the real transport read the current physical root and loader for ' + sessionId
  );
}

for (const spelling of ['failed URL', 'error URL'])
  for (const state of ['ordinary', 'sealed', 'live'])
    test('a browser-root page subscription encountering a new ' + state + ' top: ' + spelling, {
      timeout: 10000,
    }, async (t) => {
      const env = endpoint(spelling);
      const frame = env.document('subject', state);
      const c = client(t, env);
      assert.deepEqual((await c.send('Target.setAutoAttach', AUTO)).result, {});
      const { sessionId, announcements } = await c.publication('subject');
      placed(env, sessionId, frame);
      if (state === 'ordinary') {
        assert.equal(announcements.length, 1);
        assert.equal(announcements[0].params.targetInfo.url, ordinary);
        assert.deepEqual(
          (await c.send('Page.getFrameTree', {}, sessionId)).result.frameTree.frame,
          frame
        );
      } else {
        assert.deepEqual(
          announcements,
          [],
          'a browser-wide subscription does not publish this new page'
        );
        assert.ok(env.cuts.includes(sessionId));
      }
    });

for (const mode of ['disabled', 'ineligible'])
  test('root subscription does not announce a new sealed page: ' + mode, {
    timeout: 10000,
  }, async (t) => {
    const env = endpoint();
    const c = client(t, env);
    if (mode === 'disabled')
      assert.deepEqual((await c.send('Target.setAutoAttach', AUTO)).result, {});
    env.document('subject', 'sealed');
    const answer = await c.send(
      'Target.setAutoAttach',
      mode === 'disabled'
        ? { ...AUTO, autoAttach: false }
        : { ...AUTO, filter: [{ type: 'iframe' }] }
    );
    assert.equal(Boolean(answer.error), mode === 'ineligible');
    assert.deepEqual(c.attached(c.raw, 'subject'), []);
    assert.deepEqual(c.attached(c.got, 'subject'), []);
  });

for (const spelling of ['failed URL', 'error URL'])
  for (const mode of [
    'none',
    'compatibility ack',
    'disabled',
    'ineligible',
    'other client',
    'detached',
    'unwitnessed',
    'intervening commit',
  ])
    test('sealed page root notification after a page session: ' + mode + ', ' + spelling, {
      timeout: 15000,
    }, async (t) => {
      const env = endpoint(spelling);
      env.document('subject', 'ordinary');
      const c = client(t, env);
      const owner = mode === 'other client' ? client(t, env) : c;
      const original = await owner.attach('subject');
      env.document('subject', 'ordinary');
      if (mode !== 'none') {
        const params = mode === 'ineligible' ? { ...AUTO, filter: [{ type: 'iframe' }] } : AUTO;
        const answer = await owner.send('Target.setAutoAttach', params, original);
        if (mode === 'ineligible') assert.equal(answer.error?.message, NO_AUTO_ATTACH);
        else assert.deepEqual(answer.result, {});
      }
      if (mode === 'disabled')
        assert.deepEqual(
          (await owner.send('Target.setAutoAttach', { ...AUTO, autoAttach: false }, original))
            .result,
          {}
        );
      if (mode === 'detached')
        assert.deepEqual(
          (await owner.send('Target.detachFromTarget', { sessionId: original })).result,
          {}
        );
      if (mode === 'intervening commit')
        env.document('subject', 'ordinary', { generation: 'next ordinary' });
      const frame = env.document('subject', 'sealed', { witnessed: mode !== 'unwitnessed' });
      const start = c.raw.length;
      assert.deepEqual((await c.send('Target.setAutoAttach', AUTO)).result, {});
      const { sessionId, announcements } = await c.publication('subject', start);
      assert.notEqual(sessionId, original);
      placed(env, sessionId, frame);
      if (['other client', 'unwitnessed', 'intervening commit'].includes(mode))
        assert.deepEqual(announcements, [], 'no local witnessed recovery transition');
      else {
        assert.equal(announcements.length, 1);
        assert.equal(announcements[0].params.targetInfo.url, protectedOrigin);
        const tree = (await c.send('Page.getFrameTree', {}, sessionId)).result?.frameTree?.frame;
        assert.deepEqual(
          [tree?.url, tree?.id, tree?.loaderId],
          [protectedOrigin, frame.id, frame.loaderId]
        );
      }
      if (mode !== 'detached') {
        const tree = (await owner.send('Page.getFrameTree', {}, original)).result?.frameTree.frame;
        assert.deepEqual(
          [tree?.url, tree?.id, tree?.loaderId],
          [protectedOrigin, frame.id, frame.loaderId]
        );
      }
    });

for (const state of ['ordinary', 'sealed'])
  test('tab-scoped stock attachment is not browser-root page inventory: ' + state, {
    timeout: 10000,
  }, async (t) => {
    const env = endpoint('error URL');
    const frame = env.document('subject', state);
    const c = client(t, env);
    assert.deepEqual(
      (await c.send('Target.setDiscoverTargets', { discover: true, filter: [{}] })).result,
      {}
    );
    assert.deepEqual(
      (
        await c.send('Target.setAutoAttach', {
          ...AUTO,
          filter: [{ type: 'page', exclude: true }, {}],
        })
      ).result,
      {}
    );
    const tab = await eventually(() => {
      const notice = c.got.find((m) => m.method === ATTACH && m.params.targetInfo.type === 'tab');
      assert.ok(notice, 'waiting for the public tab; saw ' + c.got.map((m) => m.method ?? m.id));
      return notice.params.sessionId;
    });
    assert.deepEqual(
      (await c.send('Target.setAutoAttach', { ...AUTO, filter: [{}] }, tab)).result,
      {}
    );
    const { sessionId, announcements } = await c.publication('subject');
    assert.equal(announcements.length, 1);
    assert.equal(announcements[0].sessionId, tab);
    const tree = (await c.send('Page.getFrameTree', {}, sessionId)).result?.frameTree.frame;
    assert.deepEqual(
      [tree?.id, tree?.loaderId, tree?.url],
      [frame.id, frame.loaderId, state === 'sealed' ? protectedOrigin : ordinary]
    );
    placed(env, sessionId, frame);
  });

for (const change of [
  'unchanged',
  'new subscription',
  'new loader',
  'guardian detach',
  'owner hold',
])
  test('root inventory rechecks ' + change + ' before the new session is public', {
    timeout: 10000,
  }, async (t) => {
    const id = 'delayed-' + change;
    const env = endpoint();
    env.document(id, 'ordinary');
    const c = client(t, env);
    await c.attach(id);
    env.document(id, 'sealed');
    let resume, session;
    const publish = c.inner.publish.bind(c.inner);
    t.mock.method(c.inner, 'publish', (m, ...args) => {
      if (m.method !== ATTACH || m.params.targetInfo.targetId !== id) return publish(m, ...args);
      session = m.params.sessionId;
      resume = () => publish(m, ...args);
    });
    assert.deepEqual((await c.send('Target.setAutoAttach', AUTO)).result, {});
    await eventually(() =>
      assert.ok(
        resume,
        'waiting for projected inventory notice; saw ' + c.raw.map((m) => m.method ?? m.id)
      )
    );
    const events = () => c.attached(c.got, id).filter((m) => m.params.sessionId === session);
    assert.deepEqual(events(), []);
    if (change === 'new subscription')
      assert.deepEqual((await c.send('Target.setAutoAttach', AUTO)).result, {});
    if (change === 'new loader') env.document(id, 'sealed', { generation: 'replacement' });
    if (change === 'guardian detach')
      env.emit({
        method: 'Target.detachedFromTarget',
        params: { targetId: id, sessionId: c.inner.navs.get(id).session },
      });
    if (change === 'owner hold') hold(id);
    resume();
    assert.equal(events().length, Number(change === 'unchanged'));
  });

for (const order of ['event first', 'reply first'])
  test('named sealed recovery with a root subscriber: ' + order, {
    timeout: 15000,
  }, async (t) => {
    const env = endpoint();
    const c = client(t, env);
    assert.deepEqual((await c.send('Target.setAutoAttach', AUTO)).result, {});
    env.document('subject', 'ordinary');
    const original = await c.attach('subject');
    const frame = env.document('subject', 'sealed');
    env.cdp.announceBeforeReply = order === 'event first';
    const session = await c.attach('subject');
    assert.notEqual(session, original);
    if (order === 'reply first') env.announce(session);
    const event = (messages) =>
      messages.findIndex((m) => m.method === ATTACH && m.params.sessionId === session);
    const reply = (messages) => messages.findIndex((m) => m.result?.sessionId === session);
    assert.ok(event(c.raw) >= 0 && reply(c.raw) >= 0);
    assert.equal(event(c.raw) < reply(c.raw), order === 'event first', 'physical delivery order');
    await eventually(() =>
      assert.ok(
        event(c.got) >= 0,
        'the named event accompanies the named session; saw ' + c.got.map((m) => m.method ?? m.id)
      )
    );
    assert.equal(event(c.got) < reply(c.got), order === 'event first', 'public delivery order');
    assert.equal(c.got[event(c.got)].params.targetInfo.url, protectedOrigin);
    const tree = (await c.send('Page.getFrameTree', {}, session)).result?.frameTree.frame;
    assert.deepEqual(
      [tree?.url, tree?.id, tree?.loaderId],
      [protectedOrigin, frame.id, frame.loaderId]
    );
    placed(env, session, frame);
  });
