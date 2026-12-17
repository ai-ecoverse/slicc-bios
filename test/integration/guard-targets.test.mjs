import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ARM,
  FAILED,
  NO_AUTO_ATTACH,
  NO_WORKERS,
  PRESENT_REFUSAL,
  PROTECTED,
  SHOWN_REFUSAL,
  UNFLAT,
  UNGUARDED,
} from '../../src/seed/guard.js';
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

const ids = (infos) => infos.map((info) => info.targetId).sort();

test('the target list shows ordinary pages and hides seven, the vault, SLICC and the browser', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  browser.page('seven', SEVEN);
  browser.page('vault', VAULT);
  browser.page('own', `${OWN}/os`);
  browser.page('settings', 'chrome://settings/passwords');
  browser.page('ui', 'https://ordinary.example/', { type: 'browser_ui' });
  browser.page('signin', 'https://www.sliccy.ai/auth/callback?code=secret');
  const { result } = await passed(browser, 'Target.getTargets');
  assert.deepEqual(ids(result.targetInfos), ['ordinary']);
});

test('discovery events never mention a protected target', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  browser.page('seven', SEVEN);
  await passed(browser, 'Target.setDiscoverTargets', { discover: true });
  await flush();
  const created = browser.events('Target.targetCreated').map((m) => m.params.targetInfo);
  assert.deepEqual(ids(created), ['ordinary']);
  browser.emit({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: browser.targets.get('seven').info },
  });
  browser.emit({ method: 'Target.targetDestroyed', params: { targetId: 'seven' } });
  browser.emit({ method: 'Target.targetDestroyed', params: { targetId: 'ordinary' } });
  await flush();
  assert.equal(JSON.stringify(browser.got).includes('"seven"'), false);
  assert.equal(browser.events('Target.targetDestroyed').length, 1);
});

test('a protected target cannot be attached, read, focused or closed', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('seven', SEVEN);
  for (const method of [
    'Target.attachToTarget',
    'Target.getTargetInfo',
    'Target.activateTarget',
    'Target.closeTarget',
    'Browser.getWindowForTarget',
  ])
    await refused(browser, method, { targetId: 'seven', flatten: true }, undefined, PROTECTED);
  assert.equal(browser.sessions.size, 0, 'no session, private or not, reaches seven');
});

test('an attach arms a private guardian before the client gets its session', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  const session = await browser.attach('ordinary');
  const guardian = browser.guardian('ordinary');
  assert.ok(guardian, 'the guard holds its own session on the tab');
  const fetch = browser.internal('Fetch.enable')[0];
  assert.equal(fetch.sessionId, guardian);
  assert.deepEqual(fetch.params.patterns, ARM);
  const order = browser.sent.map((m) => `${m.method}${m.id < 2 ** 30 ? ':client' : ''}`);
  assert.ok(order.indexOf('Fetch.enable') < order.indexOf('Target.attachToTarget:client'));
  const attached = browser.events('Target.attachedToTarget').map((m) => m.params.sessionId);
  assert.deepEqual(attached, [session], 'the guardian’s own attach is never announced');
  await passed(browser, 'Runtime.evaluate', { expression: 'document.title' }, session);
  await refused(browser, 'Runtime.evaluate', {}, guardian, UNGUARDED);
  await refused(browser, 'Target.detachFromTarget', { sessionId: guardian }, undefined, UNGUARDED);
});

test('an attach needs a flat session', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  await refused(browser, 'Target.attachToTarget', { targetId: 'ordinary' }, undefined, UNFLAT);
  await refused(browser, 'Target.setAutoAttach', { autoAttach: true }, undefined, UNFLAT);
  await passed(browser, 'Target.setAutoAttach', { autoAttach: false });
});

test('a tab that holds a seven frame cannot be attached; one that showed seven earlier can', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('history', ORDINARY, { history: [SEVEN, ORDINARY] });
  browser.page('framed', 'https://get.sliccy.ai/', {
    frames: [
      { id: 'framed', url: 'https://get.sliccy.ai/', securityOrigin: 'https://get.sliccy.ai' },
      { id: 'child', parentId: 'framed', url: SEVEN, securityOrigin: 'https://seven.sliccy.ai' },
    ],
  });
  browser.page('inherited', ORDINARY, {
    frames: [
      { id: 'inherited', url: ORDINARY, securityOrigin: 'https://ordinary.example' },
      {
        id: 'blank',
        parentId: 'inherited',
        url: 'about:blank',
        securityOrigin: 'https://vault.sliccy.ai',
      },
    ],
  });
  await browser.attach('history');
  for (const targetId of ['framed', 'inherited'])
    await refused(
      browser,
      'Target.attachToTarget',
      { targetId, flatten: true },
      undefined,
      PROTECTED
    );
  const { result } = await browser.request('Target.getTargets');
  assert.deepEqual(ids(result.targetInfos), ['history']);
});

test('a guardian that cannot arm keeps the client out', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  browser.replies.set('Fetch.enable', () => ({ error: { code: -32000, message: 'no fetch' } }));
  await refused(
    browser,
    'Target.attachToTarget',
    { targetId: 'ordinary', flatten: true },
    undefined
  );
});

test('auto-attach resumes and drops protected targets and admits ordinary ones', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  browser.page('seven', SEVEN);
  await passed(browser, 'Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
  });
  await flush();
  await flush();
  const shown = browser.events('Target.attachedToTarget').map((m) => m.params.targetInfo.targetId);
  assert.deepEqual(shown, ['ordinary']);
  assert.equal(
    [...browser.sessions.values()].some((s) => s.targetId === 'seven'),
    false,
    'the guard detaches seven’s auto-attached session'
  );
  const popup = browser.page('popup', 'about:blank');
  browser.emit({
    method: 'Target.attachedToTarget',
    params: {
      sessionId: 'waiting',
      targetInfo: { ...popup.info, url: SEVEN },
      waitingForDebugger: true,
    },
  });
  await flush();
  await flush();
  const resumed = browser.internal('Runtime.runIfWaitingForDebugger').map((m) => m.sessionId);
  assert.deepEqual(resumed, ['waiting'], 'a paused protected target is resumed before release');
});

test('a popup that seven opens is held for life', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('seven', SEVEN);
  browser.page('ordinary', ORDINARY);
  const popup = browser.page('popup', 'https://ims.example/authorize', { openerId: 'seven' });
  const noopener = browser.page('noopener', `${ORDINARY}?noopener`, {
    openerId: 'seven',
    canAccessOpener: false,
  });
  browser.emit({ method: 'Target.targetCreated', params: { targetInfo: popup.info } });
  browser.emit({ method: 'Target.targetCreated', params: { targetInfo: noopener.info } });
  await flush();
  assert.equal(isHeld('popup'), true);
  assert.equal(
    isHeld('noopener'),
    false,
    'a tab seven opened without opener access is not a sign-in'
  );
  popup.info.url = OTHER;
  await refused(
    browser,
    'Target.attachToTarget',
    { targetId: 'popup', flatten: true },
    undefined,
    PROTECTED
  );
  const created = browser.events('Target.targetCreated').map((m) => m.params.targetInfo.targetId);
  assert.deepEqual(created, ['noopener']);
});

test('workers stay out at the browser level and pass under an ordinary page', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  browser.page('sw', 'https://ordinary.example/sw.js', { type: 'service_worker' });
  await refused(
    browser,
    'Target.attachToTarget',
    { targetId: 'sw', flatten: true },
    undefined,
    NO_WORKERS
  );
  const session = await browser.attach('ordinary');
  const worker = browser.page('worker', 'https://ordinary.example/w.js', { type: 'worker' });
  const seven = browser.page('sevenworker', 'https://seven.sliccy.ai/w.js', { type: 'worker' });
  for (const { info } of [worker, seven])
    browser.emit({
      method: 'Target.attachedToTarget',
      sessionId: session,
      params: { sessionId: `w-${info.targetId}`, targetInfo: info, waitingForDebugger: false },
    });
  await flush();
  const shown = browser.events('Target.attachedToTarget').map((m) => m.params.targetInfo.targetId);
  assert.deepEqual(shown, ['ordinary', 'worker']);
  await passed(browser, 'Runtime.evaluate', { expression: '1' }, 'w-worker');
  await refused(browser, 'Runtime.evaluate', { expression: '1' }, 'w-sevenworker', UNGUARDED);
});

test('a tab that turns protected is cut from the client, in flight too', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  await passed(browser, 'Target.setDiscoverTargets', { discover: true });
  const session = await browser.attach('ordinary');
  browser.replies.set('Runtime.evaluate', 'hold');
  const before = browser.sent.length;
  const pending = browser.request(
    'Runtime.evaluate',
    { expression: 'document.body.innerHTML' },
    session
  );
  await flush();
  const asked = browser.forwarded('Runtime.evaluate', before)[0];
  browser.navigate('ordinary', SEVEN, { frame: { loaderId: 'seven' } });
  browser.emit({
    id: asked.id,
    sessionId: session,
    result: { result: { value: 'seven secrets' } },
  });
  const reply = await pending;
  assert.equal(reply.error?.message, PROTECTED);
  await flush();
  assert.deepEqual(
    browser.events('Target.detachedFromTarget').map((m) => m.params.sessionId),
    [session]
  );
  assert.equal(browser.events('Target.targetDestroyed').at(-1)?.params.targetId, 'ordinary');
  await refused(browser, 'Runtime.evaluate', {}, session, UNGUARDED);
  const world = { frameId: 'ordinary', worldName: 'foreign', grantUniveralAccess: true };
  await refused(browser, 'Page.createIsolatedWorld', world, session, UNGUARDED);
  assert.deepEqual(browser.forwarded('Page.createIsolatedWorld', before), []);
  await refused(
    browser,
    'Target.attachToTarget',
    { targetId: 'ordinary', flatten: true },
    undefined,
    PROTECTED
  );
  assert.equal(JSON.stringify(browser.got).includes('seven secrets'), false);
});

test('a page that turns protected under the client is cut even without the guardian', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  const session = await browser.attach('ordinary');
  browser.navigate('ordinary', VAULT, { by: 'client' });
  await flush();
  assert.equal(browser.events('Page.frameNavigated').length, 0);
  await refused(browser, 'DOM.getDocument', {}, session);
});

test('a lost guardian cuts the client too', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  const session = await browser.attach('ordinary');
  browser.emit({
    method: 'Target.detachedFromTarget',
    params: { sessionId: browser.guardian('ordinary'), targetId: 'ordinary' },
  });
  await flush();
  await flush();
  assert.deepEqual(
    browser.events('Target.detachedFromTarget').map((m) => m.params.sessionId),
    [session]
  );
  await refused(browser, 'Runtime.evaluate', {}, session, UNGUARDED);
});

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

test('a frame, a crash or a target change that turns a driven tab protected cuts it', async (t) => {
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
  for (const id of ['framed', 'crashed', 'changed'])
    await refused(browser, 'Runtime.evaluate', {}, sessions[id], UNGUARDED);
  const detached = browser
    .events('Target.detachedFromTarget')
    .map((m) => m.params.targetId)
    .sort();
  assert.deepEqual(detached, ['changed', 'crashed', 'framed']);
});

test('target events about targets the client never saw stay out, the rest pass', async (t) => {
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
  await refused(browser, 'Runtime.evaluate', {}, session, UNGUARDED);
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

test('a held tab’s tab target, its noopener children and frames of protected pages stay unlisted', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('seven', SEVEN);
  browser.page('ordinary', ORDINARY);
  browser.page('signin', 'https://ordinary.example/held-signin', { openerId: 'seven' });
  browser.page('child', '', { openerId: 'signin', canAccessOpener: false });
  browser.page('tab-signin', 'https://ordinary.example/held-signin', { type: 'tab' });
  browser.page('tab-ordinary', ORDINARY, { type: 'tab' });
  browser.page('tab-blank', 'about:blank', { type: 'tab' });
  browser.page('sprinkle', 'about:srcdoc', { type: 'iframe', parentFrameId: 'seven' });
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
    'ordinary',
    'tab-blank',
    'tab-ordinary',
  ]);
  await passed(browser, 'Target.getTargetInfo', { targetId: 'nested' });
  await refused(
    browser,
    'Target.getTargetInfo',
    { targetId: 'nested-seven' },
    undefined,
    PROTECTED
  );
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

test('a frame that loads seven is failed into an error page, and the tab stays driven', async (t) => {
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
  assert.ok(
    browser.internal('Emulation.setFocusEmulationEnabled').some((m) => m.params.enabled),
    'the guardian keeps a background tab focused'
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
  await refused(browser, 'Runtime.enable', {}, session, UNGUARDED);
});
