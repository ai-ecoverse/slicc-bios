import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BLANKED } from '../../src/seed/guard.js';
import { hold } from '../../src/seed/held.js';
import { errorFrame, failed, flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';

async function wiped(t, id) {
  const wire = protocol(t);
  const entry = wire.target(id);
  const session = await wire.attach(id);
  assert.equal((await wire.send('Page.enable', {}, session)).error, undefined);
  assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
  entry.info.url = failed;
  wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: { ...entry.info } } });
  await flush();
  await flush();
  entry.tree = { frame: { ...errorFrame(id), loaderId: 'failed-loader' } };
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: `guard-${id}`,
    params: { frame: entry.tree.frame },
  });
  entry.info.url = BLANKED;
  entry.tree = { frame: { id, loaderId: 'blank-loader', url: BLANKED, securityOrigin: '://' } };
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: `guard-${id}`,
    params: { frame: entry.tree.frame },
  });
  wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: { ...entry.info } } });
  await flush();
  await flush();
  return { wire, entry, session };
}

const detached = (wire, session, mark = 0) =>
  wire.sent
    .slice(mark)
    .some(
      (message) =>
        message.method === 'Target.detachFromTarget' && message.params.sessionId === session
    );

for (const kind of ['live-protected', 'held-parent', 'lent-opener']) {
  test(`current own URL or explicit reservation decides a previously ordinary session: ${kind}`, {
    timeout: 5000,
  }, async (t) => {
    const id = `retained-${kind}`;
    const { wire, entry, session } = await wiped(t, id);
    const opener = wire.target(`${id}-opener`);
    opener.info.url = failed;
    if (kind === 'live-protected') entry.info.url = failed;
    if (kind === 'held-parent') {
      const parent = wire.target(`${id}-parent`);
      hold(parent.info.targetId);
      parent.info.url = 'about:blank';
      parent.info.openerId = opener.info.targetId;
      parent.info.canAccessOpener = true;
      entry.info.parentId = parent.info.targetId;
    }
    if (kind === 'lent-opener') {
      entry.info.openerId = opener.info.targetId;
      entry.info.canAccessOpener = true;
    }
    const mark = wire.sent.length;
    const answer = await wire.send('Runtime.evaluate', {}, session);
    const reserved = kind !== 'lent-opener';
    if (reserved) assert.match(answer.error?.message ?? '', /^slicc: refused:/);
    else assert.equal(answer.error, undefined);
    assert.equal(detached(wire, session, mark), reserved);
    assert.equal(
      wire.clients(mark).some((message) => message.method === 'Runtime.evaluate'),
      !reserved
    );
  });
}

for (const kind of [
  'stale-loader',
  'child',
  'private-error',
  'unanswered',
  'protected-during-proof',
]) {
  test(`recheck the current ordinary replacement without inheriting the old failed document: ${kind}`, {
    timeout: 5000,
  }, async (t) => {
    const id = `retained-proof-${kind}`;
    const { wire, entry, session } = await wiped(t, id);
    if (kind === 'stale-loader') entry.tree.frame.loaderId = 'uncommitted-loader';
    if (kind === 'child') entry.tree.childFrames = [{ frame: plainFrame(`${id}-child`, id) }];
    if (['private-error', 'unanswered', 'protected-during-proof'].includes(kind))
      wire.hold(
        (message) =>
          message.method === 'Page.getFrameTree' &&
          message.id >= 2 ** 30 &&
          [session, `guard-${id}`].includes(message.sessionId)
      );
    const mark = wire.sent.length;
    const started = Date.now();
    const request = wire.request('Runtime.evaluate', {}, session);
    if (kind === 'private-error') {
      await flush();
      wire.release(wire.held[0], {
        error: { code: -32000, message: 'synthetic blank proof failure' },
      });
    }
    if (kind === 'protected-during-proof') {
      await flush();
      const pending = wire.held[0];
      const before = structuredClone(entry.tree);
      entry.tree = {
        frame: {
          id,
          loaderId: 'protected-loader',
          url: failed,
          securityOrigin: new URL(failed).origin,
        },
      };
      wire.emit({
        method: 'Page.frameNavigated',
        sessionId: `guard-${id}`,
        params: { frame: entry.tree.frame },
      });
      wire.release(pending, { result: { frameTree: before } });
    }
    const answer = await request.answer;
    const ordinary = kind === 'stale-loader' || kind === 'child';
    if (ordinary) assert.equal(answer.error, undefined);
    else assert.match(answer.error?.message ?? '', /^slicc: refused:/);
    assert.ok(Date.now() - started < 2000);
    if (ordinary) assert.equal(detached(wire, session, mark), false);
    assert.equal(
      wire.clients(mark).some((message) => message.method === 'Runtime.evaluate'),
      ordinary
    );
  });
}

test('residual a kept caller is cut on a protected commit before any frame or content event', {
  timeout: 5000,
}, async (t) => {
  const { wire, entry, session } = await wiped(t, 'kept-commit');
  await wire.send('Page.enable', {}, session);
  await wire.send('Runtime.enable', {}, session);
  assert.equal((await wire.send('Runtime.evaluate', {}, session)).error, undefined);
  assert.equal(detached(wire, session), false);
  const sent = wire.sent.length;
  const received = wire.delivered.length;
  entry.info.url = failed;
  entry.tree = {
    frame: {
      id: 'kept-commit',
      loaderId: 'protected-loader',
      url: failed,
      securityOrigin: new URL(failed).origin,
    },
  };
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: session,
    params: { frame: entry.tree.frame },
  });
  wire.emit({
    method: 'Runtime.consoleAPICalled',
    sessionId: session,
    params: { type: 'log', args: [{ type: 'string', value: 'synthetic-protected-content' }] },
  });
  wire.emit({
    method: 'Page.frameStoppedLoading',
    sessionId: session,
    params: { frameId: 'kept-commit' },
  });
  await flush();
  await flush();
  assert.equal(detached(wire, session, sent), true);
  assert.equal(
    wire.delivered
      .slice(received)
      .some(
        (message) =>
          message.method?.startsWith('Page.frame') || message.method?.startsWith('Runtime.')
      ),
    false
  );
  assert.match(
    (await wire.send('Runtime.evaluate', {}, session)).error?.message ?? '',
    /^slicc: refused:/
  );
  assert.equal(
    wire.clients(sent).some((message) => message.method === 'Runtime.evaluate'),
    false
  );
});

for (const root of ['wiped', 'wiped-frame']) {
  test(`residual a guard-wiped caller retains its blank screenshot ${root}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = protocol(t);
    const entry = wire.target('wiped', 'page', plainFrame(root));
    const session = await wire.attach('wiped');
    entry.info.url = failed;
    wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: { ...entry.info } } });
    await flush();
    await flush();
    entry.tree = { frame: { ...errorFrame(root), loaderId: 'failed-loader' } };
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-wiped',
      params: { frame: entry.tree.frame },
    });
    await flush();
    assert.match(
      (await wire.send('Runtime.evaluate', {}, session)).error?.message ?? '',
      /^slicc: refused:/
    );
    entry.info.url = BLANKED;
    const replacement = { id: root, loaderId: 'blank-loader', url: BLANKED, securityOrigin: '://' };
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: session,
      params: { frame: replacement },
    });
    assert.match(
      (await wire.send('Page.captureScreenshot', {}, session)).error?.message ?? '',
      /^slicc: refused:/
    );
    entry.tree = { frame: replacement };
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-wiped',
      params: { frame: entry.tree.frame },
    });
    wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: { ...entry.info } } });
    await flush();
    await flush();
    const mark = wire.sent.length;
    const answer = await wire.send('Runtime.evaluate', {}, session);
    assert.equal(answer.error, undefined);
    assert.equal(
      wire.sent
        .slice(mark)
        .some((message) => message.method === 'Runtime.evaluate' && message.id < 2 ** 30),
      true
    );
    assert.equal(
      wire.sent
        .slice(mark)
        .some(
          (message) =>
            message.method === 'Target.detachFromTarget' && message.params.sessionId === session
        ),
      false
    );
    assert.equal((await wire.send('Page.captureScreenshot', {}, session)).error, undefined);
  });
}

test('a directly attached page keeps its session across an ordinary root replacement', {
  timeout: 5000,
}, async (t) => {
  const wire = protocol(t);
  const first = { ...plainFrame('direct-root'), loaderId: 'first-loader' };
  const page = wire.target('direct-page', 'page', first);
  const session = await wire.attach('direct-page');
  const mark = wire.sent.length;
  page.tree = { frame: { ...first, loaderId: 'next-loader' } };
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: session,
    params: { frame: page.tree.frame },
  });
  const answer = await wire.send('Runtime.evaluate', { expression: '1' }, session);
  assert.equal(answer.error, undefined);
  assert.ok(
    wire.clients(mark).some((m) => m.method === 'Runtime.evaluate' && m.sessionId === session)
  );
  assert.equal(detached(wire, session, mark), false);
});

test('a late blank frame tree cannot release a refused evaluation but a fresh evaluation can run', {
  timeout: 5000,
}, async (t) => {
  const id = 'late-blank-proof';
  const { wire, session } = await wiped(t, id);
  wire.hold(
    (m) =>
      m.method === 'Page.getFrameTree' &&
      m.id >= 2 ** 30 &&
      [session, `guard-${id}`].includes(m.sessionId)
  );
  const mark = wire.sent.length;
  const first = wire.request('Runtime.evaluate', { expression: '1' }, session);
  assert.match((await first.answer).error?.message ?? '', /^slicc: refused:/);
  assert.ok(wire.held.length > 0, 'the private frame tree is still outstanding');
  wire.hold(() => false);
  for (const pending of [...wire.held]) wire.release(pending);
  const next = wire.request('Runtime.evaluate', { expression: '2' }, session);
  assert.equal((await next.answer).error, undefined);
  assert.deepEqual(
    wire
      .clients(mark)
      .filter((m) => m.method === 'Runtime.evaluate' && m.sessionId === session)
      .map((m) => m.id),
    [next.id]
  );
});

test('residual an unshown attachment with protected fresh metadata is still detached', {
  timeout: 5000,
}, async (t) => {
  const wire = protocol(t);
  const entry = wire.target('unshown');
  const session = wire.attached('unshown');
  entry.info.url = failed;
  await flush();
  await flush();
  assert.ok(
    wire.sent.some(
      (message) =>
        message.method === 'Target.detachFromTarget' && message.params.sessionId === session
    )
  );
  assert.match(
    (await wire.send('Runtime.evaluate', {}, session)).error?.message ?? '',
    /^slicc: refused:/
  );
});
