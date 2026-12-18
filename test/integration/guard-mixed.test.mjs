import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED, UNGUARDED } from '../../src/seed/guard.js';
import { ORDINARY, passed, refused, VAULT } from './guard-fake.mjs';
import {
  context,
  delivered,
  emitted,
  mixedBrowser,
  noneDelivered,
  SEVEN_FRAME,
  SIGN_IN_FRAME,
  settled,
  TOP,
  VAULT_FRAME,
} from './guard-mixed-fixture.mjs';

const REFUSED = /^slicc: refused: /;
const VAULT_ORIGIN = 'https://vault.sliccy.ai';
const TOP_ORIGIN = 'https://echo.sliccy.ai';

test('an ordinary page that already embeds the vault stays attached and listed; its tree shows the vault only as an origin', async (t) => {
  const browser = mixedBrowser(t);
  const session = await browser.attach('top');
  const { result } = await browser.request('Target.getTargets');
  assert.deepEqual(
    result.targetInfos.map((info) => info.targetId),
    ['top']
  );
  const tree = await passed(browser, 'Page.getFrameTree', {}, session);
  const [vault] = tree.result.frameTree.childFrames;
  assert.equal(vault.frame.url, VAULT_ORIGIN);
  assert.equal(JSON.stringify(tree.result).includes('secret'), false, 'no vault path or query');
  await refused(browser, 'DOM.getOuterHTML', { nodeId: 1 }, session, REFUSED);
  await refused(
    browser,
    'Runtime.evaluate',
    { expression: 'document.body.innerHTML' },
    session,
    REFUSED
  );
  await refused(browser, 'Page.createIsolatedWorld', { frameId: 'child' }, session, REFUSED);
  await refused(
    browser,
    'Target.setAutoAttach',
    { autoAttach: true, flatten: true },
    session,
    REFUSED
  );
  browser.replies.set('Page.enable', () => ({ error: { code: -32000, message: 'frame details' } }));
  const failed = await browser.request('Page.enable', {}, session);
  assert.match(
    failed.error.message,
    REFUSED,
    'a backend error on a mixed page is not passed through'
  );
});

test('the vault frame’s contexts, console and frame events stay out; the page’s own pass and can be read', async (t) => {
  const browser = mixedBrowser(t);
  const session = await browser.attach('top');
  const start = browser.got.length;
  await emitted(
    browser,
    session,
    'Runtime.executionContextCreated',
    context(7, 'child', VAULT_ORIGIN)
  );
  await emitted(browser, session, 'Runtime.executionContextCreated', context(4, 'top', TOP_ORIGIN));
  const contexts = delivered(browser, 'Runtime.executionContextCreated', start);
  assert.deepEqual(
    contexts.map((p) => p.context.id),
    [4]
  );
  const read = await passed(
    browser,
    'Runtime.evaluate',
    { expression: 'location.href', uniqueContextId: 'u-4', returnByValue: true },
    session
  );
  assert.equal(read.result.result.value, 'ordinary content');
  await refused(browser, 'Runtime.evaluate', { expression: '1', contextId: 7 }, session, REFUSED);
  const console = { type: 'log', args: [], timestamp: 1 };
  await emitted(browser, session, 'Runtime.consoleAPICalled', {
    ...console,
    executionContextId: 7,
  });
  await emitted(browser, session, 'Runtime.consoleAPICalled', {
    ...console,
    executionContextId: 4,
  });
  const logged = delivered(browser, 'Runtime.consoleAPICalled', start);
  assert.deepEqual(
    logged.map((p) => p.executionContextId),
    [4]
  );
  const navigated = (frame) => ({ frame, type: 'Navigation' });
  await emitted(
    browser,
    session,
    'Page.frameNavigated',
    navigated({
      id: 'child',
      parentId: 'top',
      url: VAULT_FRAME,
      securityOrigin: VAULT_ORIGIN,
      loaderId: 'child-1',
    })
  );
  await emitted(
    browser,
    session,
    'Page.frameNavigated',
    navigated({ id: 'top', url: TOP, securityOrigin: TOP_ORIGIN, loaderId: 'top-1' })
  );
  assert.deepEqual(
    delivered(browser, 'Page.frameNavigated', start).map((p) => p.frame.id),
    ['top']
  );
  await emitted(browser, session, 'Page.lifecycleEvent', {
    frameId: 'child',
    loaderId: 'child-1',
    name: 'load',
    timestamp: 1,
  });
  await emitted(browser, session, 'Page.loadEventFired', { timestamp: 1 });
  browser.emit({
    method: 'Page.frameAttached',
    sessionId: browser.guardian('top'),
    params: { frameId: 'fresh', parentFrameId: 'top' },
  });
  await emitted(browser, session, 'Page.frameStartedLoading', { frameId: 'fresh' });
  noneDelivered(browser, 'Page.lifecycleEvent', start, 'the vault frame’s lifecycle');
  assert.equal(browser.events('Page.loadEventFired', start).length, 1);
  await emitted(browser, session, 'Runtime.executionContextDestroyed', {
    executionContextId: 4,
    executionContextUniqueId: 'u-4',
  });
  await emitted(browser, session, 'Runtime.executionContextsCleared', {});
  assert.equal(browser.events('Runtime.executionContextDestroyed', start).length, 1);
  assert.equal(browser.events('Runtime.executionContextsCleared', start).length, 1);
  await refused(
    browser,
    'Runtime.evaluate',
    { expression: 'location.href', uniqueContextId: 'u-4' },
    session,
    REFUSED
  );
});

test('the vault frame’s requests and pauses stay private; the page’s own pass, and its body can be read', async (t) => {
  const browser = mixedBrowser(t);
  const session = await browser.attach('top');
  const start = browser.got.length;
  const request = (frameId, requestId, url, loaderId) => ({
    requestId,
    loaderId,
    frameId,
    documentURL: TOP,
    request: { url, method: 'GET', headers: {} },
    timestamp: 1,
    wallTime: 1,
    initiator: { type: 'script' },
    type: 'Fetch',
  });
  const ordinary = `${TOP_ORIGIN}/data?n=ordinary`;
  await emitted(
    browser,
    session,
    'Network.requestWillBeSent',
    request('top', 'q-top', ordinary, 'top-1')
  );
  await emitted(
    browser,
    session,
    'Network.requestWillBeSent',
    request('child', 'q-child', `${TOP_ORIGIN}/data?n=frame`, 'child-1')
  );
  await emitted(browser, session, 'Network.responseReceived', {
    requestId: 'q-top',
    loaderId: 'top-1',
    frameId: 'top',
    timestamp: 1,
    type: 'Fetch',
    response: { url: ordinary, status: 200, headers: {} },
  });
  await emitted(browser, session, 'Network.webSocketFrameReceived', {
    requestId: 'socket',
    timestamp: 1,
    response: { opcode: 1, mask: false, payloadData: 'hi' },
  });
  assert.deepEqual(
    delivered(browser, 'Network.requestWillBeSent', start).map((p) => p.requestId),
    ['q-top']
  );
  assert.equal(browser.events('Network.responseReceived', start).length, 1);
  noneDelivered(browser, 'Network.webSocketFrameReceived', start, 'an unattributed socket frame');
  browser.replies.set('Network.getResponseBody', () => ({
    body: 'ordinary',
    base64Encoded: false,
  }));
  await passed(browser, 'Network.getResponseBody', { requestId: 'q-top' }, session);
  await emitted(browser, session, 'Network.loadingFinished', {
    requestId: 'q-top',
    timestamp: 2,
    encodedDataLength: 8,
  });
  assert.equal(browser.events('Network.loadingFinished', start).length, 1);
  await passed(
    browser,
    'Fetch.enable',
    { patterns: [{ urlPattern: '*' }], handleAuthRequests: true },
    session
  );
  const paused = (frameId, requestId, url) => ({
    requestId,
    frameId,
    resourceType: 'Fetch',
    request: { url, method: 'GET', headers: {} },
  });
  await emitted(
    browser,
    session,
    'Fetch.requestPaused',
    paused('child', 'p-child', `${TOP_ORIGIN}/data?n=frame`)
  );
  await emitted(browser, session, 'Fetch.authRequired', {
    ...paused('child', 'a-child', `${TOP_ORIGIN}/auth`),
    authChallenge: { origin: TOP_ORIGIN, scheme: 'basic', realm: 'r' },
  });
  await emitted(browser, session, 'Fetch.requestPaused', paused('top', 'p-top', ordinary));
  assert.deepEqual(
    delivered(browser, 'Fetch.requestPaused', start).map((p) => p.requestId),
    ['p-top']
  );
  noneDelivered(browser, 'Fetch.authRequired', start, 'the vault frame’s auth challenge');
  const internal = (method) => browser.internal(method).map((m) => m.params.requestId);
  assert.deepEqual(
    internal('Fetch.continueRequest').filter((id) => id.endsWith('child')),
    ['p-child']
  );
  assert.deepEqual(internal('Fetch.continueWithAuth'), ['a-child']);
  await passed(browser, 'Fetch.continueRequest', { requestId: 'p-top' }, session);
  await refused(browser, 'Fetch.continueRequest', { requestId: 'p-child' }, session, REFUSED);
});

test('a vault frame in a page the program loaded or scripted doesn’t load; in a page it found it loads and stays withheld', async (t) => {
  const browser = mixedBrowser(t, { child: null });
  browser.page('top', TOP, {
    frames: [
      { id: 'top', url: TOP, securityOrigin: TOP_ORIGIN, loaderId: 'top-1' },
      { id: 'child', parentId: 'top', url: 'about:blank', securityOrigin: TOP_ORIGIN },
    ],
  });
  const session = await browser.attach('top');
  const guardian = browser.guardian('top');
  const pause = (requestId) =>
    browser.emit({
      method: 'Fetch.requestPaused',
      sessionId: guardian,
      params: { requestId, frameId: 'child', resourceType: 'Document', request: { url: VAULT } },
    });
  pause('found');
  await settled(browser);
  await passed(browser, 'Runtime.evaluate', { expression: 'addFrame()' }, session);
  pause('scripted');
  await settled(browser);
  await passed(browser, 'Page.navigate', { url: TOP }, session);
  browser.navigate('top', TOP);
  pause('driven');
  browser.emit({
    method: 'Page.frameRequestedNavigation',
    sessionId: guardian,
    params: { frameId: 'top', reason: 'scriptInitiated', url: ORDINARY },
  });
  browser.navigate('top', ORDINARY);
  pause('redirected');
  await settled(browser);
  const answered = (method) => browser.internal(method).map((m) => m.params.requestId);
  assert.deepEqual(answered('Fetch.continueRequest'), ['found']);
  assert.deepEqual(answered('Fetch.failRequest'), ['scripted', 'driven', 'redirected']);
  const { targetId } = (await passed(browser, 'Target.createTarget', { url: TOP })).result;
  browser.targets
    .get(targetId)
    .frames.push({ id: 'framed', parentId: targetId, url: 'about:blank' });
  await browser.attach(targetId);
  browser.emit({
    method: 'Fetch.requestPaused',
    sessionId: browser.guardian(targetId),
    params: {
      requestId: 'opened',
      frameId: 'framed',
      resourceType: 'Document',
      request: { url: VAULT },
    },
  });
  await settled(browser);
  assert.deepEqual(answered('Fetch.continueRequest'), ['found']);
  assert.deepEqual(answered('Fetch.failRequest'), ['scripted', 'driven', 'redirected', 'opened']);
});

test('a page whose frame is on seven’s own sign-in flow stays out of reach', async (t) => {
  const browser = mixedBrowser(t, { child: SIGN_IN_FRAME });
  await refused(
    browser,
    'Target.attachToTarget',
    { targetId: 'top', flatten: true },
    undefined,
    PROTECTED
  );
});

test('a protected default context in a frame is withheld without cutting the tab; at the root it cuts it', async (t) => {
  const browser = mixedBrowser(t, { child: null });
  browser.page('top', TOP, {
    frames: [
      { id: 'top', url: TOP, securityOrigin: TOP_ORIGIN, loaderId: 'top-1' },
      {
        id: 'child',
        parentId: 'top',
        url: 'about:srcdoc',
        securityOrigin: '://',
        loaderId: 'child-1',
      },
    ],
  });
  const session = await browser.attach('top');
  const guardian = browser.guardian('top');
  const start = browser.got.length;
  for (const sessionId of [guardian, session])
    browser.emit({
      method: 'Runtime.executionContextCreated',
      sessionId,
      params: context(8, 'child', VAULT_ORIGIN),
    });
  await emitted(
    browser,
    session,
    'Runtime.executionContextCreated',
    context(9, 'elsewhere', TOP_ORIGIN)
  );
  noneDelivered(
    browser,
    'Runtime.executionContextCreated',
    start,
    'a context in a protected or unknown frame'
  );
  await refused(browser, 'Runtime.evaluate', { expression: 'document.cookie' }, session, REFUSED);
  assert.deepEqual(browser.events('Target.detachedFromTarget', start), []);
  for (const sessionId of [guardian, session])
    browser.emit({
      method: 'Runtime.executionContextCreated',
      sessionId,
      params: context(10, 'top', VAULT_ORIGIN),
    });
  await settled(browser);
  await refused(browser, 'Page.enable', {}, session, UNGUARDED);
});

test('an ordinary frame under a protected iframe target is listed and attachable; the protected iframe is not', async (t) => {
  const browser = mixedBrowser(t, { child: null });
  browser.page('vault-frame', VAULT_FRAME, { type: 'iframe', parentId: 'top' });
  browser.page('inner', `${TOP_ORIGIN}/inner`, { type: 'iframe', parentId: 'vault-frame' });
  const { result } = await browser.request('Target.getTargets');
  assert.deepEqual(result.targetInfos.map((info) => info.targetId).sort(), ['inner', 'top']);
  await browser.attach('inner');
  await refused(
    browser,
    'Target.attachToTarget',
    { targetId: 'vault-frame', flatten: true },
    undefined,
    PROTECTED
  );
});

test('a read answered after the page took in a protected frame is refused', async (t) => {
  const browser = mixedBrowser(t, { child: null });
  const session = await browser.attach('top');
  browser.replies.set('DOM.getDocument', 'hold');
  const reading = browser.request('DOM.getDocument', { depth: -1, pierce: true }, session);
  await settled(browser);
  const [asked] = browser.forwarded('DOM.getDocument');
  browser.emit({
    method: 'Page.frameNavigated',
    sessionId: browser.guardian('top'),
    params: {
      frame: {
        id: 'child',
        parentId: 'top',
        url: VAULT_FRAME,
        securityOrigin: VAULT_ORIGIN,
        loaderId: 'child-1',
      },
      type: 'Navigation',
    },
  });
  browser.emit({
    id: asked.id,
    sessionId: session,
    result: { root: { nodeId: 1, documentURL: VAULT_FRAME } },
  });
  const answer = await reading;
  assert.match(answer.error?.message ?? '', REFUSED);
});

test('a popup that the vault or seven frame of a driven page opens is held for life; one the page opens is not', async (t) => {
  const browser = mixedBrowser(t);
  await browser.attach('top');
  browser.page('from-frame', ORDINARY, { openerId: 'top', openerFrameId: 'child' });
  browser.page('from-page', ORDINARY, { openerId: 'top', openerFrameId: 'top' });
  const { result } = await browser.request('Target.getTargets');
  assert.deepEqual(result.targetInfos.map((info) => info.targetId).sort(), ['from-page', 'top']);
  await refused(
    browser,
    'Target.attachToTarget',
    { targetId: 'from-frame', flatten: true },
    undefined,
    PROTECTED
  );
});

test('a seven frame’s pixels may show, but its document stays unreadable', async (t) => {
  const browser = mixedBrowser(t, { child: SEVEN_FRAME });
  const session = await browser.attach('top');
  const start = browser.got.length;
  const tree = await passed(browser, 'Page.getFrameTree', {}, session);
  assert.equal(tree.result.frameTree.childFrames[0].frame.url, 'https://seven.sliccy.ai');
  await emitted(
    browser,
    session,
    'Runtime.executionContextCreated',
    context(5, 'child', 'https://seven.sliccy.ai')
  );
  noneDelivered(browser, 'Runtime.executionContextCreated', start, 'seven’s context');
  browser.replies.set('DOM.getDocument', () => ({
    root: {
      nodeId: 1,
      backendNodeId: 1,
      nodeType: 9,
      nodeName: '#document',
      localName: '',
      nodeValue: '',
      frameId: 'top',
      documentURL: TOP,
      children: [
        {
          nodeId: 2,
          backendNodeId: 2,
          nodeType: 1,
          nodeName: 'IFRAME',
          localName: 'iframe',
          nodeValue: '',
          frameId: 'child',
          contentDocument: {
            nodeId: 3,
            backendNodeId: 3,
            nodeType: 9,
            nodeName: '#document',
            localName: '',
            nodeValue: '',
            documentURL: SEVEN_FRAME,
            children: [
              {
                nodeId: 4,
                backendNodeId: 4,
                nodeType: 3,
                nodeName: '#text',
                localName: '',
                nodeValue: 'SEVEN-DOC-MARK',
              },
            ],
          },
        },
      ],
    },
  }));
  const dom = await browser.request('DOM.getDocument', { depth: -1, pierce: true }, session);
  assert.equal(
    JSON.stringify(dom).includes('SEVEN-DOC-MARK'),
    false,
    'no text of seven’s document'
  );
  await refused(browser, 'DOM.requestChildNodes', { nodeId: 3, depth: -1 }, session, REFUSED);
  await refused(browser, 'DOM.resolveNode', { backendNodeId: 4 }, session, REFUSED);
});
