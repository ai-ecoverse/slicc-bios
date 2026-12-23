import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAILED, GONE, NO_AUTO_ATTACH, PROTECTED, UNGUARDED } from '../../src/seed/guard.js';
import { hold, isHeld } from '../../src/seed/held.js';
import {
  fakeBrowser,
  flush,
  ORDINARY,
  OTHER,
  OWN,
  passed,
  refused,
  SEVEN,
  VAULT,
} from './guard-fake.mjs';
import { context, mixedBrowser, settled, TOP, VAULT_FRAME } from './guard-mixed-fixture.mjs';
import { ids } from './guard-targets-fixture.mjs';

test('the guardian fails protected documents as blocked by the client and lets the rest through', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  await browser.attach('ordinary');
  const guardian = browser.guardian('ordinary');
  for (const [requestId, url] of [
    ['seven', SEVEN],
    ['vault', 'https://VAULT.sliccy.ai./x'],
    ['own', `${OWN}/`],
    [
      'signin',
      'https://ims.example/authorize?redirect_uri=https%3A%2F%2Fwww.sliccy.ai%2Fauth%2Fcallback',
    ],
    ['ordinary', OTHER],
  ])
    browser.emit({
      method: 'Fetch.requestPaused',
      sessionId: guardian,
      params: { requestId, request: { url }, resourceType: 'Document', frameId: 'ordinary' },
    });
  await flush();
  const failed = browser
    .internal('Fetch.failRequest')
    .map((m) => [m.params.requestId, m.params.errorReason]);
  assert.deepEqual(
    failed,
    ['seven', 'vault', 'own', 'signin'].map((id) => [id, 'BlockedByClient'])
  );
  assert.deepEqual(
    browser.internal('Fetch.continueRequest').map((m) => m.params.requestId),
    ['ordinary']
  );
  assert.equal(browser.events('Fetch.requestPaused').length, 0);
});

test('a tab session only takes tab commands', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('tab', ORDINARY, { type: 'tab' });
  browser.page('seventab', SEVEN, { type: 'tab' });
  const session = await browser.attach('tab');
  await refused(browser, 'Runtime.evaluate', {}, session, /tab session only takes/);
  await passed(browser, 'Target.setAutoAttach', { autoAttach: true, flatten: true }, session);
  await refused(
    browser,
    'Target.attachToTarget',
    { targetId: 'seventab', flatten: true },
    undefined,
    PROTECTED
  );
});

for (const [source, main] of [
  ['guardian', 'driven'],
  ['client', 'driven'],
  ['client (main frame id unlike the target id, as on the extension route)', 'main-frame'],
]) {
  test(`a protected default context in the main frame on the ${source} session cuts a driven tab before a frame commit is reported`, async (t) => {
    const browser = fakeBrowser(t);
    const frames = [{ id: main, url: ORDINARY, securityOrigin: 'https://ordinary.example' }];
    browser.page('driven', ORDINARY, { frames });
    const session = await browser.attach('driven');
    const sessionId = source === 'guardian' ? browser.guardian('driven') : session;
    browser.emit({
      method: 'Runtime.executionContextCreated',
      sessionId,
      params: {
        context: {
          id: 37,
          uniqueId: 'new-context',
          origin: 'https://vault.sliccy.ai',
          name: '',
          auxData: { type: 'default', isDefault: true, frameId: main },
        },
      },
    });
    await flush();
    assert.deepEqual(browser.events('Runtime.executionContextCreated'), []);
    assert.deepEqual(
      browser.events('Target.detachedFromTarget').map((m) => m.params.sessionId),
      [session]
    );
    await refused(browser, 'Runtime.evaluate', {}, session, UNGUARDED);
  });
}

for (const [where, frameId, kept] of [
  ['an already loaded vault child', 'child', true],
  ['the main frame (its id is not the target id)', 'main-frame', false],
]) {
  test(`a protected context that Runtime.enable replays for ${where} before the guard has the frame tree ${kept ? 'keeps the tab' : 'cuts the tab'}`, async (t) => {
    const browser = mixedBrowser(t, { child: null });
    browser.page('top', TOP, {
      frames: [
        { id: 'main-frame', url: TOP, securityOrigin: 'https://echo.sliccy.ai', loaderId: 'm-1' },
        {
          id: 'child',
          parentId: 'main-frame',
          url: VAULT_FRAME,
          securityOrigin: 'https://vault.sliccy.ai',
          loaderId: 'child-1',
        },
      ],
    });
    browser.replies.set('Runtime.enable', (_, sessionId) => {
      const params = context(8, frameId, 'https://vault.sliccy.ai');
      browser.emit({ method: 'Runtime.executionContextCreated', sessionId, params });
      return {};
    });
    const reply = await browser.request('Target.attachToTarget', {
      targetId: 'top',
      flatten: true,
    });
    await settled(browser);
    if (!kept) {
      assert.equal(reply.error?.message, PROTECTED, 'the attach is refused');
      return assert.equal(browser.guardian('top'), undefined, 'the guard lets go of the cut tab');
    }
    assert.equal(reply.error, undefined, `the tab is attached: ${reply.error?.message}`);
    assert.deepEqual(browser.events('Target.detachedFromTarget'), [], 'the tab is not cut');
    await passed(browser, 'Page.getFrameTree', {}, reply.result.sessionId);
  });
}

for (const route of ['devtools', 'extension', 'link'])
  test(`${route} evaluates in one identified default document, never whichever document becomes current`, async (t) => {
    const b = fakeBrowser(t, { route: { kind: route } });
    b.page('tab', ORDINARY);
    const session = await b.attach('tab');
    const params = { expression: '1', returnByValue: true };
    const check = async (uniqueContextId) => {
      await passed(b, 'Runtime.evaluate', params, session);
      assert.deepEqual(b.forwarded('Runtime.evaluate').at(-1).params, {
        ...params,
        uniqueContextId,
      });
    };
    await check('tab:tab/1');
    const first = b.forwarded('Runtime.evaluate').at(-1).params.uniqueContextId;
    b.replies.set('Runtime.evaluate', ({ uniqueContextId }) => {
      b.navigate('tab', OTHER);
      return uniqueContextId === first
        ? { error: { message: 'Context is no longer current' } }
        : { result: { value: 'replacement' } };
    });
    assert.equal(
      (await b.request('Runtime.evaluate', params, session)).error?.message,
      'Context is no longer current'
    );
    b.replies.delete('Runtime.evaluate');
    await check('tab:tab/2');
    b.emit({
      method: 'Runtime.executionContextsCleared',
      sessionId: b.guardian('tab'),
      params: {},
    });
    await refused(b, 'Runtime.evaluate', params, session, /^slicc: refused:/);
  });

test('a crash or a target change that turns a driven tab protected cuts it; a protected frame leaves it attached to the engine’s mixed-page projection', async (t) => {
  const browser = fakeBrowser(t);
  for (const id of ['framed', 'crashed', 'changed']) browser.page(id, ORDINARY);
  await passed(browser, 'Target.setDiscoverTargets', { discover: true });
  const sessions = {};
  for (const id of ['framed', 'crashed', 'changed']) sessions[id] = await browser.attach(id);
  const framed = browser.guardian('framed');
  browser.emit({
    method: 'Page.frameAttached',
    sessionId: framed,
    params: { frameId: 'child', parentFrameId: 'framed' },
  });
  browser.emit({
    method: 'Page.frameNavigated',
    sessionId: framed,
    params: {
      frame: {
        id: 'child',
        parentId: 'framed',
        url: SEVEN,
        securityOrigin: 'https://seven.sliccy.ai',
        loaderId: 'seven-loader',
      },
    },
  });
  browser.emit({
    method: 'Inspector.targetCrashed',
    sessionId: browser.guardian('crashed'),
    params: {},
  });
  const info = { ...browser.targets.get('changed').info, url: VAULT };
  browser.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: info } });
  await flush();
  await flush();
  for (const id of ['crashed', 'changed'])
    await refused(browser, 'Runtime.evaluate', {}, sessions[id], UNGUARDED);
  const detached = browser
    .events('Target.detachedFromTarget')
    .map((m) => m.params.targetId)
    .sort();
  assert.deepEqual(detached, ['changed', 'crashed']);
  await passed(browser, 'Page.enable', {}, sessions.framed);
  await refused(
    browser,
    'Runtime.evaluate',
    { expression: 'document.body.innerHTML' },
    sessions.framed,
    /^slicc: refused: /
  );
});

test('target events about targets the client never saw stay out, the rest pass, and a session the browser ended, also under a guardian it lost, is answered as the browser would', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  browser.page('seven', SEVEN);
  await browser.request('Target.getTargets');
  browser.emit({
    method: 'Target.targetCrashed',
    params: { targetId: 'seven', status: 'crashed' },
  });
  browser.emit({
    method: 'Target.targetCrashed',
    params: { targetId: 'ordinary', status: 'crashed' },
  });
  browser.emit({ method: 'Target.receivedMessageFromTarget', sessionId: 'unknown', params: {} });
  await flush();
  assert.deepEqual(
    browser.events('Target.targetCrashed').map((m) => m.params.targetId),
    ['ordinary']
  );
  const info = await passed(browser, 'Target.getTargetInfo', { targetId: 'ordinary' });
  assert.equal(info.result.targetInfo.targetId, 'ordinary');
  const session = await browser.attach('ordinary');
  await passed(browser, 'Target.detachFromTarget', { sessionId: session });
  await flush();
  assert.deepEqual(
    browser.events('Target.detachedFromTarget').map((m) => m.params.sessionId),
    [session]
  );
  await refused(browser, 'Runtime.evaluate', {}, session, GONE);
  await refused(browser, 'Runtime.evaluate', {}, 'never-handed-out', UNGUARDED);
  browser.page('closing', ORDINARY);
  const closing = await browser.attach('closing');
  browser.replies.set('Target.detachFromTarget', 'hold');
  browser.replies.set('Target.getTargetInfo', () => ({ error: { message: 'No target' } }));
  browser.emit({
    method: 'Target.detachedFromTarget',
    params: { sessionId: browser.guardian('closing') },
  });
  for (let i = 0; i < 4; i += 1) await flush();
  await refused(browser, 'Page.enable', {}, closing, GONE);
});

test('an attach answered without an attach event still gets a session', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  const quiet = new Map([['ordinary', 'quiet-session']]);
  browser.replies.set('Target.attachToTarget', ({ targetId }, sessionId, id) => {
    if (id >= 2 ** 30) return { sessionId: browser.open(targetId, undefined, 'guard') };
    browser.sessions.set(quiet.get(targetId), { targetId, by: 'client' });
    return { sessionId: quiet.get(targetId) };
  });
  const session = await browser.attach('ordinary');
  assert.equal(session, 'quiet-session');
  await passed(browser, 'Runtime.evaluate', {}, session);
});

test('an extension route that can’t auto-attach under a page answers as if it did', async (t) => {
  const browser = fakeBrowser(t, { route: { kind: 'extension', version: '8.0.0' } });
  browser.page('ordinary', ORDINARY);
  const session = await browser.attach('ordinary');
  browser.replies.set('Target.setAutoAttach', () => ({
    error: { code: -32000, message: NO_AUTO_ATTACH },
  }));
  const reply = await browser.request(
    'Target.setAutoAttach',
    { autoAttach: true, flatten: true },
    session
  );
  assert.deepEqual(reply.result, {});
  const root = await browser.request('Target.setAutoAttach', { autoAttach: true, flatten: true });
  assert.equal(root.error?.message, NO_AUTO_ATTACH);
  const version = await browser.request('Browser.getVersion');
  assert.deepEqual(version.result.slicc, { route: 'extension' });
});

test('a broken message or check drops only itself, and a closed browser closes the client', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  const session = await browser.attach('ordinary');
  const warned = [];
  t.mock.method(console, 'warn', (text) => warned.push(text));
  browser.emit({ method: 'Target.targetCreated', params: null });
  browser.replies.set('Page.getNavigationHistory', () => ({ entries: 'broken' }));
  const reply = await browser.request('Page.navigateToHistoryEntry', { entryId: 1 }, session);
  assert.equal(reply.error?.message, FAILED);
  await passed(browser, 'Runtime.evaluate', {}, session);
  assert.equal(warned.length, 2);
  let closed;
  browser.client.onclose = (why) => {
    closed = why;
  };
  browser.drop('the browser went away');
  assert.equal(closed, 'the browser went away');
  const before = browser.sent.length;
  browser.client.send(JSON.stringify({ id: 99, method: 'Browser.getVersion' }));
  assert.equal(browser.sent.length, before, 'nothing goes out after the browser closes');
});

test('a held tab’s tab target, its noopener children and a frame that shares seven’s origin stay unlisted; an ordinary frame in seven’s page is listed', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('seven', SEVEN);
  browser.page('ordinary', ORDINARY);
  browser.page('signin', 'https://ordinary.example/held-signin', { openerId: 'seven' });
  browser.page('child', '', { openerId: 'signin', canAccessOpener: false });
  browser.page('tab-signin', 'https://ordinary.example/held-signin', { type: 'tab' });
  browser.page('tab-ordinary', ORDINARY, { type: 'tab' });
  browser.page('tab-blank', 'about:blank', { type: 'tab' });
  browser.page('sprinkle', 'about:srcdoc', {
    type: 'iframe',
    parentFrameId: 'seven',
    frames: [{ id: 'sprinkle', url: 'about:srcdoc', securityOrigin: 'https://seven.sliccy.ai' }],
  });
  browser.page('framed', 'https://frame.example/', { type: 'iframe', parentFrameId: 'ordinary' });
  browser.page('orphan', 'https://frame.example/', { type: 'iframe', parentFrameId: 'nowhere' });
  const nested = { type: 'iframe', parentId: 'ordinary', parentFrameId: 'blank-host' };
  browser.page('nested', 'https://frame.example/inner', nested);
  const inSeven = { type: 'iframe', parentId: 'seven', parentFrameId: 'seven-host' };
  browser.page('nested-seven', 'https://frame.example/inner', inSeven);
  const { result } = await browser.request('Target.getTargets');
  assert.deepEqual(ids(result.targetInfos), [
    'framed',
    'nested',
    'nested-seven',
    'ordinary',
    'tab-blank',
    'tab-ordinary',
  ]);
  for (const targetId of ['nested', 'nested-seven'])
    await passed(browser, 'Target.getTargetInfo', { targetId });
  assert.equal(isHeld('child'), true, 'a held tab’s popups are held, noopener or not');
  await refused(browser, 'Target.getTargetInfo', { targetId: 'sprinkle' }, undefined, PROTECTED);
});

test('a paused new target is released once Fetch is armed and cut if its checks fail', async (t) => {
  const browser = fakeBrowser(t);
  const fresh = browser.page('fresh', 'about:blank');
  const late = browser.page('late', 'about:blank');
  browser.replies.set('Page.getFrameTree', 'hold');
  for (const { info } of [fresh, late])
    browser.emit({
      method: 'Target.attachedToTarget',
      params: { sessionId: `paused-${info.targetId}`, targetInfo: info, waitingForDebugger: true },
    });
  await flush();
  await flush();
  await flush();
  const shown = browser.events('Target.attachedToTarget').map((m) => m.params.sessionId);
  assert.deepEqual(shown, ['paused-fresh', 'paused-late']);
  await passed(browser, 'Runtime.runIfWaitingForDebugger', {}, 'paused-fresh');
  browser.emit({
    method: 'Target.detachedFromTarget',
    params: { sessionId: browser.guardian('late') },
  });
  await flush();
  await flush();
  await refused(browser, 'Runtime.evaluate', {}, 'paused-late', UNGUARDED);
});

test('a tab whose page turns out held is cut with it', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('seven', SEVEN);
  const tab = browser.page('tab', 'about:blank', { type: 'tab' });
  const popup = browser.page('popup', 'about:blank', { openerId: 'seven' });
  await browser.request('Target.getTargets');
  browser.emit({
    method: 'Target.attachedToTarget',
    params: { sessionId: 'tab-session', targetInfo: tab.info, waitingForDebugger: false },
  });
  await flush();
  browser.emit({
    method: 'Target.attachedToTarget',
    sessionId: 'tab-session',
    params: { sessionId: 'page-session', targetInfo: popup.info, waitingForDebugger: true },
  });
  await flush();
  await flush();
  assert.deepEqual(
    browser.events('Target.detachedFromTarget').map((m) => m.params.sessionId),
    ['tab-session']
  );
  await refused(
    browser,
    'Target.setAutoAttach',
    { autoAttach: true, flatten: true },
    'tab-session',
    UNGUARDED
  );
});

test('a tab whose opener is held later is held with it', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('opener', ORDINARY);
  browser.page('opened', OTHER, { openerId: 'opener' });
  assert.deepEqual(ids((await browser.request('Target.getTargets')).result.targetInfos), [
    'opened',
    'opener',
  ]);
  hold('opener');
  assert.deepEqual(ids((await browser.request('Target.getTargets')).result.targetInfos), []);
  assert.equal(isHeld('opened'), true);
});
