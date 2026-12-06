import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED, UNANSWERED, UNGUARDED } from '../../src/seed/guard.js';
import { protocol as ordering } from './guard-ordering-fixture.mjs';
import { recoveryProtocol } from './guard-recovery-fixture.mjs';
import { flush, ordinary, plainFrame, protocol } from './guard-state-fixture.mjs';

const PRIVATE = 2 ** 30;
for (const via of ['explicit', 'auto', 'listing', 'discovery event']) {
  test(`a backend refusal expires on a verified ordinary reload via ${via}`, async (t) => {
    const wire = protocol(t);
    const id = `reload-${via}`;
    const entry = wire.target(id, 'page', { ...plainFrame(id), loaderId: 'refused' });
    const attach = () => wire.send('Target.attachToTarget', { targetId: id, flatten: true });
    wire.hold((message) => {
      if (message.method !== 'Fetch.enable') return false;
      queueMicrotask(() => wire.release(message, { error: { code: -32000, message: PROTECTED } }));
      return true;
    });
    assert.equal((await attach()).error?.message, UNGUARDED);
    wire.hold(() => false);
    assert.equal((await attach()).error?.message, UNGUARDED);
    if (via === 'listing')
      assert.deepEqual((await wire.send('Target.getTargets')).result.targetInfos, []);
    entry.tree.frame.loaderId = 'ordinary-reload';
    const mark = wire.sent.length;
    let session;
    if (via === 'auto') {
      wire.hold((m) => m.method === 'Fetch.enable');
      session = wire.attached(id);
      await flush();
      const arm = wire.held.find((m) => m.method === 'Fetch.enable');
      assert.ok(arm);
      const resumes = () =>
        wire.sent
          .slice(mark)
          .filter((m) => m.method === 'Runtime.runIfWaitingForDebugger' && m.sessionId === session);
      assert.deepEqual(resumes(), []);
      wire.release(arm);
      await flush();
      assert.equal(resumes().length, 1);
      assert.ok(
        wire.delivered.some(
          (m) => m.method === 'Target.attachedToTarget' && m.params.sessionId === session
        )
      );
    } else {
      if (via === 'listing')
        assert.deepEqual(
          (await wire.send('Target.getTargets')).result.targetInfos.map((t) => t.targetId),
          [id]
        );
      if (via === 'discovery event') {
        wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
        await flush();
        assert.ok(
          wire.delivered.some(
            (m) => m.method === 'Target.targetInfoChanged' && m.params.targetInfo.targetId === id
          )
        );
      }
      if (via !== 'explicit')
        assert.ok(
          wire.sent.slice(mark).some((m) => m.id >= PRIVATE && m.method === 'Page.getFrameTree')
        );
      const attached = await attach();
      assert.equal(attached.error, undefined);
      session = attached.result.sessionId;
    }
    assert.ok(wire.sent.slice(mark).some((m) => m.id >= PRIVATE && m.method === 'Fetch.enable'));
    assert.equal(
      (await wire.send('Runtime.evaluate', { expression: '1' }, session)).error,
      undefined
    );
  });
}

for (const duringReconnect of [false, true]) {
  test(`a verified BFCache return restores the original ordinary loader ${duringReconnect ? 'offline' : 'after reconnect'}`, async (t) => {
    const w = recoveryProtocol(t);
    const id = 'returning';
    const entry = w.target(id);
    const original = structuredClone(entry.tree.frame);
    const first = await w.connect();
    const initial = await first.attach(id);
    assert.equal((await first.send('Runtime.evaluate', {}, initial)).error, undefined);
    w.blocked(id);
    await flush();
    assert.equal((await first.send('Runtime.evaluate', {}, initial)).error?.message, PROTECTED);
    first.close();
    await flush();
    const restore = () =>
      w.commit(id, original.url, { loader: original.loaderId, type: 'BackForwardCacheRestore' });
    if (duringReconnect) restore();
    const next = await w.connect();
    const session = await next.attach(id);
    if (!duringReconnect) {
      delete entry.tree.frame.unreachableUrl;
      assert.equal((await next.send('DOM.getDocument', {}, session)).error?.message, PROTECTED);
      restore();
      await flush();
    }
    assert.equal(
      (await next.send('Runtime.evaluate', {}, session)).result?.result.value,
      `${ordinary} recovered`
    );
    assert.equal((await next.send('DOM.getDocument', {}, session)).error, undefined);
  });
}

for (const moved of [false, true])
  test(`a reload during guardian release waits for detach and rechecks the destination: moved ${moved}`, async (t) => {
    const targetId = `handoff-1997-${moved}`;
    const frame = { ...plainFrame(targetId), loaderId: 'known-ordinary' };
    const old = ordering(t);
    old.target(targetId, 'page', frame);
    await old.attach(targetId);
    const p = ordering(t);
    p.distinctSessions();
    const entry = p.target(targetId, 'page', frame);
    const stuck = (m) => m.id >= PRIVATE && ['Page.enable', 'Page.getFrameTree'].includes(m.method);
    p.hold((m) => stuck(m) || m.method === 'Target.detachFromTarget');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const attaching = p.send('Target.attachToTarget', { targetId, flatten: true });
    await flush();
    assert.ok(p.held.some(stuck));
    t.mock.timers.tick(10001);
    await flush();
    const detach = p.held.find((m) => m.method === 'Target.detachFromTarget');
    assert.ok(detach);
    const mark = p.sent.length;
    const reload = p.send('Page.reload', { targetId });
    await flush();
    assert.ok(!p.sent.slice(mark).some((m) => m.method === 'Page.reload'));
    if (moved) entry.info.url = 'https://vault.sliccy.ai/';
    p.release(detach);
    assert.equal((await attaching).error?.message, UNANSWERED);
    p.hold(() => false);
    const answer = await reload;
    const calls = p.sent.slice(mark).filter((m) => m.method === 'Page.reload');
    if (moved) {
      assert.equal(answer.error?.message, PROTECTED);
      assert.deepEqual(calls, []);
      return;
    }
    assert.equal(answer.error, undefined);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].id >= PRIVATE);
    assert.notEqual(calls[0].sessionId, detach.params.sessionId);
    assert.equal(calls[0].params.loaderId, frame.loaderId);
  });
