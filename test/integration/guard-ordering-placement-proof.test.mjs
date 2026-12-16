import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  errorFrame,
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';

async function placed(t, loaders = false) {
  const wire = protocol(t);
  const root = wire.target('root', 'page', placementFrame('root', undefined, loaders));
  const session = await wire.attach('root');
  const frame = placementFrame('child', 'root', loaders);
  root.tree.childFrames = [{ frame }];
  const child = wire.target('child', 'iframe', frame, 'root');
  child.info.url = '';
  wire.sessions.set('placement-child', 'child');
  wire.emit({
    method: 'Target.attachedToTarget',
    sessionId: 'guard-root',
    params: { sessionId: 'placement-child', targetInfo: child.info, waitingForDebugger: false },
  });
  await flush();
  child.info.url = ordinary;
  wire.emit({ method: 'Page.frameNavigated', sessionId: 'placement-child', params: { frame } });
  await flush();
  return { wire, root, child, session };
}

for (const namespace of ['same', 'distinct']) {
  test(`residual a privately placed error child for a protected destination leaves its page drivable and refuses itself ${namespace}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = protocol(t);
    wire.target(`parent-${namespace}`);
    const session = await wire.attach(`parent-${namespace}`);
    const targetId = `error-target-${namespace}`;
    const frameId = namespace === 'same' ? targetId : `error-frame-${namespace}`;
    const child = wire.target(
      targetId,
      'iframe',
      errorFrame(frameId, `parent-${namespace}`),
      `parent-${namespace}`
    );
    child.info.url = '';
    const placement = `error-placement-${namespace}`;
    wire.sessions.set(placement, targetId);
    wire.emit({
      method: 'Target.attachedToTarget',
      sessionId: `guard-parent-${namespace}`,
      params: { sessionId: placement, targetInfo: child.info, waitingForDebugger: false },
    });
    await flush();
    await flush();
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: placement,
      params: { frame: child.tree.frame },
    });
    await flush();
    assert.equal(
      (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error,
      undefined
    );
    for (const method of ['DOM.getDocument', 'Page.captureScreenshot', 'Input.dispatchKeyEvent']) {
      const mark = wire.sent.length;
      assert.equal((await wire.send(method, {}, session)).error, undefined);
      assert.ok(wire.clients(mark).some((message) => message.method === method));
    }
    const mark = wire.sent.length;
    assert.match(
      (await wire.send('Runtime.evaluate', {}, placement)).error?.message ?? '',
      /^slicc: refused:/
    );
    assert.equal(
      wire.clients(mark).some((message) => message.method === 'Runtime.evaluate'),
      false
    );
  });
}

for (const method of ['Page.captureScreenshot', 'Page.startScreencast', 'DOM.getDocument']) {
  test(`residual an ordinary privately placed child preserves parent ${method}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, session } = await placed(t, true);
    const mark = wire.sent.length;
    assert.equal((await wire.send(method, {}, session)).error, undefined);
    assert.ok(wire.clients(mark).some((message) => message.method === method));
    assert.equal(
      wire.delivered.some((message) => message.params?.sessionId === 'placement-child'),
      false
    );
  });
}

test('residual a privately placed child that navigates to a protected document leaves parent content drivable and is itself unreachable', {
  timeout: 5000,
}, async (t) => {
  const { wire, child, session } = await placed(t);
  const frame = {
    ...child.tree.frame,
    url: `${protectedOrigin}/private`,
    securityOrigin: protectedOrigin,
  };
  child.tree = { frame };
  wire.emit({ method: 'Page.frameNavigated', sessionId: 'placement-child', params: { frame } });
  await flush();
  const mark = wire.sent.length;
  const answer = await wire.send('DOM.getDocument', {}, session);
  assert.equal(answer.error, undefined);
  assert.ok(
    wire
      .clients(mark)
      .some((message) => message.sessionId === session && message.method === 'DOM.getDocument')
  );
  assert.match(
    (await wire.send('Target.attachToTarget', { targetId: 'child', flatten: true })).error
      ?.message ?? '',
    /^slicc: refused:/
  );
  assert.equal(
    wire.delivered.some((message) => message.params?.sessionId === 'placement-child'),
    false
  );
});

test('residual a privately placed child on a protected document keeps parent pixels, input and MHTML refused', {
  timeout: 5000,
}, async (t) => {
  const { wire, child, session } = await placed(t);
  const frame = {
    ...child.tree.frame,
    url: `${protectedOrigin}/private`,
    securityOrigin: protectedOrigin,
  };
  child.tree = { frame };
  wire.emit({ method: 'Page.frameNavigated', sessionId: 'placement-child', params: { frame } });
  await flush();
  for (const method of [
    'Page.captureScreenshot',
    'Page.startScreencast',
    'Input.dispatchMouseEvent',
    'Page.captureSnapshot',
  ]) {
    const mark = wire.sent.length;
    const answer = await wire.send(method, { type: 'mousePressed', x: 1, y: 1 }, session);
    assert.match(answer.error?.message ?? '', /^slicc: refused:/);
    assert.equal(wire.clients(mark).some((message) => message.method === method), false);
  }
  const mark = wire.sent.length;
  assert.equal((await wire.send('DOM.getDocument', {}, session)).error, undefined);
  assert.ok(wire.clients(mark).some((message) => message.method === 'DOM.getDocument'));
});

for (const [method, refused] of [
  ['Page.captureScreenshot', true],
  ['Input.dispatchMouseEvent', true],
  ['DOM.getDocument', false],
]) {
  test(`residual a privately placed child turning protected in flight ${refused ? 'refuses' : 'keeps'} the parent ${method} at release`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, child, session } = await placed(t, true);
    wire.hold((message) => message.id < 2 ** 30 && message.method === method);
    const read = wire.request(method, { type: 'mouseMoved', x: 1, y: 1 }, session);
    const sent = () =>
      wire.held.find((message) => message.method === method && message.sessionId === session);
    let turns = 0;
    for (; turns < 200 && !sent(); turns += 1) await flush();
    const held = sent();
    assert.ok(held, `${method} did not reach the wire within ${turns} turns`);
    assert.equal(
      wire.delivered.some((message) => message.id === read.id),
      false
    );
    const frame = {
      ...child.tree.frame,
      url: `${protectedOrigin}/private`,
      securityOrigin: protectedOrigin,
    };
    child.tree = { frame };
    wire.emit({ method: 'Page.frameNavigated', sessionId: 'placement-child', params: { frame } });
    await flush();
    wire.hold(() => false);
    wire.release(held);
    const answer = await read.answer;
    if (refused) {
      assert.match(answer.error?.message ?? '', /^slicc: refused:/);
      assert.equal(answer.result, undefined);
    } else {
      assert.equal(answer.error, undefined);
      assert.ok(answer.result.root);
    }
  });
}

for (const outcome of ['malformed', 'metadata-error', 'tree-error', 'unanswered']) {
  test(`residual a privately placed child without a url keeps parent content ordinary despite a ${outcome} proof`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, child, session } = await placed(t);
    t.after(() => {
      wire.hold(() => false);
      for (const held of [...wire.held]) wire.release(held);
    });
    if (outcome === 'malformed') child.tree = { frame: { ...child.tree.frame, url: '' } };
    const method = outcome === 'metadata-error' ? 'Target.getTargetInfo' : 'Page.getFrameTree';
    if (['metadata-error', 'tree-error', 'unanswered'].includes(outcome)) {
      wire.hold(
        (message) =>
          message.id >= 2 ** 30 &&
          message.method === method &&
          (method === 'Target.getTargetInfo'
            ? message.params.targetId === 'child'
            : message.sessionId === 'placement-child')
      );
    }
    const mark = wire.sent.length;
    const started = Date.now();
    const answer = await wire.send('DOM.getDocument', {}, session);
    assert.equal(answer.error, undefined);
    assert.ok(answer.result.root);
    assert.ok(Date.now() - started < 2500);
    assert.equal(wire.held.length, 0);
    assert.ok(
      wire
        .clients(mark)
        .some((message) => message.sessionId === session && message.method === 'DOM.getDocument')
    );
  });
}

function placementFrame(id, parent, loaders) {
  return {
    ...plainFrame(id, parent),
    ...(loaders && { loaderId: parent ? 'inner-doc' : 'outer-doc' }),
  };
}

test('a reproofed composite request still waits for the outstanding parent placement', {
  timeout: 7000,
}, async (t) => {
  const { wire, session, root } = await placed(t, true);
  const g = wire.inner();
  const hold = (m) =>
    m.id >= 2 ** 30 && m.sessionId === 'guard-root' && m.method === 'DOM.getDocument';
  wire.hold(hold);
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-root',
    params: { frame: { ...root.tree.frame } },
  });
  await flush();
  const placement = wire.held.find(hold);
  assert.ok(placement && g.placementsPending.has('root'));
  const wait = t.mock.method(g, 'placed'),
    mark = wire.sent.length;
  const read = wire.request('Page.captureScreenshot', {}, session);
  await flush();
  assert.equal(wait.mock.callCount(), 1, 'the normal bounded placement wait is reached');
  assert.equal(wire.clients(mark).length, 0);
  assert.equal(
    wire.sent
      .slice(mark)
      .filter((m) => m.method === 'Page.getFrameTree' && m.sessionId === 'placement-child').length,
    1
  );
  wire.hold(() => false);
  wire.release(placement);
  const answer = await read.answer;
  assert.deepEqual(answer.result, { data: 'c3ludGhldGlj' });
  assert.equal(wire.clients(mark).filter((m) => m.id === read.id).length, 1);
});

test('a public child alias does not borrow the private placement proof', {
  timeout: 7000,
}, async (t) => {
  const { wire, session, child } = await placed(t, true);
  const alias = await wire.attach(child.info.targetId);
  assert.ok(alias !== 'placement-child' && wire.inner().published.has(alias));
  const start = wire.sent.length,
    reply = await wire.send('Page.captureScreenshot', {}, session);
  assert.match(reply.error?.message ?? '', /^slicc: refused:/);
  assert.deepEqual(wire.clients(start), []);
  assert.ok(
    !wire.sent.slice(start).some((m) => m.method === 'Page.enable' && m.sessionId === alias)
  );
});

test('a private placement proof belongs to its caller and a running cast loses it on replacement', {
  timeout: 7000,
}, async (t) => {
  const { wire, session, child } = await placed(t, true);
  await wire.send('Page.enable', {}, session);
  const pic = 'Page.captureScreenshot',
    startCast = 'Page.startScreencast',
    frameEvent = 'Page.screencastFrame';
  const tick = () =>
    wire.emit({
      method: frameEvent,
      sessionId: session,
      params: { sessionId: 1, metadata: { timestamp: 1 }, data: 'c3ludGhldGlj' },
    });
  const frames = () =>
    wire.delivered.filter((m) => m.method === frameEvent && m.sessionId === session).length;
  for (const method of [pic, startCast]) {
    const mark = wire.sent.length;
    const result = await wire.send(method, {}, session);
    assert.equal(result.error, undefined);
    assert.deepEqual(result.result, method === pic ? { data: 'c3ludGhldGlj' } : {});
    const beforeSend = wire.sent.slice(
      mark,
      wire.sent.findIndex((m) => m.id === result.id)
    );
    for (const name of ['Page.enable', 'Page.getFrameTree'])
      assert.equal(
        beforeSend.filter(
          (m) => m.id >= 2 ** 30 && m.method === name && m.sessionId === 'placement-child'
        ).length,
        1
      );
    assert.ok(
      beforeSend.some(
        (m) =>
          m.id >= 2 ** 30 && m.method === 'Target.getTargetInfo' && m.params.targetId === 'root'
      )
    );
    assert.equal(
      wire.sent
        .slice(mark)
        .filter((m) => m.method === 'Target.getTargetInfo' && m.params.targetId === 'child').length,
      1
    );
    assert.equal(wire.clients(mark).length, 1);
  }
  tick();
  await flush();
  assert.equal(frames(), 1);
  const mark = wire.sent.length;
  wire.hold((m) => m.method === pic && m.id < 2 ** 30);
  const pending = wire.request(pic, {}, session);
  await flush();
  const sent = wire.held.find((m) => m.id === pending.id);
  assert.ok(sent && wire.clients(mark).length === 1);
  assert.equal(
    wire.sent
      .slice(mark)
      .filter((m) => m.method === 'Target.getTargetInfo' && m.params.targetId === 'child').length,
    1
  );
  child.tree.frame = { ...child.tree.frame, loaderId: 'replaced' };
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'placement-child',
    params: { frame: child.tree.frame },
  });
  tick();
  await flush();
  wire.release(sent, { result: { data: 'c3ludGhldGlj' } });
  const answer = await pending.answer;
  assert.ok(answer.error && !answer.result);
  tick();
  await flush();
  assert.equal(frames(), 1, 'no queued or subsequent cast frame uses the lost proof');
  assert.equal(
    wire.sent
      .slice(mark)
      .filter(
        (m) => m.id >= 2 ** 30 && m.method === 'Page.stopScreencast' && m.sessionId === session
      ).length,
    1
  );
});

for (const reason of [
  'loaderless',
  'protected tree',
  'different loader',
  'retired',
  'timeout',
  'bad metadata',
  'tree error',
  'malformed tree',
]) {
  test('private placement cannot authorize a composite read: ' + reason, {
    timeout: 7000,
  }, async (t) => {
    const { wire, session, child } = await placed(t, reason !== 'loaderless');
    const target = 'child',
      side = 'placement-child';
    const g = wire.inner(),
      start = wire.sent.length;
    const isTree = (m) =>
      m.id >= 2 ** 30 && m.method === 'Page.getFrameTree' && m.sessionId === side;
    const isInfo = (m) =>
      m.id >= 2 ** 30 && m.method === 'Target.getTargetInfo' && m.params.targetId === target;
    wire.hold(reason === 'bad metadata' ? isInfo : isTree);
    const read = wire.request('Page.captureScreenshot', {}, session);
    if (reason !== 'loaderless') {
      await flush();
      const held = wire.held.find(reason === 'bad metadata' ? isInfo : isTree);
      assert.ok(held && g.internal.has(held.id), 'the exact private reproof is outstanding');
      assert.equal(wire.clients(start).length, 0);
      if (reason === 'retired')
        wire.emit({
          method: 'Target.detachedFromTarget',
          sessionId: 'guard-root',
          params: { sessionId: side, targetId: target },
        });
      if (reason !== 'timeout') {
        wire.hold(() => false);
        if (reason === 'bad metadata' || reason === 'tree error')
          wire.release(held, { error: { code: -32000, message: 'unavailable' } });
        else {
          const frame = { ...child.tree.frame };
          if (reason === 'protected tree')
            Object.assign(frame, {
              url: protectedOrigin + '/fixture',
              securityOrigin: protectedOrigin,
            });
          if (reason === 'different loader') frame.loaderId = 'replacement';
          if (reason === 'malformed tree') delete frame.securityOrigin;
          wire.release(held, { result: { frameTree: { frame } } });
        }
      }
    }
    const answer = await read.answer;
    assert.ok(answer.error && !answer.result, 'the caller gets a refusal, not image data');
    assert.equal(wire.clients(start).length, 0);
    assert.equal(
      wire.delivered.some((m) => m.params?.sessionId === side),
      false
    );
    wire.hold(() => false);
    for (const m of [...wire.held]) wire.release(m);
    await flush();
    assert.equal(
      wire.clients(start).length,
      0,
      'a late private answer cannot send the caller request'
    );
  });
}

const childPlacement = 'placement-child';
const privateRead = (method, target, session) => (m) =>
  m.id >= 2 ** 30 &&
  m.method === method &&
  m.params?.targetId === target &&
  m.sessionId === session;

for (const [kind, at, allowed] of [
  ['matching owner frame', 'child', true],
  ['different owner frame', 'child', false],
  ['different parent document', 'parent', false],
  ['enable reply from another recipient', 'enable', false],
]) {
  test('a private composite proof checks its wire receipts: ' + kind, {
    timeout: 7000,
  }, async (t) => {
    const { wire, session, root, child } = await placed(t, true);
    const byChild = privateRead('Target.getTargetInfo', 'child'),
      byParent = privateRead('Target.getTargetInfo', 'root');
    const enable = privateRead('Page.enable', undefined, childPlacement),
      tree = privateRead('Page.getFrameTree', undefined, childPlacement);
    const wanted = at === 'child' ? byChild : at === 'parent' ? byParent : enable;
    wire.hold(wanted);
    const mark = wire.sent.length;
    const read = wire.request('Page.captureScreenshot', {}, session);
    await flush();
    const pending = wire.held.filter(wanted);
    assert.equal(pending.length, 1, 'one pending private receipt: ' + at);
    assert.ok(wire.inner().internal.has(pending[0].id));
    assert.deepEqual(wire.clients(mark), []);
    const before = wire.sent.slice(mark);
    assert.equal(before.filter(byChild).length, 1);
    assert.equal(before.filter(byParent).length, at === 'child' ? 0 : 1);
    assert.equal(before.filter(enable).length, at === 'enable' ? 1 : 0);
    wire.hold(() => false);
    if (at === 'child')
      wire.release(pending[0], {
        result: {
          targetInfo: {
            ...child.info,
            parentFrameId: allowed ? root.tree.frame.id : 'different-frame',
          },
        },
      });
    else if (at === 'parent')
      wire.release(pending[0], {
        result: { targetInfo: { ...root.info, url: 'https://other.invalid/document' } },
      });
    else wire.release(pending[0], { sessionId: session, result: {} });
    const reply = await read.answer;
    const sent = wire.sent.slice(mark);
    assert.equal(sent.filter(byChild).length, 1, 'no second reproof');
    assert.equal(
      sent.filter(tree).length,
      allowed ? 1 : 0,
      'only the real private child may supply the tree'
    );
    if (allowed) {
      assert.equal(reply.error, undefined);
      assert.deepEqual(reply.result, { data: 'c3ludGhldGlj' });
      assert.deepEqual(wire.clients(mark), [
        { id: read.id, sessionId: session, method: 'Page.captureScreenshot', params: {} },
      ]);
    } else {
      assert.match(reply.error?.message ?? '', /^slicc: refused:/);
      assert.equal(reply.result, undefined);
      assert.deepEqual(wire.clients(mark), []);
    }
  });
}

test('a pending public acquisition is not a private-only child', { timeout: 7000 }, async (t) => {
  const { wire, session } = await placed(t, true);
  wire.hold(
    (m) => m.id < 2 ** 30 && m.method === 'Target.attachToTarget' && m.params.targetId === 'child'
  );
  const alias = wire.request('Target.attachToTarget', { targetId: 'child', flatten: true });
  await flush();
  const pending = wire.held.find((m) => m.id === alias.id);
  assert.ok(pending && !wire.inner().sessions.has('client-child'));
  const mark = wire.sent.length;
  const capture = await wire.send('Page.captureScreenshot', {}, session);
  assert.match(capture.error?.message ?? '', /^slicc: refused:/);
  assert.equal(capture.result, undefined);
  assert.deepEqual(wire.clients(mark), []);
  assert.equal(
    wire.sent.slice(mark).filter(privateRead('Page.enable', undefined, childPlacement)).length,
    0
  );
  wire.hold(() => false);
  wire.release(pending, { error: { code: -32000, message: 'fixture cancelled attach' } });
  assert.ok((await alias.answer).error);
});

test('stopping an admitted private cast ends frame delivery and the next cast proves its own child', {
  timeout: 7000,
}, async (t) => {
  const { wire, session, child } = await placed(t, true);
  assert.deepEqual((await wire.send('Page.enable', {}, session)).result, {});
  const frames = () =>
    wire.delivered.filter((m) => m.sessionId === session && m.method === 'Page.screencastFrame')
      .length;
  const tick = () =>
    wire.emit({
      method: 'Page.screencastFrame',
      sessionId: session,
      params: { sessionId: 1, metadata: { timestamp: 1 }, data: 'c3ludGhldGlj' },
    });
  const first = await wire.send('Page.startScreencast', {}, session);
  assert.deepEqual(first.result, {});
  tick();
  await flush();
  assert.equal(frames(), 1);
  const g = wire.inner();
  assert.ok(g.privateCompositeCasts.has(session));
  const mark = wire.sent.length,
    stopped = await wire.send('Page.stopScreencast', {}, session);
  assert.deepEqual(stopped.result, {});
  assert.deepEqual(wire.clients(mark), [
    { id: stopped.id, sessionId: session, method: 'Page.stopScreencast', params: {} },
  ]);
  assert.ok(!g.casts.has(session) && !g.privateCompositeCasts.has(session));
  tick();
  await flush();
  assert.equal(frames(), 1);
  const after = wire.sent.length;
  const tree = privateRead('Page.getFrameTree', undefined, childPlacement);
  wire.hold(tree);
  const next = wire.request('Page.startScreencast', {}, session);
  await flush();
  const proof = wire.held.find(tree);
  assert.ok(proof);
  assert.deepEqual(wire.clients(after), []);
  wire.hold(() => false);
  wire.release(proof, {
    result: { frameTree: { frame: { ...child.tree.frame, loaderId: 'replaced' } } },
  });
  assert.match((await next.answer).error?.message ?? '', /^slicc: refused:/);
  assert.deepEqual(wire.clients(after), []);
  tick();
  await flush();
  assert.equal(frames(), 1);
});
