import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';

async function page(t) {
  const wire = protocol(t);
  const entry = wire.target('page', 'page', { ...plainFrame('root'), loaderId: 'first' });
  const session = await wire.attach('page');
  assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
  const guardian = 'guard-page';
  assert.equal(wire.sessions.get(guardian), 'page');
  const emit = (sessionId, method, params) => wire.emit({ sessionId, method, params });
  const context = (frameId, sessionId = session, id = 17) =>
    emit(sessionId, 'Runtime.executionContextCreated', {
      context: {
        id,
        uniqueId: `binding-world-${id}`,
        name: 'utility',
        origin: new URL(ordinary).origin,
        auxData: { frameId, type: 'isolated', isDefault: false },
      },
    });
  async function calls(payload, sessionId = session) {
    const mark = wire.delivered.length;
    emit(sessionId, 'Runtime.bindingCalled', { name: 'notify', executionContextId: 17, payload });
    await wire.inner().queues.get(sessionId);
    return wire.delivered
      .slice(mark)
      .filter((m) => m.method === 'Runtime.bindingCalled')
      .map((m) => m.params.payload);
  }
  return { wire, entry, guardian, emit, context, calls, session };
}

test('binding waits for its child frame to be placed', { timeout: 5000 }, async (t) => {
  const { wire, entry, guardian, emit, context, calls } = await page(t);
  const frame = plainFrame('child', 'root');
  entry.tree.childFrames = [{ frame }];
  wire.hold((m) => m.sessionId === guardian && m.method === 'Page.getFrameTree');
  emit(guardian, 'Page.frameAttached', { frameId: frame.id, parentFrameId: 'root' });
  context(frame.id);
  const early = await calls('before placement');
  const tree = wire.held.find((m) => m.method === 'Page.getFrameTree');
  assert.ok(tree, 'the private frame tree is still outstanding');
  wire.hold(() => false);
  wire.release(tree);
  await flush();
  assert.deepEqual(await calls('after placement'), ['after placement']);
  assert.deepEqual(early, []);
  assert.deepEqual(
    wire.delivered.filter((m) => m.method === 'Runtime.bindingCalled').map((m) => m.params.payload),
    ['after placement']
  );
});

for (const frameId of [undefined, 'absent']) {
  test(`binding is withheld for a missing frame (${frameId})`, { timeout: 5000 }, async (t) => {
    const { context, calls } = await page(t);
    context(frameId);
    assert.deepEqual(await calls('without frame'), []);
  });
}

test('a child in the tree without a path to the root cannot send a binding', {
  timeout: 5000,
}, async (t) => {
  const { entry, guardian, emit, context, calls } = await page(t);
  entry.tree.childFrames = [{ frame: plainFrame('child', 'child') }];
  emit(guardian, 'Page.frameAttached', { frameId: 'child', parentFrameId: 'child' });
  await flush();
  context('child');
  assert.deepEqual(await calls('cycle'), []);
});

test('an iframe session checks the pending root of its owner', { timeout: 5000 }, async (t) => {
  const { wire, guardian, emit, context, calls } = await page(t);
  wire.target('oop', 'iframe', plainFrame('oop', 'root'), 'page');
  const child = await wire.attach('oop');
  assert.equal((await wire.send('Runtime.enable', {}, child)).error, undefined);
  context('oop', child);
  assert.deepEqual(await calls('ordinary owner', child), ['ordinary owner']);
  emit(guardian, 'Page.frameStartedNavigating', {
    frameId: 'root',
    url: protectedOrigin,
    loaderId: 'next',
    navigationType: 'differentDocument',
  });
  assert.deepEqual(await calls('pending owner', child), []);
});

test('a private context does not authorize a binding on the client session', {
  timeout: 5000,
}, async (t) => {
  const { guardian, context, calls } = await page(t);
  context('root', guardian);
  assert.deepEqual(await calls('private event', guardian), []);
  assert.deepEqual(await calls('private context'), []);
  context('root');
  assert.deepEqual(await calls('client context'), ['client context']);
});

test('a protected root navigation start withholds the old ordinary binding before commit', {
  timeout: 5000,
}, async (t) => {
  const { guardian, emit, context, calls } = await page(t);
  context('root');
  assert.deepEqual(await calls('before start'), ['before start']);
  emit(guardian, 'Page.frameStartedNavigating', {
    frameId: 'root',
    url: protectedOrigin,
    loaderId: 'next',
    navigationType: 'differentDocument',
  });
  assert.deepEqual(await calls('before commit'), []);
  const pending = calls('queued before cancellation');
  emit(guardian, 'Page.frameStoppedLoading', { frameId: 'root' });
  assert.deepEqual(await pending, []);
  assert.deepEqual(await calls('after cancellation'), ['after cancellation']);
  const queued = calls('queued');
  emit(guardian, 'Page.frameStartedNavigating', {
    frameId: 'root',
    url: protectedOrigin,
    loaderId: 'another',
    navigationType: 'differentDocument',
  });
  assert.deepEqual(await queued, []);
});

for (const change of ['commit', 'detach']) {
  test(`a child ${change} retires its old binding without retiring the root`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, entry, guardian, emit, context, calls, session } = await page(t);
    const frame = plainFrame('child', 'root');
    entry.tree.childFrames = [{ frame }];
    emit(guardian, 'Page.frameNavigated', { frame });
    await flush();
    context(frame.id);
    context('root', session, 18);
    assert.deepEqual(await calls('first child'), ['first child']);
    if (change === 'detach') {
      delete entry.tree.childFrames;
      emit(guardian, 'Page.frameDetached', { frameId: frame.id, reason: 'remove' });
      await flush();
      entry.tree.childFrames = [{ frame }];
      emit(guardian, 'Page.frameAttached', { frameId: frame.id, parentFrameId: frame.parentId });
    } else emit(guardian, 'Page.frameNavigated', { frame: { ...frame, loaderId: 'replacement' } });
    await flush();
    assert.deepEqual(await calls('old child'), []);
    emit(session, 'Runtime.bindingCalled', {
      executionContextId: 18,
      name: 'notify',
      payload: 'root still current',
    });
    await wire.inner().queues.get(session);
    assert.equal(wire.delivered.at(-1).params.payload, 'root still current');
  });
}

for (const commit of [false, true]) {
  test(`client-created world binding with an intervening commit: ${commit}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, entry, guardian, session, emit, calls } = await page(t);
    wire.hold((m) => m.sessionId === session && m.method === 'Page.createIsolatedWorld');
    const world = wire.request(
      'Page.createIsolatedWorld',
      { frameId: 'root', worldName: 'utility' },
      session
    );
    await flush();
    if (commit) {
      entry.tree.frame.loaderId = 'replacement';
      emit(guardian, 'Page.frameNavigated', { frame: entry.tree.frame });
      await flush();
    }
    wire.release(
      wire.held.find((m) => m.id === world.id),
      { result: { executionContextId: 17 } }
    );
    assert.equal((await world.answer).result.executionContextId, 17);
    assert.deepEqual(await calls('client-created world'), commit ? [] : ['client-created world']);
    const queued = calls('retired world');
    emit(session, 'Runtime.executionContextDestroyed', { executionContextId: 17 });
    assert.deepEqual(await queued, []);
  });
}
