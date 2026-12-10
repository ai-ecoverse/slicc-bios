import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED, SIGNIN_HELD } from '../../src/seed/guard.js';
import { hold } from '../../src/seed/held.js';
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
const setBounds = 'Browser.setWindowBounds';
const size = { width: 1280, height: 720 };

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
  ['setGlobalPrivacyControl', { gpc: true }],
  ['getGlobalPrivacyControl', {}],
  ['addPrivacySandboxEnrollmentOverride', { url: origin }],
  ['addMockCamera', { deviceId: 'test' }],
  ['getBrowserCommandLine', {}],
  ['getHistograms', { query: 'test' }],
  ['getHistogram', { name: 'test' }],
  ['setDockTile', { badgeLabel: 'test' }],
  ['setContentsSize', { windowId, width: 800 }],
];

async function createContext(w) {
  answerWith(w, 'Target.createBrowserContext', { result: { browserContextId } });
  assert.deepEqual((await w.send('Target.createBrowserContext')).result, { browserContextId });
}

for (const [name, params] of inventory) {
  const method = `Browser.${name}`;
  test(`${method} stays off the wire on each session route`, { timeout: 5000 }, async (t) => {
    const { w, routes } = await sessions(t);
    if (name === 'setContentsSize') {
      answerWith(w, lookup, { result: windowResult });
      assert.deepEqual((await w.send(lookup, {}, routes.page)).result, windowResult);
    }
    for (const [route, session] of Object.entries(routes)) {
      await t.test(route, async () => {
        const start = w.sent.length;
        const reply = await w.send(method, params, session);
        assert.deepEqual(
          w.sent.slice(start).filter((m) => m.method === method),
          []
        );
        refusal(reply, route);
      });
    }
  });
}

for (const [method, base] of [
  ['Browser.setPermission', permission],
  ['Browser.grantPermissions', permissions],
  ['Browser.resetPermissions', {}],
]) {
  test(`${method} preserves ordinary context calls on each session route`, {
    timeout: 5000,
  }, async (t) => {
    const { w, routes } = await sessions(t);
    await createContext(w);
    for (const session of Object.values(routes)) {
      const params =
        method === 'Browser.resetPermissions'
          ? { browserContextId }
          : { ...base, origin, browserContextId };
      const { id, result } = await w.send(method, params, session);
      assert.deepEqual(result, {});
      assert.deepEqual(
        w.clients().find((m) => m.id === id),
        { id, method, params, ...(session ? { sessionId: session } : {}) }
      );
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
  [setBounds, { windowId, bounds: size }],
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
                [{ ...matching, windowId: 71 }, 'compare'],
                [{ ...matching, windowId: '37' }, 'refuse'],
                ...(method === setBounds
                  ? [
                      [{ windowId, bounds }, 'refuse'],
                      [{ windowId, bounds: { width: 0, height: 720 } }, 'refuse'],
                    ]
                  : []),
              ];
        for (const [params, expected] of forms) {
          const start = w.sent.length;
          const reply = await w.send(method, params, session);
          const reads = w.sent.slice(start).filter((m) => m.method.startsWith('Browser.'));
          const allowed = route === 'page' && expected === 'match';
          if (allowed) {
            assert.deepEqual(
              reply.result,
              method === lookup ? windowResult : method === readBounds ? { bounds } : {}
            );
            assert.equal(w.sent.length - start, method === setBounds ? 6 : 4, 'all CDP calls');
          } else
            assert.equal(reply.error?.message, PROTECTED, `${route} ${JSON.stringify(params)}`);
          const probe = [lookup, { targetId: 'page' }, routes.page];
          const checked = route === 'page' && expected !== 'refuse' ? [probe] : [];
          if (allowed && method === setBounds)
            checked.push(probe, [setBounds, params, routes.page]);
          assert.deepEqual(
            reads.map(({ method, params, sessionId }) => [method, params, sessionId]),
            checked,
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
      const start = w.sent.length;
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
      assert.ok(!w.sent.slice(start).some((m) => m.method === setBounds));
      assert.deepEqual(
        w.delivered.filter((m) => m.id === read.id && m.sessionId === routes.page),
        [reply]
      );
    });
  }
}

for (const outcome of ['ordinary', 'protected', 'held sign-in', 'timeout']) {
  test(`resize before publication: ${outcome}`, { timeout: 5000 }, async (t) => {
    const w = protocol(t);
    await createContext(w);
    const targetId = `first-page-${outcome}`;
    const { info } = w.target(targetId);
    info.browserContextId = browserContextId;
    const session = `client-${targetId}`;
    w.hold((m) => m.method === 'Page.getFrameTree' && m.sessionId === session);
    w.attached(targetId);
    await flush();
    const [proof] = w.held;
    assert.equal(
      proof?.sessionId,
      session,
      `waiting for attachment proof; saw ${JSON.stringify(w.held)}`
    );
    const published = () =>
      w.delivered.some(
        (m) => m.method === 'Target.attachedToTarget' && m.params.sessionId === session
      );
    if (outcome === 'ordinary')
      assert.equal(
        (await w.send(setBounds, { windowId, bounds }, session)).error?.message,
        PROTECTED
      );
    if (outcome === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
    const resize = w.request(setBounds, { windowId, bounds: size }, session);
    await flush();
    assert.equal(published(), false);
    assert.equal(
      w.delivered.find((m) => m.id === resize.id),
      undefined,
      'resize must wait for publication'
    );
    assert.ok(!w.sent.some((m) => m.method === lookup || m.method === setBounds));
    if (outcome === 'protected') info.url = protectedOrigin;
    if (outcome === 'held sign-in') hold(targetId);
    if (outcome === 'timeout') {
      t.mock.timers.tick(10000);
      assert.equal((await resize.answer).error?.message, PROTECTED);
      t.mock.timers.reset();
    }
    answerWith(w, lookup, { result: windowResult });
    w.release(proof);
    const reply = await resize.answer;
    await flush();
    if (outcome === 'ordinary') {
      assert.equal(published(), true);
      assert.deepEqual(reply.result, {});
      assert.equal(w.sent.filter((m) => m.method === setBounds).length, 1);
    } else {
      assert.equal(reply.error?.message, outcome === 'held sign-in' ? SIGNIN_HELD : PROTECTED);
      assert.ok(!w.sent.some((m) => m.method === lookup || m.method === setBounds));
    }
  });
}

for (const outcome of ['placed', 'protected frame', 'timeout']) {
  test(`resize during frame placement: ${outcome}`, { timeout: 5000 }, async (t) => {
    const w = protocol(t);
    const { tree } = w.target('page');
    const session = await w.attach('page');
    w.hold((m) => m.method === 'Page.getFrameTree' && m.sessionId === 'guard-page');
    w.emit({ method: 'Page.frameNavigated', params: { frame: tree.frame }, sessionId: session });
    await flush();
    const [placement] = w.held;
    assert.equal(
      placement?.method,
      'Page.getFrameTree',
      `waiting for placement; saw ${JSON.stringify(w.held)}`
    );
    if (outcome === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
    const resize = w.request(setBounds, { windowId, bounds: size }, session);
    await flush();
    assert.equal(
      w.delivered.find((m) => m.id === resize.id),
      undefined,
      'resize must wait for placement'
    );
    assert.ok(!w.sent.some((m) => m.method === lookup || m.method === setBounds));
    answerWith(w, lookup, { result: windowResult });
    if (outcome === 'timeout') {
      t.mock.timers.tick(10000);
      assert.equal((await resize.answer).error?.message, PROTECTED);
      t.mock.timers.reset();
    }
    if (outcome === 'protected frame')
      tree.frame = { ...tree.frame, url: protectedOrigin, securityOrigin: protectedOrigin };
    w.release(placement);
    const reply = await resize.answer;
    if (outcome === 'placed') assert.deepEqual(reply.result, {});
    else assert.equal(reply.error?.message, PROTECTED);
    await flush();
    assert.equal(w.sent.filter((m) => m.method === setBounds).length, outcome === 'placed' ? 1 : 0);
  });
}

async function firstPage(t) {
  const w = protocol(t);
  await createContext(w);
  const id = `first-page-${t.name}`;
  const { info } = w.target(id, 'page', {
    id,
    url: 'about:blank',
    securityOrigin: '://',
  });
  Object.assign(info, { browserContextId, title: '', attached: false });
  w.emit({ method: 'Target.targetCreated', params: { targetInfo: info } });
  info.attached = true;
  w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: info } });
  const session = await w.attach(info.targetId);
  answerWith(w, lookup, { result: windowResult });
  assert.deepEqual((await w.send(lookup, {}, session)).result, windowResult);
  return { w, info, session };
}

for (const stage of ['lookup', 'confirm', 'reply']) {
  test(`the new blank page gets its title during resize: ${stage}`, {
    timeout: 5000,
  }, async (t) => {
    const { w, info, session } = await firstPage(t);
    let lookups = 0;
    w.hold((call) => {
      if (call.method === lookup) {
        lookups++;
        if ((stage === 'lookup' && lookups === 1) || (stage === 'confirm' && lookups === 2))
          return true;
        queueMicrotask(() => w.release(call, { result: windowResult }));
        return true;
      }
      return stage === 'reply' && call.method === setBounds;
    });
    const resize = w.request(setBounds, { windowId, bounds: size }, session);
    await flush();
    const [probe] = w.held;
    assert.equal(
      probe?.method,
      stage === 'reply' ? setBounds : lookup,
      `waiting for ${stage}; saw ${JSON.stringify(w.held)}`
    );
    info.title = 'about:blank';
    w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: info } });
    w.release(probe, { result: stage === 'reply' ? {} : windowResult });
    assert.deepEqual(await resize.answer, { id: resize.id, sessionId: session, result: {} });
    assert.equal(lookups, 2);
    assert.equal(w.sent.filter((call) => call.method === setBounds).length, 1);
  });
}

for (const change of ['context', 'url', 'two revisions', 'other window', 'held']) {
  test(`a blank page title does not excuse ${change}`, { timeout: 5000 }, async (t) => {
    const { w, info, session } = await firstPage(t);
    const warnings = [];
    t.mock.method(console, 'warn', (line) => warnings.push(line));
    w.hold((m) => m.method === lookup);
    const resize = w.request(setBounds, { windowId, bounds: size }, session);
    await flush();
    const [probe] = w.held;
    assert.equal(
      probe?.method,
      lookup,
      `waiting for own-window lookup; saw ${JSON.stringify(w.held)}`
    );
    if (change === 'context') info.browserContextId = 'different-context';
    if (change === 'url') info.url = origin;
    if (change === 'two revisions')
      w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: info } });
    if (change === 'held') hold(info.targetId);
    info.title = 'about:blank';
    w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: info } });
    w.release(probe, { result: { bounds, windowId: change === 'other window' ? 71 : windowId } });
    assert.equal((await resize.answer).error?.message, change === 'held' ? SIGNIN_HELD : PROTECTED);
    assert.ok(!w.sent.some((call) => call.method === setBounds));
    if (change === 'context')
      assert.deepEqual(warnings, [
        'the CDP guard refused a window resize: {"stage":"lookup:revision:Target.targetInfoChanged","shown":true,"published":true,"page":true,"retired":false,"pendingTarget":false,"held":false,"unsafe":false,"failed":false,"locked":false}',
      ]);
  });
}

test('a page moved to another window before resize cannot change its former window', {
  timeout: 5000,
}, async (t) => {
  const { w, routes } = await sessions(t);
  let count = 0;
  w.hold((call) => {
    if (call.method !== lookup) return false;
    const result = { bounds, windowId: windowId + count++ };
    queueMicrotask(() => w.release(call, { result }));
    return true;
  });
  refusal(await w.send(setBounds, { windowId, bounds: size }, routes.page), 'moved');
  assert.ok(!w.sent.some((m) => m.method === setBounds));
});

for (const detach of [false, true]) {
  test('a page resize reports the host outcome, detach=' + detach, { timeout: 5000 }, async (t) => {
    const { w, routes } = await sessions(t);
    w.hold((call) => {
      if (call.method === lookup) queueMicrotask(() => w.release(call, { result: windowResult }));
      return call.method === lookup || call.method === setBounds;
    });
    const request = w.request(setBounds, { windowId, bounds: size }, routes.page);
    await flush();
    const held = w.held.find((m) => m.method === setBounds);
    assert.ok(held, 'waiting for the checked resize; saw ' + JSON.stringify(w.held));
    if (detach)
      w.emit({
        method: 'Target.detachedFromTarget',
        params: { sessionId: routes.page, targetId: 'page' },
      });
    const error = { code: -32000, message: 'no window' };
    w.release(held, { error });
    const reply = await request.answer;
    if (detach) refusal(reply, 'detached');
    else assert.deepEqual(reply.error, error);
    await flush();
    assert.deepEqual(
      w.delivered.filter((m) => m.id === request.id && m.sessionId === routes.page),
      [reply]
    );
  });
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
