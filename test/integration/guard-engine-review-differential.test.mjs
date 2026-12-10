import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { explicitlyHeld, flying, hold, isHeld, landed, sweep } from '../../src/seed/held.js';
import { frozenHeldListing, frozenProtection } from './fixtures/guard-before-engine-146.mjs';
import { errorFrame, failed, flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';

const reservedText = catalog.refusals['signin.held'];
const protectedText = catalog.refusals['surface.protected'];
const reads = [
  ['Runtime.evaluate', { expression: "loadTimeData.getString('failedUrl')", returnByValue: true }],
  ['Runtime.callFunctionOn', { functionDeclaration: 'function(){return document.title}' }],
  ['DOM.getDocument', { depth: -1 }],
  ['DOMSnapshot.captureSnapshot', { computedStyles: [] }],
  ['Accessibility.getFullAXTree', {}],
  ['Page.getResourceContent', { frameId: 'subject', url: 'chrome-error://chromewebdata/' }],
  ['Page.captureSnapshot', { format: 'mhtml' }],
  ['Page.captureScreenshot', {}],
  ['Page.printToPDF', {}],
  ['Page.startScreencast', {}],
  ['HeapProfiler.takeHeapSnapshot', {}],
  ['Profiler.start', {}],
  ['DOMDebugger.getEventListeners', { objectId: 'id' }],
];

for (const type of ['page', 'iframe'])
  for (const reportsFailed of [false, true])
    for (const failedUrl of [failed, 'http://[invalid']) {
      test(`guard differential: ${type}, TargetInfo reports ${reportsFailed ? 'failed' : 'error'} URL: ${failedUrl === failed ? 'protected' : 'unparseable'} failure: ${type === 'iframe' ? 'recover via parent only' : 'allow metadata/recovery, refuse content/capture'}`, {
        timeout: 10000,
      }, async (t) => {
        const wire = protocol(t);
        const parent = type === 'iframe' && wire.target('outer');
        const entry = wire.target('subject', type, {
          ...errorFrame('subject', type === 'iframe' ? 'outer' : undefined),
          loaderId: 'error-loader',
          unreachableUrl: failedUrl,
        });
        if (reportsFailed) entry.info.url = failedUrl;
        entry.info.title = 'private error document title';
        entry.dom = {
          nodeName: '#document',
          nodeId: 1,
          children: [{ nodeName: '#text', nodeId: 2, nodeValue: failedUrl }],
        };
        const legacy = frozenProtection([failed], () => false);
        assert.equal(
          legacy.frame(entry.tree.frame),
          true,
          '1.46 refused error-page content by treating the frame as protected'
        );
        const projected = URL.parse(failedUrl)?.origin ?? entry.tree.frame.url;
        wire.hold((m) => m.method === 'Target.getTargets');
        const listing = wire.request('Target.getTargets');
        await new Promise((resolve) => setImmediate(resolve));
        wire.release(
          wire.held.find((m) => m.id === listing.id),
          { result: { targetInfos: [entry.info] } }
        );
        const listed = (await listing.answer).result.targetInfos;
        wire.hold(() => false);
        if (parent) {
          assert.deepEqual(listed, []);
          for (const [method, params] of [
            ['Target.getTargetInfo', {}],
            ['Target.attachToTarget', { flatten: true }],
            ['Target.closeTarget', {}],
          ]) {
            assert.equal(
              (await wire.send(method, { ...params, targetId: 'subject' })).error?.message,
              protectedText,
              method
            );
          }
          const auto = wire.attached('subject');
          await new Promise((ok) => setImmediate(ok));
          assert.ok(
            !wire.delivered.some(
              (m) => m.method === 'Target.attachedToTarget' && m.params.sessionId === auto
            )
          );
          parent.tree.childFrames = [entry.tree];
          const session = await wire.attach('outer');
          const tree = (await wire.send('Page.getFrameTree', {}, session)).result.frameTree;
          assert.equal(tree.childFrames[0].frame.url, 'chrome-error://chromewebdata/');
          assert.equal(tree.childFrames[0].frame.unreachableUrl, URL.parse(failedUrl)?.origin);
          assert.ok(!JSON.stringify(tree.childFrames[0]).includes(failedUrl));
          assert.equal((await wire.send('Page.reload', {}, session)).error, undefined);
          return;
        }
        assert.equal(listed[0]?.url, URL.parse(failedUrl)?.origin ?? '');
        assert.equal(listed[0]?.title, listed[0]?.url);
        const session = await wire.attach('subject');
        const start = wire.sent.length;
        const metadata = await wire.send('Page.getFrameTree', {}, session);
        const origin = URL.parse(failedUrl)?.origin ?? '';
        assert.equal(metadata.error, undefined);
        assert.deepEqual(metadata.result, {
          frameTree: {
            frame: {
              id: 'subject',
              loaderId: 'error-loader',
              url: origin,
              unreachableUrl: origin,
              securityOrigin: '',
            },
          },
        });
        assert.ok(
          wire.clients(start).some((m) => m.id === metadata.id && m.method === 'Page.getFrameTree')
        );
        for (const [method, params] of reads) {
          const reply = await wire.send(method, params, session);
          assert.equal(reply.error?.message, protectedText, method);
          assert.ok(
            !wire.clients(start).some((m) => m.id === reply.id && m.method === method),
            `${method}: refused before forwarding`
          );
        }
        entry.historyTitle = failedUrl;
        const history = await wire.send('Page.getNavigationHistory', {}, session);
        assert.equal(history.result.entries[0].url, projected);
        assert.equal(history.result.entries[0].title, '');
        const mark = wire.delivered.length;
        wire.emit({
          sessionId: session,
          method: 'HeapProfiler.addHeapSnapshotChunk',
          params: { chunk: failedUrl },
        });
        await new Promise((resolve) => setImmediate(resolve));
        assert.ok(
          !wire.delivered.slice(mark).some((m) => m.method === 'HeapProfiler.addHeapSnapshotChunk')
        );
        const info = await wire.send('Target.getTargetInfo', { targetId: 'subject' });
        assert.equal(info.result?.targetInfo.url, URL.parse(failedUrl)?.origin ?? '');
        assert.equal(info.result?.targetInfo.title, info.result?.targetInfo.url);
        assert.ok(!JSON.stringify(wire.delivered).includes(entry.info.title));
        assert.ok(!JSON.stringify(wire.delivered).includes(failedUrl));
        const reload = await wire.send('Page.reload', {}, session);
        assert.equal(reload.error, undefined, JSON.stringify(reload));
        const historyMethod = 'Page.getNavigationHistory';
        const entries = [
          { id: 1, url: 'https://ordinary.example/before', title: 'Back destination' },
          { id: 2, url: entry.info.url, title: 'Error document' },
        ];
        wire.hold((m) => {
          if (m.method !== historyMethod) return false;
          queueMicrotask(() => wire.release(m, { result: { entries, currentIndex: 1 } }));
          return true;
        });
        assert.equal(
          await wire.inner().back({ entryId: 1 }, session),
          false,
          'back to an ordinary entry is permitted'
        );
        const url = 'data:text/html,blank';
        wire.hold((m) => m.method === 'Page.navigate' && m.sessionId === session);
        const blank = wire.request('Page.navigate', { url }, session);
        await flush();
        const sent = wire.held.find((m) => m.id === blank.id && m.sessionId === session);
        assert.ok(sent, 'the client navigation was dispatched');
        const result = { frameId: 'subject', loaderId: 'replaced' };
        wire.hold(() => false);
        wire.release(sent, { result });
        await flush();
        assert.ok(!wire.delivered.some((m) => m.id === blank.id && m.sessionId === session));
        entry.tree.frame = { id: 'subject', url, securityOrigin: '://', loaderId: result.loaderId };
        entry.dom = { nodeName: '#document', nodeId: 1, children: [] };
        entry.info.url = url;
        for (const sessionId of ['guard-subject', session])
          wire.emit({
            method: 'Page.frameNavigated',
            sessionId,
            params: { frame: entry.tree.frame },
          });
        const answer = await blank.answer;
        assert.equal(answer.error, undefined, JSON.stringify(answer));
        assert.deepEqual(answer.result, result);
        assert.equal((await wire.send('DOM.getDocument', {}, session)).error, undefined);
        for (const title of [
          failedUrl,
          '/controller/synthetic-ordering-id',
          '?private=1',
          '#private',
        ]) {
          const old = { id: 1, url: 'chrome-error://chromewebdata/', title };
          const now = { id: 2, url: entry.info.url, title: 'Ordinary page' };
          wire.hold((m) => {
            if (m.method !== historyMethod) return false;
            queueMicrotask(() =>
              wire.release(m, { result: { currentIndex: 1, entries: [old, now] } })
            );
            return true;
          });
          const history = (await wire.send(historyMethod, {}, session)).result;
          assert.equal(history.entries[0].title, '');
          assert.deepEqual(history.entries[1], now);
        }
        wire.hold(() => false);
        assert.equal(
          (await wire.send('Target.closeTarget', { targetId: 'subject' })).error,
          undefined
        );
      });
    }

for (const [id, url] of [
  ['blank', 'about:blank'],
  ['srcdoc', 'about:srcdoc'],
  ['empty', ''],
]) {
  test(`guard differential: ${id} without origin evidence, a failed origin read, then a successful empty read`, {
    timeout: 10000,
  }, async (t) => {
    const wire = protocol(t);
    const entry = wire.target(id, 'page', {
      ...plainFrame(id),
      url,
      securityOrigin: '://',
      loaderId: 'one',
    });
    const session = await wire.attach(id);
    const read = () => wire.send('Runtime.evaluate', { expression: 'document.title' }, session);
    assert.equal((await read()).error, undefined, 'no read attempted');
    await wire.send('Runtime.enable', {}, session);
    const originRead = async (contextId, payload) => {
      const uniqueId = `${id}-context-${contextId}`;
      const probe = (m) =>
        m.method === 'Runtime.evaluate' && m.params.uniqueContextId === uniqueId && m.id >= 2 ** 30;
      wire.hold(probe);
      wire.emit({
        method: 'Runtime.executionContextCreated',
        sessionId: session,
        params: {
          context: {
            id: contextId,
            uniqueId,
            name: '',
            origin: '://',
            auxData: { frameId: id, isDefault: true, type: 'default' },
          },
        },
      });
      await new Promise((ok) => setImmediate(ok));
      const pending = wire.held.find(probe);
      assert.ok(pending, 'a private origin read was attempted');
      wire.hold(() => false);
      wire.release(pending, payload);
      await new Promise((ok) => setImmediate(ok));
    };
    const unavailable = { error: { code: -32000, message: 'renderer unavailable' } };
    await originRead(123, unavailable);
    wire.hold((m) => {
      if (
        m.id < 2 ** 30 ||
        m.method !== 'Runtime.evaluate' ||
        m.params.expression !== 'self.origin'
      )
        return false;
      queueMicrotask(() => wire.release(m, unavailable));
      return true;
    });
    for (const [method, params] of [
      ['Runtime.evaluate', { expression: 'document.title' }],
      ['DOM.getDocument', {}],
      ['Network.getCookies', {}],
      ['Fetch.continueRequest', { requestId: 'unissued' }],
      ['HeapProfiler.takeHeapSnapshot', {}],
      ['HeapProfiler.enable', {}],
      ['Runtime.getProperties', { objectId: 'body' }],
      ['Audits.getEncodedResponse', { requestId: 'image', encoding: 'png' }],
      ['Network.getRequestPostData', { requestId: 'post' }],
    ]) {
      const mark = wire.sent.length;
      const result = await wire.send(method, params, session);
      assert.equal(result.error?.message, protectedText, method);
      assert.ok(!wire.clients(mark).some((cmd) => cmd.id === result.id), method);
    }
    for (const method of [
      'Runtime.enable',
      'Log.enable',
      'Network.enable',
      'DOM.enable',
      'CSS.enable',
      'Audits.enable',
    ]) {
      const mark = wire.sent.length;
      const reply = await wire.send(method, {}, session);
      assert.equal(reply.error, undefined, method);
      assert.ok(
        wire
          .clients(mark)
          .some((cmd) => cmd.id === reply.id && cmd.method === method && cmd.sessionId === session),
        method
      );
    }
    assert.equal(isHeld(entry.info.targetId), false);
    const metadata = await wire.send('Target.getTargetInfo', { targetId: id });
    assert.equal(metadata.error, undefined);
    assert.equal(metadata.result.targetInfo.url, '');
    assert.equal(metadata.result.targetInfo.title, '');
    await originRead(124, { result: { result: { type: 'string', value: '' } } });
    assert.equal((await read()).error, undefined, 'a successful empty read is not a failed read');
  });
}

test('an uncorrelated ordinary target hint cannot publish a sealed document title or path', async (t) => {
  const wire = protocol(t);
  const id = 'mismatched-descriptor';
  const entry = wire.target(id, 'page', { ...errorFrame(id), loaderId: 'failed-document' });
  entry.info.url = 'https://ordinary.invalid/intermediate-private-path';
  entry.info.title = 'private offline document';
  const session = await wire.attach(id);
  assert.equal(
    (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error?.message,
    protectedText
  );
  const info = (await wire.send('Target.getTargetInfo', { targetId: id })).result.targetInfo;
  assert.equal(info.url, new URL(entry.tree.frame.unreachableUrl).origin);
  assert.equal(info.title, info.url);
  assert.ok(!JSON.stringify(info).includes('private'));
});

test('a parseable ordinary failed URL stays readable and is not redacted', async (t) => {
  const wire = protocol(t);
  const ordinary = 'https://ordinary.example/not-found?ordinary=control';
  const entry = wire.target('ordinary-error', 'page', {
    ...errorFrame('ordinary-error'),
    unreachableUrl: ordinary,
    loaderId: 'ordinary-error',
  });
  entry.dom = {
    nodeId: 1,
    nodeName: '#document',
    children: [{ nodeId: 2, nodeName: '#text', nodeValue: ordinary }],
  };
  entry.historyTitle = 'Ordinary offline guide';
  entry.info.title = entry.historyTitle;
  const description = await wire.send('Target.getTargetInfo', { targetId: 'ordinary-error' });
  assert.equal(
    description.result?.targetInfo.title,
    entry.info.title,
    'a verified ordinary error retains its own title on a cold lookup'
  );
  const session = await wire.attach('ordinary-error');
  assert.equal(
    (await wire.send('Page.getNavigationHistory', {}, session)).result.entries[0].title,
    entry.historyTitle
  );
  assert.equal(
    (await wire.send('Page.getFrameTree', {}, session)).result.frameTree.frame.unreachableUrl,
    ordinary
  );
  assert.equal(
    (await wire.send('DOM.getDocument', {}, session)).result.root.children[0].nodeValue,
    ordinary
  );
  assert.equal((await wire.send('Page.captureScreenshot', {}, session)).error, undefined);
  const old = { id: 1, url: entry.tree.frame.url, title: entry.historyTitle };
  entry.tree.frame = { ...plainFrame('ordinary-error'), loaderId: 'replacement' };
  entry.info.url = entry.tree.frame.url;
  wire.emit({
    sessionId: session,
    method: 'Page.frameNavigated',
    params: { frame: entry.tree.frame },
  });
  wire.hold((m) => {
    if (m.method !== 'Page.getNavigationHistory') return false;
    queueMicrotask(() =>
      wire.release(m, {
        result: { currentIndex: 1, entries: [old, { id: 2, url: entry.info.url, title: 'new' }] },
      })
    );
    return true;
  });
  assert.deepEqual(
    (await wire.send('Page.getNavigationHistory', {}, session)).result.entries[0],
    old
  );
});

for (const depth of [2, 6])
  test(`guard differential: the first reverse-ordered listing withholds all ${depth} generations of an explicit hold`, async (t) => {
    const wire = protocol(t);
    wire.hold((m) => m.method === 'Target.getTargets');
    const root = `held-root-${depth}`;
    hold(root);
    const order = [];
    for (let i = depth; i >= 0; i--) {
      const id = i ? `${root}-${i}` : root;
      const entry = wire.target(id);
      if (i) entry.info[i % 2 ? 'openerId' : 'parentId'] = i === 1 ? root : `${root}-${i - 1}`;
      order.push(entry.info);
    }
    const unheld = wire.target(`ordinary-${depth}`);
    const batch = [...order, unheld.info];
    const baseline = frozenHeldListing(batch, isHeld);
    assert.deepEqual(baseline, [unheld.info.targetId]);
    const req = wire.request('Target.getTargets');
    await new Promise((resolve) => setImmediate(resolve));
    wire.release(
      wire.held.find((m) => m.id === req.id),
      { result: { targetInfos: batch } }
    );
    assert.deepEqual(
      (await req.answer).result.targetInfos.map((i) => i.targetId),
      baseline
    );
    for (const { targetId } of order) {
      assert.ok(isHeld(targetId));
      assert.equal(
        (await wire.send('Target.attachToTarget', { targetId, flatten: true })).error?.message,
        reservedText
      );
    }
  });

test('an engine error in the sign-in watcher reserves the candidate and its descendants rather than skipping them', async () => {
  const infos = [
    { targetId: 'watch-grandchild', type: 'page', parentId: 'watch-child', url: 'about:blank' },
    { targetId: 'watch-child', type: 'page', openerId: 'watch-opener', url: 'about:blank' },
    { targetId: 'watch-opener', type: 'page', url: 'https://example.org' },
  ];
  const open = async () => ({
    send(text) {
      const { id, method } = JSON.parse(text);
      const result =
        {
          'Target.getTargets': { targetInfos: infos },
          'Target.getTargetInfo': { targetInfo: infos[2] },
          'Target.attachToTarget': { sessionId: 'watch' },
          'Page.getFrameTree': {
            frameTree: { frame: { ...plainFrame('watch-opener'), loaderId: 'watch-loader' } },
          },
        }[method] ?? {};
      this.onmessage(JSON.stringify({ id, result }));
    },
    close() {},
  });
  flying(Date.now, undefined, 'watch-failure');
  try {
    await sweep({
      hosts: () => ({ test: open }),
      is: {
        frameClass() {
          throw new Error('engine unavailable');
        },
      },
    });
    assert.equal(isHeld('watch-child'), true);
    assert.equal(isHeld('watch-grandchild'), true);
    assert.equal(isHeld('watch-opener'), false);
    assert.equal(explicitlyHeld('watch-child'), false);
  } finally {
    landed('watch-failure');
  }
  assert.equal(isHeld('watch-child'), false);
  assert.equal(isHeld('watch-grandchild'), false);
});

test('a URL-less dedicated worker on the browser session uses an identified opening document, not an unidentified one', async (t) => {
  const wire = protocol(t),
    g = wire.inner();
  const owner = wire.target('owner', 'page', {
    ...plainFrame('owner'),
    url: 'https://example.org',
  });
  g.learn(owner.info);
  g.ownDocument(
    undefined,
    {
      id: 'inside',
      url: 'about:blank',
      securityOrigin: 'https://vault.sliccy.ai',
      loaderId: 'one',
    },
    true,
    true
  );
  for (const [id, openerFrameId, blocked] of [
    ['protected', 'inside', true],
    ['ordinary', undefined, false],
    ['unknown', 'absent', false],
  ]) {
    const w = wire.target(id, 'worker', { id, url: '', securityOrigin: '://' });
    Object.assign(w.info, { openerId: 'owner', openerFrameId });
    g.learn(w.info);
    assert.equal(await g.target(id), blocked, id);
  }
});
