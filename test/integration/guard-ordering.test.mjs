import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorFrame, failed, flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';

const refusal = (answer) => {
  assert.match(answer.error?.message ?? '', /^slicc: refused:/);
  assert.equal(answer.result, undefined);
};

for (const order of ['client', 'guard']) {
  test(`ordering A ${order}`, { timeout: 5000 }, async (t) => {
    const wire = protocol(t);
    const page = wire.target('a');
    const session = await wire.attach('a');
    wire.hold((message) => message.id < 2 ** 30 && message.method === 'Page.captureScreenshot');
    const shot = wire.request('Page.captureScreenshot', {}, session);
    await flush();
    const pending = wire.held.find((message) => message.id === shot.id);
    const frame = errorFrame('a');
    page.tree = { frame };
    const mark = wire.sent.length;
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: order === 'client' ? session : 'guard-a',
      params: { frame, type: 'BackForwardCacheRestore' },
    });
    const read = wire.send('Runtime.evaluate', { expression: 'document.title' }, session);
    wire.release(pending);
    const answers = await Promise.all([read, shot.answer]);
    await flush();
    const forwarded = wire.clients(mark);
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: order === 'client' ? 'guard-a' : session,
      params: { frame, type: 'BackForwardCacheRestore' },
    });
    assert.deepEqual(forwarded, [], 'the protocol forwarded no client command');
    answers.forEach(refusal);
  });
}

test('ordering B attach', { timeout: 5000 }, async (t) => {
  const wire = protocol(t);
  const parent = wire.target('parent');
  const session = await wire.attach('parent');
  wire.hold(
    (message) =>
      (message.id < 2 ** 30 && message.method === 'Page.captureScreenshot') ||
      (message.sessionId === 'guard-child' && message.method === 'Page.getFrameTree')
  );
  const shot = wire.request('Page.captureScreenshot', {}, session);
  await flush();
  const pending = wire.held.find((message) => message.id === shot.id);
  const frame = errorFrame('child', 'parent');
  wire.target('child', 'iframe', frame, 'parent');
  parent.tree.childFrames = [{ frame }];
  const child = wire.attached('child', session);
  const mark = wire.sent.length;
  const early = wire.send('Runtime.evaluate', { expression: 'document.title' }, child);
  await flush();
  const reads = [
    early,
    wire.send('Runtime.evaluate', { expression: 'document.title' }, child),
    wire.send('Runtime.evaluate', { expression: 'loadTimeData' }, child),
    wire.send('DOM.getDocument', {}, child),
    wire.send('DOM.getOuterHTML', { nodeId: 1 }, child),
  ];
  await flush();
  wire.hold(() => false);
  const probe = wire.held.find((message) => message.method === 'Page.getFrameTree');
  if (probe) wire.release(probe);
  wire.release(pending);
  const answers = await Promise.all([...reads, shot.answer]);
  const forwarded = wire.clients(mark);
  assert.deepEqual(forwarded, [], 'the protocol forwarded no client content');
  answers.forEach(refusal);
  assert.equal(JSON.stringify(wire.delivered).includes(failed), false);
});

for (const initial of ['error', 'ordinary']) {
  test(`ordering B uncertainty and recovery ${initial}`, { timeout: 5000 }, async (t) => {
    const wire = protocol(t);
    wire.target('parent');
    const parent = await wire.attach('parent');
    const frame =
      initial === 'error' ? errorFrame('child', 'parent') : plainFrame('child', 'parent');
    const entry = wire.target('child', 'iframe', frame, 'parent');
    wire.hold(
      (message) => message.sessionId === 'guard-child' && message.method === 'Page.getFrameTree'
    );
    const child = wire.attached('child', parent);
    await flush();
    const mark = wire.sent.length;
    const pendingRead = wire.send('Runtime.evaluate', { expression: 'document.title' }, child);
    await flush();
    const blocked = wire.clients(mark);
    const probe = wire.held.find((message) => message.method === 'Page.getFrameTree');
    if (probe) wire.release(probe, { error: { code: -32000, message: 'synthetic uncertainty' } });
    const uncertain = await pendingRead;
    wire.hold(() => false);
    entry.tree = { frame: plainFrame('child', 'parent') };
    const recovered = await wire.send('Runtime.evaluate', { expression: 'document.title' }, child);
    assert.deepEqual(blocked, [], 'an uncertain tree forwarded no content');
    refusal(uncertain);
    assert.equal(recovered.error, undefined);
    assert.equal(recovered.result?.result?.value, 'synthetic-content');
  });
}

for (const disagreement of ['document', 'session', 'child detached', 'parent detached']) {
  test(`a fresh read of an unannounced error child needs the same live ordinary document: ${disagreement}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = protocol(t);
    wire.distinctSessions();
    wire.target('parent');
    const parent = await wire.attach('parent');
    const entry = wire.target('child', 'iframe', errorFrame('child', 'parent'), 'parent');
    const child = wire.attached('child', parent);
    const read = () => wire.send('Runtime.evaluate', { expression: 'document.title' }, child);
    await flush();
    const mark = wire.sent.length;
    refusal(await read());
    assert.ok(
      !wire.sent
        .slice(mark)
        .some((m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === child)
    );
    assert.ok(
      !wire.delivered.some(
        (m) => m.method === 'Target.attachedToTarget' && m.params.sessionId === child
      )
    );
    const ordinary = plainFrame('child', 'parent');
    entry.tree = { frame: ordinary };
    const seen = [];
    wire.hold((m) => {
      if (
        m.method !== 'Page.getFrameTree' ||
        wire.sessions.get(m.sessionId) !== 'child' ||
        m.sessionId === child
      )
        return false;
      seen.push(m.sessionId);
      const frame =
        disagreement === 'document' ? { ...ordinary, url: ordinary.url + '?different' } : ordinary;
      const sessionId = disagreement === 'session' ? child : m.sessionId;
      queueMicrotask(() => {
        if (seen.length === 1 && disagreement.endsWith('detached')) {
          wire.emit({
            method: 'Target.detachedFromTarget',
            params: { sessionId: disagreement === 'child detached' ? child : parent },
          });
        }
        wire.release(m, { sessionId, result: { frameTree: { frame } } });
      });
      return true;
    });
    refusal(await read());
    assert.ok(seen.length, 'the second session was asked for its child tree');
    assert.ok(
      !wire.clients(mark).some((m) => m.method === 'Runtime.evaluate'),
      'neither read was forwarded'
    );
  });
}

test('a recovered child read loses its pending reply when its parent session detaches', {
  timeout: 5000,
}, async (t) => {
  const wire = protocol(t);
  wire.distinctSessions();
  wire.target('parent');
  const parent = await wire.attach('parent');
  const entry = wire.target('child', 'iframe', errorFrame('child', 'parent'), 'parent');
  const child = wire.attached('child', parent);
  await flush();
  refusal(await wire.send('Runtime.evaluate', { expression: 'document.title' }, child));
  entry.tree = { frame: plainFrame('child', 'parent') };
  wire.hold((m) => m.method === 'Runtime.evaluate' && m.sessionId === child && m.id < 2 ** 30);
  const read = wire.request('Runtime.evaluate', { expression: 'document.title' }, child);
  await flush();
  const pending = wire.held.find((m) => m.id === read.id);
  assert.ok(pending, 'the verified fresh read reached the issued child');
  wire.emit({ method: 'Target.detachedFromTarget', params: { sessionId: parent } });
  wire.release(pending);
  refusal(await read.answer);
});

test('ordering B pixels and input: a page holding a proven seven error child keeps refusing input and MHTML', {
  timeout: 5000,
}, async (t) => {
  const wire = protocol(t);
  const parent = wire.target('parent');
  const session = await wire.attach('parent');
  const frame = errorFrame('child', 'parent');
  wire.target('child', 'iframe', frame, 'parent');
  parent.tree.childFrames = [{ frame }];
  wire.attached('child', session);
  await flush();
  const mark = wire.sent.length;
  const answers = await Promise.all([
    wire.send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x: 1, y: 1, button: 'left', clickCount: 1 },
      session
    ),
    wire.send('Input.insertText', { text: 'x' }, session),
    wire.send('Page.captureSnapshot', {}, session),
  ]);
  assert.deepEqual(wire.clients(mark), [], 'the protocol forwarded no pixel or input command');
  answers.forEach(refusal);
});
