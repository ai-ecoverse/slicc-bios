import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED, SCRIPTS } from '../../src/seed/guard.js';
import { hold } from '../../src/seed/held.js';
import { eventually } from './bios.mjs';
import { fakeBrowser, flush, ORDINARY, refused, VAULT } from './guard-fake.mjs';
import { context } from './guard-mixed-fixture.mjs';

const SCRIPT = 'Page.addScriptToEvaluateOnNewDocument';
const BIND = 'Runtime.addBinding';
const CALL = 'Runtime.bindingCalled';
const UNBIND = 'Runtime.removeBinding';
const REMOVE = 'Page.removeScriptToEvaluateOnNewDocument';
const source = 'globalThis.stock = true';
const site = new URL(ORDINARY).origin;
const name = 'stockBinding';

async function rig(t, route, frames) {
  const b = fakeBrowser(t, { route: { kind: route } });
  b.page('page', ORDINARY, { frames });
  const session = await b.attach('page');
  const host = b.guardian('page');
  const doc = (id, frame = 'page', origin = site, opts) => {
    const p = context(id, frame, origin, opts);
    for (const sessionId of [host, session])
      b.emit({ method: 'Runtime.executionContextCreated', params: p, sessionId });
  };
  const call = (id, payload = 'ordinary', n = name) =>
    b.emit({
      method: CALL,
      params: { name: n, executionContextId: id, payload },
      sessionId: session,
    });
  const mark = (m, p) => b.request(m, p, session);
  const evals = [];
  const funcs = new Map();
  const installed = (key) => funcs.get(key) ?? new Set();
  b.replies.set(BIND, ({ name, executionContextId }) => {
    if (route === 'link') return { error: { code: -32000, message: SCRIPTS } };
    const set = installed(`u-${executionContextId}`);
    set.add(name);
    funcs.set(`u-${executionContextId}`, set);
    return {};
  });
  b.replies.set('Runtime.evaluate', ({ uniqueContextId: key, contextId, expression }) => {
    evals.push([key, expression]);
    const prop = expression.match(/"([\w-]+)"/)?.[1];
    const set = installed(key);
    const value = expression.startsWith('!(')
      ? !set.has(prop)
      : expression.startsWith('typeof')
        ? set.has(prop)
        : expression.startsWith('delete')
          ? set.delete(prop)
          : contextId !== undefined;
    return { result: { type: 'boolean', value } };
  });
  doc(1);
  await flush();
  return { b, host, session, doc, call, mark, evals, funcs };
}

for (const route of ['devtools', 'extension', 'link'])
  test(`${route}: executable startup stays private until a verified new ordinary realm; a binding needs a scoped acknowledgement before it can report`, async (t) => {
    const { b, doc, call, mark, evals } = await rig(t, route);
    const first = await mark(SCRIPT, { source });
    const id = first.result?.identifier;
    assert.ok(id, JSON.stringify(first));
    assert.equal(b.forwarded(SCRIPT).length, 0);
    assert.ok(!evals.some(([, e]) => e === source));
    const registered = await mark(BIND, { name });
    if (route === 'link') assert.equal(registered.error?.message, SCRIPTS);
    else assert.deepEqual(registered.result, {});
    assert.deepEqual(
      b.internal(BIND).map((c) => c.params),
      [{ name, executionContextId: 1 }]
    );
    assert.equal(b.forwarded(BIND).length, 0);
    call(1);
    await flush();
    assert.equal(b.events(CALL).length, route === 'link' ? 0 : 1);
    b.navigate('page', ORDINARY + '?next');
    doc(2);
    await eventually(() =>
      assert.deepEqual(
        evals.filter(([, e]) => e === source),
        [['u-2', source]]
      )
    );
    call(1, 'stale');
    call(2, 'new');
    call(2, 'unknown', 'other');
    await flush();
    assert.deepEqual(
      b.events(CALL).map((m) => m.params.payload),
      route === 'link' ? [] : ['ordinary', 'new']
    );
    if (route !== 'link') assert.deepEqual((await mark(UNBIND, { name })).result, {});
    assert.deepEqual((await mark(REMOVE, { identifier: id })).result, {});
    call(2, 'removed');
    const ticket = await mark(SCRIPT, { source: 'void 43' });
    assert.ok(ticket.result?.identifier);
    b.navigate('page', VAULT);
    doc(3, 'page', new URL(VAULT).origin);
    call(3, 'protected');
    await flush();
    assert.ok(!evals.some(([key]) => key === 'u-3'));
    assert.ok(!b.events(CALL).some((m) => ['removed', 'protected'].includes(m.params.payload)));
  });

test('linked startup waits for publication of the verified unique realm on the installing session and never runs twice', async (t) => {
  const { b, host, session, mark, evals } = await rig(t, 'link');
  b.emit({ method: 'Runtime.executionContextsCleared', sessionId: session, params: {} });
  await flush();
  await refused(b, SCRIPT, { source }, session);
  const publish = (sid, id) =>
    b.emit({
      method: 'Runtime.executionContextCreated',
      sessionId: sid,
      params: context(id, 'page', site),
    });
  publish(session, 1);
  await flush();
  assert.ok((await mark(SCRIPT, { source })).result?.identifier);
  const navigate = (page) => b.navigate('page', ORDINARY + '?' + page);
  const sent = () => evals.filter(([, text]) => text === source).map(([id]) => id);
  navigate('private-first');
  publish(host, 2);
  await flush();
  assert.deepEqual(sent(), []);
  publish(session, 2);
  await eventually(() => assert.deepEqual(sent(), ['u-2']));
  publish(session, 2);
  await flush();
  navigate('public-first');
  publish(session, 3);
  await flush();
  assert.deepEqual(sent(), ['u-2']);
  publish(host, 3);
  await eventually(() => assert.deepEqual(sent(), ['u-2', 'u-3']));
  navigate('queued');
  publish(host, 4);
  publish(session, 4);
  publish(session, 4);
  await eventually(() => assert.deepEqual(sent(), ['u-2', 'u-3', 'u-4']));
  await flush();
  assert.deepEqual(sent(), ['u-2', 'u-3', 'u-4']);
});

test('registered executable startup fails a protected redirect as a blocked Document, not a successful 204', async (t) => {
  const { b, host, mark } = await rig(t, 'devtools');
  const sendRedirect = (id) =>
    b.emit({
      sessionId: host,
      method: 'Fetch.requestPaused',
      params: {
        requestId: id,
        resourceType: 'Document',
        frameId: 'page',
        redirectedRequestId: 'from',
        request: { url: VAULT },
      },
    });
  sendRedirect('before');
  await flush();
  assert.deepEqual(
    b.internal('Fetch.fulfillRequest').map((m) => m.params.requestId),
    ['before']
  );
  b.navigate('page', ORDINARY + '?fresh');
  b.emit({
    method: 'Runtime.executionContextCreated',
    sessionId: host,
    params: context(9, 'page', site),
  });
  assert.ok((await mark(SCRIPT, { source })).result?.identifier);
  b.emit({
    sessionId: host,
    method: 'Fetch.requestPaused',
    params: {
      requestId: 'hop',
      resourceType: 'Document',
      frameId: 'page',
      redirectedRequestId: 'from',
      request: { url: VAULT },
    },
  });
  await flush();
  assert.deepEqual(
    b.internal('Fetch.failRequest').map((m) => m.params),
    [{ requestId: 'hop', errorReason: 'BlockedByClient' }]
  );
  assert.deepEqual(
    b.internal('Fetch.fulfillRequest').map((m) => m.params.requestId),
    ['before']
  );
});

test('an ordinary root with a protected child receives a binding; neither that child nor its descendant receives startup code or reports calls', async (t) => {
  const vault = new URL(VAULT).origin;
  const frames = [
    { id: 'page', url: ORDINARY, loaderId: 'top', securityOrigin: site },
    { id: 'child', parentId: 'page', url: VAULT, securityOrigin: vault, loaderId: 'private' },
    {
      id: 'leaf',
      parentId: 'child',
      url: 'about:srcdoc',
      securityOrigin: vault,
      loaderId: 'nested',
    },
  ];
  const { b, doc, host, mark, call, evals } = await rig(t, 'devtools', frames);
  assert.deepEqual((await mark(BIND, { name })).result, {});
  assert.ok((await mark(SCRIPT, { source })).result?.identifier);
  for (const [i, frame] of frames.slice(1).entries()) {
    b.emit({ method: 'Page.frameNavigated', sessionId: host, params: { frame } });
    doc(i + 2, frame.id, vault);
    call(i + 2, 'private');
  }
  await flush();
  assert.deepEqual(
    b.internal(BIND).map((c) => c.params.executionContextId),
    [1]
  );
  assert.ok(!evals.some(([key]) => key === 'u-2' || key === 'u-3'));
  assert.deepEqual(b.events(CALL), []);
});

test('a numbered binding needs the exact public world, and losing the context or its acknowledgement withdraws it', async (t) => {
  const { b, session, doc, mark, host, call } = await rig(t, 'devtools');
  await refused(
    b,
    'Page.createIsolatedWorld',
    { frameId: 'page', worldName: 'slicc-guard-measure' },
    session
  );
  await refused(b, UNBIND, { name: 'missing' }, session);
  await refused(b, BIND, { name, executionContextId: 1 }, session, SCRIPTS);
  assert.deepEqual(b.internal(BIND), [], 'a public default-world ID never gets a private install');
  doc(88, 'page', '', { name: 'not-mine', isDefault: false });
  await flush();
  await refused(b, BIND, { name: 'unknown', executionContextId: 88 }, session);
  await refused(b, BIND, { name: 'future', executionContextName: 'future' }, session);
  b.replies.set(SCRIPT, () => ({ identifier: 'inert-world' }));
  await mark(SCRIPT, { source: '', worldName: 'future' });
  assert.deepEqual(
    (await mark(BIND, { name: 'future', executionContextName: 'future' })).result,
    {}
  );
  doc(4, 'page', '', { name: 'future', isDefault: false });
  await eventually(() =>
    assert.ok(
      b.internal(BIND).some((m) => m.params.name === 'future' && m.params.executionContextId === 4),
      'waiting for the named context install; saw ' +
        JSON.stringify(b.internal(BIND).map((m) => m.params))
    )
  );
  await mark(REMOVE, { identifier: 'inert-world' });
  await refused(b, BIND, { name: 'unknown-world', executionContextName: 'future' }, session);
  doc(5, 'page', '', { name: 'reader', isDefault: false });
  b.replies.set('Page.createIsolatedWorld', () => ({ executionContextId: 5 }));
  await mark('Page.createIsolatedWorld', { frameId: 'page', worldName: 'reader' });
  const p = { name, executionContextId: 5 };
  assert.deepEqual((await mark(BIND, p)).result, {});
  assert.deepEqual((await mark(BIND, p)).result, {});
  await refused(b, BIND, { name, executionContextName: 'reader' }, session);
  b.emit({
    method: 'Runtime.executionContextDestroyed',
    sessionId: host,
    params: { executionContextId: 5 },
  });
  call(5, 'dead');
  await flush();
  assert.deepEqual(b.events(CALL), []);
  const evaluate = b.replies.get('Runtime.evaluate');
  let checked = false;
  b.replies.set('Runtime.evaluate', (p) => {
    if (!p.expression.includes('lateCollision')) return evaluate(p);
    const absent = !checked;
    checked = true;
    return { result: { type: 'boolean', value: absent } };
  });
  await refused(b, BIND, { name: 'lateCollision' }, session);
  b.replies.set(BIND, () => ({ error: { message: 'not installed' } }));
  await refused(b, BIND, { name: 'unanswered' }, session);
  doc(6);
  await flush();
  assert.deepEqual(
    b.internal(BIND).map((m) => m.params.name),
    ['future', name, 'unanswered']
  );
  b.emit({ method: 'Runtime.executionContextsCleared', sessionId: host, params: {} });
  await flush();
});

test('an isolated world created on the public session can report a binding without a private session context announcement', async (t) => {
  const { b, session, mark, call } = await rig(t, 'extension');
  b.replies.set('Page.createIsolatedWorld', () => ({ executionContextId: 25 }));
  const made = await mark('Page.createIsolatedWorld', { frameId: 'page', worldName: 'placed' });
  const id = made.result.executionContextId;
  const announce = (uniqueId) => {
    const p = context(id, 'page', '', { isDefault: false, name: 'placed' });
    p.context.uniqueId = uniqueId;
    b.emit({ method: 'Runtime.executionContextCreated', sessionId: session, params: p });
  };
  await refused(b, BIND, { name, executionContextId: id }, session);
  announce(`u-${id}`);
  await flush();
  assert.deepEqual((await mark(BIND, { name, executionContextId: id })).result, {});
  call(id, 'placed');
  await flush();
  assert.deepEqual(
    b.events(CALL).map((m) => m.params.payload),
    ['placed']
  );
  b.emit({
    method: 'Runtime.executionContextDestroyed',
    sessionId: session,
    params: { executionContextId: id },
  });
  announce('reused-id');
  await flush();
  call(id, 'reused');
  await flush();
  await refused(b, BIND, { name: 'another', executionContextId: id }, session);
  assert.deepEqual(
    b.events(CALL).map((m) => m.params.payload),
    ['placed']
  );
});

test('ordinary child placement must match the independent frame tree, including its loader', async (t) => {
  const frames = [
    { id: 'page', securityOrigin: site, url: ORDINARY, loaderId: 'a' },
    { id: 'child', parentId: 'page', securityOrigin: site, url: ORDINARY, loaderId: 'b' },
  ];
  const { b, doc, session, mark } = await rig(t, 'devtools', frames);
  doc(7, 'child');
  assert.deepEqual((await mark(BIND, { name })).result, {});
  assert.deepEqual(
    b.internal(BIND).map((m) => m.params.executionContextId),
    [1, 7]
  );
  b.targets.get('page').frames[1] = { ...frames[1], loaderId: 'replaced' };
  await refused(b, BIND, { name: 'new' }, session);
  assert.deepEqual(
    b
      .internal(BIND)
      .filter((m) => m.params.name === 'new')
      .map((m) => m.params.executionContextId),
    [1],
    'the stale child is not installed and the root registration is rolled back'
  );
});

test('on a site shared with the vault both the private cluster measurement and the final Document response for the loader must agree', async (t) => {
  const { b, host, doc, session, mark, call, evals } = await rig(t, 'devtools');
  const zone = 'https://echo.sliccy.ai';
  let keyed = false;
  const evaluate = b.replies.get('Runtime.evaluate');
  b.replies.set('Runtime.evaluate', (params) =>
    params.expression === 'window.originAgentCluster'
      ? { result: { type: 'boolean', value: keyed } }
      : evaluate(params)
  );
  let world = 20;
  let observed = false;
  b.replies.set('Page.createIsolatedWorld', ({ frameId, worldName }) => {
    if (!observed) return { executionContextId: 9001 };
    doc(++world, frameId, '', { name: worldName, isDefault: false });
    return { executionContextId: world };
  });
  const response = (loader, url, headers) =>
    b.emit({
      method: 'Network.responseReceived',
      sessionId: host,
      params: { frameId: 'page', loaderId: loader, type: 'Document', response: { url, headers } },
    });
  await mark(SCRIPT, { source });
  b.navigate('page', zone);
  doc(2, 'page', zone);
  await refused(b, BIND, { name }, session);
  response('page/2', zone, {});
  await refused(b, BIND, { name }, session);
  observed = true;
  await refused(b, BIND, { name }, session);
  keyed = true;
  response('page/2', zone, { 'Origin-Agent-Cluster': '?0' });
  await refused(b, BIND, { name }, session);
  response('page/2', zone, {});
  assert.deepEqual((await mark(BIND, { name })).result, {});
  call(2);
  await flush();
  assert.equal(b.events(CALL).length, 1);
  response('page/2', zone, { 'Origin-Agent-Cluster': '?0' });
  call(2, 'no longer proved');
  await flush();
  assert.equal(b.events(CALL).length, 1);
  assert.ok(!evals.some(([, text]) => text === source));
});

test('a scoped acknowledgement after the frame tree changed does not release a binding call', async (t) => {
  const { b, host, call, mark } = await rig(t, 'extension');
  const original = b.replies.get(BIND);
  b.replies.set(BIND, (params) => {
    const result = original(params);
    call(1, 'before ack');
    b.emit({
      method: 'Page.frameAttached',
      sessionId: host,
      params: { frameId: 'unplaced', parentFrameId: 'page' },
    });
    return result;
  });
  const reply = await mark(BIND, { name });
  assert.match(reply.error?.message, /slicc: refused:/);
  call(1, 'after stale ack');
  await flush();
  assert.deepEqual(b.events(CALL), []);
});

test('a sign-in hold retires callback authority and withholds every registered startup from the next ordinary document', async (t) => {
  const b = fakeBrowser(t);
  const target = 'startup-held-sign-in';
  b.page(target, ORDINARY);
  const sid = await b.attach(target);
  const host = b.guardian(target);
  const publish = (id) => {
    for (const sessionId of [host, sid])
      b.emit({
        method: 'Runtime.executionContextCreated',
        params: context(id, target, site),
        sessionId,
      });
  };
  publish(1);
  await flush();
  b.replies.set('Runtime.evaluate', () => ({ result: { type: 'boolean', value: true } }));
  assert.deepEqual((await b.request(BIND, { name }, sid)).result, {});
  assert.ok((await b.request(SCRIPT, { source }, sid)).result?.identifier);
  const before = b.sent.length;
  hold(target);
  b.emit({
    method: CALL,
    params: { name, executionContextId: 1, payload: 'held' },
    sessionId: sid,
  });
  b.navigate(target, ORDINARY + '?return');
  publish(2);
  await refused(b, SCRIPT, { source }, sid);
  await refused(b, BIND, { name: 'another' }, sid);
  assert.deepEqual(b.events(CALL), []);
  assert.deepEqual(b.internal(BIND, before), []);
  assert.deepEqual(b.internal('Runtime.evaluate', before), []);
});

test('a binding or startup registration is not an alternative attachment to a non-page target', async (t) => {
  const b = fakeBrowser(t);
  b.page('app', ORDINARY, { type: 'background_page' });
  const s = await b.attach('app');
  await refused(b, SCRIPT, { source }, s);
});

test('refuses occupied or reserved names, empty names for worlds, and immediate or named-world executable startup', async (t) => {
  const { b, session, funcs } = await rig(t, 'devtools');
  funcs.set('u-1', new Set([name]));
  for (const params of [{ name }, { name: 'toString' }, { name: 'sample', executionContextId: 7 }])
    await refused(b, BIND, params, session);
  for (const params of [
    { source, runImmediately: true },
    { source, worldName: 'foreign' },
    { source, includeCommandLineAPI: true },
  ])
    await refused(b, SCRIPT, params, session);
  await refused(b, BIND, { name: 'sample', executionContextName: '' }, session, PROTECTED);
  assert.deepEqual(b.internal(BIND), []);
  await refused(b, REMOVE, { identifier: 'slicc-document-absent' }, session);
});
