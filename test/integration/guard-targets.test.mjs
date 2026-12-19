import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ARM, NO_WORKERS, PROTECTED, UNFLAT, UNGUARDED } from '../../src/seed/guard.js';
import { isHeld } from '../../src/seed/held.js';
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
import { ids } from './guard-targets-fixture.mjs';

test('the target list shows ordinary pages and hides seven, the vault, SLICC and the browser', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  browser.page('seven', SEVEN);
  browser.page('vault', VAULT);
  browser.page('own', `${OWN}/os`);
  browser.page('settings', 'chrome://settings/passwords');
  browser.page('ui', 'https://ordinary.example/', { type: 'browser_ui' });
  browser.page('blank-tab', 'about:blank', { type: 'tab' });
  browser.page('sealed', 'chrome-error://chromewebdata/', { unreachableURL: SEVEN });
  browser.page('signin', 'https://www.sliccy.ai/auth/callback?code=secret');
  const { result } = await passed(browser, 'Target.getTargets');
  assert.deepEqual(ids(result.targetInfos), ['blank-tab', 'ordinary']);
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

test('a tab whose page is protected cannot be attached; one that holds a protected frame or showed seven earlier can', async (t) => {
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
  browser.page('sealed-root', ORDINARY, {
    frames: [{ id: 'sealed-root', url: 'chrome-error://chromewebdata/', unreachableURL: VAULT }],
  });
  await browser.attach('history');
  for (const targetId of ['framed', 'inherited']) await browser.attach(targetId);
  await refused(
    browser,
    'Target.attachToTarget',
    { targetId: 'sealed-root', flatten: true },
    undefined,
    PROTECTED
  );
  const { result } = await browser.request('Target.getTargets');
  assert.deepEqual(ids(result.targetInfos), ['framed', 'history', 'inherited']);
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
