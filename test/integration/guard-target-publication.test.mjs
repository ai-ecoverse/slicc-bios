import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardProtected, PROTECTED, SIGNIN_HELD } from '../../src/seed/guard.js';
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
        : {
            id,
            error: { code: -32000, message: state === 'private type' ? PROTECTED : SIGNIN_HELD },
          }
    );
  });
}

test('target list with an owner hold', { timeout: 5000 }, async (t) => {
  const wire = protocol(t);
  const first = wire.target('list-first').info;
  const second = wire.target('list-second').info;
  second.openerId = wire.target('list-opener').info.targetId;
  const attached = await wire.attach(second.targetId);
  wire.hold(
    (m) =>
      m.method === 'Target.getTargets' || (m.id >= 2 ** 30 && m.method === 'Target.getTargetInfo')
  );
  const changed = () =>
    wire.emit({
      method: 'Page.frameStoppedLoading',
      sessionId: attached,
      params: { frameId: second.targetId },
    });
  const { id, answer } = wire.request('Target.getTargets');
  await flush();
  assert.equal(wire.held[0]?.id, id, 'the list is pending');
  wire.release(wire.held[0], { result: { targetInfos: [first, second] } });
  await flush();
  const lookup = (target) => {
    const pending = wire.held.find(
      (m) => m.method === 'Target.getTargetInfo' && m.params.targetId === target
    );
    assert.ok(
      pending,
      'expected a pending private lookup of ' +
        target +
        '; saw ' +
        wire.held.map((m) => m.params?.targetId)
    );
    return pending;
  };
  const firstSnapshot = lookup(first.targetId);
  const secondSnapshot = lookup(second.targetId);
  wire.release(firstSnapshot);
  await flush();
  changed();
  wire.release(secondSnapshot);
  await flush();
  const firstCheck = lookup(first.targetId);
  assert.notEqual(firstCheck.id, firstSnapshot.id, 'first entry is being rechecked');
  changed();
  wire.release(firstCheck);
  await flush();
  const pending = lookup(second.targetId);
  assert.notEqual(
    pending.id,
    secondSnapshot.id,
    'the second entry follows the completed first check'
  );
  assert.equal(
    wire.delivered.some((m) => m.id === id),
    false,
    'the list is still pending'
  );
  hold(first.targetId);
  wire.hold(() => false);
  wire.release(pending);
  assert.deepEqual(await answer, { id, result: { targetInfos: [second] } });
});

test('implicit root lookup keeps an ordinary browser target answer', {
  timeout: 5000,
}, async (t) => {
  const wire = protocol(t);
  const { info } = wire.target('browser-session-answer');
  wire.hold((m) => m.method === 'Target.getTargetInfo' && m.id < 2 ** 30);
  const { id, answer } = wire.request('Target.getTargetInfo', {});
  await flush();
  const [pending] = wire.held;
  assert.equal(pending?.id, id);
  wire.release(pending, { result: { targetInfo: info } });
  assert.deepEqual(await answer, { id, result: { targetInfo: info } });
});

for (const returned of ['same', 'different', 'unrelated held']) {
  test(`implicit target answer publishes only the current session target: ${returned}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = protocol(t);
    const info = wire.target('session-target').info;
    const other = wire.target('other-session-target').info;
    const sessionId = await wire.attach(info.targetId);
    wire.hold((m) => m.method === 'Target.getTargetInfo' && m.id < 2 ** 30);
    const { id, answer } = wire.request('Target.getTargetInfo', {}, sessionId);
    await flush();
    const [pending] = wire.held;
    assert.equal(pending?.id, id);
    if (returned === 'unrelated held') hold(other.targetId);
    wire.release(pending, { result: { targetInfo: returned === 'same' ? info : other } });
    assert.deepEqual(
      await answer,
      returned === 'same'
        ? { id, sessionId, result: { targetInfo: info } }
        : { id, sessionId, error: { code: -32000, message: PROTECTED } }
    );
  });
}

for (const reserved of [false, true]) {
  test(`tab answer rechecks the underlying page at publication: ${reserved}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = protocol(t, (raw, own) =>
      guardProtected(raw, own, new Map(), { kind: 'extension', version: '7.15.8' })
    );
    const { info: page } = wire.target('underlying-page');
    const { info: tab } = wire.target('tab-' + page.targetId, 'tab');
    const sessionId = wire.attached(tab.targetId);
    await flush();
    const first = await wire.send('Target.getTargetInfo', {}, sessionId);
    assert.deepEqual(first.result?.targetInfo, { ...tab, url: '', title: '' });
    wire.hold((m) => m.method === 'Target.getTargetInfo' && m.id < 2 ** 30);
    const { id, answer } = wire.request('Target.getTargetInfo', {}, sessionId);
    await flush();
    const [pending] = wire.held;
    assert.equal(pending?.id, id);
    if (reserved) hold(page.targetId);
    wire.release(pending);
    assert.deepEqual(
      await answer,
      reserved
        ? { id, sessionId, error: { code: -32000, message: SIGNIN_HELD } }
        : { id, sessionId, result: first.result }
    );
  });
}

for (const change of ['private type', 'held parent']) {
  test(`a stale ordinary target reply does not outlive its current ${change}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = protocol(t);
    const entry = wire.target('changed-' + change);
    const parent = wire.target('parent-' + change).info;
    const original = { ...entry.info };
    wire.hold((m) => m.method === 'Target.getTargetInfo' && m.id < 2 ** 30);
    const { id, answer } = wire.request('Target.getTargetInfo', { targetId: original.targetId });
    await flush();
    const [pending] = wire.held;
    assert.equal(pending?.id, id);
    entry.info =
      change === 'private type'
        ? { ...original, type: 'browser_ui' }
        : { ...original, parentId: parent.targetId };
    wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
    await flush();
    if (change === 'held parent') hold(parent.targetId);
    wire.release(pending, { result: { targetInfo: original } });
    assert.deepEqual(await answer, {
      id,
      error: { code: -32000, message: change === 'private type' ? PROTECTED : SIGNIN_HELD },
    });
  });
}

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
