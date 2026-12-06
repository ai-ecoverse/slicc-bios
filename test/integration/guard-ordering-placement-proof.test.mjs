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

async function placed(t) {
  const wire = protocol(t);
  const root = wire.target('root');
  const session = await wire.attach('root');
  const frame = plainFrame('child', 'root');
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
    const { wire, session } = await placed(t);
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
