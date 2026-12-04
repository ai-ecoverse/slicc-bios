import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  flush,
  guardProtected,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-state-fixture.mjs';

const origin = 'https://ordinary.invalid';
const browserContextId = 'created-context';
const windowId = 37;
const bounds = { left: 12, top: 8, width: 800, height: 600, windowState: 'normal' };
const windowResult = { windowId, bounds };
const lookup = 'Browser.getWindowForTarget';
const readBounds = 'Browser.getWindowBounds';

async function sessions(t) {
  const w = protocol(t);
  w.target('page');
  w.target('oopif', 'iframe', plainFrame('oopif', 'page'));
  w.target('worker', 'worker').info.parentId = 'page';
  const routes = { root: undefined };
  for (const target of ['page', 'oopif', 'worker']) routes[target] = await w.attach(target);
  return { w, routes };
}

function answerWith(w, method, payload) {
  w.hold((call) => {
    if (call.method !== method) return false;
    queueMicrotask(() => w.release(call, payload));
    return true;
  });
}

function refusal(reply, label) {
  assert.match(reply.error?.message ?? '', /^slicc: refused:/, label);
  assert.equal(reply.result, undefined, label);
}

const permission = { permission: { name: 'geolocation' }, setting: 'granted' };
const permissions = { permissions: ['geolocation'] };
const inventory = [
  ['close', {}],
  ['crash', {}],
  ['crashGpuProcess', {}],
  ['executeBrowserCommand', { commandId: 'openTabSearch' }],
  ['setPermission', permission],
  ['grantPermissions', permissions],
  ['resetPermissions', {}],
  ['setGlobalPrivacyControl', { gpc: true }],
  ['getGlobalPrivacyControl', {}],
  ['addPrivacySandboxEnrollmentOverride', { url: origin }],
  ['addMockCamera', { deviceId: 'test' }],
  ['getBrowserCommandLine', {}],
  ['getHistograms', { query: 'test' }],
  ['getHistogram', { name: 'test' }],
  ['setDockTile', { badgeLabel: 'test' }],
  ['setWindowBounds', { windowId, bounds }],
  ['setContentsSize', { windowId, width: 800 }],
];

async function createContext(w) {
  answerWith(w, 'Target.createBrowserContext', { result: { browserContextId } });
  assert.deepEqual((await w.send('Target.createBrowserContext')).result, { browserContextId });
}

for (const [name, base] of inventory) {
  const method = `Browser.${name}`;
  test(`${method} stays off the wire on each session route`, { timeout: 5000 }, async (t) => {
    const { w, routes } = await sessions(t);
    const forms = [base];
    if (['setPermission', 'grantPermissions', 'resetPermissions'].includes(name)) {
      await createContext(w);
      forms.push(
        { ...base, origin },
        { ...base, origin: protectedOrigin },
        { ...base, origin, browserContextId: 'foreign' },
        { ...base, origin, browserContextId },
        { ...base, browserContextId }
      );
    }
    if (name === 'setWindowBounds' || name === 'setContentsSize') {
      answerWith(w, lookup, { result: windowResult });
      assert.deepEqual((await w.send(lookup, {}, routes.page)).result, windowResult);
    }
    for (const [route, session] of Object.entries(routes)) {
      await t.test(route, async () => {
        for (const params of forms) {
          const label = `${route}: ${method} ${JSON.stringify(params)}`;
          const start = w.sent.length;
          const reply = await w.send(method, params, session);
          assert.deepEqual(
            w.sent.slice(start).filter((m) => m.method === method),
            [],
            label
          );
          refusal(reply, label);
        }
      });
    }
  });
}

test('Browser.getVersion still reaches the wire on each session route', {
  timeout: 5000,
}, async (t) => {
  const { w, routes } = await sessions(t);
  for (const [route, sessionId] of Object.entries(routes)) {
    const before = w.sent.length;
    const method = 'Browser.getVersion';
    const reply = await w.send(method, {}, sessionId);
    assert.deepEqual(reply.result.slicc, { route: 'devtools' }, route);
    assert.ok(
      w.sent
        .slice(before)
        .some((m) => m.method === method && m.id === reply.id && m.sessionId === sessionId),
      route
    );
  }
});

for (const [method, matching] of [
  [lookup, { targetId: 'page' }],
  [readBounds, { windowId }],
]) {
  test(`${method} derives its result from the current page session`, {
    timeout: 5000,
  }, async (t) => {
    const { w, routes } = await sessions(t);
    w.target('other');
    await w.attach('other');
    answerWith(w, lookup, { result: windowResult });
    w.target('protected').info.url = protectedOrigin;
    for (const [route, session] of Object.entries(routes)) {
      await t.test(route, async () => {
        const forms =
          method === lookup
            ? [
                [{}, 'match'],
                [matching, 'match'],
                [{ targetId: 'other' }, 'refuse'],
                [{ targetId: 'protected' }, 'refuse'],
                [{ targetId: 'unknown' }, 'refuse'],
              ]
            : [
                [matching, 'match'],
                [{}, 'refuse'],
                [{ windowId: 71 }, 'compare'],
                [{ windowId: '37' }, 'refuse'],
              ];
        for (const [params, expected] of forms) {
          const start = w.sent.length;
          const reply = await w.send(method, params, session);
          const reads = w.sent
            .slice(start)
            .filter((m) => m.method === lookup || m.method === readBounds);
          const allowed = route === 'page' && expected === 'match';
          if (allowed)
            assert.deepEqual(reply.result, method === lookup ? windowResult : { bounds });
          else refusal(reply, `${method} ${route} ${JSON.stringify(params)}`);
          const compareId = route === 'page' && expected === 'compare';
          assert.deepEqual(
            reads.map(({ method, params, sessionId }) => [method, params, sessionId]),
            allowed || compareId ? [[lookup, { targetId: 'page' }, routes.page]] : [],
            `${route} ${JSON.stringify(params)}`
          );
        }
      });
    }
  });

  test(`${method} refuses before lookup when the session's target has become protected`, {
    timeout: 5000,
  }, async (t) => {
    const { w, routes } = await sessions(t);
    w.targets.get('page').info.url = protectedOrigin;
    const start = w.sent.length;
    const reply = await w.send(method, matching, routes.page);
    assert.deepEqual(
      w.sent.slice(start).filter((m) => m.method.startsWith('Browser.')),
      []
    );
    refusal(reply, method);
  });

  test(`${method} withholds missing or malformed window information`, {
    timeout: 5000,
  }, async (t) => {
    const { w, routes } = await sessions(t);
    for (const payload of [
      { error: { code: -32000, message: 'no window' } },
      { result: { bounds } },
      { result: { windowId } },
      { result: { windowId, bounds: 'invalid' } },
      { result: { windowId, bounds: [] } },
    ]) {
      answerWith(w, lookup, payload);
      refusal(await w.send(method, matching, routes.page), JSON.stringify(payload));
    }
  });

  for (const change of ['detach', 'protected']) {
    test(`${method} withholds a window reply after ${change}`, { timeout: 5000 }, async (t) => {
      const { w, routes } = await sessions(t);
      w.hold((m) => m.method === lookup);
      const read = w.request(method, matching, routes.page);
      await flush();
      const held = w.held.find((m) => m.method === lookup && m.sessionId === routes.page);
      assert.ok(held, `waiting for ${lookup} on ${routes.page}; saw ${JSON.stringify(w.held)}`);
      if (change === 'detach')
        w.emit({
          method: 'Target.detachedFromTarget',
          params: { sessionId: routes.page, targetId: 'page' },
        });
      else w.targets.get('page').info.url = protectedOrigin;
      w.release(held, { result: windowResult });
      const reply = await read.answer;
      refusal(reply, change);
      await flush();
      assert.deepEqual(
        w.delivered.filter((m) => m.id === read.id && m.sessionId === routes.page),
        [reply]
      );
    });
  }
}

test('an attached client can detach, dispose its context and disconnect without closing the browser', {
  timeout: 5000,
}, async (t) => {
  let closed = 0;
  let connection;
  const w = protocol(t, (raw, own) => {
    raw.close = () => {
      closed++;
    };
    connection = guardProtected(raw, own);
    return connection;
  });
  w.target('page');
  const sessionId = await w.attach('page');
  await createContext(w);
  for (const [method, params] of [
    ['Target.detachFromTarget', { sessionId }],
    ['Target.disposeBrowserContext', { browserContextId }],
  ]) {
    const { id, result } = await w.send(method, params);
    assert.deepEqual(result, {});
    assert.deepEqual(
      w.clients().find((m) => m.id === id),
      { id, method, params }
    );
  }
  const error = { code: -32000, message: 'context no longer exists' };
  answerWith(w, 'Target.disposeBrowserContext', { error });
  assert.deepEqual(
    (await w.send('Target.disposeBrowserContext', { browserContextId })).error,
    error
  );
  assert.equal(closed, 0);
  connection.close();
  assert.equal(closed, 1);
  assert.ok(!w.sent.some((m) => m.method === 'Browser.close'));
});
