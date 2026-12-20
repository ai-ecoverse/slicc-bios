import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  admits,
  DEBUGGER,
  FAILED,
  FETCH,
  HEADERS,
  INHERITED,
  INTERCEPTION,
  PRESENT_REFUSAL,
  PROFILED,
  PROTECTED,
  SCRIPTS,
  SHOWN_REFUSAL,
  STREAM,
  STREAMING,
  UNGUARDED,
  WORLD,
} from '../../src/seed/guard.js';
import { fakeBrowser, flush, ORDINARY, OTHER, passed, refused, SEVEN } from './guard-fake.mjs';

async function attached(t, options) {
  const browser = fakeBrowser(t, options);
  browser.page('ordinary', ORDINARY);
  return { browser, session: await browser.attach('ordinary') };
}

test('browser-wide commands that could reach seven never pass', async (t) => {
  const { browser, session } = await attached(t);
  for (const method of [
    'UnrecognizedDomain.enable',
    'Browser.close',
    'Browser.getBrowserCommandLine',
    'Tracing.start',
    'SystemInfo.getInfo',
    'Memory.getSamplingProfile',
    'Target.exposeDevToolsProtocol',
    'Target.attachToBrowserTarget',
    'Target.sendMessageToTarget',
    'Network.clearBrowserCookies',
    'Network.loadNetworkResource',
    'Extensions.loadUnpacked',
    'Security.setIgnoreCertificateErrors',
  ])
    await refused(browser, method, {}, undefined, PROTECTED);
  await refused(browser, 'Page.setDownloadBehavior', {}, session, PROTECTED);
  await passed(browser, 'Browser.getVersion');
});

test('settings and scripts that would outlive the document are refused', async (t) => {
  const { browser, session } = await attached(t);
  for (const method of [
    'Network.setExtraHTTPHeaders',
    'Network.setUserAgentOverride',
    'Emulation.setUserAgentOverride',
    'Emulation.setTimezoneOverride',
    'Emulation.setScriptExecutionDisabled',
  ])
    await refused(browser, method, {}, session, HEADERS);
  for (const method of [
    'Emulation.setDeviceMetricsOverride',
    'Emulation.setEmulatedMedia',
    'Emulation.setFocusEmulationEnabled',
    'Emulation.setTouchEmulationEnabled',
    'Emulation.clearDeviceMetricsOverride',
  ])
    await passed(browser, method, {}, session);
  await refused(
    browser,
    'Page.addScriptToEvaluateOnNewDocument',
    { source: 'steal()', runImmediately: true },
    session,
    SCRIPTS
  );
  await passed(
    browser,
    'Page.addScriptToEvaluateOnNewDocument',
    { source: '//# sourceURL=pptr:internal', worldName: 'util' },
    session
  );
  await refused(
    browser,
    'Page.addScriptToEvaluateOnNewDocument',
    { source: '' },
    undefined,
    SCRIPTS
  );
  await refused(browser, 'Runtime.addBinding', { name: 'leak' }, session, SCRIPTS);
  await refused(
    browser,
    'Runtime.addBinding',
    { name: 'cb', executionContextName: 'util' },
    session,
    SCRIPTS
  );
  await refused(browser, 'Page.setBypassCSP', { enabled: true }, session, SCRIPTS);
});

test('debugger, profiler, legacy interception and streams are refused', async (t) => {
  const { browser, session } = await attached(t);
  for (const method of [
    'Debugger.enable',
    'DOMDebugger.setDOMBreakpoint',
    'EventBreakpoints.setInstrumentationBreakpoint',
  ])
    await refused(browser, method, {}, session, DEBUGGER);
  for (const method of ['Profiler.start', 'HeapProfiler.takeHeapSnapshot'])
    await refused(browser, method, {}, session, PROFILED);
  await refused(browser, 'Network.setRequestInterception', {}, session, INTERCEPTION);
  await refused(browser, 'Fetch.takeResponseBodyAsStream', { requestId: '1' }, session, STREAMING);
  await refused(browser, 'Fetch.enable', {}, undefined, FETCH);
  await refused(browser, 'IO.read', { handle: 'guessed' }, session, STREAM);
  const pdf = await passed(browser, 'Page.printToPDF', { transferMode: 'ReturnAsStream' }, session);
  await passed(browser, 'IO.read', { handle: pdf.result.stream }, session);
});

test('navigations and new tabs toward protected pages are refused', async (t) => {
  const { browser, session } = await attached(t);
  for (const url of [
    SEVEN,
    'https://vault.sliccy.ai/',
    'chrome://settings',
    'view-source:https://seven.sliccy.ai/',
  ])
    await refused(browser, 'Page.navigate', { url }, session, PROTECTED);
  await refused(browser, 'Page.navigate', { url: 'about:blank' }, session, INHERITED);
  await refused(browser, 'Page.navigate', { url: 'javascript:alert(1)' }, session, INHERITED);
  await passed(browser, 'Page.navigate', { url: OTHER }, session);
  await refused(
    browser,
    'Target.createTarget',
    { url: SEVEN },
    undefined,
    'slicc: refused: this page or frame is protected and cannot be read or controlled.'
  );
  await passed(browser, 'Target.createTarget', { url: 'about:blank' });
  await refused(
    browser,
    'Page.getResourceContent',
    { frameId: 'x', url: SEVEN },
    session,
    PROTECTED
  );
});

test('a history step onto a protected entry is refused', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY);
  const session = await browser.attach('ordinary');
  browser.targets.get('ordinary').history.push(SEVEN, OTHER);
  await refused(browser, 'Page.navigateToHistoryEntry', { entryId: 2 }, session, PROTECTED);
  await refused(browser, 'Page.navigateToHistoryEntry', { entryId: 99 }, session, PROTECTED);
  await passed(browser, 'Page.navigateToHistoryEntry', { entryId: 1 }, session);
});

test('commands need a fresh id and a session the guard handed out; notices without an id are checked too', async (t) => {
  const { browser, session } = await attached(t);
  await refused(browser, 'Runtime.evaluate', {}, 'made-up', UNGUARDED);
  const before = browser.sent.length;
  browser.client.send('not json');
  browser.client.send(JSON.stringify({ id: 7 }));
  browser.client.send(JSON.stringify({ method: 'Slicc.action', params: {} }));
  browser.client.send(JSON.stringify({ method: 'Browser.close' }));
  browser.client.send(JSON.stringify({ id: -1, method: 'Slicc.action', params: {} }));
  await flush();
  assert.deepEqual(
    browser.sent.slice(before).map((m) => [m.id, m.method]),
    [
      [undefined, 'Slicc.action'],
      [-1, 'Slicc.action'],
    ]
  );
  assert.equal(
    browser.got.filter((m) => m.error).length,
    1,
    'only the made-up session was answered'
  );
  browser.replies.set('Runtime.evaluate', 'hold');
  browser.client.send(JSON.stringify({ id: 500, method: 'Runtime.evaluate', sessionId: session }));
  browser.client.send(JSON.stringify({ id: 500, method: 'Runtime.evaluate', sessionId: session }));
  browser.client.send(JSON.stringify({ id: 2 ** 30, method: 'Browser.getVersion' }));
  await flush();
  const failed = browser.got.filter((m) => m.error?.message === FAILED).map((m) => m.id);
  assert.deepEqual(
    failed.sort((a, b) => a - b),
    [500, 2 ** 30]
  );
  assert.equal(browser.forwarded('Runtime.evaluate', before).length, 1);
});

test('a browser extension’s frames block screenshots and input, not reads', async (t) => {
  const browser = fakeBrowser(t);
  browser.page('ordinary', ORDINARY, {
    frames: [
      { id: 'ordinary', url: ORDINARY, securityOrigin: 'https://ordinary.example' },
      {
        id: 'autofill',
        parentId: 'ordinary',
        url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/menu.html',
        securityOrigin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
      },
    ],
  });
  const session = await browser.attach('ordinary');
  await refused(browser, 'Page.captureScreenshot', {}, session, SHOWN_REFUSAL);
  await refused(
    browser,
    'Input.dispatchKeyEvent',
    { type: 'char', text: 'a' },
    session,
    SHOWN_REFUSAL
  );
  await refused(browser, 'Page.startScreencast', {}, session, PRESENT_REFUSAL);
  await passed(browser, 'DOM.getDocument', {}, session);
  browser.emit({
    method: 'Page.frameDetached',
    sessionId: browser.guardian('ordinary'),
    params: { frameId: 'autofill' },
  });
  await flush();
  await passed(browser, 'Page.captureScreenshot', {}, session);
});

test('an inherited extension origin still blocks capture', async (t) => {
  const { browser, session } = await attached(t);
  browser.emit({
    method: 'Page.frameNavigated',
    sessionId: browser.guardian('ordinary'),
    params: {
      frame: {
        id: 'inherited',
        parentId: 'ordinary',
        url: 'about:blank',
        securityOrigin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
      },
    },
  });
  await refused(browser, 'Page.captureScreenshot', {}, session, SHOWN_REFUSAL);
});

test('a browser extension’s isolated world stays hidden', async (t) => {
  const { browser, session } = await attached(t);
  const world = (id, origin) => ({
    method: 'Runtime.executionContextCreated',
    sessionId: session,
    params: {
      context: {
        id,
        uniqueId: `u${id}`,
        origin,
        name: '',
        auxData: { type: 'isolated', frameId: 'ordinary' },
      },
    },
  });
  browser.emit(world(7, 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'));
  browser.emit(world(8, 'https://ordinary.example'));
  browser.emit({
    method: 'Runtime.consoleAPICalled',
    sessionId: session,
    params: { type: 'log', args: [{ type: 'string', value: 'vault key' }], executionContextId: 7 },
  });
  browser.emit({
    method: 'Runtime.exceptionThrown',
    sessionId: session,
    params: { exceptionDetails: { text: 'vault key', executionContextId: 7 } },
  });
  await flush();
  assert.equal(browser.events('Runtime.exceptionThrown').length, 0);
  const created = browser.events('Runtime.executionContextCreated').map((m) => m.params.context.id);
  assert.deepEqual(created, [8]);
  assert.equal(browser.events('Runtime.consoleAPICalled').length, 0);
  await refused(browser, 'Runtime.evaluate', { expression: 'x', contextId: 7 }, session, WORLD);
  await refused(
    browser,
    'Runtime.evaluate',
    { expression: 'x', uniqueContextId: 'u7' },
    session,
    WORLD
  );
  await refused(browser, 'Runtime.getProperties', { objectId: '-1.7.3' }, session, WORLD);
  await passed(browser, 'Runtime.evaluate', { expression: 'x', contextId: 8 }, session);
  await passed(browser, 'Runtime.getProperties', { objectId: '-1.8.3' }, session);
  await refused(browser, 'Runtime.evaluate', { expression: 'x', contextId: 99 }, session, WORLD);
  await refused(
    browser,
    'Runtime.evaluate',
    { expression: 'x', uniqueContextId: 'u99' },
    session,
    WORLD
  );
  browser.emit({ method: 'Runtime.executionContextsCleared', sessionId: session, params: {} });
  await flush();
  await refused(browser, 'Runtime.evaluate', { expression: 'x', contextId: 8 }, session, WORLD);
});

test('worlds: a binding needs document evidence, a foreign world’s name is refused, and universal access is stripped', async (t) => {
  const { browser, session } = await attached(t);
  browser.emit({
    method: 'Runtime.executionContextCreated',
    sessionId: session,
    params: {
      context: { id: 3, uniqueId: 'u3', origin: ORDINARY, name: '', auxData: { isDefault: true } },
    },
  });
  browser.emit({
    method: 'Runtime.executionContextCreated',
    sessionId: session,
    params: {
      context: {
        id: 4,
        uniqueId: 'u4',
        origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
        name: 'Password Manager',
        auxData: { type: 'isolated', isDefault: false },
      },
    },
  });
  browser.replies.set('Page.createIsolatedWorld', () => ({ executionContextId: 5 }));
  await flush();
  await refused(
    browser,
    'Runtime.addBinding',
    { name: 'b', executionContextId: 3 },
    session,
    SCRIPTS
  );
  await refused(
    browser,
    'Runtime.addBinding',
    { name: 'b', executionContextName: 'Password Manager' },
    session,
    WORLD
  );
  await refused(
    browser,
    'Page.createIsolatedWorld',
    { frameId: 'ordinary', worldName: 'Password Manager' },
    session,
    WORLD
  );
  const before = browser.sent.length;
  const made = await passed(
    browser,
    'Page.createIsolatedWorld',
    {
      frameId: 'ordinary',
      worldName: 'mine',
      grantUniveralAccess: true,
      contentSecurityPolicy: "default-src 'none'",
    },
    session
  );
  const forwarded = browser.forwarded('Page.createIsolatedWorld', before)[0].params;
  assert.deepEqual(forwarded, { frameId: 'ordinary', worldName: 'mine' });
  await refused(
    browser,
    'Runtime.addBinding',
    { name: 'b', executionContextId: made.result.executionContextId },
    session,
    SCRIPTS
  );
  await passed(browser, 'Runtime.evaluate', { expression: '1', contextId: 5 }, session);
});

test('browser contexts the client made are its own to clear and dispose', async (t) => {
  const { browser } = await attached(t);
  await refused(
    browser,
    'Target.disposeBrowserContext',
    { browserContextId: 'default' },
    undefined,
    PROTECTED
  );
  await refused(browser, 'Storage.clearCookies', {}, undefined, PROTECTED);
  await refused(browser, 'Browser.resetPermissions', {}, undefined, PROTECTED);
  await refused(
    browser,
    'Browser.grantPermissions',
    { permissions: ['clipboardReadWrite'] },
    undefined,
    PROTECTED
  );
  await refused(
    browser,
    'Browser.grantPermissions',
    { permissions: ['geolocation'], origin: SEVEN },
    undefined,
    PROTECTED
  );
  await passed(browser, 'Browser.grantPermissions', {
    permissions: ['geolocation'],
    origin: ORDINARY,
  });
  const made = await passed(browser, 'Target.createBrowserContext');
  const browserContextId = made.result.browserContextId;
  await passed(browser, 'Storage.clearCookies', { browserContextId });
  await passed(browser, 'Browser.grantPermissions', {
    permissions: ['geolocation'],
    browserContextId,
  });
  await passed(browser, 'Target.disposeBrowserContext', { browserContextId });
});

test('an auto-attach filter admits what Chrome’s default filter admits', () => {
  assert.equal(admits(undefined, 'page'), true);
  assert.equal(admits(undefined, 'tab'), false);
  assert.equal(admits(undefined, 'browser'), false);
  assert.equal(admits([{ type: 'tab' }], 'tab'), true);
  assert.equal(admits([{ type: 'tab' }], 'page'), false);
  assert.equal(admits([{ type: 'page', exclude: true }, {}], 'page'), false);
});
