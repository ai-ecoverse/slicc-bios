import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardProtected, PROTECTED } from '../../src/seed/guard.js';
import {
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';

const childUrl = 'https://child.invalid/ordinary';
const aggregate = ['Page.captureSnapshot', { format: 'mhtml' }];
const crossing = [
  aggregate,
  ['Page.captureScreenshot', {}],
  ['Page.startScreencast', {}],
  ['Page.printToPDF', {}],
  ['HeadlessExperimental.beginFrame', { screenshot: { format: 'png' } }],
  ['LayerTree.makeSnapshot', { layerId: 'layer' }],
  ...['replaySnapshot', 'profileSnapshot', 'snapshotCommandLog'].map((name) => [
    'LayerTree.' + name,
    { snapshotId: 'snapshot' },
  ]),
];
const rendererReads = [
  ['DOMSnapshot.captureSnapshot', { computedStyles: [] }],
  ['DOMSnapshot.getSnapshot', { computedStyleWhitelist: [] }],
  ['DOM.getDocument', { depth: -1, pierce: true }],
  ['DOM.getFlattenedDocument', {}],
  ['DOM.getNodesForSubtreeByStyle', { nodeId: 1, computedStyles: [], pierce: true }],
  ['DOM.performSearch', { query: 'main' }],
  ['DOM.getSearchResults', { searchId: 'selection', fromIndex: 0, toIndex: 1 }],
  ['DOM.getNodeForLocation', { x: 1, y: 1 }],
  ['DOM.getDetachedDomNodes', {}],
  ['Accessibility.getFullAXTree', {}],
  ['Accessibility.getPartialAXTree', { nodeId: 1 }],
  ['Accessibility.queryAXTree', { nodeId: 1 }],
  ['Accessibility.getAXNodeAndAncestors', { nodeId: 1 }],
  ['Accessibility.getChildAXNodes', { id: '1' }],
  ...[
    'getMediaQueries',
    'stopRuleUsageTracking',
    'takeCoverageDelta',
    'takeComputedStyleUpdates',
  ].map((name) => ['CSS.' + name, {}]),
];

function ordinaryReply(method) {
  const node = { nodeId: 1, backendNodeId: 1, nodeName: '#document', nodeType: 9 };
  if (method === 'Runtime.evaluate') return { result: { type: 'number', value: 42 } };
  if (method === 'Page.getResourceContent')
    return { content: 'public fixture', base64Encoded: false };
  if (method === 'DOMSnapshot.captureSnapshot') return { documents: [], strings: ['fixture'] };
  if (method === 'DOMSnapshot.getSnapshot')
    return { domNodes: [], layoutTreeNodes: [], computedStyles: [] };
  if (method === 'DOM.getDocument') return { root: node };
  if (method === 'DOM.describeNode') return { node };
  if (method === 'DOM.getFlattenedDocument') return { nodes: [node] };
  if (method === 'Page.captureSnapshot') return { data: 'ordinary fixture' };
  if (method === 'Page.captureScreenshot' || method === 'Page.printToPDF') return { data: 'b2s=' };
  if (method === 'HeadlessExperimental.beginFrame')
    return { hasDamage: true, screenshotData: 'b2s=' };
  if (method.startsWith('Accessibility.') || method === 'DOM.getDetachedDomNodes')
    return { nodes: [] };
  if (method === 'DOM.performSearch') return { searchId: 'selection', resultCount: 0 };
  if (method === 'DOM.getNodeForLocation') return { backendNodeId: 1, frameId: 'root' };
  if (
    method === 'DOM.getNodesForSubtreeByStyle' ||
    method === 'DOM.getSearchResults' ||
    method === 'CSS.takeComputedStyleUpdates'
  )
    return { nodeIds: [] };
  if (method === 'CSS.getMediaQueries') return { medias: [] };
  if (method === 'CSS.stopRuleUsageTracking') return { ruleUsage: [] };
  if (method === 'CSS.takeCoverageDelta') return { coverage: [], timestamp: 1 };
  if (method === 'LayerTree.makeSnapshot') return { snapshotId: 'snapshot' };
  if (method === 'LayerTree.replaySnapshot') return { dataURL: 'data:image/png;base64,' };
  if (method === 'LayerTree.profileSnapshot') return { timings: [] };
  if (method === 'LayerTree.snapshotCommandLog') return { commandLog: [] };
  return {};
}

function makeChild(w) {
  return w.target(
    'kid',
    'iframe',
    {
      ...plainFrame('kid', 'root'),
      loaderId: 'inner-doc',
      url: childUrl,
      securityOrigin: new URL(childUrl).origin,
    },
    'page'
  );
}

async function setup(t, reader, route = 'extension', removal = {}) {
  let probe;
  const calls = [];
  const w = protocol(t, (raw, own) => {
    const send = raw.send.bind(raw);
    raw.send = (text) => {
      const m = JSON.parse(text);
      if (!probe || m.id >= 2 ** 30 || m.sessionId !== probe.session || m.method !== probe.method)
        return send(text);
      const q = probe;
      calls.push(m);
      if (q.stop) return q.stop(m);
      queueMicrotask(() =>
        raw.onmessage(JSON.stringify({ id: m.id, sessionId: m.sessionId, ...q.reply }))
      );
    };
    return guardProtected(
      raw,
      own,
      new Map(),
      route && { kind: route, version: '7.15.8', ...(removal.lease && { framesLease: true }) },
      reader
    );
  });
  w.distinctSessions();
  const page = w.target('page', 'page', { ...plainFrame('root'), loaderId: 'outer-doc' });
  if (reader || removal.remoteOwner)
    page.dom = {
      nodeId: 1,
      nodeName: '#document',
      children: [
        { nodeName: 'IFRAME', backendNodeId: 17, frameId: 'kid', attributes: ['src', childUrl] },
      ],
    };
  if (removal.missingPageReceipt)
    w.hold((m) => {
      if (m.id < 2 ** 30 || m.method !== 'Page.enable' || w.sessions.get(m.sessionId) !== 'page')
        return false;
      queueMicrotask(() => w.release(m, { sessionId: undefined, result: {} }));
      return true;
    });
  const session = await w.attach('page');
  if (removal.missingPageReceipt) w.hold(() => false);
  const other = w.target('other', 'page', { ...plainFrame('other'), loaderId: 'other-doc' });
  const sibling = await w.attach(other.info.targetId);
  assert.deepEqual((await w.send('Runtime.enable', {}, session)).result, {});
  assert.deepEqual((await w.send('Page.enable', {}, session)).result, {});
  const world = {
    id: 7,
    uniqueId: 'issued-parent-realm',
    name: '',
    origin: new URL(ordinary).origin,
    auxData: { type: 'default', isDefault: true, frameId: 'root' },
  };
  w.emit({
    method: 'Runtime.executionContextCreated',
    sessionId: session,
    params: { context: world },
  });
  await flush();
  assert.ok(w.delivered.some((m) => m.params?.context?.uniqueId === world.uniqueId));
  const check = async (method, params, which, allowed) => {
    const end = calls.length;
    const result = ordinaryReply(method);
    probe = {
      method,
      session: which,
      reply: allowed
        ? { result }
        : { error: { code: -31999, message: 'unexpected caller dispatch to inert boundary' } },
    };
    const answer = await w.send(method, params, which);
    probe = undefined;
    const matched = calls
      .slice(end)
      .filter((m) => m.id === answer.id && m.sessionId === which && m.method === method);
    assert.equal(matched.length, allowed ? 1 : 0, method + ' matching caller sends');
    if (allowed) {
      if (method === 'DOM.getDocument') assert.deepEqual(matched[0].params, params);
      assert.equal(answer.error, undefined, method);
      assert.deepEqual(answer.result, result, method);
    } else {
      assert.equal(answer.error?.message, PROTECTED, method);
      assert.equal(answer.result, undefined, method);
    }
    t.diagnostic(
      JSON.stringify({ method, params, allowed, sends: matched.length, matchingReply: true })
    );
  };
  const contextRead = () =>
    check('Runtime.evaluate', { expression: '6 * 7', contextId: world.id }, session, true);
  const attach = (child, childSession) => {
    w.sessions.set(childSession, child.info.targetId);
    w.emit({
      method: 'Target.attachedToTarget',
      sessionId: session,
      params: { sessionId: childSession, targetInfo: child.info, waitingForDebugger: false },
    });
  };
  const begin = async (atIntake, child = makeChild(w)) => {
    child.info.url = '';
    child.info.parentFrameId = 'root';
    w.hold((m) => m.method === 'Target.getTargetInfo' && m.params.targetId === 'kid');
    attach(child, 'original-child');
    atIntake?.();
    await flush();
    assert.ok(
      w.held.some((m) => m.params?.targetId === 'kid'),
      'the actual child identity read is unanswered'
    );
    assert.ok(
      !w.delivered.some((m) => m.params?.sessionId === 'original-child'),
      'the child is not published'
    );
    return child;
  };
  const finish = async (child) => {
    child.info.url = childUrl;
    w.hold(() => false);
    for (const m of [...w.held]) w.release(m);
    w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
    await flush();
  };
  return {
    w,
    session,
    sibling,
    check,
    contextRead,
    begin,
    finish,
    attach,
    gate: (q) => {
      probe = q;
    },
    calls,
  };
}

async function attributedAcquisition({ w, session, begin }) {
  const guard = w.inner();
  const parent = guard.sessions.get(session);
  const previous = guard.proofEpoch.get('kid') ?? 0;
  assert.ok(parent?.published);
  assert.equal(guard.failedProof.has('kid'), false);
  assert.equal(guard.proofNeeded.has('kid'), false);
  let cause;
  const child = await begin(() => {
    assert.strictEqual(guard.sessions.get(session), parent);
    assert.strictEqual(guard.failedProof.get('kid')?.parent, guard.sessions.get(session));
    cause = guard.failedProof.get('kid');
    assert.equal(cause.session, session);
    assert.equal(guard.proofNeeded.has('kid'), true);
    assert.equal(guard.proofEpoch.get('kid'), previous + 1);
  });
  return { child, cause, epoch: previous + 1, guard };
}

test('a failed child identity read supersedes the attaching cause without granting aggregate reads', {
  timeout: 10000,
}, async (t) => {
  const fixture = await setup(t);
  const { w, session, sibling, check, contextRead, finish } = fixture;
  w.target(
    'ordinary-sibling',
    'iframe',
    { ...plainFrame('ordinary-sibling', 'root'), loaderId: 'sibling-doc' },
    'page'
  );
  const otherFrame = await w.attach('ordinary-sibling');
  const { child, cause, epoch, guard } = await attributedAcquisition(fixture);
  const pending = w.held.filter(
    (m) => m.id >= 2 ** 30 && m.method === 'Target.getTargetInfo' && m.params.targetId === 'kid'
  );
  assert.equal(pending.length, 1, 'the read for the issued child is held');
  assert.strictEqual(guard.failedProof.get('kid'), cause);
  w.release(pending[0], { error: { code: -32000, message: 'child identity unavailable' } });
  await flush();
  assert.equal(guard.proofEpoch.get('kid'), epoch + 1);
  const generic = () => {
    assert.equal(guard.failedProof.get('kid'), 'unverified');
    assert.ok(guard.proofEpoch.get('kid') > epoch);
    assert.equal(guard.proofNeeded.has('kid'), true);
  };
  generic();
  await contextRead();
  await check(...aggregate, otherFrame, true);
  await check('Page.getResourceContent', { frameId: 'root', url: ordinary }, session, true);
  await check(...aggregate, sibling, true);
  for (const [m, p] of crossing) await check(m, p, session, false);
  for (const [m, p] of [
    ['DOM.getDocument', { depth: 1, pierce: false }],
    ['DOM.getFlattenedDocument', { depth: 0, pierce: false }],
    ['Accessibility.getPartialAXTree', { nodeId: 1, fetchRelatives: false }],
  ])
    await check(m, p, session, true);
  await check('DOM.getDocument', {}, session, true);
  generic();
  await finish(child);
  assert.ok(
    w.delivered.some(
      (m) =>
        m.method === 'Target.attachedToTarget' &&
        m.sessionId === session &&
        m.params.sessionId === 'original-child'
    )
  );
  assert.equal(
    guard.failedProof.has('kid'),
    false,
    'ordinary identity verification cleared the generic map entry'
  );
  assert.equal(
    guard.proofNeeded.has('kid'),
    true,
    'no matching guardian commit cleared the obligation'
  );
  assert.ok(guard.proofEpoch.get('kid') > epoch);
  assert.equal(
    guard.proofCommits.has('kid'),
    false,
    'this control did not observe a guardian commit'
  );
  await check(...aggregate, session, false);
});

test('aggregate admission tracks the issued child, not the parent world or another page', {
  timeout: 10000,
}, async (t) => {
  const fixture = await setup(t);
  const { w, session, sibling, check, contextRead, finish } = fixture;
  const { child, cause, epoch, guard } = await attributedAcquisition(fixture);
  await check(...aggregate, session, false);
  assert.strictEqual(
    guard.failedProof.get('kid'),
    cause,
    'the positive arm still has the actual attaching cause'
  );
  assert.equal(guard.proofEpoch.get('kid'), epoch);
  assert.equal(guard.proofNeeded.has('kid'), true);
  const mark = w.sent.length;
  await finish(child);
  assert.equal(guard.proofEpoch.get('kid'), epoch, 'not a generic-failure recovery');
  const nav = guard.navs.get('kid');
  assert.ok(nav && nav.session !== 'original-child' && guard.navSessions.get(nav.session) === nav);
  for (const id of [nav.session, 'original-child'])
    assert.ok(
      w.sent
        .slice(mark)
        .some((m) => m.id >= 2 ** 30 && m.method === 'Page.getFrameTree' && m.sessionId === id)
    );
  assert.ok(
    !guard.failedProof.has('kid') && guard.proofNeeded.has('kid'),
    'successful ordinary placement is stronger than either store alone'
  );
  assert.ok(
    w.delivered.some(
      (m) =>
        m.method === 'Target.attachedToTarget' &&
        m.params.sessionId === 'original-child' &&
        m.sessionId === session
    ),
    'the particular ordinary child was published'
  );
  for (const [m, p] of crossing) await check(m, p, session, true);
  child.info.url = protectedOrigin;
  child.tree.frame = {
    ...child.tree.frame,
    loaderId: 'restricted-doc',
    url: protectedOrigin,
    securityOrigin: protectedOrigin,
  };
  w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
  w.emit({
    method: 'Page.frameNavigated',
    sessionId: 'original-child',
    params: { frame: child.tree.frame },
  });
  await flush();
  for (const [m, p] of crossing) await check(m, p, session, false);
  await contextRead();
  await check('DOMSnapshot.getSnapshot', { computedStyleWhitelist: [] }, sibling, true);
});

async function afterGenericFailure(fixture, earlierAlias, inFlight) {
  const { w, session, begin, finish, check } = fixture;
  const guard = w.inner(),
    parent = guard.sessions.get(session);
  const ordinaryChild = makeChild(w);
  const alias = earlierAlias ? await w.attach(ordinaryChild.info.targetId) : undefined;
  const { child, cause, epoch } = await attributedAcquisition({
    w,
    session,
    begin: (atIntake) => begin(atIntake, ordinaryChild),
  });
  const id = child.info.targetId;
  const [edge, ...others] = [...guard.aggregateByChild.get(id)].filter(
    (e) => e.outer === session && e.parent === parent && e.session === 'original-child'
  );
  assert.ok(edge && !others.length && edge.group.edges.get(edge.key) === edge);
  const pending = w.held.filter(
    (m) => m.id >= 2 ** 30 && m.method === 'Target.getTargetInfo' && m.params.targetId === id
  );
  assert.equal(pending.length, 1);
  assert.strictEqual(guard.failedProof.get(id), cause);
  w.release(pending[0], { error: { code: -32000, message: 'child identity unavailable' } });
  await flush();
  assert.equal(guard.failedProof.get(id), 'unverified');
  const fault = guard.proofEpoch.get(id);
  assert.equal(fault, epoch + 1);
  await finish(child);
  const notices = w.delivered.filter(
    (m) =>
      m.method === 'Target.attachedToTarget' &&
      m.sessionId === session &&
      m.params?.sessionId === edge.session &&
      m.params.targetInfo?.targetId === id
  );
  assert.equal(notices.length, 1);
  const issued = notices[0].params.sessionId,
    entry = guard.sessions.get(issued),
    nav = guard.navs.get(id),
    guardian = nav?.session;
  assert.ok(guardian && guardian !== issued && guardian !== alias && issued !== alias);
  if (alias)
    assert.ok(
      guard.sessions.get(alias)?.published &&
        guard.sessions.get(alias) !== entry &&
        guard.sessions.get(alias).targetId === id
    );
  const doc = child.tree.frame;
  const current = () => {
    assert.strictEqual(guard.aggregateByChild.get(id)?.has(edge), true);
    assert.strictEqual(edge.group.edges.get(edge.key), edge);
    assert.ok(
      !edge.retired &&
        guard.sessions.get(session) === parent &&
        parent.published &&
        guard.navs.get(edge.owner) === edge.guardian
    );
    assert.equal(guard.scopes.get(edge.owner)?.root, edge.frame);
    assert.equal(guard.scopes.get(edge.owner)?.loader, edge.loader);
    assert.ok(
      guard.sessions.get(issued) === entry &&
        entry.published &&
        entry.parent === session &&
        guard.published.has(issued) &&
        entry.frameId === doc.id
    );
    assert.ok(
      nav.admitted &&
        !nav.failed &&
        !nav.retired &&
        nav.session === guardian &&
        guard.navs.get(id) === nav &&
        guard.navSessions.get(guardian) === nav &&
        guard.privateSessions.has(guardian)
    );
    assert.equal(guard.proofEpoch.get(id), fault);
  };
  current();
  assert.ok(
    !guard.failedProof.has(id) &&
      guard.proofNeeded.has(id) &&
      !guard.proofCommits.has(id) &&
      edge.required &&
      !edge.placed
  );
  await check(...aggregate, session, false);
  assert.equal(doc.parentId, edge.parentFrame);
  assert.ok(
    doc.loaderId && doc.url === childUrl && doc.securityOrigin === new URL(childUrl).origin
  );
  w.emit({ method: 'Page.frameNavigated', sessionId: guardian, params: { frame: { ...doc } } });
  const commit = guard.proofCommits.get(id);
  assert.ok(
    commit &&
      commit.guardian === nav &&
      commit.id === doc.id &&
      commit.loader === doc.loaderId &&
      commit.url === doc.url &&
      commit.epoch === fault
  );
  await flush();
  current();
  if (inFlight) return inFlight({ issued, id, edge, child });
  const mark = w.sent.length;
  await check('DOM.getDocument', { depth: 0, pierce: false }, issued, true);
  const sent = w.sent.slice(mark);
  const pairs = sent.filter(
    (m, i) =>
      m.id >= 2 ** 30 &&
      m.method === 'Page.enable' &&
      sent[i + 1]?.id >= 2 ** 30 &&
      sent[i + 1].method === 'Page.getFrameTree' &&
      sent[i + 1].sessionId === m.sessionId
  );
  assert.deepEqual(
    pairs.map((m) => m.sessionId),
    [alias ?? issued, guardian],
    'fresh private checks used the selected child entry and independent guardian'
  );
  assert.strictEqual(guard.proofCommits.get(id), commit);
  assert.ok(!guard.failedProof.has(id) && !guard.proofNeeded.has(id));
  current();
  await check(...aggregate, session, !earlierAlias);
}

test('a later matching guardian commit and fresh verification of the published child restore the parent snapshot', {
  timeout: 10000,
}, async (t) => {
  await afterGenericFailure(await setup(t), false);
});

test('fresh verification of an earlier issued entry for the same target cannot restore the parent snapshot', {
  timeout: 10000,
}, async (t) => {
  await afterGenericFailure(await setup(t), true);
});

test('a same-key replacement during issued child re-verification stays restricted after the old reply', {
  timeout: 6000,
}, async (t) => {
  const fixture = await setup(t);
  const { w, session, check, attach } = fixture;
  await afterGenericFailure(fixture, false, async ({ issued, id, edge, child }) => {
    const g = w.inner(),
      oldEntry = g.sessions.get(issued),
      mark = w.sent.length;
    w.hold((m) => m.id >= 2 ** 30 && m.method === 'Page.getFrameTree' && m.sessionId === issued);
    const command = w.request('DOM.getDocument', { depth: 0, pierce: false }, issued);
    await flush();
    const [read] = w.held.filter((m) => m.method === 'Page.getFrameTree' && m.sessionId === issued);
    const privateCalls = w.sent.slice(mark);
    const i = privateCalls.indexOf(read);
    assert.ok(
      i > 0 &&
        privateCalls[i - 1].method === 'Page.enable' &&
        privateCalls[i - 1].sessionId === issued &&
        g.internal.has(read.id)
    );
    w.hold(
      (m) => m.id >= 2 ** 30 && m.method === 'Target.getTargetInfo' && m.params.targetId === id
    );
    detach(w, session);
    await flush();
    attach(child, issued);
    await flush();
    const peers = [...g.aggregateByChild.get(id)];
    const newer = peers.find((e) => e.session === issued && e.outer === session);
    assert.ok(
      newer &&
        newer !== edge &&
        edge.retired &&
        newer.required &&
        !newer.placed &&
        !peers.includes(edge)
    );
    assert.ok(g.sessions.get(issued) !== oldEntry && w.held.includes(read));
    w.release(read);
    await flush();
    assert.ok(newer.group.edges.get(newer.key) === newer && !newer.placed);
    await check(...aggregate, session, false);
    w.hold(() => false);
    for (const m of [...w.held])
      w.release(m, { error: { code: -32000, message: 'child identity unavailable' } });
    await command.answer;
  });
});

test('suspended physical remote placement does not need an invented child TargetInfo to refuse an aggregate', {
  timeout: 5000,
}, async (t) => {
  let reads = 0;
  const { w, session, sibling, check, contextRead } = await setup(t, async () => {
    reads++;
    throw new Error('ordinary test placement unavailable');
  });
  const scope = w.inner().scopes.get('page');
  assert.ok(reads && scope.remoteBackendOwners.has(17));
  assert.equal(scope.privatePlaced, false);
  assert.equal(scope.privatePlacement.outcome, 'suspended');
  assert.equal(w.inner().failedProof.has('kid'), false);
  await contextRead();
  for (const params of [{}, { depth: 2 }, { depth: 2, pierce: false }]) {
    const mark = w.sent.length;
    const { id, answer } = w.request('DOM.getDocument', params, session);
    const reply = await answer;
    assert.deepEqual(w.clients(mark), [
      { id, method: 'DOM.getDocument', params, sessionId: session },
    ]);
    assert.equal(reply.error, undefined);
    assert.equal(reply.sessionId, session);
    assert.equal(reply.result?.root?.nodeName, '#document');
  }
  for (const [m, p] of crossing) await check(m, p, session, false);
  for (const [method, params] of rendererReads) await check(method, params, session, true);
  assert.equal(scope.privatePlaced, false, 'a bounded root read does not place the remote owner');
  await check('DOM.getDocument', {}, sibling, true);
  await check('DOM.describeNode', { nodeId: 1, depth: 0 }, sibling, true);
  await check('DOM.requestChildNodes', { nodeId: 1 }, sibling, true);
  const mark = w.delivered.length;
  for (const sessionId of [session, sibling])
    w.emit({ method: 'DOM.setChildNodes', params: { parentId: 1, nodes: [] }, sessionId });
  await flush();
  assert.deepEqual(
    w.delivered
      .slice(mark)
      .filter((m) => m.method === 'DOM.setChildNodes')
      .map((m) => m.sessionId),
    [session, sibling],
    'renderer-local notifications are not withheld solely for a remote owner'
  );
});

for (const route of ['devtools', 'extension']) {
  test('the ordinary renderer can describe its document and remote owner on ' + route, {
    timeout: 6000,
  }, async (t) => {
    const { w, session, begin, check } = await setup(t, undefined, route, { remoteOwner: true });
    const page = w.targets.get('page');
    const child = await begin();
    const issued = new Map();
    const document = {
      nodeId: 0,
      backendNodeId: 1,
      nodeType: 9,
      nodeName: page.dom.nodeName,
      localName: '',
      nodeValue: '',
      childNodeCount: page.dom.children.length,
      documentURL: page.tree.frame.url,
    };
    const owner = {
      nodeId: 0,
      nodeType: 1,
      localName: 'iframe',
      nodeValue: '',
      ...page.dom.children[0],
    };
    const selections = new Map([
      ['document', { node: document, objectId: '12.7.1' }],
      ['document.querySelector("#owner")', { node: owner, objectId: '12.7.2' }],
    ]);
    const describe = 'DOM.describeNode';
    const unavailable = { code: -32000, message: 'No such fixture object' };
    let defer = false;
    w.hold((m) => {
      if (m.id >= 2 ** 30)
        return m.method === 'Target.getTargetInfo' && m.params.targetId === child.info.targetId;
      if (m.sessionId !== session) return false;
      if (
        m.method === 'Runtime.evaluate' &&
        m.params.contextId === 7 &&
        selections.has(m.params.expression)
      ) {
        const { node, objectId } = selections.get(m.params.expression);
        issued.set(objectId, node);
        queueMicrotask(() =>
          w.release(m, { result: { result: { type: 'object', subtype: 'node', objectId } } })
        );
        return true;
      }
      if (m.method !== describe) return false;
      const node = issued.get(m.params.objectId);
      if (!defer)
        queueMicrotask(() => w.release(m, node ? { result: { node } } : { error: unavailable }));
      return true;
    });
    for (const [expression, expected] of selections) {
      const handle = await w.send('Runtime.evaluate', { expression, contextId: 7 }, session);
      assert.equal(handle.result?.result?.objectId, expected.objectId);
      const mark = w.sent.length,
        params = { objectId: handle.result.result.objectId };
      const reply = await w.send(describe, params, session);
      assert.deepEqual(w.clients(mark), [
        { id: reply.id, method: describe, sessionId: session, params },
      ]);
      assert.deepEqual(reply.result, { node: expected.node });
      if (expected.node.nodeName === 'IFRAME') {
        assert.equal(reply.result.node.frameId, child.info.targetId);
        assert.equal(reply.result.node.backendNodeId, 17);
        assert.equal(reply.result.node.contentDocument, undefined);
      }
    }
    assert.equal(w.inner().published.has('original-child'), false);
    await check(...aggregate, session, false);
    const missing = await w.send(describe, { objectId: '12.7.3' }, session);
    assert.deepEqual(
      missing.error,
      unavailable,
      'a live renderer rejects an unknown object in its own world'
    );
    w.emit({
      method: 'Runtime.executionContextCreated',
      sessionId: session,
      params: {
        context: {
          id: 8,
          uniqueId: 'foreign-world',
          name: 'slicc-extension-frames',
          origin: 'chrome-extension://foreign',
          auxData: { frameId: 'root', type: 'isolated', isDefault: false },
        },
      },
    });
    await flush();
    const refused = async (objectId) => {
      const start = w.sent.length;
      const answer = await w.send(describe, { objectId }, session);
      assert.match(answer.error?.message ?? '', /^slicc: refused:/);
      assert.deepEqual(w.clients(start), []);
    };
    await refused('12.8.1');
    await refused('12.999.1');
    defer = true;
    const prior = w.request(describe, { objectId: '12.7.2' }, session);
    await flush();
    const sent = w.held.find((m) => m.id === prior.id);
    assert.equal(sent?.sessionId, session);
    w.emit({
      method: 'Runtime.executionContextDestroyed',
      sessionId: session,
      params: { executionContextId: 7, executionContextUniqueId: 'issued-parent-realm' },
    });
    await flush();
    w.release(sent, { result: { node: owner } });
    const late = await prior.answer;
    assert.match(late.error?.message ?? '', /^slicc: refused:/);
    assert.equal(late.result, undefined);
    await refused('12.7.2');
    w.hold(() => false);
    for (const m of [...w.held]) w.release(m, { error: unavailable });
  });
}

test('a pending aggregate reply and active cast cannot publish across the new child acquisition', {
  timeout: 6000,
}, async (t) => {
  const { w, session, check, begin, finish, gate, calls } = await setup(t);
  await check('Page.startScreencast', {}, session, true);
  const frames = () => w.delivered.filter((m) => m.method === 'Page.screencastFrame');
  const tick = () =>
    w.emit({
      method: 'Page.screencastFrame',
      sessionId: session,
      params: { sessionId: 1, metadata: { timestamp: 1 }, data: '' },
    });
  tick();
  await flush();
  assert.equal(frames().length, 1);
  let held;
  const [method, shape] = aggregate;
  gate({
    method,
    session,
    stop: (m) => {
      held = m;
    },
  });
  const read = w.request(method, shape, session);
  await flush();
  assert.equal(held?.id, read.id, 'already sent before the transition');
  gate(undefined);
  const child = await begin();
  tick();
  await flush();
  assert.equal(frames().length, 1);
  assert.ok(
    w.sent.some(
      (m) => m.id >= 2 ** 30 && m.method === 'Page.stopScreencast' && m.sessionId === session
    ),
    'private stop, not a caller send'
  );
  await finish(child);
  w.emit({ id: read.id, sessionId: session, result: { measurement: 'late ordinary reply' } });
  const answer = await read.answer;
  assert.equal(answer.error?.message, PROTECTED);
  assert.equal(answer.result, undefined);
  assert.equal(calls.filter((m) => m.id === read.id && m.sessionId === session).length, 1);
  tick();
  await flush();
  assert.equal(frames().length, 1, 'stopped cast was not silently restarted');
});

function detach(w, outer) {
  w.emit({
    method: 'Target.detachedFromTarget',
    sessionId: outer,
    params: { sessionId: 'original-child', targetId: 'kid' },
  });
}

async function replaceParent(w) {
  const page = w.targets.get('page');
  const nav = w.inner().navs.get('page');
  assert.ok(nav?.session && w.inner().navSessions.get(nav.session) === nav);
  page.tree.frame = { ...page.tree.frame, loaderId: 'next-parent' };
  page.dom = { nodeName: '#document', children: [] };
  w.emit({
    method: 'Page.frameNavigated',
    sessionId: nav.session,
    params: { frame: page.tree.frame },
  });
  await flush();
}

for (const route of ['extension', 'devtools', 'link']) {
  test(`same-key detach cannot retire a replacement on ${route}`, { timeout: 6000 }, async (t) => {
    const { w, session, sibling, check, begin, attach, contextRead } = await setup(
      t,
      undefined,
      route
    );
    const child = await begin();
    const original = w.held.find((m) => m.params?.targetId === 'kid');
    detach(w, session);
    attach(child, 'original-child');
    await flush();
    w.release(original, { result: { targetInfo: { ...child.info, url: childUrl } } });
    await flush();
    await check(...aggregate, session, false);
    detach(w, session);
    await flush();
    await check(...aggregate, session, false);
    w.emit({ method: 'Target.targetDestroyed', params: { targetId: 'kid' } });
    await flush();
    assert.ok(!w.inner().failedProof.has('kid') && !w.inner().proofNeeded.has('kid'));
    await check(...aggregate, session, route !== 'devtools');
    await contextRead();
    await check(...aggregate, sibling, true);
    await replaceParent(w);
    await check(...aggregate, session, true);
  });
}

const inventory = (root, ids, revision) => ({
  version: 2,
  revision,
  rootFrameId: root,
  rootLoaderId: 'outer-doc',
  localFrames: [root],
  frames: [
    { frameId: 0, parentFrameId: -1, kind: 'ordinary' },
    ...ids.map((_, i) => ({ frameId: i + 1, parentFrameId: 0, kind: 'ordinary' })),
  ],
  remoteOwners: ids.map((frameId) => ({ frameId, backendNodeId: 17 })),
});

for (const outcome of [
  'ordinary pre-detach mapping',
  'late root-only',
  'wrong parent',
  'partial',
  'older revision',
]) {
  test(`a prior private inventory cannot settle a same-key retirement: ${outcome}`, {
    timeout: 6000,
  }, async (t) => {
    let waiting = false,
      release,
      calls = 0;
    const reader = () => {
      calls++;
      if (!waiting) return inventory('root', ['kid'], 3);
      return new Promise((resolve) => {
        release = resolve;
      });
    };
    const { w, session, check, begin, attach } = await setup(t, reader);
    assert.ok(
      calls > 0 && w.inner().scopes.get('page').privatePlaced,
      'the independent ordinary reader actually answered'
    );
    const child = await begin();
    waiting = true;
    w.emit({
      method: 'Page.frameAttached',
      sessionId: session,
      params: { parentFrameId: 'root', frameId: 'kid' },
    });
    await flush();
    assert.ok(release, 'normal private placement read is already outstanding before detach');
    const before = calls;
    detach(w, session);
    attach(child, 'original-child');
    await flush();
    assert.equal(calls, before, 'no new retirement read on an uncorrelated key');
    const reply =
      outcome === 'partial'
        ? { version: 2, revision: 4 }
        : inventory(
            outcome === 'wrong parent' ? 'other' : 'root',
            outcome === 'ordinary pre-detach mapping' ? ['kid'] : [],
            outcome === 'older revision' ? 2 : 4
          );
    waiting = false;
    release(reply);
    await flush();
    await check(...aggregate, session, false);
    detach(w, session);
    await flush();
    await check(...aggregate, session, false);
  });
}

function aggregateCounts(g) {
  return {
    parents: g.aggregateParents.size,
    branches: g.aggregateBranches.size,
    memberships: [...g.aggregateBranches.values()].reduce((n, s) => n + s.size, 0),
    subjects: g.aggregateByChild.size,
    peers: [...g.aggregateByChild.values()].reduce((n, s) => n + s.size, 0),
    edges: [...g.aggregateParents.values()].reduce((n, p) => n + p.edges.size, 0),
    owners: [...g.aggregateParents.values()].reduce((n, p) => n + p.owners.size, 0),
  };
}

async function ordinaryChurn(t, count) {
  const { w, session, check } = await setup(t);
  const g = w.inner();
  const states = [],
    bound = [];
  const initial = aggregateCounts(g);
  async function append(id, parent, outer) {
    const f = parent === 'page' ? 'root' : parent;
    const child = w.target(
      id,
      'iframe',
      { ...plainFrame(id, f), loaderId: id + '-loader' },
      parent
    );
    child.info.parentFrameId = f;
    const sid = w.attached(id, outer);
    await flush();
    const entry = g.sessions.get(sid),
      edge = entry?.publishedAggregate;
    assert.ok(
      entry?.published &&
        edge &&
        !edge.required &&
        edge.target === id &&
        edge.parent === g.sessions.get(outer)
    );
    return { sid, id, outer, entry, edge, group: edge.group };
  }
  const retire = async (item) => {
    w.emit({
      method: 'Target.detachedFromTarget',
      sessionId: item.outer,
      params: { sessionId: item.sid, targetId: item.id },
    });
    await flush();
    assert.ok(item.edge.retired && !g.aggregateByChild.get(item.id)?.has(item.edge));
    bound.push(
      item.entry.acceptedAggregate === item.edge ||
        item.entry.publishedAggregate === item.edge ||
        item.edge.group === item.group
    );
  };
  for (let i = 0; i < count; i++) {
    const mid = await append('middle-' + i, 'page', session);
    const a = await append('leaf-a-' + i, mid.id, mid.sid);
    const b = await append('leaf-b-' + i, mid.id, mid.sid);
    assert.ok(
      a.group === b.group &&
        a.group !== mid.group &&
        g.aggregateBranches.get('page').has(a.group) &&
        g.aggregateBranches.get(mid.id).has(a.group)
    );
    await retire(a);
    assert.ok(
      g.aggregateParents.get(mid.id) === b.group && b.group.edges.get(b.edge.key) === b.edge
    );
    await retire(b);
    const nestedReleased =
      !g.aggregateParents.has(mid.id) &&
      !g.aggregateBranches.has(mid.id) &&
      !g.aggregateBranches.get('page')?.has(b.group);
    assert.ok(g.aggregateParents.get('page') === mid.group && mid.group.edges.has(mid.edge.key));
    await retire(mid);
    states.push({ nestedReleased, counts: aggregateCounts(g) });
    await check(...aggregate, session, true);
  }
  return { initial, states, bound };
}

test('ordinary child turnover releases its own empty group from the parent, ancestors and issued entries', {
  timeout: 6000,
}, async (t) => {
  const { initial, states, bound } = await ordinaryChurn(t, 3);
  for (const s of states) {
    assert.ok(s.nestedReleased);
    assert.deepEqual(s.counts, initial);
  }
  assert.ok(bound.every((retained) => !retained));
});

async function lastPhysicalOwner(t) {
  let available = false,
    reads = 0;
  const { w, session, check } = await setup(t, () => {
    reads++;
    return available ? inventory('root', ['kid'], 4) : undefined;
  });
  const g = w.inner(),
    group = g.aggregateParents.get('page'),
    scope = g.scopes.get('page');
  assert.ok(group?.owners.has(17) && !scope.privatePlaced && !group.edges.size);
  const ordinary = makeChild(w);
  ordinary.info.parentFrameId = 'root';
  w.hold((m) => m.method === 'Target.getTargetInfo' && m.params.targetId === 'kid');
  const issued = w.attached('kid', session);
  await flush();
  const pending = w.held.find((m) => m.params?.targetId === 'kid');
  assert.ok(pending && g.internal.has(pending.id));
  const event = (n) =>
    w.emit({
      method: 'LayerTree.layerPainted',
      sessionId: session,
      params: { layerId: String(n), clip: { x: 0, y: 0, width: 1, height: 1 } },
    });
  const delivered = (n) =>
    w.delivered.some(
      (m) =>
        m.method === 'LayerTree.layerPainted' &&
        m.sessionId === session &&
        m.params?.layerId === String(n)
    );
  event(31);
  w.emit({
    method: 'Target.detachedFromTarget',
    sessionId: session,
    params: { sessionId: issued, targetId: 'kid' },
  });
  assert.ok(!group.edges.size && group.owners.has(17) && g.aggregateParents.get('page') === group);
  available = true;
  const mark = reads;
  w.emit({
    method: 'Page.frameAttached',
    sessionId: session,
    params: { parentFrameId: 'root', frameId: 'kid' },
  });
  await flush();
  assert.ok(
    reads > mark &&
      scope.privatePlaced &&
      scope.privatePlacement.outcome === 'rooted' &&
      !group.owners.size &&
      !group.edges.size
  );
  const empty = aggregateCounts(g);
  const released = !g.aggregateParents.has('page') && !g.aggregateBranches.get('page')?.has(group);
  const next = w.target(
    'next-owner',
    'iframe',
    { ...plainFrame('next-owner', 'root'), loaderId: 'next-owner-doc' },
    'page'
  );
  w.attached(next.info.targetId, session);
  const replacement = g.aggregateParents.get('page');
  assert.ok(
    replacement && g.internal.has(pending.id),
    'the event is queued behind the original unanswered identity while the new group is registered'
  );
  w.hold(() => false);
  w.release(pending);
  event(32);
  await flush();
  assert.equal(
    delivered(31),
    false,
    'an event received under restriction is not released after the owner is verified'
  );
  assert.ok(delivered(32), 'a new ordinary event in the same parent session is delivered');
  await check(...aggregate, session, true);
  return { empty, released, different: group !== replacement };
}

test('the last verified physical owner releases an empty group without releasing a queued restricted event', {
  timeout: 6000,
}, async (t) => {
  const { empty, released, different } = await lastPhysicalOwner(t);
  assert.ok(released && different);
  assert.ok(
    Object.values(empty).every((n) => n === 0),
    JSON.stringify(empty)
  );
});

test('a fresh owner read without the retained remote owner releases it after removal', {
  timeout: 6000,
}, async (t) => {
  const { w, session, check } = await setup(t, () => undefined);
  const g = w.inner(),
    group = g.aggregateParents.get('page'),
    scope = g.scopes.get('page');
  assert.ok(group?.owners.has(17) && !scope.privatePlaced && !group.edges.size);
  await check(...aggregate, session, false);
  w.targets.get('page').dom.children = [];
  w.emit({
    method: 'Page.frameDetached',
    sessionId: session,
    params: { frameId: 'kid', reason: 'remove' },
  });
  await flush();
  assert.ok(
    scope.ownersReady &&
      !scope.remoteBackendOwners.size &&
      !group.owners.size &&
      !g.aggregateParents.has('page')
  );
  await check(...aggregate, session, true);
});

for (const lease of [false, true])
  test(`an unplaced remote owner ${lease ? 'admits a capture on a current frames lease' : 'refuses captures without the frames lease marker'}`, {
    timeout: 6000,
  }, async (t) => {
    let answer;
    const { w, session, check, calls, gate } = await setup(t, () => answer, 'extension', {
      lease,
    });
    const g = w.inner(),
      scope = g.scopes.get('page');
    assert.ok(g.aggregateParents.get('page')?.owners.has(17) && !scope.privatePlaced);
    await check(...aggregate, session, false);
    answer = {
      ...inventory('root', ['kid'], 9),
      frames: [
        { frameId: 0, parentFrameId: -1, kind: 'ordinary' },
        { frameId: 1, parentFrameId: 0, kind: 'protected' },
      ],
    };
    await check('Page.captureScreenshot', {}, session, false);
    answer = inventory('root', ['kid'], 9);
    const claim = { framesRevision: 9, rootLoaderId: 'outer-doc' };
    const start = calls.length,
      id = 9001;
    gate({ method: aggregate[0], session, reply: { result: ordinaryReply(aggregate[0]) } });
    g.guarded.send(
      JSON.stringify({
        id,
        method: aggregate[0],
        params: aggregate[1],
        sessionId: session,
        framesLease: { framesRevision: 1, rootLoaderId: 'forged' },
      })
    );
    for (let i = 0; i < 50 && !w.delivered.some((m) => m.id === id); i++) await flush();
    gate(undefined);
    const reply = w.delivered.find((m) => m.id === id);
    assert.ok(reply, 'the client capture was answered');
    assert.deepEqual(
      calls.slice(start).map((m) => m.framesLease),
      lease ? [claim] : [],
      'a client-supplied lease never reaches the wire'
    );
    assert.equal(reply.error?.message, lease ? undefined : PROTECTED);
    for (const [method, params] of [aggregate, ['Page.captureScreenshot', {}]]) {
      const mark = calls.length;
      await check(method, params, session, lease);
      assert.deepEqual(
        calls.slice(mark).map((m) => m.framesLease),
        lease ? [claim] : []
      );
    }
  });

test('releasing a nested ordinary group preserves a different group restricting the same ancestor', {
  timeout: 6000,
}, async (t) => {
  const f = await setup(t),
    { w, session, sibling, check, finish } = f,
    g = w.inner();
  const { child } = await attributedAcquisition(f);
  const pending = w.held.find(
    (m) => m.params?.targetId === 'kid' && m.method === 'Target.getTargetInfo'
  );
  w.release(pending, { error: { code: -32000, message: 'child identity unavailable' } });
  await flush();
  await finish(child);
  const blocker = g.aggregateParents.get('page');
  assert.ok(blocker?.edges.size && g.proofNeeded.has('kid'));
  const mid = w.target(
    'middle',
    'iframe',
    { ...plainFrame('middle', 'root'), loaderId: 'middle-doc' },
    'page'
  );
  const middle = w.attached(mid.info.targetId, session);
  await flush();
  w.target('leaf', 'iframe', { ...plainFrame('leaf', 'middle'), loaderId: 'leaf-doc' }, 'middle');
  const leaf = w.attached('leaf', middle);
  await flush();
  const nested = g.aggregateParents.get('middle');
  assert.ok(nested && nested !== blocker && g.aggregateBranches.get('page').has(nested));
  w.emit({
    method: 'Target.detachedFromTarget',
    sessionId: middle,
    params: { sessionId: leaf, targetId: 'leaf' },
  });
  await flush();
  assert.strictEqual(g.aggregateParents.get('page'), blocker);
  assert.ok(!g.aggregateParents.has('middle') && !g.aggregateBranches.has('middle'));
  assert.deepEqual([...g.aggregateBranches.get('page')], [blocker]);
  await check(...aggregate, session, false);
  await check(...aggregate, sibling, true);
});

test('destruction of an inactive acquisition clears its receipt even if the session entry remains', {
  timeout: 6000,
}, async (t) => {
  const { w, session } = await setup(t),
    g = w.inner(),
    kid = makeChild(w);
  const sid = w.attached(kid.info.targetId, session);
  await flush();
  const entry = g.sessions.get(sid),
    edge = entry?.publishedAggregate;
  assert.ok(
    entry?.published && edge && !edge.required && edge.group === g.aggregateParents.get('page')
  );
  w.emit({ method: 'Target.targetDestroyed', params: { targetId: kid.info.targetId } });
  await flush();
  assert.strictEqual(g.sessions.get(sid), entry, 'no child session detach was reported');
  assert.equal(entry.publishedAggregate, undefined);
  assert.equal(entry.acceptedAggregate, undefined);
  assert.equal(edge.group, undefined);
  assert.ok(!g.aggregateParents.size && !g.aggregateBranches.size && !g.aggregateByChild.size);
});

async function placedForRemoval(t, route, missingPageReceipt) {
  const fixture = await setup(t, undefined, route, { remoteOwner: true, missingPageReceipt });
  const { w, session, begin, finish, check } = fixture,
    guard = w.inner(),
    parent = guard.sessions.get(session),
    page = w.targets.get(parent.targetId);
  const host = guard.navs.get(parent.targetId),
    recipient = host?.session;
  assert.ok(
    parent.published &&
      recipient &&
      recipient !== session &&
      guard.navSessions.get(recipient) === host &&
      guard.privateSessions.has(recipient)
  );
  const owner = page.dom.children[0],
    parentFrame = page.tree.frame;
  const child = await begin(),
    id = child.info.targetId;
  const [read, ...rest] = w.held.filter(
    (m) => m.id >= 2 ** 30 && m.method === 'Target.getTargetInfo' && m.params.targetId === id
  );
  assert.ok(read && !rest.length);
  w.release(read, { error: { code: -32000, message: 'child not yet identified' } });
  await flush();
  const epoch = guard.proofEpoch.get(id);
  assert.ok(guard.failedProof.get(id) === 'unverified' && guard.proofNeeded.has(id));
  await finish(child);
  const notice = w.delivered.find(
    (m) =>
      m.method === 'Target.attachedToTarget' &&
      m.sessionId === session &&
      m.params.targetInfo?.targetId === id
  );
  const issued = notice?.params.sessionId,
    entry = guard.sessions.get(issued),
    nav = guard.navs.get(id);
  assert.ok(
    issued &&
      entry?.published &&
      entry.parent === session &&
      nav?.session &&
      nav.session !== issued &&
      guard.navSessions.get(nav.session) === nav
  );
  const edge = entry.publishedAggregate;
  assert.ok(edge?.required && !edge.placed && edge.parent === parent && edge.guardian === host);
  await check(...aggregate, session, false);
  w.emit({
    method: 'Page.frameNavigated',
    sessionId: nav.session,
    params: { frame: { ...child.tree.frame } },
  });
  await flush();
  const commit = guard.proofCommits.get(id),
    start = w.sent.length;
  assert.ok(
    commit &&
      commit.epoch === epoch &&
      commit.guardian === nav &&
      commit.loader === child.tree.frame.loaderId
  );
  await check('DOM.getDocument', { depth: 0, pierce: false }, issued, true);
  for (const sid of [issued, nav.session])
    assert.ok(
      w.sent
        .slice(start)
        .some((m) => m.id >= 2 ** 30 && m.method === 'Page.getFrameTree' && m.sessionId === sid)
    );
  assert.ok(
    edge.placed?.entry === entry &&
      edge.placed.nav === nav &&
      edge.placed.epoch === epoch &&
      edge.placed.doc.frameId === owner.frameId &&
      edge.placed.doc.loaderId === child.tree.frame.loaderId
  );
  const scope = guard.scopes.get(parent.targetId);
  if (route === 'extension') {
    assert.ok(scope.remoteBackendOwners.has(owner.backendNodeId));
    assert.equal(
      scope.remoteOwners.has(owner.frameId),
      false,
      'no private frame list joined this backend owner'
    );
  } else assert.ok(scope.remoteOwners.has(owner.frameId));
  assert.ok(
    w.sent.some((m) => m.id >= 2 ** 30 && m.method === 'Page.enable' && m.sessionId === recipient)
  );
  assert.equal(
    !!edge.placed.removal,
    route === 'devtools' && !missingPageReceipt,
    'a removal witness must already belong to this live placement'
  );
  await check(...aggregate, session, true);
  return {
    ...fixture,
    guard,
    parent,
    recipient,
    page,
    child,
    nav,
    issued,
    edge,
    owner,
    parentFrame,
  };
}

function removeOwner({ w, recipient, page, owner }) {
  page.dom.children = page.dom.children.filter((n) => n !== owner);
  w.emit({
    method: 'Page.frameDetached',
    sessionId: recipient,
    params: { frameId: owner.frameId, reason: 'remove' },
  });
}

async function afterOwnerRemoval(f, releasable) {
  const { edge, w, check, session, sibling } = f;
  const group = edge.group;
  removeOwner(f);
  await flush();
  assert.equal(group.edges.has(edge.key), !releasable);
  detach(w, session);
  await flush();
  await check('Page.captureScreenshot', {}, session, releasable);
  await check('Page.captureScreenshot', {}, sibling, true);
}

for (const recipient of ['browser', 'other page']) {
  test('a second iframe notice on the ' + recipient + ' cannot retire the original placement', {
    timeout: 10000,
  }, async (t) => {
    const f = await placedForRemoval(t, 'devtools');
    const { w, guard, child, sibling, edge } = f;
    const target = child.info.targetId;
    const alias = w.attached(target, recipient === 'browser' ? undefined : sibling);
    await flush();
    if (recipient === 'browser') {
      assert.ok(w.delivered.some((m) => m.params?.sessionId === alias && !m.sessionId));
      assert.equal(guard.removalKeys.get('session:' + alias), null);
    }
    assert.equal(guard.removalKeys.get('frame:' + target), null);
    assert.deepEqual([...guard.aggregateByChild.get(target)], [edge]);
    await afterOwnerRemoval(f, false);
  });
}

for (const change of ['public disable', 'private disable', 'child document opened']) {
  test('placed iframe subscription lifetime: ' + change, { timeout: 10000 }, async (t) => {
    const f = await placedForRemoval(t, 'devtools');
    const { guard, session, recipient, nav, edge, w, child } = f;
    const parent = edge.guardian;
    const witness = edge.placed.removal;
    const start = w.sent.length;
    if (change === 'public disable') {
      assert.deepEqual((await w.send('Page.disable', {}, session)).result, {});
      assert.equal(guard.pages.has(session), false);
      assert.equal(
        w.sent.slice(start).some((m) => m.method === 'Page.disable' && m.sessionId === recipient),
        false
      );
    } else if (change === 'private disable') {
      assert.deepEqual((await guard.call('Page.disable', {}, recipient)).result, {});
      const disabled = w.sent.slice(start).filter((m) => m.method === 'Page.disable');
      assert.equal(disabled.length, 1);
      assert.ok(disabled[0].id >= 2 ** 30 && disabled[0].sessionId === recipient);
      assert.ok(guard.pages.has(session));
    } else {
      w.emit({
        method: 'Page.documentOpened',
        sessionId: nav.session,
        params: { frame: { ...child.tree.frame } },
      });
      await flush();
    }
    assert.equal(parent.pageSubscription, change === 'private disable' ? undefined : witness.page);
    assert.equal(
      nav.pageSubscription,
      change === 'child document opened' ? undefined : witness.childPage
    );
    await afterOwnerRemoval(f, change === 'public disable');
  });
}

test('exhausting the removal identity table disables only physical retirement', {
  timeout: 15000,
}, async (t) => {
  const f = await placedForRemoval(t, 'devtools');
  const { w, guard, recipient, check, session } = f;
  const keys = guard.removalKeys;
  const initial = keys.size;
  assert.ok(initial > 0 && initial < 2048);
  const worker = w.target('ordinary-worker', 'worker', plainFrame('ordinary-worker'), 'page');
  for (let i = initial; i <= 2048; i++) {
    const sid = 'worker-visit-' + i;
    w.sessions.set(sid, worker.info.targetId);
    w.emit({
      method: 'Target.attachedToTarget',
      sessionId: recipient,
      params: { sessionId: sid, targetInfo: worker.info, waitingForDebugger: false },
    });
    if (i < 2048) assert.ok(guard.removalKeys === keys && keys.size === i + 1);
    w.emit({
      method: 'Target.detachedFromTarget',
      sessionId: recipient,
      params: { sessionId: sid, targetId: worker.info.targetId },
    });
    w.sessions.delete(sid);
    await flush();
  }
  assert.equal(keys.size, 2048);
  assert.equal(guard.removalKeys, undefined);
  await check('Page.captureScreenshot', {}, session, true);
  await afterOwnerRemoval(f, false);
});

test('closing during a removal-triggered cast stop does not consume the placement', {
  timeout: 10000,
}, async (t) => {
  const f = await placedForRemoval(t, 'devtools');
  const { w, guard, edge, check, session } = f;
  await check('Page.startScreencast', {}, session, true);
  const group = edge.group;
  const start = w.sent.length;
  w.hold((m) => {
    if (m.method === 'Page.stopScreencast' && m.sessionId === session) guard.guarded.close();
    return false;
  });
  removeOwner(f);
  await flush();
  const stops = w.sent.slice(start).filter((m) => m.method === 'Page.stopScreencast');
  assert.equal(stops.length, 1);
  assert.ok(stops[0].id >= 2 ** 30 && guard.closing && edge.retired);
  assert.strictEqual(group.edges.get(edge.key), edge);
});

for (const [label, route] of [
  ['guardian first', 'devtools'],
  ['pending reply and cast', 'devtools'],
  ['other entry', 'devtools'],
  ['pending alias', 'devtools'],
  ['wrong token', 'devtools'],
  ['session lost first', 'devtools'],
  ['public parent', 'devtools'],
  ['child guardian', 'devtools'],
  ['swap', 'devtools'],
  ['missing reason', 'devtools'],
  ['missing subscription', 'devtools'],
  ['replacement', 'devtools'],
  ['sibling still required', 'devtools'],
  ['unselected route', null],
  ['link', 'link'],
  ['extension', 'extension'],
]) {
  test('placed iframe removal: ' + label, { timeout: 10000 }, async (t) => {
    const {
      w,
      guard,
      session,
      sibling,
      check,
      contextRead,
      attach,
      gate,
      calls,
      child,
      edge,
      owner,
      page,
      parent,
      nav,
      recipient,
      issued,
      parentFrame,
    } = await placedForRemoval(t, route, label === 'missing subscription');
    const id = child.info.targetId,
      group = edge.group;
    const frameEvent = (sid, reason) =>
      w.emit({
        method: 'Page.frameDetached',
        sessionId: sid,
        params: {
          frameId: label === 'wrong token' ? 'not-that-frame' : owner.frameId,
          ...(reason && { reason }),
        },
      });
    let pending;
    const frames = () =>
      w.delivered.filter((m) => m.sessionId === session && m.method === 'Page.screencastFrame')
        .length;
    const tick = () =>
      w.emit({
        method: 'Page.screencastFrame',
        sessionId: session,
        params: { sessionId: 1, metadata: { timestamp: 1 }, data: '' },
      });
    if (label === 'pending reply and cast') {
      await check('Page.startScreencast', {}, session, true);
      tick();
      await flush();
      assert.equal(frames(), 1);
      let sent;
      gate({
        method: aggregate[0],
        session,
        stop: (m) => {
          sent = m;
        },
      });
      pending = w.request(...aggregate, session);
      await flush();
      assert.equal(sent?.id, pending.id);
      gate(undefined);
    }
    let pendingAlias;
    if (label === 'pending alias') {
      w.hold(
        (m) => m.id < 2 ** 30 && m.method === 'Target.attachToTarget' && m.params?.targetId === id
      );
      pendingAlias = w.request('Target.attachToTarget', { targetId: id, flatten: true });
      await flush();
      assert.ok(
        w.held.some((m) => m.id === pendingAlias.id),
        'a different attach has reached the wire and is unanswered'
      );
    }
    if (label === 'other entry') {
      const alias = await w.attach(id);
      assert.notEqual(alias, issued);
      assert.equal(guard.sessions.get(alias)?.targetId, id);
    }
    if (label === 'session lost first' || label === 'replacement') {
      detach(w, session);
      await flush();
      assert.ok(
        edge.retired && group.edges.get(edge.key) === edge && page.dom.children.includes(owner)
      );
      await check(...aggregate, session, false);
      if (label === 'replacement') {
        child.info.url = '';
        w.hold((m) => m.method === 'Target.getTargetInfo' && m.params.targetId === id);
        attach(child, issued);
        await flush();
        assert.ok(group.edges.get(edge.key) !== edge && group.edges.get(edge.key)?.required);
      }
    }
    if (label === 'swap' || label === 'missing reason') {
      frameEvent(recipient, label === 'swap' ? 'swap' : undefined);
      await flush();
      assert.strictEqual(group.edges.get(edge.key), edge, 'not a physical retirement');
    }
    if (label === 'sibling still required') {
      const next = w.target(
        'other-iframe',
        'iframe',
        { ...plainFrame('other-iframe', parentFrame.id), loaderId: 'other-inner' },
        parent.targetId
      );
      next.info.url = '';
      w.hold(
        (m) => m.method === 'Target.getTargetInfo' && m.params.targetId === next.info.targetId
      );
      attach(next, 'other-issued');
      await flush();
      assert.ok(
        [...group.edges.values()].some(
          (e) => e.target === next.info.targetId && e.required && !e.placed
        )
      );
    }
    page.dom.children = page.dom.children.filter((n) => n !== owner);
    frameEvent(
      label === 'public parent' ? session : label === 'child guardian' ? nav.session : recipient,
      'remove'
    );
    await flush();
    const gone = label === 'link' || label === 'extension';
    const consumed =
      gone ||
      label === 'guardian first' ||
      label === 'pending reply and cast' ||
      label === 'sibling still required';
    assert.equal(
      !group.edges.has(edge.key),
      consumed,
      'only an independently attributable live removal consumes the receipt'
    );
    if (label === 'sibling still required') frameEvent(recipient, 'remove');
    if (label !== 'replacement' && label !== 'session lost first') detach(w, session);
    await flush();
    assert.ok(
      guard.sessions.get(session) === parent &&
        page.tree.frame === parentFrame &&
        guard.scopes.get(parent.targetId)?.loader === parentFrame.loaderId
    );
    if (pending) {
      const stops = w.sent.filter(
        (m) => m.id >= 2 ** 30 && m.sessionId === session && m.method === 'Page.stopScreencast'
      );
      assert.equal(stops.length, 1);
      tick();
      w.emit({
        id: pending.id,
        sessionId: session,
        result: ordinaryReply(aggregate[0]),
      });
      const answer = await pending.answer;
      await flush();
      assert.equal(answer.error?.message, PROTECTED);
      assert.equal(answer.result, undefined);
      assert.equal(w.delivered.filter((m) => m.id === pending.id).length, 1);
      assert.equal(calls.filter((m) => m.id === pending.id).length, 1);
      assert.equal(frames(), 1);
    }
    await check(
      'Page.captureScreenshot',
      {},
      session,
      gone || label === 'guardian first' || !!pending
    );
    await contextRead();
    await check(...aggregate, sibling, true);
    w.hold(() => false);
    for (const m of [...w.held])
      w.release(m, { error: { code: -32000, message: 'child unavailable' } });
    if (pendingAlias) await pendingAlias.answer;
  });
}
