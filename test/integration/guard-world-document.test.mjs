import assert from 'node:assert/strict';
import test from 'node:test';
import { flush, ordinary, plainFrame, protocol } from './guard-ordering-fixture.mjs';

async function editor(t, loaderId) {
  const wire = protocol(t);
  const target = 'editor-tab';
  const root = { ...plainFrame(target), loaderId: 'parent' };
  const page = wire.target(target, 'page', root);
  const frame = { ...plainFrame('editor', target), loaderId };
  page.tree.childFrames = [{ frame }];
  const sessionId = await wire.attach(target);
  await wire.send('Runtime.enable', {}, sessionId);
  const context = {
    id: 71,
    uniqueId: 'editor-world',
    origin: new URL(ordinary).origin,
    auxData: { frameId: frame.id, isDefault: true, type: 'default' },
  };
  const announce = (uniqueId) =>
    wire.emit({
      method: 'Runtime.executionContextCreated',
      sessionId,
      params: { context: { ...context, uniqueId } },
    });
  announce(context.uniqueId);
  await flush();
  return { wire, target, frame, sessionId, context, announce };
}

test('a known selector without a document loader cannot authorize an explicit read', {
  timeout: 5000,
}, async (t) => {
  const { wire, sessionId, context } = await editor(t);
  const mark = wire.sent.length;
  for (const selector of [{ contextId: context.id }, { uniqueContextId: context.uniqueId }]) {
    const answer = await wire.send('Runtime.evaluate', { expression: '1', ...selector }, sessionId);
    assert.match(answer.error?.message ?? '', /^slicc: refused:/, JSON.stringify(answer));
    assert.equal(
      wire.clients(mark).some((m) => m.id === answer.id),
      false
    );
  }
  assert.equal(
    (await wire.send('Runtime.evaluate', { expression: '1' }, sessionId)).error,
    undefined
  );
});

test('a fresh frame tree changes the selector document even without a navigation event', {
  timeout: 5000,
}, async (t) => {
  const { wire, sessionId, frame, context } = await editor(t, 'tree-first');
  const params = { expression: '1', uniqueContextId: context.uniqueId };
  assert.equal((await wire.send('Runtime.evaluate', params, sessionId)).error, undefined);
  frame.loaderId = 'tree-second';
  assert.equal((await wire.send('Page.getFrameTree', {}, sessionId)).error, undefined);
  const mark = wire.sent.length;
  const answer = await wire.send('Runtime.evaluate', params, sessionId);
  assert.match(answer.error?.message ?? '', /^slicc: refused:/, JSON.stringify(answer));
  assert.equal(
    wire.clients(mark).some((m) => m.id === answer.id),
    false
  );
});

for (const change of ['loader', 'destruction']) {
  test(`a selector reply from before ${change} does not belong to the new ordinary world`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, sessionId, frame, context, target, announce } = await editor(t, 'first-editor');
    wire.hold((m) => m.id < 2 ** 30 && m.method === 'Runtime.evaluate');
    const read = wire.request(
      'Runtime.evaluate',
      { expression: '1', contextId: context.id },
      sessionId
    );
    await flush();
    const sent = wire.held.find((m) => m.id === read.id && m.sessionId === sessionId);
    assert.ok(sent, `ordinary read not forwarded: ${JSON.stringify(wire.clients())}`);
    wire.hold(() => false);
    if (change === 'loader') {
      frame.loaderId = 'next-editor';
      wire.emit({ method: 'Page.frameNavigated', sessionId: `guard-${target}`, params: { frame } });
    } else {
      wire.emit({
        method: 'Runtime.executionContextDestroyed',
        sessionId,
        params: { executionContextId: context.id, executionContextUniqueId: context.uniqueId },
      });
    }
    announce('replacement-world');
    await flush();
    wire.release(sent, { result: { result: { type: 'number', value: 1 } } });
    const late = await read.answer;
    assert.match(late.error?.message ?? '', /^slicc: refused:/, JSON.stringify(late));
    const current = await wire.send(
      'Runtime.evaluate',
      { expression: '2', contextId: context.id },
      sessionId
    );
    assert.equal(current.error, undefined, JSON.stringify(current));
  });
}
