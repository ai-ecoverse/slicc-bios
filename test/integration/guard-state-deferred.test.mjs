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

async function blocked(t, protect, before) {
  const wire = protocol(t, protect);
  const entry = wire.target('deferred');
  const session = await wire.attach('deferred');
  await wire.send('Page.enable', {}, session);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  before?.(wire);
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

test('a failed top stays sealed until its private blank is proved on the same session', async (t) => {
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
  assert.equal(wipes(wire).length, 1);
  const wipeMark = wire.sent.length;
  const pending = wire.request('Runtime.evaluate', {}, session);
  let answered = false;
  pending.answer.then(() => {
    answered = true;
  });
  await flush();
  assert.equal(answered, false);
  assert.equal(
    wire.clients(wipeMark).some((message) => message.method === 'Runtime.evaluate'),
    false
  );
  entry.tree.frame = {
    ...plainFrame('deferred'),
    url: BLANKED,
    securityOrigin: 'null',
    loaderId: 'deferred-blank-loader',
  };
  entry.info.url = BLANKED;
  entry.info.title = 'blocked';
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-deferred',
    params: { frame: entry.tree.frame },
  });
  await flush();
  for (let left = 500; left > 0; left -= 100) {
    t.mock.timers.tick(Math.min(100, left));
    await flush();
  }
  const answer = await pending.answer;
  assert.equal(answer.error, undefined);
  assert.equal(answered, true);
  assert.equal(
    wire.clients(wipeMark).some((message) => message.method === 'Runtime.evaluate'),
    true
  );
  assert.equal(entry.info.title, 'blocked');
  assert.equal(entry.tree.frame.securityOrigin, 'null');
  assert.equal((await wire.send('Target.getTargets')).result.targetInfos[0].url, BLANKED);
  assert.equal((await wire.send('Target.getTargets')).result.targetInfos[0].title, 'blocked');
  const destination = ordinary + '?explicit-recovery';
  const frame = { ...plainFrame('deferred'), url: destination, loaderId: 'ordinary-loader' };
  assert.equal((await wire.navigate(session, frame, 'recovered')).error, undefined);
  assert.equal(entry.tree.frame.loaderId, frame.loaderId);
  const markRead = wire.sent.length;
  assert.equal(
    (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error,
    undefined
  );
  assert.equal(wire.clients(markRead).filter((m) => m.method === 'Runtime.evaluate').length, 1);
  assert.equal((await wire.send('Target.getTargets')).result.targetInfos[0].url, destination);
  assert.equal(wipes(wire).length, 1);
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
      const answer =
        cancel === 'Page.navigate'
          ? await wire.navigate(session, { ...plainFrame('deferred'), loaderId: 'ordinary' })
          : await wire.send(
              cancel,
              cancel.startsWith('Target.')
                ? { targetId: 'deferred', flatten: true }
                : { url: ordinary },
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
  test(`the private blank still needs a confirmed replacement after ${action}`, async (t) => {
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
    assert.equal(wipes(wire).length, 1);
    const mark = wire.sent.length;
    const pending = wire.request('Runtime.evaluate', {}, session);
    await flush();
    t.mock.timers.tick(5000);
    await flush();
    assert.equal((await pending.answer).error?.message, PROTECTED);
    assert.ok(!wire.clients(mark).some((m) => m.method === 'Runtime.evaluate'));
    assert.equal(wipes(wire).length, 1);
  });
}

for (const outcome of ['refused', 'missing', 'wrong session', 'changed loader']) {
  test(`a blocked top remains sealed after one unsuccessful private blank proof: ${outcome}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, entry, session } = await blocked(t);
    const guardian = 'guard-deferred';
    const checks = [];
    wire.hold((message) => {
      if (message.method !== 'Page.getFrameTree' || message.sessionId !== guardian) return false;
      checks.push(message);
      return true;
    });
    t.mock.timers.tick(4999);
    await flush();
    assert.equal(checks.length, 0);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(checks.length, 1);
    assert.equal(wipes(wire).length, 0);
    const [check] = checks;
    if (outcome === 'missing') {
      t.mock.timers.tick(5000);
      await flush();
      wire.release(check, { result: { frameTree: entry.tree } });
    } else if (outcome === 'refused') {
      wire.release(check, { error: { code: -32000, message: 'fixture refused the tree' } });
    } else {
      wire.release(check, {
        sessionId: outcome === 'wrong session' ? session : guardian,
        result: {
          frameTree: {
            frame: {
              ...entry.tree.frame,
              loaderId: outcome === 'changed loader' ? 'replaced' : entry.tree.frame.loaderId,
            },
          },
        },
      });
    }
    await flush();
    t.mock.timers.tick(10000);
    await flush();
    assert.equal(checks.length, 1);
    assert.equal(wipes(wire).length, 0);
    const mark = wire.sent.length;
    assert.equal((await wire.send('Runtime.evaluate', {}, session)).error?.message, PROTECTED);
    assert.ok(!wire.clients(mark).some((m) => m.method === 'Runtime.evaluate'));
  });
}

test('an earlier fresh guardian tree consumes the blocked-root wake exactly once', {
  timeout: 5000,
}, async (t) => {
  const { wire, entry } = await blocked(t);
  const mark = wire.sent.length;
  entry.info.url = failed;
  await wire.send('Target.getTargetInfo', { targetId: 'deferred' });
  await flush();
  const proofs = () =>
    wire.sent
      .slice(mark)
      .filter((m) => m.method === 'Page.getFrameTree' && m.sessionId === 'guard-deferred');
  const checked = proofs().length;
  assert.ok(checked > 0);
  assert.equal(wipes(wire).length, 1);
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(proofs().length, checked);
  assert.equal(wipes(wire).length, 1);
});

for (const exit of ['navigation', 'close']) {
  test(`a fresh blank proof cannot act after ${exit} supersedes the wake`, {
    timeout: 5000,
  }, async (t) => {
    let connection;
    const { wire, entry, session } = await blocked(t, (raw, own) => {
      connection = guardProtected(raw, own);
      return connection;
    });
    const guardian = 'guard-deferred';
    wire.hold((m) => m.method === 'Page.getFrameTree' && m.sessionId === guardian);
    t.mock.timers.tick(5000);
    await flush();
    assert.equal(wire.held.length, 1);
    const [pending] = wire.held;
    const previous = { frame: { ...entry.tree.frame } };
    wire.hold(() => false);
    if (exit === 'close') connection.close();
    else {
      const destination = { ...plainFrame('deferred'), loaderId: 'replacement' };
      assert.equal((await wire.navigate(session, destination)).error, undefined);
    }
    wire.release(pending, { result: { frameTree: previous } });
    t.mock.timers.tick(10000);
    await flush();
    assert.equal(wipes(wire).length, 0);
  });
}

test('a blank commit alone does not release a read when the private navigation reply has another loader', {
  timeout: 5000,
}, async (t) => {
  const { wire, entry, session } = await blocked(t);
  wire.hold(
    (m) =>
      m.method === 'Page.navigate' && m.sessionId === 'guard-deferred' && m.params.url === BLANKED
  );
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(wire.held.length, 1);
  const [move] = wire.held;
  const mark = wire.sent.length;
  const pending = wire.request('Runtime.evaluate', {}, session);
  await flush();
  entry.tree = {
    frame: { id: 'deferred', url: BLANKED, loaderId: 'committed-blank', securityOrigin: 'null' },
  };
  entry.info.url = BLANKED;
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-deferred',
    params: { frame: entry.tree.frame },
  });
  wire.release(move, { result: { frameId: 'deferred', loaderId: 'another-loader' } });
  assert.equal((await pending.answer).error?.message, PROTECTED);
  assert.deepEqual(
    wire.clients(mark).filter((m) => m.method === 'Runtime.evaluate'),
    []
  );
  assert.equal(wipes(wire).length, 1);
});

for (const reply of ['refused', 'error loader']) {
  test(`a read during the private blank is refused and the blank is not retried: ${reply}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, entry, session } = await blocked(t);
    const blank = (m) =>
      m.method === 'Page.navigate' && m.sessionId === 'guard-deferred' && m.params.url === BLANKED;
    if (reply === 'refused') wire.hold(blank);
    t.mock.timers.tick(5000);
    await flush();
    assert.equal(wipes(wire).length, 1);
    const mark = wire.sent.length;
    const pending = wire.request('Runtime.evaluate', {}, session);
    await flush();
    if (reply === 'refused') {
      wire.hold(() => false);
      wire.release(wire.held[0], { error: { code: -32000, message: 'fixture refused the blank' } });
    } else {
      entry.tree = {
        frame: {
          id: 'deferred',
          url: BLANKED,
          loaderId: 'deferred-error-loader',
          securityOrigin: 'null',
        },
      };
      entry.info.url = BLANKED;
      wire.emit({
        method: 'Page.frameNavigated',
        sessionId: 'guard-deferred',
        params: { frame: entry.tree.frame },
      });
    }
    assert.equal((await pending.answer).error?.message, PROTECTED);
    assert.ok(!wire.clients(mark).some((m) => m.method === 'Runtime.evaluate'));
    t.mock.timers.tick(10000);
    await flush();
    assert.equal(wipes(wire).length, 1);
  });
}

const denials = (wire) => wire.sent.filter((m) => m.method === 'Fetch.failRequest');

for (const denial of [
  'missing',
  'refused',
  'late',
  'wrong session',
  'superseded',
  'reacknowledged',
]) {
  test(`a blocked top is blanked only after its own denial is acknowledged: ${denial}`, {
    timeout: 5000,
  }, async (t) => {
    const first = !denial.startsWith('super') && denial !== 'reacknowledged';
    const { wire, entry, session } = await blocked(t, undefined, (early) => {
      if (first) early.hold((m) => m.method === 'Fetch.failRequest');
    });
    if (!first) {
      assert.equal(wire.held.length, 0);
      wire.hold((m) => m.method === 'Fetch.failRequest');
      wire.emit({
        method: 'Fetch.requestPaused',
        sessionId: 'guard-deferred',
        params: {
          requestId: 'blocked-again',
          frameId: 'deferred',
          resourceType: 'Document',
          request: { url: failed },
        },
      });
      await flush();
    }
    assert.equal(wire.held.length, 1);
    assert.equal(denials(wire).length, first ? 1 : 2);
    const [ack] = wire.held;
    wire.hold(() => false);
    if (denial === 'refused' || denial === 'superseded')
      wire.release(ack, { error: { code: -32000, message: 'fixture refused the denial' } });
    if (denial === 'wrong session') wire.release(ack, { sessionId: session, result: {} });
    if (denial === 'reacknowledged') wire.release(ack, { result: {} });
    await flush();
    if (denial !== 'reacknowledged') {
      entry.info.url = failed;
      await wire.send('Target.getTargetInfo', { targetId: 'deferred' });
      await flush();
    }
    t.mock.timers.tick(4999);
    await flush();
    assert.equal(wipes(wire).length, 0);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(wipes(wire).length, denial === 'reacknowledged' ? 1 : 0);
    if (denial === 'late') wire.release(ack, { result: {} });
    await flush();
    t.mock.timers.tick(10000);
    await flush();
    assert.equal(wipes(wire).length, denial === 'reacknowledged' ? 1 : 0);
    if (denial === 'reacknowledged') return;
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
  assert.equal(
    (await wire.navigate(session, { ...plainFrame('deferred'), loaderId: 'ordinary-again' })).error,
    undefined
  );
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

test('deferred scrub on client close sends one proved private blank immediately and disarms its deadline', async (t) => {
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
  assert.equal(wipes(wire).length, 1);
  assert.equal(closed, 1);
  assert.equal(wire.delivered.length, before);
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(wipes(wire).length, 1);
  assert.equal(closed, 1);
});
