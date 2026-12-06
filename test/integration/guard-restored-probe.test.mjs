import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually } from './bios.mjs';
import {
  flush,
  guardProtected,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-state-fixture.mjs';

const marker = 'synthetic-protected-document-content';
const protectedInfo = (entry) => {
  entry.info.url = `${protectedOrigin}/private`;
  return { method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } };
};
const body = (sessionId) => ({
  method: 'DOM.childNodeInserted',
  sessionId,
  params: {
    parentNodeId: 1,
    previousNodeId: 0,
    node: { nodeId: 2, nodeType: 3, nodeName: '#text', nodeValue: marker },
  },
});
const detached = (wire, sessionId, mark) =>
  wire.sent
    .slice(mark)
    .some(
      (message) =>
        message.method === 'Target.detachFromTarget' && message.params.sessionId === sessionId
    );

function cleanup(t, wire) {
  t.after(() => {
    wire.hold(() => false);
    for (const message of [...wire.held]) wire.release(message);
  });
}

test('restored probe a protected frame cuts even when target information cannot be checked', async (t) => {
  const wire = protocol(t);
  cleanup(t, wire);
  const entry = wire.target('failed-info');
  const session = await wire.attach('failed-info');
  entry.tree.frame = {
    ...plainFrame('failed-info'),
    url: `${protectedOrigin}/private`,
    securityOrigin: protectedOrigin,
  };
  wire.hold((message) => {
    if (message.method !== 'Target.getTargetInfo') return false;
    queueMicrotask(() =>
      wire.release(message, { error: { code: -32000, message: 'target information unavailable' } })
    );
    return true;
  });
  const mark = wire.sent.length;
  wire.emit(protectedInfo(entry));
  await flush();
  const receipt = wire.delivered.length;
  wire.emit(body(session));
  await flush();
  assert.equal(detached(wire, session, mark), true);
  assert.equal(JSON.stringify(wire.delivered.slice(receipt)).includes(marker), false);
});

test('restored probe document events are not published while a tree has not answered', async (t) => {
  const wire = protocol(t);
  cleanup(t, wire);
  const entry = wire.target('pending-tree', 'page', {
    ...plainFrame('pending-tree'),
    loaderId: 'root-doc',
  });
  const session = await wire.attach('pending-tree');
  await wire.send('Page.enable', {}, session);
  entry.tree.frame = {
    ...entry.tree.frame,
    url: `${protectedOrigin}/private`,
    securityOrigin: protectedOrigin,
  };
  wire.hold((message) => message.method === 'Page.getFrameTree');
  const mark = wire.sent.length;
  wire.emit(protectedInfo(entry));
  await flush();
  const receipt = wire.delivered.length;
  wire.emit(body(session));
  wire.emit({
    method: 'Page.screencastFrame',
    sessionId: session,
    params: { data: 'c3ludGhldGlj', metadata: {}, sessionId: 1 },
  });
  await flush();
  assert.equal(
    wire.delivered
      .slice(receipt)
      .some(
        (message) =>
          message.method === 'DOM.childNodeInserted' || message.method === 'Page.screencastFrame'
      ),
    false
  );
  if (wire.held.length) wire.release(wire.held[0]);
  await flush();
  assert.equal(detached(wire, session, mark), true);
});

async function pendingPair(t, result) {
  let guard;
  const wire = protocol(t, (raw, own) => {
    raw.captureGuard = (instance) => {
      guard = instance;
    };
    return guardProtected(raw, own);
  });
  cleanup(t, wire);
  const id = 'paired-proof';
  const root = {
    ...plainFrame('physical'),
    ...(result === 'missing loader' ? {} : { loaderId: 'doc' }),
  };
  const entry = wire.target(id, 'page', root);
  const session = await wire.attach(id);
  wire.target('other');
  const other = await wire.attach('other');
  await wire.send('Page.enable', {}, session);
  const guardian = 'guard-' + id;
  const mark = wire.sent.length;
  const receipt = wire.delivered.length;
  const hint = protectedInfo(entry);
  const live = { ...root, url: entry.info.url, securityOrigin: protectedOrigin };
  wire.hold(
    (m) => m.method === 'Page.getFrameTree' && (m.sessionId === guardian || m.sessionId === session)
  );
  wire.emit(hint);
  const find = (sid) =>
    eventually(() => {
      const found = wire.held.find((m) => m.method === 'Page.getFrameTree' && m.sessionId === sid);
      assert.ok(
        found,
        'expected private frame read for ' +
          sid +
          '; held ' +
          (wire.held.map((m) => m.sessionId).join(', ') || 'none')
      );
      return found;
    });
  const first = await find(guardian);
  guard.startHint(session, guard.quarantined.get(session));
  const second = await find(session);
  wire.emit(body(session));
  wire.emit({
    method: 'Page.screencastFrame',
    sessionId: session,
    params: { data: 'c3ludGhldGlj', metadata: {}, sessionId: 1 },
  });
  await flush();
  const cuts = (sid) =>
    wire.sent
      .slice(mark)
      .filter((m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === sid).length;
  const notices = (sid) =>
    wire.delivered
      .slice(receipt)
      .filter((m) => m.method === 'Target.detachedFromTarget' && m.params.sessionId === sid).length;
  const withheld = () =>
    assert.equal(
      wire.delivered
        .slice(receipt)
        .some((m) => m.method === 'DOM.childNodeInserted' || m.method === 'Page.screencastFrame'),
      false
    );
  assert.equal(cuts(session), 0);
  withheld();
  return {
    wire,
    guard,
    id,
    root,
    entry,
    session,
    other,
    guardian,
    first,
    second,
    live,
    cuts,
    notices,
    withheld,
  };
}

for (const result of [
  'current root',
  'child only',
  'unknown',
  'failed',
  'missing loader',
  'other root',
  'other loader',
  'superseded hint',
  'replaced entry',
  'retired guardian',
]) {
  test(`a guardian hint revokes only its captured client attach on verified positive root: ${result}`, {
    timeout: 6500,
  }, async (t) => {
    const {
      wire,
      guard,
      id,
      root,
      entry,
      session,
      other,
      first,
      second,
      live,
      cuts,
      notices,
      withheld,
    } = await pendingPair(t, result);
    if (result === 'superseded hint')
      wire.emit({
        method: 'Target.targetInfoChanged',
        params: { targetInfo: { ...entry.info, url: ordinary } },
      });
    if (result === 'replaced entry')
      guard.sessions.set(session, { ...guard.sessions.get(session) });
    if (result === 'retired guardian') guard.navs.get(id).retired = true;
    let tree = { frame: live };
    if (result === 'child only')
      tree = {
        frame: root,
        childFrames: [
          { frame: { ...live, id: 'child', parentId: root.id, loaderId: 'child-doc' } },
        ],
      };
    if (result === 'unknown')
      tree = { frame: { ...root, url: 'about:blank', securityOrigin: '://' } };
    if (result === 'other root') tree = { frame: { ...live, id: 'unrelated-root' } };
    if (result === 'other loader') tree = { frame: { ...live, loaderId: 'other-doc' } };
    wire.release(
      first,
      result === 'failed'
        ? { error: { code: -32000, message: 'unavailable' } }
        : { result: { frameTree: tree } }
    );
    await flush();
    assert.ok(wire.held.includes(second), 'second tree has not answered');
    const count = Number(result === 'current root');
    assert.equal(cuts(session), count);
    assert.equal(notices(session), count);
    assert.equal(cuts(other), 0);
    assert.equal(notices(other), 0);
    withheld();
    if (count) {
      wire.release(second, { result: { frameTree: { frame: live } } });
      await flush();
      assert.equal(cuts(session), 1);
      assert.equal(notices(session), 1);
      assert.equal((await wire.send('Runtime.evaluate', {}, other)).error, undefined);
    }
  });
}

test('restored probe an unanswered tree does not hold later browser target events', async (t) => {
  const wire = protocol(t);
  cleanup(t, wire);
  const entry = wire.target('slow-target');
  await wire.attach('slow-target');
  wire.hold((message) => message.method === 'Page.getFrameTree');
  wire.emit(protectedInfo(entry));
  await flush();
  entry.info.url = ordinary;
  const later = wire.target('later-target');
  const mark = wire.delivered.length;
  wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
  wire.emit({ method: 'Target.targetCreated', params: { targetInfo: later.info } });
  await flush();
  assert.equal(
    wire.delivered
      .slice(mark)
      .some(
        (message) =>
          message.method === 'Target.targetCreated' &&
          message.params.targetInfo.targetId === 'later-target'
      ),
    true
  );
});

for (const payload of [{ error: { code: -32000, message: 'tree unavailable' } }, { result: {} }]) {
  test(`restored probe a failed or empty tree cuts ${Boolean(payload.error)}`, async (t) => {
    const wire = protocol(t);
    cleanup(t, wire);
    const entry = wire.target('missing-tree');
    const session = await wire.attach('missing-tree');
    wire.hold((message) => {
      if (message.method !== 'Page.getFrameTree') return false;
      queueMicrotask(() => wire.release(message, payload));
      return true;
    });
    const mark = wire.sent.length;
    wire.emit(protectedInfo(entry));
    await flush();
    assert.equal(detached(wire, session, mark), true);
  });
}
