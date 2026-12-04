import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import { hold } from '../../src/seed/held.js';
import { errorFrame, flush, ordinary, protocol } from './guard-state-fixture.mjs';

for (const state of ['ordinary', 'held', 'held opener', 'private type']) {
  test(`target answer: ${state}`, { timeout: 5000 }, async (t) => {
    const wire = protocol(t);
    const { info } = wire.target(`answer-${state}`);
    const { targetId } = info;
    if (state === 'held opener') info.openerId = wire.target('answer-opener').info.targetId;
    wire.hold((message) => message.method === 'Target.getTargetInfo' && message.id < 2 ** 30);
    const { id, answer } = wire.request('Target.getTargetInfo', { targetId });
    await flush();
    const [pending] = wire.held;
    assert.equal(pending?.id, id, 'the target answer is pending');
    if (state === 'held') hold(targetId);
    if (state === 'held opener') hold(info.openerId);
    if (state === 'private type') info.type = 'browser_ui';
    wire.release(pending);
    assert.deepEqual(
      await answer,
      state === 'ordinary'
        ? { id, result: { targetInfo: info } }
        : { id, error: { code: -32000, message: PROTECTED } }
    );
  });
}

test('target list with an owner hold', { timeout: 5000 }, async (t) => {
  const wire = protocol(t);
  const first = wire.target('list-first').info;
  const second = wire.target('list-second').info;
  second.openerId = wire.target('list-opener').info.targetId;
  wire.hold(
    (message) =>
      message.method === 'Target.getTargets' || message.params?.targetId === second.openerId
  );
  const { id, answer } = wire.request('Target.getTargets');
  await flush();
  assert.equal(wire.held[0]?.id, id, 'the list is pending');
  wire.release(wire.held[0], { result: { targetInfos: [first, second] } });
  await flush();
  const [pending] = wire.held;
  assert.equal(pending?.params.targetId, second.openerId, 'the second entry is being checked');
  hold(first.targetId);
  wire.hold(() => false);
  wire.release(pending);
  assert.deepEqual(await answer, { id, result: { targetInfos: [second] } });
});

for (const method of ['Target.attachedToTarget', 'Target.targetInfoChanged']) {
  for (const held of [false, true]) {
    test(`${method} publication, owner hold ${held}`, { timeout: 5000 }, async (t) => {
      const wire = protocol(t);
      const targetId = `${method}-${held}`;
      const entry = wire.target(targetId);
      const attaching = method === 'Target.attachedToTarget';
      if (!attaching) {
        entry.info.openerId = wire.target(`opener-${targetId}`).info.targetId;
        await wire.attach(targetId);
        entry.tree.frame = { ...errorFrame(targetId), unreachableUrl: ordinary };
        entry.info.url = entry.tree.frame.url;
      }
      const session = `${attaching ? 'client' : 'guard'}-${targetId}`;
      wire.hold(
        (message) => message.method === 'Page.getFrameTree' && message.sessionId === session
      );
      if (attaching) wire.attached(targetId);
      else wire.emit({ method, params: { targetInfo: entry.info } });
      await flush();
      const [pending] = wire.held;
      assert.equal(pending?.sessionId, session, 'the frame check is pending');
      if (held) hold(targetId);
      wire.hold(() => false);
      wire.release(pending);
      await flush();
      assert.equal(
        wire.delivered.filter((message) => message.method === method).length,
        held ? 0 : 1
      );
    });
  }
}
