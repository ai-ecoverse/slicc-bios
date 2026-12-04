import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BLANKED } from '../../src/seed/guard.js';
import { flush, ordinary, plainFrame, protocol } from './guard-ordering-fixture.mjs';

function created(sessionId, frameId) {
  return {
    method: 'Runtime.executionContextCreated',
    sessionId,
    params: {
      context: {
        id: 1,
        uniqueId: 'ordinary-context',
        origin: new URL(ordinary).origin,
        name: '',
        auxData: { isDefault: true, type: 'default', frameId },
      },
    },
  };
}

for (const attach of ['reply', 'notification']) {
  test(`a popup context belongs to the frame on its published attach ${attach}`, async (t) => {
    const wire = protocol(t);
    wire.target('opener');
    const opener = await wire.attach('opener');
    const popup = wire.target('popup');
    popup.info.openerId = 'opener';
    popup.tree.childFrames = [{ frame: plainFrame('local-child', 'popup') }];
    const session =
      attach === 'reply' ? await wire.attach('popup') : wire.attached('popup', opener);
    await flush();
    if (attach === 'notification')
      assert.ok(wire.delivered.some((event) => event.params?.sessionId === session));
    assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
    const mark = wire.delivered.length;
    const expected = created(session, 'popup');
    wire.emit(created(session, 'opener'));
    await flush();
    wire.emit(expected);
    await flush();
    const child = created(session, 'local-child');
    wire.emit(child);
    await flush();
    assert.deepEqual(wire.delivered.slice(mark), [expected, child]);
  });
}

for (const [url, refresh] of [
  ['about:blank', 'includes the child'],
  ['about:srcdoc', 'includes the child'],
  ['about:srcdoc', 'omits the child'],
  ['about:blank', 'finishes too late'],
]) {
  test(`a new ${url} iframe context when the frame-tree refresh ${refresh}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = protocol(t);
    const root = wire.target('page');
    const session = await wire.attach('page');
    assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
    const frame = { ...plainFrame('new-child', 'page'), url };
    if (refresh !== 'omits the child') root.tree.childFrames = [{ frame }];
    if (refresh === 'finishes too late') t.mock.timers.enable({ apis: ['setTimeout'] });
    wire.hold((message) => {
      if (message.method === 'Runtime.evaluate' && message.params.expression === 'self.origin') {
        queueMicrotask(() =>
          wire.release(message, {
            result: { result: { type: 'string', value: new URL(ordinary).origin } },
          })
        );
        return true;
      }
      return message.method === 'Page.getFrameTree' && message.sessionId === 'guard-page';
    });
    wire.emit({
      method: 'Page.frameAttached',
      sessionId: session,
      params: { frameId: frame.id, parentFrameId: frame.parentId },
    });
    wire.emit({ method: 'Page.frameNavigated', sessionId: session, params: { frame } });
    const event = created(session, frame.id);
    wire.emit(event);
    await flush();
    const tree = wire.held.find(({ method }) => method === 'Page.getFrameTree');
    assert.ok(tree, 'the guard requested the updated frame tree');
    const contexts = () => wire.delivered.filter(({ method }) => method === event.method);
    assert.deepEqual(contexts(), [], 'the attach alone is not a proved local frame');
    if (refresh === 'finishes too late') {
      t.mock.timers.tick(1001);
      await flush();
    }
    wire.hold(() => false);
    wire.release(tree);
    await flush();
    assert.deepEqual(contexts(), refresh === 'includes the child' ? [event] : []);
  });
}

test('a notified popup does not carry a context from the blocked replacement', async (t) => {
  const wire = protocol(t);
  wire.target('opener');
  const opener = await wire.attach('opener');
  const popup = wire.target('popup');
  popup.info.openerId = 'opener';
  const session = wire.attached('popup', opener);
  await flush();
  assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
  const frame = { id: 'popup', url: BLANKED, securityOrigin: '://', loaderId: 'replacement' };
  popup.tree.frame = frame;
  popup.info.url = BLANKED;
  wire.emit({ method: 'Page.frameNavigated', sessionId: 'guard-popup', params: { frame } });
  await flush();
  const event = created(session, 'popup');
  event.params.context.origin = '://';
  wire.emit(event);
  await flush();
  assert.ok(!wire.delivered.some(({ method }) => method === event.method));
});

test('a batch from an unrecorded session does not borrow the popup’s manual attach (#2130)', async (t) => {
  const wire = protocol(t);
  const frameId = 'C0FFE2AAB0A3EA45CC2771E8775740A7';
  wire.target(frameId);
  const manual = await wire.attach(frameId);
  assert.equal((await wire.send('Runtime.enable', {}, manual)).error, undefined);
  const context = created('E9395443625D0AE7CE23CA792F06D4BA', frameId);
  context.params.context.origin = '://';
  context.params.context.uniqueId = '8304715844501264759.4855964822544314794';
  const mark = wire.delivered.length;
  wire.emit(context);
  const own = created(manual, frameId);
  wire.emit(own);
  await flush();
  assert.deepEqual(wire.delivered.slice(mark), [own]);
});

test('a proved client attach to the blocked loader does not authorize a later loader', async (t) => {
  const wire = protocol(t);
  wire.target('opener');
  const frame = { id: 'popup', url: BLANKED, securityOrigin: '://', loaderId: 'first' };
  const popup = wire.target('popup', 'page', frame);
  popup.info.openerId = 'opener';
  const session = await wire.attach('popup');
  assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
  const event = created(session, 'popup');
  event.params.context.origin = '://';
  for (const loaderId of ['first', 'second']) {
    popup.tree.frame = { ...frame, loaderId };
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-popup',
      params: { frame: popup.tree.frame },
    });
    await flush();
    const mark = wire.delivered.length;
    wire.emit(event);
    await flush();
    assert.deepEqual(wire.delivered.slice(mark), loaderId === 'first' ? [event] : []);
  }
});

test('a detach revokes a queued context before publication', async (t) => {
  const wire = protocol(t);
  wire.target('popup');
  const session = await wire.attach('popup');
  assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
  const event = created(session, 'popup');
  wire.emit(event);
  wire.emit({ method: 'Target.detachedFromTarget', params: { sessionId: session } });
  wire.emit(event);
  await flush();
  assert.ok(!wire.delivered.some(({ method }) => method === event.method));
});

test('context lifecycle events without a client attach are withheld', async (t) => {
  const wire = protocol(t);
  const events = [
    created(undefined, 'popup'),
    { method: 'Runtime.executionContextDestroyed', params: { executionContextId: 1 } },
    { method: 'Runtime.executionContextsCleared', params: {} },
  ];
  for (const event of events) {
    wire.emit(event);
    wire.emit({ ...event, sessionId: 'unrecorded' });
  }
  await flush();
  assert.deepEqual(wire.delivered, []);
});
