import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BLANKED, PROTECTED } from '../../src/seed/guard.js';
import {
  errorFrame,
  failed,
  flush,
  guardProtected,
  ordinary,
  plainFrame,
  protocol,
} from './guard-state-fixture.mjs';

async function blocked(t, protect) {
  const wire = protocol(t, protect);
  const entry = wire.target('deferred');
  const session = await wire.attach('deferred');
  await wire.send('Page.enable', {}, session);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  wire.emit({
    method: 'Fetch.requestPaused',
    sessionId: 'guard-deferred',
    params: {
      requestId: 'blocked',
      frameId: 'deferred',
      resourceType: 'Document',
      request: { url: failed },
    },
  });
  await flush();
  entry.tree.frame = { ...errorFrame('deferred'), loaderId: 'deferred-error-loader' };
  entry.info.url = entry.tree.frame.url;
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-deferred',
    params: { frame: entry.tree.frame },
  });
  wire.emit({
    method: 'Page.frameStoppedLoading',
    sessionId: 'guard-deferred',
    params: { frameId: 'deferred' },
  });
  await flush();
  return { wire, entry, session };
}

const wipes = (wire) =>
  wire.sent.filter(
    (message) => message.method === 'Page.navigate' && message.params.url === BLANKED
  );

test('a sealed top stays in place after five seconds and only a fresh command can read its ordinary replacement', async (t) => {
  const { wire, entry, session } = await blocked(t);
  assert.equal(wipes(wire).length, 0);
  for (const method of ['Runtime.evaluate', 'DOM.getDocument', 'Page.captureScreenshot'])
    assert.equal((await wire.send(method, {}, session)).error?.message, PROTECTED);
  const mark = wire.delivered.length;
  wire.emit({
    method: 'DOM.childNodeInserted',
    sessionId: session,
    params: { node: { nodeValue: 'private body' } },
  });
  wire.emit({
    method: 'Page.screencastFrame',
    sessionId: session,
    params: { data: 'private shot' },
  });
  await flush();
  assert.equal(
    wire.delivered
      .slice(mark)
      .some((message) =>
        ['DOM.childNodeInserted', 'Page.screencastFrame'].includes(message.method)
      ),
    false
  );
  t.mock.timers.tick(4999);
  await flush();
  assert.equal(wipes(wire).length, 0);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(wipes(wire).length, 0);
  const markRead = wire.sent.length;
  assert.equal(
    (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error?.message,
    PROTECTED
  );
  assert.ok(!wire.clients(markRead).some((m) => m.method === 'Runtime.evaluate'));
  const destination = ordinary + '?explicit-recovery';
  assert.equal((await wire.send('Page.navigate', { url: destination }, session)).error, undefined);
  entry.tree.frame = { ...plainFrame('deferred'), url: destination, loaderId: 'ordinary-loader' };
  entry.info.url = destination;
  entry.info.title = 'recovered';
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-deferred',
    params: { frame: entry.tree.frame },
  });
  await flush();
  assert.equal(
    (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error,
    undefined
  );
  assert.equal(
    wire.clients(markRead).filter((m) => m.method === 'Runtime.evaluate').length,
    1,
    'only the new ordinary read forwards'
  );
  assert.equal((await wire.send('Target.getTargets')).result.targetInfos[0].url, destination);
  assert.equal(wipes(wire).length, 0);
});

for (const cancel of [
  'main commit',
  'different ordinary error commit',
  'Page.navigate',
  'Page.reload',
  'Target.closeTarget',
]) {
  test(`a retained error is not wiped after ${cancel}`, async (t) => {
    const { wire, entry, session } = await blocked(t);
    if (cancel.includes('commit')) {
      const frame =
        cancel === 'different ordinary error commit'
          ? {
              ...errorFrame('deferred'),
              loaderId: 'different-error-loader',
              unreachableUrl: ordinary,
            }
          : plainFrame('deferred');
      entry.tree.frame = frame;
      entry.info.url = frame.url;
      wire.emit({ method: 'Page.frameNavigated', sessionId: 'guard-deferred', params: { frame } });
    } else {
      const answer = await wire.send(
        cancel,
        cancel.startsWith('Target.') ? { targetId: 'deferred', flatten: true } : { url: ordinary },
        cancel.startsWith('Target.') ? undefined : session
      );
      assert.equal(answer.error, undefined);
      entry.tree.frame = plainFrame('deferred');
      entry.info.url = ordinary;
    }
    await flush();
    t.mock.timers.tick(10000);
    await flush();
    assert.equal(wipes(wire).length, 0);
  });
}

for (const action of [
  'guardian duplicate',
  'client duplicate',
  'unknown duplicate',
  'child commit',
  'Page.getNavigationHistory',
  'Page.enable',
  'Page.disable',
  'Page.stopLoading',
  'Target.getTargetInfo',
  'Target.getTargets',
  'Target.attachToTarget',
  'Target.activateTarget',
]) {
  test(`the seal survives ${action} without a private wipe while the main error document remains`, async (t) => {
    const { wire, entry, session } = await blocked(t);
    if (action.includes('duplicate') || action === 'child commit') {
      const frame =
        action === 'child commit'
          ? plainFrame('child', 'deferred')
          : {
              ...entry.tree.frame,
              ...(action === 'unknown duplicate' ? { loaderId: undefined } : {}),
            };
      wire.emit({
        method: 'Page.frameNavigated',
        sessionId: action === 'client duplicate' ? session : 'guard-deferred',
        params: { frame },
      });
    } else {
      const browser = action.startsWith('Target.');
      const answer = await wire.send(
        action,
        browser ? { targetId: 'deferred', flatten: true } : {},
        browser ? undefined : session
      );
      assert.equal(answer.error, undefined);
    }
    await flush();
    t.mock.timers.tick(5000);
    await flush();
    assert.equal(wipes(wire).length, 0);
    const mark = wire.sent.length;
    assert.equal((await wire.send('Runtime.evaluate', {}, session)).error?.message, PROTECTED);
    assert.ok(!wire.clients(mark).some((m) => m.method === 'Runtime.evaluate'));
  });
}

test('stopping an active navigation does not wipe or unseal the top-level error', async (t) => {
  const { wire, session } = await blocked(t);
  wire.emit({
    method: 'Page.frameStartedNavigating',
    sessionId: 'guard-deferred',
    params: {
      frameId: 'deferred',
      url: ordinary,
      loaderId: 'away-loader',
      navigationType: 'differentDocument',
    },
  });
  assert.equal((await wire.send('Page.stopLoading', {}, session)).error, undefined);
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(wipes(wire).length, 0);
  assert.equal((await wire.send('Runtime.evaluate', {}, session)).error?.message, PROTECTED);
});

test('a failed stop does not wipe or unseal the current error', async (t) => {
  const { wire, session } = await blocked(t);
  wire.emit({
    method: 'Page.frameStartedNavigating',
    sessionId: 'guard-deferred',
    params: {
      frameId: 'deferred',
      url: ordinary,
      loaderId: 'away-loader',
      navigationType: 'differentDocument',
    },
  });
  wire.hold((message) => {
    if (message.method !== 'Page.stopLoading' || message.id >= 2 ** 30) return false;
    queueMicrotask(() =>
      wire.release(message, { error: { code: -32000, message: 'load could not stop' } })
    );
    return true;
  });
  assert.equal(
    (await wire.send('Page.stopLoading', {}, session)).error?.message,
    'load could not stop'
  );
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(wipes(wire).length, 0);
  assert.equal((await wire.send('DOM.getDocument', {}, session)).error?.message, PROTECTED);
});

test('a delayed private metadata recheck cannot wipe or re-seal a newer ordinary document', async (t) => {
  const { wire, entry, session } = await blocked(t);
  wire.hold(
    (message) => message.method === 'Page.getFrameTree' && message.sessionId === 'guard-deferred'
  );
  entry.info.url = failed;
  const checking = wire.request('Target.getTargetInfo', { targetId: 'deferred' });
  await flush();
  const expiry = wire.held[0];
  assert.ok(expiry);
  wire.hold(() => false);
  assert.equal((await wire.send('Page.navigate', { url: ordinary }, session)).error, undefined);
  entry.tree.frame = { ...plainFrame('deferred'), loaderId: 'ordinary-again' };
  entry.info.url = ordinary;
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-deferred',
    params: { frame: entry.tree.frame },
  });
  wire.release(expiry, {
    result: {
      frameTree: { frame: { ...errorFrame('deferred'), loaderId: 'deferred-error-loader' } },
    },
  });
  await checking.answer;
  await flush();
  assert.equal(wipes(wire).length, 0);
  assert.equal((await wire.send('DOM.getDocument', {}, session)).error, undefined);
});

test('closing a sealed top-level session neither starts a private wipe nor schedules one after close', async (t) => {
  let connection;
  let closed = 0;
  const { wire } = await blocked(t, (raw, own) => {
    raw.close = () => {
      closed += 1;
    };
    connection = guardProtected(raw, own);
    return connection;
  });
  const before = wire.delivered.length;
  connection.close();
  connection.close();
  await flush();
  assert.equal(wipes(wire).length, 0);
  assert.equal(closed, 1);
  assert.equal(wire.delivered.length, before);
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(wipes(wire).length, 0);
  assert.equal(closed, 1);
});
