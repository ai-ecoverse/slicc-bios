import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import { INSIDE } from '../../src/seed/guard-inside.js';
import { isHeld } from '../../src/seed/held.js';
import { fakeBrowser, flush, OWN, passed, refused, SEVEN, VAULT } from './guard-fake.mjs';
import { ids } from './guard-targets-fixture.mjs';

const SPRINKLE = 'https://cross.test/sprinkle?n=1';
const INNER = 'https://ordinary.example/inner';
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await flush();
};

function framedBrowser(t, top = SEVEN) {
  const browser = fakeBrowser(t);
  browser.page('top', top);
  browser.page('sprinkle', SPRINKLE, { type: 'iframe', parentId: 'top' });
  browser.page('inner', INNER, { type: 'iframe', parentId: 'sprinkle' });
  return browser;
}

for (const [name, top] of [
  ['seven’s', SEVEN],
  ['the vault’s', VAULT],
  ['SLICC’s local', `${OWN}/`],
]) {
  test(`an ordinary frame inside ${name} own page, and one inside that, are listed, reported and drivable; the page is not`, async (t) => {
    const browser = framedBrowser(t, top);
    await passed(browser, 'Target.setDiscoverTargets', { discover: true });
    await settle();
    const created = browser.events('Target.targetCreated').map((m) => m.params.targetInfo);
    assert.deepEqual(ids(created), ['inner', 'sprinkle']);
    const { result } = await browser.request('Target.getTargets');
    assert.deepEqual(ids(result.targetInfos), ['inner', 'sprinkle']);
    for (const method of ['Target.getTargetInfo', 'Target.attachToTarget'])
      await refused(browser, method, { targetId: 'top', flatten: true }, undefined, PROTECTED);
    for (const targetId of ['sprinkle', 'inner']) {
      await passed(browser, 'Target.getTargetInfo', { targetId });
      const session = await browser.attach(targetId);
      await passed(browser, 'Runtime.evaluate', { expression: 'location.href' }, session);
      await passed(browser, 'Page.navigate', { url: 'https://cross.test/next' }, session);
    }
  });
}

test('the frame inside seven’s page can’t capture, send input to, reload, close or navigate seven’s page', async (t) => {
  const browser = framedBrowser(t);
  await browser.request('Target.getTargets');
  const session = await browser.attach('sprinkle');
  const point = { type: 'mousePressed', x: 5, y: 5, button: 'left', clickCount: 1 };
  for (const [method, params] of [
    ['Page.captureScreenshot', {}],
    ['Page.startScreencast', {}],
    ['Page.printToPDF', {}],
    ['Page.captureSnapshot', {}],
    ['LayerTree.enable', {}],
    ['Input.dispatchMouseEvent', point],
    ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'a' }],
    ['Input.insertText', { text: 'a' }],
    ['Input.setIgnoreInputEvents', { ignore: true }],
    ['Page.bringToFront', {}],
    ['Page.reload', {}],
    ['Page.close', {}],
    ['Page.getNavigationHistory', {}],
    ['Page.navigate', { url: 'https://cross.test/next', frameId: 'top' }],
    ['Page.createIsolatedWorld', { frameId: 'top' }],
    ['Browser.getWindowForTarget', {}],
  ])
    await refused(browser, method, params, session, INSIDE);
  for (const method of ['Target.closeTarget', 'Target.activateTarget'])
    await refused(browser, method, { targetId: 'sprinkle' }, undefined, INSIDE);
  await refused(browser, 'Page.navigate', { url: SEVEN }, session, PROTECTED);
  await passed(browser, 'Page.createIsolatedWorld', { frameId: 'sprinkle' }, session);
  await passed(browser, 'Target.getTargetInfo', {}, session);
});

test('the frame inside seven’s page gets no protected cookie or storage', async (t) => {
  const browser = framedBrowser(t);
  browser.targets.get('sprinkle').cookies = [
    { name: 'seven', domain: '.sliccy.ai', value: 'secret' },
    { name: 'own', domain: 'cross.test', value: 'kept' },
  ];
  await browser.request('Target.getTargets');
  const session = await browser.attach('sprinkle');
  const { result } = await passed(browser, 'Network.getAllCookies', {}, session);
  assert.deepEqual(
    result.cookies.map((c) => c.name),
    ['own']
  );
  const origin = new URL(SEVEN).origin;
  const storageId = { securityOrigin: origin, isLocalStorage: true };
  await refused(browser, 'DOMStorage.getDOMStorageItems', { storageId }, session, PROTECTED);
  const named = { securityOrigin: origin };
  await refused(browser, 'IndexedDB.requestDatabaseNames', named, session, PROTECTED);
});

test('a protected frame inside that frame stays hidden, also when its session auto-attaches it; an ordinary frame inside the protected one is listed', async (t) => {
  const browser = framedBrowser(t);
  browser.page('vault-child', VAULT, { type: 'iframe', parentId: 'sprinkle' });
  browser.page('beyond', INNER, { type: 'iframe', parentId: 'vault-child' });
  const { result } = await browser.request('Target.getTargets');
  assert.deepEqual(ids(result.targetInfos), ['beyond', 'inner', 'sprinkle']);
  await browser.attach('beyond');
  for (const method of ['Target.getTargetInfo', 'Target.attachToTarget'])
    await refused(
      browser,
      method,
      { targetId: 'vault-child', flatten: true },
      undefined,
      PROTECTED
    );
  const session = await browser.attach('sprinkle');
  const before = browser.got.length;
  const targetInfo = browser.targets.get('vault-child').info;
  browser.emit({
    method: 'Target.attachedToTarget',
    sessionId: session,
    params: { sessionId: 'auto-vault', targetInfo, waitingForDebugger: false },
  });
  await settle();
  assert.deepEqual(browser.got.slice(before), [], 'the client hears nothing of it');
  const detached = browser.internal('Target.detachFromTarget').map((m) => m.params.sessionId);
  assert.ok(detached.includes('auto-vault'), 'the guard lets go of it');
});

test('frames in a browser page, an extension page, a sign-in page or a held popup stay hidden; a popup seven’s frame opens is held', async (t) => {
  const browser = fakeBrowser(t);
  const tops = {
    settings: 'chrome://settings/',
    extension: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/page.html',
    callback: 'https://www.sliccy.ai/auth/callback?code=secret',
    seven: SEVEN,
  };
  for (const [id, url] of Object.entries(tops)) browser.page(id, url);
  browser.page('popup', 'https://www.sliccy.ai/sign-in-popup', { openerId: 'seven' });
  for (const id of [...Object.keys(tops), 'popup'])
    browser.page(`in-${id}`, `https://cross.test/${id}`, { type: 'iframe', parentId: id });
  browser.page('from-frame', 'https://ordinary.example/opened', {
    openerId: 'seven',
    openerFrameId: 'in-seven',
  });
  const { result } = await browser.request('Target.getTargets');
  assert.deepEqual(ids(result.targetInfos), ['in-seven']);
  for (const id of ['settings', 'extension', 'callback', 'popup'])
    await refused(browser, 'Target.getTargetInfo', { targetId: `in-${id}` }, undefined, PROTECTED);
  assert.equal(isHeld('from-frame'), true);
});

test('a srcdoc or blank frame inside seven’s page is listed only once the guard sees its document has an origin of its own, and the client never sees that check', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('top', SEVEN);
  const frame = (id, url, securityOrigin) =>
    browser.page(id, url, {
      type: 'iframe',
      parentId: 'top',
      frames: [{ id, url, securityOrigin }],
    });
  frame('sandboxed', 'about:srcdoc', '://');
  frame('inherited', 'about:srcdoc', 'https://seven.sliccy.ai');
  frame('vault-blank', 'about:blank', 'https://vault.sliccy.ai');
  frame('gone', 'about:blank', 'https://cross.test');
  browser.replies.set('Target.attachToTarget', ({ targetId }, sessionId, id) => {
    if (targetId === 'gone') return { error: { code: -32602, message: 'No target' } };
    const by = id >= 2 ** 30 ? 'guard' : 'client';
    return { sessionId: browser.open(targetId, undefined, by) };
  });
  const [first, again] = await Promise.all([
    browser.request('Target.getTargets'),
    browser.request('Target.getTargets'),
  ]);
  for (const { result } of [first, again]) assert.deepEqual(ids(result.targetInfos), ['sandboxed']);
  for (const targetId of ['inherited', 'vault-blank', 'gone'])
    await refused(browser, 'Target.getTargetInfo', { targetId }, undefined, PROTECTED);
  const heard = browser.got.filter((m) => m.method?.startsWith('Target.'));
  assert.deepEqual(heard, [], 'the guard’s check reaches no client');
  browser.targets.get('sandboxed').frames[0].securityOrigin = 'https://vault.sliccy.ai';
  const { result } = await browser.request('Target.getTargets');
  assert.deepEqual(ids(result.targetInfos), [], 'a document that turned protected is hidden again');
});
