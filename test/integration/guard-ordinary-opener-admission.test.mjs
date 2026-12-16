import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardProtected, PROTECTED, UNSEEN } from '../../src/seed/guard.js';
import { flush, ordinary, protocol } from './guard-ordering-fixture.mjs';

const requestId = 'ordinary-document';
const answer = 'Fetch.continueRequest';
const patterns = [{ resourceType: 'Document', urlPattern: '*', requestStage: 'Request' }];

async function offered(t) {
  const wire = protocol(t, (raw, own) =>
    guardProtected(raw, own, new Map(), { kind: 'extension', version: '7.21.0' })
  );
  const page = wire.target('document');
  const session = await wire.attach(page.info.targetId);
  const enabled = await wire.send('Fetch.enable', { patterns }, session);
  assert.equal(enabled.error, undefined);
  const pause = {
    method: 'Fetch.requestPaused',
    sessionId: session,
    params: {
      requestId,
      frameId: page.tree.frame.id,
      resourceType: 'Document',
      request: { url: ordinary, method: 'GET' },
    },
  };
  wire.emit(pause);
  await flush();
  assert.ok(
    wire.delivered.some(
      (m) =>
        m.method === pause.method && m.sessionId === session && m.params.requestId === requestId
    ),
    'the live helper session must first receive the ordinary Document pause'
  );
  const mark = wire.sent.length;
  const forwarded = () =>
    wire
      .clients(mark)
      .filter((m) => m.method === answer)
      .map((m) => m.sessionId);
  return { wire, session, page, forwarded };
}

test('only the offered session can continue the ordinary Document; an equal request number does not authorize another session', {
  timeout: 5000,
}, async (t) => {
  const { wire, session, page, forwarded } = await offered(t);
  const other = 'second-session';
  wire.sessions.set(other, page.info.targetId);
  wire.emit({
    method: 'Target.attachedToTarget',
    params: { sessionId: other, targetInfo: page.info, waitingForDebugger: false },
  });
  await flush();
  assert.equal((await wire.send('Fetch.enable', { patterns }, other)).error, undefined);
  assert.equal((await wire.send(answer, { requestId }, other)).error?.message, UNSEEN);
  assert.deepEqual(forwarded(), []);
  assert.equal((await wire.send(answer, { requestId }, session)).error, undefined);
  assert.deepEqual(forwarded(), [session]);
});

for (const state of ['current', 'unanswered', 'changed identity', 'new unknown opener'])
  test(`an offered Document continue with ${state} target metadata`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, session, page, forwarded } = await offered(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    wire.hold(
      (m) => m.method === 'Target.getTargetInfo' && m.params.targetId === page.info.targetId
    );
    const pending = wire.request(answer, { requestId }, session);
    await flush();
    const [probe] = wire.held;
    assert.equal(
      probe?.method,
      'Target.getTargetInfo',
      'the outstanding offer must not substitute for a live target lookup'
    );
    assert.deepEqual(forwarded(), []);
    wire.hold(() => false);
    if (state === 'unanswered') t.mock.timers.tick(1001);
    else {
      const targetInfo = { ...page.info, title: '', canAccessOpener: false };
      if (state === 'changed identity') targetInfo.targetId = 'different-target';
      if (state === 'new unknown opener') targetInfo.canAccessOpener = true;
      wire.release(probe, { result: { targetInfo } });
    }
    const reply = await pending.answer;
    assert.equal(reply.error?.message, state === 'current' ? undefined : PROTECTED);
    if (state === 'unanswered') {
      wire.release(probe);
      await flush();
    }
    assert.deepEqual(forwarded(), state === 'current' ? [session] : []);
  });
