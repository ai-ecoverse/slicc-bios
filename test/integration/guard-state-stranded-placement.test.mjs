import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import {
  errorFrame,
  failed,
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-state-fixture.mjs';

async function owner(t) {
  const wire = protocol(t);
  const entry = wire.target('placed-recovery');
  const session = await wire.attach('placed-recovery');
  return { wire, entry, session };
}

async function error(state) {
  state.entry.tree.frame = { ...errorFrame('placed-recovery'), loaderId: 'failed' };
  state.entry.info.url = failed;
  state.wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-placed-recovery',
    params: { frame: state.entry.tree.frame },
  });
  state.wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: state.entry.info } });
  await flush();
}

test('an error document whose DOM owner is absent from the frame tree leaves its page drivable', async (t) => {
  const state = await owner(t);
  state.wire.hold((message) => {
    if (message.method !== 'DOM.getDocument' || message.sessionId !== 'guard-placed-recovery')
      return false;
    queueMicrotask(() =>
      state.wire.release(message, {
        result: {
          root: {
            nodeId: 1,
            nodeName: '#document',
            children: [
              {
                nodeId: 2,
                nodeName: 'IFRAME',
                frameId: 'unresolved-owner',
                attributes: ['src', ordinary],
              },
            ],
          },
        },
      })
    );
    return true;
  });
  await error(state);
  const sent = state.wire.sent.length;
  assert.equal((await state.wire.send('Page.reload', {}, state.session)).error, undefined);
  assert.equal(
    (await state.wire.send('Target.attachToTarget', { targetId: 'placed-recovery', flatten: true }))
      .error,
    undefined
  );
  assert.ok(state.wire.clients(sent).some((message) => message.method === 'Page.reload'));
});

test('a separately placed protected child is not listed or readable while its sealed parent remains recoverable', async (t) => {
  const state = await owner(t);
  const child = state.wire.target(
    'placed-child',
    'iframe',
    plainFrame('placed-child', 'placed-recovery')
  );
  state.wire.attached('placed-child', 'guard-placed-recovery');
  await flush();
  child.tree.frame = { ...child.tree.frame, securityOrigin: protectedOrigin };
  state.wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'client-placed-child',
    params: { frame: child.tree.frame },
  });
  await error(state);
  assert.equal(
    (await state.wire.send('Target.getTargetInfo', { targetId: 'placed-recovery' })).result
      .targetInfo.url,
    protectedOrigin
  );
  assert.equal(
    (await state.wire.send('Target.getTargetInfo', { targetId: 'placed-child' })).error?.message,
    PROTECTED
  );
  assert.equal((await state.wire.send('Page.stopLoading', {}, state.session)).error, undefined);
  assert.equal(
    (await state.wire.send('DOM.getDocument', {}, state.session)).error?.message,
    PROTECTED
  );
});

test('a fresh error loader is sealed, not live-protected because of its previous loader', async (t) => {
  const state = await owner(t);
  state.entry.tree.frame = {
    ...plainFrame('placed-recovery'),
    url: failed,
    loaderId: 'protected',
    securityOrigin: protectedOrigin,
  };
  state.wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-placed-recovery',
    params: { frame: state.entry.tree.frame },
  });
  state.entry.info.url = failed;
  assert.equal(
    (await state.wire.send('Target.closeTarget', { targetId: 'placed-recovery' })).error?.message,
    PROTECTED
  );
  await error(state);
  assert.equal(
    (await state.wire.send('Target.getTargets')).result.targetInfos[0]?.url,
    protectedOrigin
  );
  const fresh = await state.wire.attach('placed-recovery');
  assert.equal((await state.wire.send('DOM.getDocument', {}, fresh)).error?.message, PROTECTED);
  state.entry.tree.frame = { ...plainFrame('placed-recovery'), loaderId: 'ordinary' };
  state.entry.info.url = ordinary;
  state.wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-placed-recovery',
    params: { frame: state.entry.tree.frame },
  });
  state.wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: state.entry.info } });
  await flush();
  assert.equal(
    (await state.wire.send('Target.getTargetInfo', { targetId: 'placed-recovery' })).error,
    undefined
  );
});

test('an ordinary frame-tree answer alone does not prove a target-only protected hint is a recoverable error', async (t) => {
  const state = await owner(t);
  state.entry.info.url = failed;
  state.wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: state.entry.info } });
  await flush();
  const answer = await state.wire.send('Target.getTargetInfo', { targetId: 'placed-recovery' });
  assert.equal(answer.error?.message, PROTECTED);
  assert.equal(answer.result, undefined);
  assert.equal(
    (await state.wire.send('Page.navigate', { url: ordinary }, state.session)).error?.message,
    PROTECTED
  );
  assert.equal(
    (await state.wire.send('Runtime.evaluate', {}, state.session)).error?.message,
    PROTECTED
  );
});

test('stranded a superseded protected proof cannot relock an ordinary committed document', async (t) => {
  const state = await owner(t);
  await error(state);
  let captured = false;
  state.wire.hold((message) => {
    if (
      captured ||
      message.method !== 'Page.getFrameTree' ||
      message.sessionId !== 'guard-placed-recovery'
    )
      return false;
    captured = true;
    return true;
  });
  const attempt = state.wire.request('Target.activateTarget', { targetId: 'placed-recovery' });
  await flush();
  const proof = state.wire.held[0];
  assert.ok(proof);
  state.entry.tree.frame = { ...plainFrame('placed-recovery'), loaderId: 'ordinary' };
  state.entry.info.url = ordinary;
  state.wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-placed-recovery',
    params: { frame: state.entry.tree.frame },
  });
  state.wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: state.entry.info } });
  await flush();
  state.wire.release(proof, {
    result: {
      frameTree: {
        frame: {
          ...plainFrame('placed-recovery'),
          loaderId: 'failed',
          url: failed,
          securityOrigin: protectedOrigin,
        },
      },
    },
  });
  assert.equal((await attempt.answer).error?.message, PROTECTED);
  state.entry.info.url = failed;
  state.wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: state.entry.info } });
  await flush();
  const mismatch = await state.wire.send('Target.getTargetInfo', { targetId: 'placed-recovery' });
  assert.equal(
    mismatch.error?.message,
    PROTECTED,
    'the stale error proof must not certify a different current document'
  );
  state.entry.info.url = ordinary;
  state.wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: state.entry.info } });
  await flush();
  const recovered = await state.wire.send('Target.getTargetInfo', { targetId: 'placed-recovery' });
  assert.equal(recovered.result?.targetInfo.url, ordinary);
});
