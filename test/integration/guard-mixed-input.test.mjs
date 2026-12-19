import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import { fakeBrowser, flush, passed, refused } from './guard-fake.mjs';
import { mixedBrowser, VAULT_FRAME } from './guard-mixed-fixture.mjs';

const REFUSED = /^slicc: refused: /;
const click = (x, y) => ({ type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
const key = { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 };
const FRAME_OWNER = { backendNodeId: 11, nodeType: 1, nodeName: 'IFRAME' };

test('a click or key that would reach the vault frame is refused, and so is a key while focus sits in a closed shadow root; one on the page passes', async (t) => {
  const browser = mixedBrowser(t);
  browser.scene.hits.push({
    x: 32,
    y: 32,
    width: 96,
    height: 64,
    backendNodeId: 11,
    frameId: 'top',
  });
  const session = await browser.attach('top');
  await passed(browser, 'Input.dispatchMouseEvent', click(5, 5), session);
  await refused(browser, 'Input.dispatchMouseEvent', click(60, 50), session, REFUSED);
  await passed(browser, 'Input.dispatchKeyEvent', key, session);
  const host = (shadowRootType, nodeName = 'DIV') => ({
    backendNodeId: 12,
    nodeType: 1,
    nodeName,
    shadowRoots: [{ nodeType: 11, nodeName: '#document-fragment', shadowRootType }],
  });
  browser.scene.focus = host('closed');
  await refused(browser, 'Input.dispatchKeyEvent', key, session, REFUSED);
  await refused(
    browser,
    'Input.dispatchKeyEvent',
    { ...key, type: 'char', text: 'a' },
    session,
    REFUSED
  );
  browser.scene.focus = host('user-agent', 'INPUT');
  await passed(browser, 'Input.dispatchKeyEvent', key, session);
  browser.scene.focus = host('open');
  await passed(browser, 'Input.dispatchKeyEvent', key, session);
  browser.scene.focus = FRAME_OWNER;
  await refused(browser, 'Input.dispatchKeyEvent', key, session, REFUSED);
  await refused(browser, 'Input.insertText', { text: 'secret' }, session, REFUSED);
  await refused(
    browser,
    'Input.dispatchTouchEvent',
    { type: 'touchStart', touchPoints: [{ x: 5, y: 5 }] },
    session,
    REFUSED
  );
  const view = browser.replies.get('Runtime.evaluate');
  const focusing = (answer) => (params) =>
    params.expression.includes('activeElement') ? answer : view(params);
  browser.replies.set(
    'Runtime.evaluate',
    focusing({ result: { type: 'object', subtype: 'null' } })
  );
  await refused(browser, 'Input.dispatchKeyEvent', key, session, REFUSED);
  browser.replies.set('Runtime.evaluate', focusing({ error: { message: 'gone' } }));
  await refused(browser, 'Input.dispatchKeyEvent', key, session, REFUSED);
  browser.replies.set('Runtime.evaluate', view);
  browser.replies.set('DOM.describeNode', () => ({ error: { message: 'gone' } }));
  await refused(browser, 'Input.dispatchKeyEvent', key, session, REFUSED);
  browser.replies.set('DOM.getNodeForLocation', () => ({ error: { message: 'outside' } }));
  await refused(browser, 'Input.dispatchMouseEvent', click(5, 5), session, REFUSED);
});

test('on a page with a cross-site vault frame, typing, taps and clicks are checked against the frame they reach', async (t) => {
  const browser = mixedBrowser(t, { child: null });
  browser.page('vault-frame', VAULT_FRAME, {
    type: 'iframe',
    parentId: 'top',
    parentFrameId: 'top',
  });
  Object.assign(browser.scene.owners, { 'vault-frame': 30 });
  browser.scene.boxes[30] = { x: 200, y: 100, width: 100, height: 80, left: 0, top: 0, flat: true };
  browser.scene.hits.push({
    x: 200,
    y: 100,
    width: 100,
    height: 80,
    backendNodeId: 30,
    frameId: 'top',
  });
  const session = await browser.attach('top');
  await passed(browser, 'Input.insertText', { text: 'hello' }, session);
  await passed(browser, 'Input.synthesizeTapGesture', { x: 5, y: 5 }, session);
  await refused(browser, 'Input.synthesizeTapGesture', { x: 250, y: 140 }, session, REFUSED);
  await passed(browser, 'Input.setIgnoreInputEvents', { ignore: false }, session);
  await passed(browser, 'Runtime.evaluate', { expression: 'document.title' }, session);
  browser.scene.focus = { backendNodeId: 30, nodeType: 1, nodeName: 'IFRAME' };
  await refused(
    browser,
    'Input.imeSetComposition',
    { text: 'x', selectionStart: 0, selectionEnd: 1 },
    session,
    REFUSED
  );
  browser.scene.focus = { backendNodeId: 99, nodeType: 1, nodeName: 'FRAME' };
  await refused(browser, 'Input.insertText', { text: 'x' }, session, REFUSED);
});

test('input on a page without a protected frame goes straight through', async (t) => {
  const browser = mixedBrowser(t, { child: null });
  const session = await browser.attach('top');
  await passed(browser, 'Input.dispatchMouseEvent', click(60, 50), session);
  await passed(browser, 'Input.dispatchKeyEvent', key, session);
});

test('on a mixed page the ordinary page’s own address reads back whole while the tab is attached; the vault frame’s address, target and any event naming it stay origin-only', async (t) => {
  const nested = encodeURIComponent('https://seven.sliccy.ai/oopif-mid?n=nested-secret');
  const top = `https://echo.sliccy.ai/oopif-nest?mid=${nested}`;
  const vault = 'https://vault.sliccy.ai/unlock?code=child-secret';
  const origins = { top: 'https://echo.sliccy.ai', vault: 'https://vault.sliccy.ai' };
  const frames = [
    { id: 'top', url: top, securityOrigin: origins.top, loaderId: 'top-1' },
    { id: 'child', parentId: 'top', url: vault, securityOrigin: origins.vault, loaderId: 'c-1' },
  ];
  const browser = fakeBrowser(t);
  browser.page('top', top, { frames });
  browser.page('vault-target', vault, { type: 'iframe', parentId: 'top' });
  const before = await browser.request('Target.getTargets');
  assert.equal(JSON.stringify(before).includes('secret'), false, 'unattached, the address is cut');
  const session = await browser.attach('top');
  const tree = await passed(browser, 'Page.getFrameTree', {}, session);
  assert.equal(tree.result.frameTree.frame.url, top);
  assert.equal(tree.result.frameTree.childFrames[0].frame.url, origins.vault);
  const { result } = await browser.request('Target.getTargets');
  assert.deepEqual(
    result.targetInfos.map((info) => [info.targetId, info.url]),
    [['top', top]]
  );
  await refused(
    browser,
    'Target.getTargetInfo',
    { targetId: 'vault-target' },
    undefined,
    PROTECTED
  );
  const realm = {
    context: {
      id: 4,
      uniqueId: 'u-4',
      origin: origins.top,
      name: '',
      auxData: { isDefault: true, type: 'default', frameId: 'top' },
    },
  };
  browser.emit({ method: 'Runtime.executionContextCreated', sessionId: session, params: realm });
  const logged = (value) => ({
    type: 'log',
    executionContextId: 4,
    timestamp: 1,
    args: [{ type: 'string', value }],
  });
  for (const value of [vault, `see ${top}`])
    browser.emit({ method: 'Runtime.consoleAPICalled', sessionId: session, params: logged(value) });
  for (let i = 0; i < 6; i += 1) await flush();
  const said = browser.events('Runtime.consoleAPICalled').map((m) => m.params.args[0].value);
  assert.equal(said[0], origins.vault, 'an event naming the vault frame shows only its origin');
  assert.equal(said[1].includes('nested-secret'), false, 'the address inside other text is cut');
  await passed(browser, 'Target.detachFromTarget', { sessionId: session });
  for (let i = 0; i < 6; i += 1) await flush();
  const after = await browser.request('Target.getTargets');
  assert.equal(
    JSON.stringify(after).includes('secret'),
    false,
    'detached, the address is cut again'
  );
});
