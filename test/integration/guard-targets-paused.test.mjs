import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRESENT_REFUSAL, PROTECTED, SHOWN_REFUSAL, UNGUARDED } from '../../src/seed/guard.js';
import {
  fakeBrowser,
  flush,
  ORDINARY,
  OTHER,
  passed,
  refused,
  SEVEN,
  VAULT,
} from './guard-fake.mjs';

test('a frame that loads seven in a page the program loaded is failed into an error page, and the tab stays driven', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY, {
    frames: [
      { id: 'ordinary', url: ORDINARY, securityOrigin: 'https://ordinary.example' },
      {
        id: 'child',
        parentId: 'ordinary',
        url: 'about:blank',
        securityOrigin: 'https://ordinary.example',
      },
    ],
  });
  const session = await browser.attach('ordinary');
  const guardian = browser.guardian('ordinary');
  await passed(browser, 'Page.navigate', { url: ORDINARY }, session);
  browser.navigate('ordinary', ORDINARY);
  browser.emit({
    method: 'Fetch.requestPaused',
    sessionId: guardian,
    params: {
      requestId: 'framed',
      request: { url: SEVEN },
      resourceType: 'Document',
      frameId: 'child',
    },
  });
  const error = {
    id: 'child',
    parentId: 'ordinary',
    url: 'chrome-error://chromewebdata/',
    securityOrigin: '://',
    unreachableUrl: `${SEVEN}?secret`,
  };
  for (const sessionId of [guardian, session])
    browser.emit({
      method: 'Page.frameNavigated',
      sessionId,
      params: { frame: error, type: 'Navigation' },
    });
  browser.emit({
    method: 'Page.frameRequestedNavigation',
    sessionId: session,
    params: { frameId: 'child', url: SEVEN, reason: 'scriptInitiated' },
  });
  await flush();
  assert.deepEqual(
    browser.internal('Fetch.failRequest').map((m) => [m.params.requestId, m.params.errorReason]),
    [['framed', 'BlockedByClient']]
  );
  assert.deepEqual(browser.events('Page.frameRequestedNavigation'), []);
  const [navigated] = browser.events('Page.frameNavigated');
  assert.equal(navigated.params.frame.url, 'chrome-error://chromewebdata/');
  assert.equal('unreachableUrl' in navigated.params.frame, false);
  await passed(browser, 'Runtime.evaluate', { expression: '1' }, session);
});

test('a new tab opens in the background, and closing the client releases the guardians', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  await browser.attach('ordinary');
  const before = browser.sent.length;
  await passed(browser, 'Target.createTarget', { url: OTHER });
  assert.equal(browser.forwarded('Target.createTarget', before)[0].params.background, true);
  await passed(browser, 'Target.createTarget', { url: OTHER, background: false });
  const guardian = browser.guardian('ordinary');
  browser.client.close();
  const detached = browser.sent.filter((m) => m.method === 'Target.detachFromTarget');
  assert.deepEqual(
    detached.map((m) => m.params.sessionId),
    [guardian]
  );
});

for (const route of ['devtools', 'extension', 'link'])
  for (const detach of ['prompt', 'lagging'])
    test(`${route}, ${detach} detach: a protected error commit cannot deliver lifecycle events ahead of its guardian notification`, async (t) => {
      const b = fakeBrowser(t, { route: { kind: route } });
      const root = route === 'extension' ? 'different-frame-id' : 'tab';
      const tab = b.page('tab', ORDINARY, {
        frames: [{ id: root, url: ORDINARY, loaderId: 'ordinary' }],
      });
      if (detach === 'lagging') b.replies.set('Target.detachFromTarget', 'hold');
      b.page('other', OTHER);
      const sessions = [await b.attach('tab'), await b.attach('tab')];
      const other = await b.attach('other');
      const methods = ['Runtime.executionContextsCleared', 'DOM.documentUpdated'];
      for (const session of [...sessions, other])
        for (const domain of ['Runtime', 'DOM']) await passed(b, `${domain}.enable`, {}, session);
      const signal = () => {
        for (const sessionId of [...sessions, other])
          for (const method of methods) b.emit({ method, sessionId, params: {} });
      };
      const pause = (params) =>
        b.emit({
          method: 'Fetch.requestPaused',
          sessionId: b.guardian('tab'),
          params: {
            requestId: 'blocked',
            request: { url: SEVEN },
            resourceType: 'Document',
            frameId: root,
            ...params,
          },
        });
      await passed(b, 'Page.navigate', { url: ORDINARY }, sessions[0]);
      pause({ requestId: 'ordinary-hop', request: { url: OTHER } });
      pause({ requestId: 'redirect', redirectedRequestId: 'ordinary-hop' });
      signal();
      await flush();
      assert.deepEqual(
        b.internal('Fetch.continueRequest').map((m) => m.params.requestId),
        ['ordinary-hop']
      );
      assert.deepEqual(
        b.internal('Fetch.fulfillRequest').map((m) => m.params.responseCode),
        [204]
      );
      for (const method of methods)
        assert.deepEqual(
          b.events(method).map((m) => m.sessionId),
          [...sessions, other]
        );
      const before = b.got.length;
      const guardian = b.guardian('tab');
      const frame = {
        id: root,
        loaderId: 'error',
        url: 'chrome-error://chromewebdata/',
        unreachableUrl: SEVEN,
        securityOrigin: '://',
      };
      b.replies.set('Fetch.failRequest', 'hold');
      b.emit({ method: methods[0], sessionId: sessions[0], params: {} });
      queueMicrotask(() => {
        pause({});
        tab.frames = [frame];
        tab.info.url = SEVEN;
        signal();
      });
      await flush();
      assert.deepEqual(
        b.internal('Fetch.failRequest').map((m) => m.params.requestId),
        ['blocked']
      );
      for (const method of methods)
        assert.deepEqual(
          b.events(method, before).map((m) => m.sessionId),
          [other],
          method
        );
      assert.deepEqual(
        b.events('Target.detachedFromTarget', before).map((m) => m.params.sessionId),
        sessions
      );
      await refused(
        b,
        'Target.attachToTarget',
        { targetId: 'tab', flatten: true },
        undefined,
        PROTECTED
      );
      b.emit({ method: 'Page.frameNavigated', sessionId: guardian, params: { frame } });
      signal();
      await flush();
      for (const method of methods)
        assert.deepEqual(
          b.events(method, before).map((m) => m.sessionId),
          [other, other],
          method
        );
      assert.equal(b.events('Target.detachedFromTarget', before).length, sessions.length);
    });

test('a known root with a different frame id is not an untouched embedded child', async (t) => {
  const b = fakeBrowser(t, { route: { kind: 'extension' } });
  b.page('tab', ORDINARY, { frames: [{ id: 'root', url: ORDINARY, loaderId: 'ordinary' }] });
  const session = await b.attach('tab');
  b.emit({
    method: 'Fetch.requestPaused',
    sessionId: b.guardian('tab'),
    params: {
      requestId: 'main',
      resourceType: 'Document',
      frameId: 'root',
      request: { url: VAULT },
    },
  });
  await flush();
  assert.deepEqual(
    b.internal('Fetch.failRequest').map((m) => m.params.requestId),
    ['main']
  );
  assert.deepEqual(
    b.events('Target.detachedFromTarget').map((m) => m.params.sessionId),
    [session]
  );
});

test('a root error page for a protected URL cuts the tab; the client is told and refused', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  await passed(browser, 'Target.setDiscoverTargets', { discover: true });
  const session = await browser.attach('ordinary');
  const error = {
    id: 'ordinary',
    url: 'chrome-error://chromewebdata/',
    securityOrigin: '://',
    unreachableUrl: `${SEVEN}?walked`,
  };
  browser.emit({
    method: 'Page.frameNavigated',
    sessionId: browser.guardian('ordinary'),
    params: { frame: error },
  });
  await flush();
  assert.deepEqual(
    browser.events('Target.detachedFromTarget').map((m) => m.params.sessionId),
    [session]
  );
  await refused(browser, 'Runtime.evaluate', {}, session, UNGUARDED);
  await refused(
    browser,
    'Target.attachToTarget',
    { targetId: 'ordinary', flatten: true },
    undefined,
    PROTECTED
  );
});

test('a paused popup or iframe is resumed, watched and announced only once its first document is ordinary', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('watcher', ORDINARY);
  const session = await browser.attach('watcher');
  const popups = {
    good: browser.page('good', '', { openerId: 'watcher' }),
    bad: browser.page('bad', '', { openerId: 'watcher' }),
    frame: browser.page('frame', '', { type: 'iframe', parentFrameId: 'watcher' }),
  };
  for (const [id, { info }] of Object.entries(popups))
    browser.emit({
      method: 'Target.attachedToTarget',
      ...(id === 'frame' ? { sessionId: session } : {}),
      params: { sessionId: `auto-${id}`, targetInfo: info, waitingForDebugger: true },
    });
  for (let i = 0; i < 6; i += 1) await flush();
  const resumed = browser.internal('Runtime.runIfWaitingForDebugger').map((m) => m.sessionId);
  assert.deepEqual(resumed.sort(), ['auto-bad', 'auto-frame', 'auto-good']);
  assert.deepEqual(
    browser.internal('Fetch.enable').filter((m) => m.sessionId !== browser.guardian('watcher')),
    []
  );
  assert.equal(browser.events('Target.attachedToTarget').length, 1, 'nothing announced yet');
  const commit = (id, url) => {
    browser.targets.get(id).info.url = url;
    browser.emit({
      method: 'Page.frameNavigated',
      sessionId: browser.guardian(id),
      params: { frame: { id, url, securityOrigin: new URL(url).origin } },
    });
  };
  commit('good', OTHER);
  commit('bad', VAULT);
  commit('frame', 'https://frame.example/inner');
  for (let i = 0; i < 12; i += 1) await flush();
  const announced = browser
    .events('Target.attachedToTarget')
    .slice(1)
    .map((m) => [
      m.params.targetInfo.targetId,
      m.params.targetInfo.url,
      m.params.waitingForDebugger,
    ]);
  assert.deepEqual(announced.sort(), [
    ['frame', 'https://frame.example/inner', false],
    ['good', OTHER, false],
  ]);
  assert.ok(
    browser.internal('Target.detachFromTarget').some((m) => m.params.sessionId === 'auto-bad')
  );
  await passed(browser, 'Runtime.evaluate', {}, 'auto-good');
  await refused(browser, 'Runtime.evaluate', {}, 'auto-bad', UNGUARDED);
});

test('a paused new page is released once the guardian is attached, before its checks answer', async (t) => {
  const browser = fakeBrowser(t);
  const fresh = browser.page('fresh', 'about:blank');
  browser.replies.set('Fetch.enable', 'hold');
  browser.emit({
    method: 'Target.attachedToTarget',
    params: { sessionId: 'paused-fresh', targetInfo: fresh.info, waitingForDebugger: true },
  });
  for (let i = 0; i < 6; i += 1) await flush();
  assert.deepEqual(
    browser.events('Target.attachedToTarget').map((m) => m.params.waitingForDebugger),
    [true]
  );
  assert.equal(browser.internal('Fetch.enable').length, 1, 'Fetch was asked before the release');
});

test('with browser auto-attach on, a created tab is answered only after its attach is announced', async (t) => {
  const browser = fakeBrowser(t);
  await passed(browser, 'Target.setAutoAttach', {
    autoAttach: true,
    flatten: true,
    waitForDebuggerOnStart: true,
  });
  await passed(browser, 'Target.setDiscoverTargets', { discover: true });
  browser.replies.set('Target.createTarget', ({ url }) => {
    const target = browser.page('made', url);
    browser.emit({ method: 'Target.targetCreated', params: { targetInfo: target.info } });
    setTimeout(() =>
      browser.emit({
        method: 'Target.attachedToTarget',
        params: { sessionId: 'made-session', targetInfo: target.info, waitingForDebugger: true },
      })
    );
    return { targetId: 'made' };
  });
  const reply = await browser.request('Target.createTarget', { url: 'about:blank' });
  assert.equal(reply.result.targetId, 'made');
  const order = browser.got.map((m) => m.method ?? `reply ${m.id}`);
  assert.ok(
    order.indexOf('Target.attachedToTarget') < order.indexOf(`reply ${reply.id}`),
    JSON.stringify(order)
  );
  assert.deepEqual(
    browser.internal('Emulation.setFocusEmulationEnabled'),
    [],
    'attaching does not focus a background tab'
  );
});

test('a redirect hop into seven leaves the driven tab on its page; a direct load fails into an error', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  await browser.attach('ordinary');
  const guardian = browser.guardian('ordinary');
  const paused = (requestId, extra) =>
    browser.emit({
      method: 'Fetch.requestPaused',
      sessionId: guardian,
      params: {
        requestId,
        request: { url: VAULT },
        resourceType: 'Document',
        frameId: 'ordinary',
        ...extra,
      },
    });
  paused('hop', { redirectedRequestId: 'first' });
  paused('direct');
  await flush();
  assert.deepEqual(
    browser
      .internal('Fetch.fulfillRequest')
      .map((m) => [m.params.requestId, m.params.responseCode]),
    [['hop', 204]]
  );
  assert.deepEqual(
    browser.internal('Fetch.failRequest').map((m) => m.params.requestId),
    ['direct']
  );
});

test('an extension frame only listed as a child target still blocks screenshots and input', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  const session = await browser.attach('ordinary');
  browser.page('autofill', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/menu.html', {
    type: 'iframe',
    parentId: 'ordinary',
  });
  await refused(
    browser,
    'Input.dispatchMouseEvent',
    { type: 'mousePressed', x: 1, y: 1 },
    session,
    SHOWN_REFUSAL
  );
  await refused(browser, 'Page.printToPDF', {}, session, PRESENT_REFUSAL);
});

test('on the link route an extension frame found only in the pierced DOM blocks input; a page without one takes it', async (t) => {
  const browser = fakeBrowser(t, { route: { kind: 'link' } });
  browser.page('ordinary', ORDINARY);
  const session = await browser.attach('ordinary');
  const menu = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/menu.html';
  const frame = { nodeName: 'IFRAME', attributes: ['src', menu] };
  const host = {
    nodeName: 'DIV',
    shadowRoots: [{ nodeName: '#document-fragment', children: [frame] }],
  };
  const page = (inner) => ({
    root: {
      nodeName: '#document',
      children: [{ nodeName: 'IFRAME', contentDocument: { children: inner } }],
    },
  });
  const click = { type: 'mousePressed', x: 1, y: 1 };
  browser.replies.set('DOM.getDocument', () => page([host]));
  await refused(browser, 'Input.dispatchMouseEvent', click, session, SHOWN_REFUSAL);
  browser.replies.set('DOM.getDocument', () => page([]));
  await passed(browser, 'Input.dispatchMouseEvent', click, session);
  assert.ok(browser.internal('DOM.getDocument').every((m) => m.params.pierce === true));
});

test('a session Chrome no longer knows is answered with Chrome’s own error and then forgotten', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  const session = await browser.attach('ordinary');
  browser.replies.set('Page.enable', 'hold');
  const before = browser.sent.length;
  const pending = browser.request('Page.enable', {}, session);
  await flush();
  const asked = browser.forwarded('Page.enable', before)[0];
  const gone = { code: -32001, message: 'Session with given id not found.' };
  browser.emit({ id: asked.id, error: gone });
  const reply = await pending;
  assert.deepEqual([reply.sessionId, reply.error], [session, gone]);
  await refused(browser, 'Runtime.enable', {}, session, gone.message);
});
