import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually } from './bios.mjs';
import { flush, ORDINARY, refused } from './guard-fake.mjs';
import { context } from './guard-mixed-fixture.mjs';
import { rig } from './guard-startup-fixture.mjs';

const bind = 'Runtime.addBinding';
const script = 'Page.addScriptToEvaluateOnNewDocument';
const name = 'stockLinked';
const source = 'globalThis.stockWitness = true';
const site = new URL(ORDINARY).origin;

test('the addressed ordinary root admits a linked main-world binding without claiming a preexisting child on the custom protected site', async (t) => {
  const own = 'https://client.example.test';
  const sibling = 'https://log.example.test';
  const frames = [
    { id: 'page', loaderId: 'root', url: ORDINARY, securityOrigin: site },
    { id: 'middle', parentId: 'page', loaderId: 'middle', url: sibling, securityOrigin: sibling },
    { id: 'inner', parentId: 'middle', loaderId: 'inner', url: own, securityOrigin: own },
  ];
  const { b, host, session, mark, doc, call, funcs } = await rig(t, 'link', frames, own);
  for (const sessionId of [host, session])
    b.emit({ method: 'Runtime.executionContextsCleared', sessionId, params: {} });
  doc(2, 'middle', sibling);
  doc(3, 'inner', own);
  await flush();
  await refused(b, bind, { name }, session);
  doc(1);
  await flush();
  assert.ok((await mark(script, { source })).result?.identifier);
  const answer = await mark(bind, { name });
  assert.deepEqual(
    answer.result,
    {},
    JSON.stringify({ answer, installs: b.internal(bind).map((m) => m.params) })
  );
  assert.deepEqual((await mark(bind, { name })).result, {});
  assert.deepEqual([...funcs.keys()], ['u-1']);
  for (const id of [1, 2, 3]) call(id, `from-${id}`, name);
  await flush();
  assert.deepEqual(
    b.events('Runtime.bindingCalled').map((e) => e.params.payload),
    ['from-1']
  );
  await refused(b, bind, { name: 'onlyChild', executionContextId: 2 }, session);
  assert.deepEqual(
    b.internal(bind).map((m) => m.params),
    [{ name, executionContextId: 1 }]
  );
  assert.deepEqual(b.forwarded(bind), []);
  const child = {
    ...frames[1],
    loaderId: 'observed',
    url: ORDINARY + '?child',
    securityOrigin: site,
  };
  b.targets.get('page').frames[1] = child;
  b.emit({
    method: 'Page.frameNavigated',
    sessionId: host,
    params: { frame: child, type: 'Navigation' },
  });
  doc(4, 'middle', site);
  await eventually(() => assert.deepEqual([...funcs.keys()], ['u-1', 'u-4']));
  call(4, 'observed-child', name);
  await flush();
  assert.deepEqual(
    b.events('Runtime.bindingCalled').map((e) => e.params.payload),
    ['from-1', 'observed-child']
  );
});

test('an observed linked child on the vault site needs its own release proof; an inconsistent tree still refuses the registration', async (t) => {
  const sibling = 'https://echo.sliccy.ai';
  const child = {
    id: 'child',
    parentId: 'page',
    loaderId: 'a',
    url: sibling,
    securityOrigin: sibling,
  };
  const frames = [{ id: 'page', loaderId: 'top', url: ORDINARY, securityOrigin: site }, child];
  const { b, host, session, doc, mark } = await rig(t, 'link', frames);
  b.emit({
    method: 'Page.frameNavigated',
    sessionId: host,
    params: { frame: child, type: 'Navigation' },
  });
  doc(7, 'child', sibling);
  await flush();
  assert.deepEqual((await mark(bind, { name, executionContextName: '' })).result, {});
  b.targets.get('page').frames[1] = { ...child, loaderId: 'b' };
  await refused(b, bind, { name: 'other' }, session);
  assert.deepEqual(
    b.internal(bind).map((m) => m.params),
    [{ name, executionContextId: 1 }]
  );
});

test('link waits for the same published default realm and the scoped CLI acknowledgement before running startup or relaying a call', async (t) => {
  const { b, host, session, mark, call, evals } = await rig(t, 'link');
  const clear = () =>
    b.emit({ method: 'Runtime.executionContextsCleared', sessionId: session, params: {} });
  const publish = (sid, id, uniqueId) => {
    const params = context(id, 'page', site);
    if (uniqueId) params.context.uniqueId = uniqueId;
    b.emit({ method: 'Runtime.executionContextCreated', sessionId: sid, params });
  };
  clear();
  await flush();
  await refused(b, bind, { name }, session);
  publish(session, 1);
  await flush();
  assert.deepEqual((await mark(bind, { name })).result, {});
  assert.ok((await mark(script, { source })).result.identifier);
  const sends = () => b.internal(bind).map((m) => [m.sessionId, m.params]);
  const scoped = (id) => [session, { name, executionContextId: id }];
  const runs = () => evals.filter(([, expression]) => expression === source).map(([key]) => key);
  const calls = () => b.events('Runtime.bindingCalled').map((e) => e.params.payload);
  b.replies.set(bind, 'hold');
  b.navigate('page', ORDINARY + '?next');
  publish(host, 2);
  publish(session, 2, 'different');
  await flush();
  assert.deepEqual(sends(), [scoped(1)]);
  publish(session, 2);
  await eventually(() => assert.deepEqual(sends(), [scoped(1), scoped(2)]));
  call(2, 'early', name);
  await flush();
  assert.deepEqual(calls(), []);
  assert.deepEqual(runs(), []);
  const ack = (result) => b.emit({ sessionId: session, id: b.internal(bind).at(-1).id, result });
  ack([]);
  await flush();
  call(2, 'malformed', name);
  await flush();
  assert.deepEqual(calls(), []);
  assert.deepEqual(runs(), []);
  b.navigate('page', ORDINARY + '?third');
  publish(session, 3);
  await flush();
  assert.deepEqual(sends(), [scoped(1), scoped(2)]);
  publish(host, 3);
  await eventually(() => assert.deepEqual(sends(), [scoped(1), scoped(2), scoped(3)]));
  clear();
  await flush();
  ack({});
  await flush();
  call(3, 'withdrawn', name);
  await flush();
  assert.deepEqual(calls(), []);
  assert.deepEqual(runs(), []);
  assert.deepEqual(b.forwarded(bind), []);
  assert.deepEqual(b.forwarded(script), []);
});
