import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import {
  failed,
  flush,
  ordinary,
  protectedOrigin,
  recoveryProtocol,
} from './guard-recovery-fixture.mjs';

function gate(t) {
  let release, requested;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  const seen = new Promise((resolve) => {
    requested = resolve;
  });
  t.after(release);
  return { ready, seen, release, requested };
}

for (const outcome of [
  'owned error',
  'owned ordinary',
  'owned refusal',
  'client refusal',
  'client deadline',
  'guardian deadline',
  'guardian detached',
]) {
  test(`close settles only checks started before detach and preserves only positive document evidence: ${outcome}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = recoveryProtocol(t),
      id = 'close-handoff';
    const entry = wire.target(id);
    const ordinaryTree = structuredClone(entry.tree);
    const client = await wire.connect(),
      session = await client.attach(id);
    assert.equal((await client.send('Page.enable', {}, session)).error, undefined);
    const owner = wire.calls.find((c) => c.method === 'Fetch.enable')?.sessionId;
    assert.ok(owner);
    const caller = gate(t),
      guardian = gate(t);
    const errorTree = {
      frame: {
        ...ordinaryTree.frame,
        loaderId: 'close-error',
        url: 'chrome-error://chromewebdata/',
        securityOrigin: '://',
        unreachableUrl: failed,
      },
    };
    const owned = !outcome.startsWith('client');
    wire.trees(async (current, reader) => {
      if (reader === session) {
        caller.requested();
        await caller.ready;
        if (outcome === 'client refusal') throw new Error('client tree unavailable');
        return ordinaryTree;
      }
      if (reader === owner && owned) {
        guardian.requested();
        await guardian.ready;
        if (outcome === 'owned refusal') throw new Error('owned tree unavailable');
        return outcome === 'owned ordinary' ? ordinaryTree : errorTree;
      }
      return current.tree;
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    void client.send('Runtime.evaluate', { expression: '1' }, session);
    await caller.seen;
    assert.equal(
      (await client.send('Target.detachFromTarget', { sessionId: session })).error,
      undefined
    );
    entry.info = { ...entry.info, url: failed };
    if (owned) {
      void client.send('Target.getTargetInfo', { targetId: id });
      await guardian.seen;
    }
    const mark = wire.calls.length,
      delivered = client.delivered.length;
    const detachCount = () =>
      wire.calls
        .slice(mark)
        .filter((c) => c.method === 'Target.detachFromTarget' && c.params.sessionId === owner)
        .length;
    client.close();
    await flush();
    assert.equal(detachCount(), 0, 'a previously issued check is still pending');
    if (outcome === 'guardian detached')
      wire.emit({ method: 'Target.detachedFromTarget', params: { sessionId: owner } });
    if (outcome !== 'client deadline') caller.release();
    if (outcome.includes('deadline')) {
      t.mock.timers.tick(5000);
      await flush();
      assert.equal(
        detachCount(),
        1,
        'a non-answer cannot hold the closing connection beyond five seconds'
      );
    }
    caller.release();
    guardian.release();
    await flush();
    await flush();
    assert.equal(detachCount(), 1, 'the predecessor releases its private session exactly once');
    assert.equal(client.delivered.length, delivered, 'no late client messages');
    assert.ok(
      !wire.calls.slice(mark).some((c) => c.method === 'Page.getFrameTree'),
      'close does not start a new verification or private wipe'
    );
    const { unreachableUrl, ...partial } = errorTree.frame;
    assert.equal(unreachableUrl, failed);
    entry.tree = { frame: partial };
    const next = await wire.connect();
    const info = await next.send('Target.getTargetInfo', { targetId: id });
    if (outcome !== 'owned error') {
      assert.equal(
        info.error?.message,
        PROTECTED,
        'a failed, missing, ordinary or detached proof cannot certify the claimed failed destination'
      );
      assert.equal(info.result, undefined);
      return;
    }
    assert.equal(info.result?.targetInfo.url, protectedOrigin);
    const recovered = await next.attach(id);
    assert.equal((await next.send('Runtime.evaluate', {}, recovered)).error?.message, PROTECTED);
    const destination = ordinary + '?after=handoff';
    assert.equal(
      (await next.send('Page.navigate', { url: destination }, recovered)).error,
      undefined
    );
    assert.equal(
      (await next.send('Runtime.evaluate', {}, recovered)).result.result.value,
      destination + ' recovered'
    );
    assert.equal(
      (await next.send('Accessibility.getFullAXTree', {}, recovered)).result.nodes[0].name.value,
      'recovered'
    );
  });
}
