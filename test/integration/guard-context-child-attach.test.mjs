import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardProtected } from '../../src/seed/guard.js';
import {
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';
import { guardRoute } from './guard-route.mjs';

const created = (sessionId, frameId, id, isolated = false) => ({
  method: 'Runtime.executionContextCreated',
  sessionId,
  params: {
    context: {
      id,
      uniqueId: `realm-${id}`,
      origin: new URL(ordinary).origin,
      name: isolated ? '__playwright_utility_world_page@test' : '',
      auxData: { frameId, type: isolated ? 'isolated' : 'default', isDefault: !isolated },
    },
  },
});

async function attaching(t, options = {}) {
  const wire = protocol(t, (raw, own) =>
    guardProtected(raw, own, new Map(), guardRoute('extension'))
  );
  const root = wire.target('parent').tree.frame;
  const session = await wire.attach('parent');
  assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: session,
    params: { frame: { ...root, loaderId: 'framed' } },
  });
  await flush();
  const main = created(session, 'parent', 7);
  const utility = created(session, 'parent', 8, true);
  Object.assign(utility.params.context, options.utility);
  wire.hold(
    ({ method, params }) => method === 'Runtime.evaluate' && params.uniqueContextId === 'realm-7'
  );
  wire.emit(main);
  wire.emit(utility);
  await flush();
  const check = wire.held.find(({ params }) => params.uniqueContextId === 'realm-7');
  assert.ok(check, 'the location check for the parent main world is pending');
  const child = wire.target('child', 'iframe', { ...plainFrame('child', 'parent'), url: '' });
  const childSession = wire.attached('child', session);
  wire.emit(created(childSession, 'child', 1));
  const contexts = () => wire.delivered.filter(({ method }) => method === main.method);
  const placeChild = async () => {
    child.info.url = 'https://frame.invalid/inner';
    child.tree.frame.url = child.info.url;
    child.tree.frame.securityOrigin = new URL(child.info.url).origin;
    wire.hold(() => false);
    for (const held of [...wire.held]) wire.release(held);
    wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
    await flush();
  };
  return { wire, session, main, utility, check, placeChild, contexts };
}

test('an unnamed cross-site child attaching during the parent context check does not lose the parent’s worlds', {
  timeout: 5000,
}, async (t) => {
  const { wire, session, check, main, utility, placeChild, contexts } = await attaching(t);
  wire.hold(
    ({ method, params }) => method === 'Target.getTargetInfo' && params.targetId === 'child'
  );
  wire.release(check);
  await flush();
  assert.deepEqual(
    contexts(),
    [main, utility],
    'only the verified parent worlds reach the client while the child is unplaced'
  );
  await placeChild();
  assert.ok(
    wire.delivered.some(
      ({ method, params }) =>
        method === 'Target.attachedToTarget' && params.targetInfo?.targetId === 'child'
    ),
    'the client saw the ordinary child attachment'
  );
  wire.hold((message) => {
    if (message.method !== 'Runtime.evaluate' || message.params.expression !== '6 * 7')
      return false;
    queueMicrotask(() => wire.release(message, { result: { result: { value: 42 } } }));
    return true;
  });
  const read = await wire.send('Runtime.evaluate', { expression: '6 * 7', contextId: 7 }, session);
  assert.equal(read.result?.result?.value, 42, JSON.stringify(read));
  wire.emit(created(session, 'child', 12, true));
  await flush();
  assert.deepEqual(contexts(), [main, utility], 'the parent session never owns the child’s worlds');
});

test('confirming the parent worlds does not verify an unreadable child for a content read', {
  timeout: 5000,
}, async (t) => {
  const { wire, session, check, main, utility, placeChild, contexts } = await attaching(t);
  wire.hold(
    ({ method, params }) => method === 'Target.getTargetInfo' && params.targetId === 'child'
  );
  wire.release(check);
  await flush();
  assert.deepEqual(contexts(), [main, utility]);
  const mark = wire.sent.length;
  const command = { expression: '6 * 7', contextId: 7 };
  const unavailable = { error: { code: -32000, message: 'child not placed yet' } };
  wire.hold((message) => {
    if (message.method !== 'Target.getTargetInfo' || message.params.targetId !== 'child')
      return false;
    queueMicrotask(() => wire.release(message, unavailable));
    return true;
  });
  for (const held of [...wire.held]) wire.release(held, unavailable);
  assert.match(
    (await wire.send('Runtime.evaluate', command, session)).error?.message ?? '',
    /^slicc: refused:/
  );
  assert.deepEqual(wire.clients(mark), [], 'confirming a context did not admit content reads');
  await placeChild();
});

for (const outcome of ['protected location', 'destroyed world', 'timeout', 'other failed proof']) {
  test(`an attaching child's parent world is not published after ${outcome}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, session, main, check, contexts, placeChild } = await attaching(t);
    if (outcome === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
    wire.hold(
      ({ method, params }) =>
        (method === 'Target.getTargetInfo' && params.targetId === 'child') ||
        (method === 'Runtime.evaluate' && params.uniqueContextId === 'realm-8')
    );
    wire.release(check);
    await flush();
    const probe = wire.held.find(({ params }) => params.uniqueContextId === 'realm-8');
    assert.ok(probe, 'the utility world is checked by its unique id');
    assert.deepEqual(contexts(), [main]);
    if (outcome === 'destroyed world')
      wire.emit({
        method: 'Runtime.executionContextDestroyed',
        sessionId: session,
        params: { executionContextId: 8 },
      });
    if (outcome === 'other failed proof') {
      const other = wire.target('other', 'iframe', {
        ...plainFrame('other', 'parent'),
        url: protectedOrigin,
      });
      wire.attached('other', session);
      other.info.url = '';
      wire.attached('other', session);
    }
    if (outcome === 'timeout') {
      t.mock.timers.tick(1000);
      await flush();
    }
    wire.release(probe, {
      result: { result: { value: outcome === 'protected location' ? protectedOrigin : ordinary } },
    });
    await flush();
    assert.deepEqual(contexts(), [main]);
    await placeChild();
  });
}

for (const utility of [{ uniqueId: '' }, { auxData: { frameId: 'parent', type: 'other' } }]) {
  test(`the parent cannot confirm a world without ${utility.auxData ? 'an isolated-world record' : 'a unique id'}`, {
    timeout: 5000,
  }, async (t) => {
    const { wire, main, check, contexts, placeChild } = await attaching(t, { utility });
    wire.hold(
      ({ method, params }) => method === 'Target.getTargetInfo' && params.targetId === 'child'
    );
    wire.release(check);
    await flush();
    assert.deepEqual(contexts(), [main]);
    await placeChild();
  });
}
