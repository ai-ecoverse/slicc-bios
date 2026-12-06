import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { guardProtected, PROTECTED } from '../../src/seed/guard.js';
import {
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';
import { guardRoute } from './guard-route.mjs';

const created = (sessionId, frameId, id, isolated = false) => ({
  method: 'Runtime.executionContextCreated',
  sessionId,
  params: {
    context: {
      id,
      uniqueId: `realm-${id}`,
      origin: new URL(ordinary).origin,
      name: isolated ? '__playwright_utility_world_page@test' : '',
      auxData: { frameId, type: isolated ? 'isolated' : 'default', isDefault: !isolated },
    },
  },
});

async function attaching(t, options = {}) {
  const wire = protocol(t, (raw, own) => {
    const client = guardProtected(raw, own, new Map(), guardRoute('extension'));
    options.connected?.(raw, client);
    return client;
  });
  const root = wire.target('parent', 'page', options.parentFrame).tree.frame;
  const session = await wire.attach('parent');
  assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: session,
    params: { frame: { ...root, loaderId: 'framed' } },
  });
  await flush();
  const main = created(session, 'parent', 7);
  const utility = created(session, 'parent', 8, true);
  Object.assign(utility.params.context, options.utility);
  wire.hold(
    ({ method, params }) => method === 'Runtime.evaluate' && params.uniqueContextId === 'realm-7'
  );
  wire.emit(main);
  wire.emit(utility);
  await flush();
  const check = wire.held.find(({ params }) => params.uniqueContextId === 'realm-7');
  assert.ok(check, 'the location check for the parent main world is pending');
  const child = wire.target('child', 'iframe', { ...plainFrame('child', 'parent'), url: '' });
  if (options.parentFrame) child.info.parentFrameId = root.id;
  if (options.holdIdentity) wire.hold(options.holdIdentity);
  const childSession = wire.attached('child', session);
  options.acquired?.(wire, session, childSession);
  wire.emit(created(childSession, 'child', 1));
  const contexts = () => wire.delivered.filter(({ method }) => method === main.method);
  const placeChild = async (loader) => {
    if (loader) child.tree.frame.loaderId = loader;
    child.info.url = 'https://frame.invalid/inner';
    child.tree.frame.url = child.info.url;
    child.tree.frame.securityOrigin = new URL(child.info.url).origin;
    wire.hold(() => false);
    for (const held of [...wire.held]) wire.release(held);
    wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
    await flush();
  };
  return { wire, session, main, utility, check, placeChild, contexts, child, childSession };
}

test('an unnamed cross-site child attaching during the parent context check does not lose the parent’s worlds', {
  timeout: 5000,
}, async (t) => {
  const { wire, session, check, main, utility, placeChild, contexts } = await attaching(t);
  wire.hold(
    ({ method, params }) => method === 'Target.getTargetInfo' && params.targetId === 'child'
  );
  wire.release(check);
  await flush();
  assert.deepEqual(
    contexts(),
    [main, utility],
    'only the verified parent worlds reach the client while the child is unplaced'
  );
  await placeChild();
  assert.ok(
    wire.delivered.some(
      ({ method, params }) =>
        method === 'Target.attachedToTarget' && params.targetInfo?.targetId === 'child'
    ),
    'the client saw the ordinary child attachment'
  );
  wire.hold((message) => {
    if (message.method !== 'Runtime.evaluate' || message.params.expression !== '6 * 7')
      return false;
    queueMicrotask(() => wire.release(message, { result: { result: { value: 42 } } }));
    return true;
  });
  const read = await wire.send('Runtime.evaluate', { expression: '6 * 7', contextId: 7 }, session);
  assert.equal(read.result?.result?.value, 42, JSON.stringify(read));
  wire.emit(created(session, 'child', 12, true));
  await flush();
  assert.deepEqual(contexts(), [main, utility], 'the parent session never owns the child’s worlds');
});

function publishedWorld(guard, session, entry, guardian, notice, frame) {
  const { id, uniqueId, origin, auxData } = notice.params.context;
  const { id: frameId, loaderId, securityOrigin } = frame;
  const world = guard.worlds.get(session),
    realm = world?.ids.get(id);
  const record = guard.contextChecks.get(session)?.get(id),
    privateSession = guardian?.session;
  assert.ok(
    entry && privateSession && privateSession !== session && realm && record && loaderId && uniqueId
  );
  assert.ok(auxData.isDefault && auxData.frameId === frameId && origin === securityOrigin);
  const current = () =>
    guard.sessions.get(session) === entry &&
    entry.published &&
    guard.published.has(session) &&
    guard.navs.get(entry.targetId) === guardian &&
    guard.navSessions.get(privateSession) === guardian &&
    guardian.session === privateSession &&
    guardian.admitted &&
    !guardian.failed &&
    !guardian.retired &&
    guard.privateSessions.has(privateSession) &&
    entry.frameId === frameId &&
    guard.frameLoaders.get(frameId) === loaderId &&
    guard.worlds.get(session) === world &&
    world.ids.get(id) === realm &&
    world.uniques.get(uniqueId) === realm &&
    !realm.hidden &&
    realm.uniqueId === uniqueId &&
    realm.targetId === entry.targetId &&
    realm.frameId === frameId &&
    realm.loaderId === loaderId &&
    guard.contextChecks.get(session)?.get(id) === record &&
    record.confirmed &&
    record.nav === guardian &&
    record.loader === loaderId;
  assert.ok(
    current(),
    'the published default context belongs to this entry, guardian and document'
  );
  return current;
}

test('the confirmed parent world remains readable while its unissued child and parent snapshot stay refused until placement', {
  timeout: 5000,
}, async (t) => {
  const parentFrame = { ...plainFrame('parent'), loaderId: 'framed' };
  const replies = new Map();
  const identity = (m) =>
    m.id >= 2 ** 30 &&
    m.method === 'Target.getTargetInfo' &&
    !m.sessionId &&
    m.params.targetId === 'child';
  let client, parent, edge, cause, intake;
  const { wire, session, check, main, utility, placeChild, contexts, child, childSession } =
    await attaching(t, {
      parentFrame,
      holdIdentity: identity,
      connected(raw, connection) {
        client = connection;
        const receive = raw.onmessage;
        raw.onmessage = (text, ...rest) => {
          const m = JSON.parse(text);
          if (m.id >= 2 ** 30) replies.set(m.id, m);
          return receive(text, ...rest);
        };
      },
      acquired(w, outer, issued) {
        const g = w.inner();
        parent = g.sessions.get(outer);
        cause = g.failedProof.get('child');
        const peers = g.aggregateByChild.get('child');
        assert.equal(peers?.size, 1);
        [edge] = peers;
        intake = g.proofEpoch.get('child');
        assert.ok(
          parent?.published &&
            cause?.parent === parent &&
            cause.session === outer &&
            edge.parent === parent &&
            edge.outer === outer &&
            edge.session === issued &&
            edge.required &&
            !edge.placed &&
            edge.frame === parentFrame.id &&
            edge.loader === parentFrame.loaderId &&
            intake > 0 &&
            edge.transientEpoch === intake &&
            g.proofNeeded.has('child')
        );
      },
    });
  const g = wire.inner();
  const privateMarks = (mark) =>
    wire.sent
      .slice(mark)
      .filter((m) => m.id >= 2 ** 30)
      .map((m) => ({
        id: m.id,
        method: m.method,
        session: m.sessionId ?? null,
        matchingReply: replies.has(m.id) && replies.get(m.id).sessionId === m.sessionId,
      }));
  const confirmation = wire.sent.length;
  wire.release(check);
  await flush();
  assert.deepEqual(contexts(), [main, utility]);
  const [publishedMain] = contexts();
  const parentWorld = publishedWorld(g, session, parent, edge.guardian, publishedMain, parentFrame);
  const currentEdge = () =>
    parentWorld() &&
    g.aggregateByChild.get('child')?.has(edge) &&
    g.aggregateParents.get(parent.targetId) === edge.group &&
    edge.group.edges.get(edge.key) === edge &&
    !edge.retired &&
    edge.required;
  const notices = () =>
    wire.delivered.filter(
      (m) =>
        m.method === 'Target.attachedToTarget' &&
        m.params.sessionId === childSession &&
        m.sessionId === session &&
        m.params.targetInfo.targetId === 'child'
    );
  const unissued = () =>
    currentEdge() &&
    !edge.placed &&
    !g.published.has(childSession) &&
    !notices().length &&
    g.proofNeeded.has('child');
  const held = wire.held.filter(identity);
  assert.equal(held.length, 1);
  assert.ok(g.internal.has(held[0].id) && unissued());
  assert.strictEqual(g.failedProof.get('child'), cause);
  t.diagnostic(
    JSON.stringify({
      stage: 'parent notices while child identity pending',
      outer: session,
      child: childSession,
      worlds: contexts().map((m) => m.params.context.id),
      heldIdentity: held[0].id,
      callerSends: wire.clients(confirmation).length,
      privateCalls: privateMarks(confirmation),
    })
  );
  const unavailable = { error: { code: -32000, message: 'child not placed yet' } };
  let unavailableChild = true;
  const rejectIdentity = (m) => {
    if (!unavailableChild || !identity(m)) return false;
    queueMicrotask(() => wire.release(m, unavailable));
    return true;
  };
  wire.hold(rejectIdentity);
  wire.release(held[0], unavailable);
  await flush();
  assert.deepEqual(replies.get(held[0].id), { id: held[0].id, ...unavailable });
  assert.ok(
    g.failedProof.get('child') === 'unverified' && g.proofEpoch.get('child') > intake && unissued()
  );
  t.diagnostic(
    JSON.stringify({
      stage: 'unavailable identity',
      id: held[0].id,
      intake,
      epoch: g.proofEpoch.get('child'),
      parentWorld: publishedMain.params.context.uniqueId,
    })
  );

  let next = 100;
  const call = async (stage, method, params, which, result, current) => {
    const mark = wire.sent.length,
      packet = { id: ++next, method, params, sessionId: which },
      delivery = [];
    const receive = client.onmessage;
    client.onmessage = (text) => {
      if (JSON.parse(text).id === packet.id) delivery.push(current());
      receive(text);
    };
    wire.hold((m) => {
      if (m.id >= 2 ** 30) return rejectIdentity(m);
      const allowed =
        result !== undefined &&
        wire.clients(mark).length === 1 &&
        isDeepStrictEqual(m, packet) &&
        current();
      queueMicrotask(() =>
        wire.release(
          m,
          allowed && current()
            ? { result }
            : { error: { code: -31999, message: 'unexpected fixture dispatch' } }
        )
      );
      return true;
    });
    try {
      const answer = await wire.request(method, params, which, packet.id).answer;
      assert.deepEqual(
        wire.clients(mark),
        result === undefined ? [] : [packet],
        stage + ' caller dispatch'
      );
      assert.equal(answer.id, packet.id);
      assert.equal(answer.sessionId, which);
      assert.deepEqual(delivery, [true], stage + ' current at matching public delivery');
      if (result === undefined) {
        assert.equal(answer.error?.code, -32000);
        assert.match(answer.error.message, /^slicc: refused:/);
        assert.equal(answer.result, undefined);
        if (method === 'DOMSnapshot.captureSnapshot') assert.equal(answer.error.message, PROTECTED);
      } else assert.deepEqual(answer, { id: packet.id, sessionId: which, result });
      t.diagnostic(
        JSON.stringify({
          stage,
          id: packet.id,
          method,
          session: which,
          params,
          callerSends: wire.clients(mark).length,
          reply: answer.error?.message ?? 'matched result',
          privateCalls: privateMarks(mark),
          epoch: g.proofEpoch.get('child'),
        })
      );
    } finally {
      client.onmessage = receive;
      wire.hold(rejectIdentity);
    }
  };
  const math = (value) => ({ result: { type: 'number', value } });
  const snapshot = 'DOMSnapshot.captureSnapshot',
    shape = { computedStyles: [] };
  await call(
    'parent world before placement',
    'Runtime.evaluate',
    { expression: '6 * 7', contextId: 7 },
    session,
    math(42),
    unissued
  );
  await call(
    'unissued child',
    'Runtime.evaluate',
    { expression: '6 * 8', contextId: 1 },
    childSession,
    undefined,
    unissued
  );
  await call('unplaced parent snapshot', snapshot, shape, session, undefined, unissued);
  assert.deepEqual(contexts(), [main, utility]);
  assert.ok(unissued() && g.failedProof.get('child') === 'unverified');

  const fault = g.proofEpoch.get('child'),
    publication = wire.sent.length;
  unavailableChild = false;
  await placeChild('ordinary-child-document');
  assert.equal(notices().length, 1);
  const entry = g.sessions.get(childSession),
    guardian = g.navs.get('child'),
    doc = child.tree.frame;
  assert.ok(
    entry?.published &&
      entry.parent === session &&
      entry.publishedAggregate === edge &&
      g.published.has(childSession) &&
      guardian?.session &&
      guardian.session !== childSession &&
      g.navSessions.get(guardian.session) === guardian &&
      g.privateSessions.has(guardian.session)
  );
  const pending = () =>
    currentEdge() &&
    g.sessions.get(childSession) === entry &&
    !edge.placed &&
    !g.failedProof.has('child') &&
    g.proofNeeded.has('child') &&
    !g.proofCommits.has('child');
  assert.ok(pending());
  t.diagnostic(
    JSON.stringify({
      stage: 'child issued without aggregate placement',
      issued: childSession,
      privateGuardian: guardian.session,
      epoch: fault,
      callerSends: wire.clients(publication).length,
      privateCalls: privateMarks(publication),
    })
  );
  await call('published without guardian commit', snapshot, shape, session, undefined, pending);
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: guardian.session,
    params: { frame: { ...doc } },
  });
  const commit = g.proofCommits.get('child');
  assert.ok(
    commit?.guardian === guardian &&
      commit.epoch === fault &&
      fault > intake &&
      commit.id === doc.id &&
      commit.loader === doc.loaderId &&
      commit.url === doc.url
  );
  await flush();
  const placed = () =>
    currentEdge() &&
    g.sessions.get(childSession) === entry &&
    entry.publishedAggregate === edge &&
    edge.placed?.entry === entry &&
    edge.placed.nav === guardian &&
    edge.placed.guardian === guardian.session &&
    edge.placed.epoch === fault &&
    g.proofEpoch.get('child') === fault &&
    g.proofCommits.get('child') === commit &&
    edge.placed.doc.frameId === doc.id &&
    edge.placed.doc.loaderId === doc.loaderId &&
    !g.proofNeeded.has('child');
  assert.ok(
    !edge.placed &&
      g.proofNeeded.has('child') &&
      doc.parentId === parentFrame.id &&
      doc.loaderId &&
      doc.url === child.info.url &&
      doc.securityOrigin === new URL(doc.url).origin
  );
  const renewal = wire.sent.length;
  const fresh = () => {
    const reads = wire.sent.slice(renewal);
    const info = reads.find(
      (m) =>
        identity(m) &&
        !replies.get(m.id)?.sessionId &&
        isDeepStrictEqual(replies.get(m.id)?.result?.targetInfo, child.info)
    );
    const trees = [childSession, guardian.session].map(
      (sid) =>
        reads.find(
          (m) =>
            m.id >= 2 ** 30 &&
            m.sessionId === sid &&
            m.method === 'Page.getFrameTree' &&
            replies.get(m.id)?.sessionId === sid &&
            isDeepStrictEqual(replies.get(m.id).result?.frameTree?.frame, doc)
        )?.id
    );
    if (info && trees.every(Number.isSafeInteger)) return { identity: info.id, trees };
  };
  await call(
    'renew original issued entry',
    'Runtime.enable',
    {},
    childSession,
    {},
    () => placed() && !!fresh()
  );
  t.diagnostic(
    JSON.stringify({
      stage: 'same acquisition renewed',
      ...fresh(),
      epoch: fault,
      childLoader: doc.loaderId,
    })
  );
  const childMain = created(childSession, doc.id, 9);
  childMain.params.context.origin = doc.securityOrigin;
  wire.emit(childMain);
  await flush();
  assert.deepEqual(contexts(), [main, utility, childMain]);
  const childWorld = publishedWorld(g, childSession, entry, guardian, contexts()[2], doc);
  await call(
    'issued child world',
    'Runtime.evaluate',
    { expression: '6 * 8', contextId: 9 },
    childSession,
    math(48),
    () => placed() && childWorld()
  );
  await call(
    'recovered parent snapshot',
    snapshot,
    shape,
    session,
    { documents: [], strings: ['ordinary fixture'] },
    placed
  );
});

for (const outcome of ['protected location', 'destroyed world', 'timeout', 'other failed proof']) {
  test(`an attaching child's parent world is not published after ${outcome}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, session, main, check, contexts, placeChild } = await attaching(t);
    if (outcome === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
    wire.hold(
      ({ method, params }) =>
        (method === 'Target.getTargetInfo' && params.targetId === 'child') ||
        (method === 'Runtime.evaluate' && params.uniqueContextId === 'realm-8')
    );
    wire.release(check);
    await flush();
    const probe = wire.held.find(({ params }) => params.uniqueContextId === 'realm-8');
    assert.ok(probe, 'the utility world is checked by its unique id');
    assert.deepEqual(contexts(), [main]);
    if (outcome === 'destroyed world')
      wire.emit({
        method: 'Runtime.executionContextDestroyed',
        sessionId: session,
        params: { executionContextId: 8 },
      });
    if (outcome === 'other failed proof') {
      const other = wire.target('other', 'iframe', {
        ...plainFrame('other', 'parent'),
        url: protectedOrigin,
      });
      wire.attached('other', session);
      other.info.url = '';
      wire.attached('other', session);
    }
    if (outcome === 'timeout') {
      t.mock.timers.tick(1000);
      await flush();
    }
    wire.release(probe, {
      result: { result: { value: outcome === 'protected location' ? protectedOrigin : ordinary } },
    });
    await flush();
    assert.deepEqual(contexts(), [main]);
    await placeChild();
  });
}

for (const utility of [{ uniqueId: '' }, { auxData: { frameId: 'parent', type: 'other' } }]) {
  test(`the parent cannot confirm a world without ${utility.auxData ? 'an isolated-world record' : 'a unique id'}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, main, check, contexts, placeChild } = await attaching(t, { utility });
    wire.hold(
      ({ method, params }) => method === 'Target.getTargetInfo' && params.targetId === 'child'
    );
    wire.release(check);
    await flush();
    assert.deepEqual(contexts(), [main]);
    await placeChild();
  });
}
