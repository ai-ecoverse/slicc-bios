import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import {
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';

async function firstTree(t, id, tree) {
  const wire = protocol(t);
  const entry = wire.target(id);
  wire.hold(
    (message) => message.method === 'Page.getFrameTree' && message.sessionId === `client-${id}`
  );
  const attachment = wire.request('Target.attachToTarget', { targetId: id, flatten: true });
  await flush();
  await flush();
  const pending = wire.held.find((message) => message.sessionId === `client-${id}`);
  assert.ok(pending, 'the caller attachment reaches an independent frame-tree check');
  entry.tree = tree;
  wire.hold(() => false);
  wire.release(pending);
  return { wire, entry, attachment };
}

test('a blank without protected origin evidence is attachable before an ordinary commit', {
  timeout: 5000,
}, async (t) => {
  const id = 'startup-about-empty';
  const { wire, entry, attachment } = await firstTree(t, id, {
    frame: { id, url: 'about:blank', securityOrigin: '', loaderId: 'initial-about' },
  });
  const answer = await attachment.answer;
  assert.equal(answer.error, undefined);
  const session = answer.result.sessionId;
  assert.equal(
    (await wire.send('Page.getFrameTree', {}, session)).result?.frameTree.frame.url,
    'about:blank'
  );
  entry.tree = { frame: { ...plainFrame(id), loaderId: 'ordinary-startup' } };
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: `guard-${id}`,
    params: { frame: entry.tree.frame },
  });
  const tree = await wire.send('Page.getFrameTree', {}, session);
  assert.equal(tree.error, undefined);
  assert.equal(tree.result.frameTree.frame.url, ordinary);
  assert.equal(
    (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error,
    undefined
  );
  assert.equal(
    wire.sent.some((message) => message.method === 'Target.detachFromTarget'),
    false
  );
});

for (const state of ['never settled', 'protected origin', 'child about blank']) {
  test(`initial blank admission uses its own origin: ${state}`, { timeout: 5000 }, async (t) => {
    const id = `startup-closed-${state}`;
    const initial = {
      id,
      url: 'about:blank',
      securityOrigin: state === 'protected origin' ? protectedOrigin : '',
      loaderId: 'unsettled-about',
    };
    const tree =
      state === 'child about blank'
        ? {
            frame: { ...plainFrame(id), loaderId: 'ordinary-parent' },
            childFrames: [{ frame: { ...initial, id: `${id}-child`, parentId: id } }],
          }
        : { frame: initial };
    const started = Date.now();
    const { wire, attachment } = await firstTree(t, id, tree);
    const answer = await attachment.answer;
    assert.ok(Date.now() - started < 2000);
    const attempts = wire.sent.filter(
      (message) => message.method === 'Page.getFrameTree' && message.sessionId === `client-${id}`
    ).length;
    assert.ok(attempts >= 1 && attempts <= (state === 'never settled' ? 25 : 1));
    const sent = wire.sent.length;
    const session = `client-${id}`;
    const read = await wire.send('Runtime.evaluate', { expression: 'document.title' }, session);
    if (state === 'protected origin') {
      assert.equal(answer.error?.message, PROTECTED);
      assert.equal(answer.result, undefined);
      assert.ok(read.error);
      assert.deepEqual(wire.clients(sent), []);
    } else {
      assert.equal(answer.result?.sessionId, session, JSON.stringify(answer));
      assert.equal(read.result?.result.value, 'synthetic-content');
    }
  });
}
