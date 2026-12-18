import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeBrowser, passed, refused } from './guard-fake.mjs';
import { mixedBrowser, VAULT_FRAME } from './guard-mixed-fixture.mjs';

const REFUSED = /^slicc: refused: /;
const click = (x, y) => ({ type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
const key = { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 };
const FRAME_OWNER = { backendNodeId: 11, nodeType: 1, nodeName: 'IFRAME' };

test('a click or key that would reach the vault frame is refused; one on the page passes', async (t) => {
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

test('an ordinary page’s own address reads back whole, even when it names seven; any other mention of seven stays an origin', async (t) => {
  const nested = encodeURIComponent('https://seven.sliccy.ai/oopif-mid?n=secret');
  const top = `https://ordinary.example/oopif-nest?mid=${nested}`;
  const browser = fakeBrowser(t);
  browser.page('top', top);
  const session = await browser.attach('top');
  browser.replies.set('Runtime.evaluate', ({ expression }) => ({
    result: { type: 'string', value: expression === 'location.href' ? top : `${top}#other` },
  }));
  const href = await passed(browser, 'Runtime.evaluate', { expression: 'location.href' }, session);
  assert.equal(href.result.result.value, top);
  const tree = await passed(browser, 'Page.getFrameTree', {}, session);
  assert.equal(tree.result.frameTree.frame.url, top);
  const other = await passed(browser, 'Runtime.evaluate', { expression: 'document.URL' }, session);
  assert.equal(other.result.result.value.includes('secret'), false);
  const elsewhere = fakeBrowser(t);
  elsewhere.page('top', top);
  const { result } = await elsewhere.request('Target.getTargets');
  assert.equal(
    JSON.stringify(result).includes('secret'),
    false,
    'a tab nobody attached keeps its address redacted'
  );
});
