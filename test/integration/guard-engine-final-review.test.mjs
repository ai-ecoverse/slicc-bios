import assert from 'node:assert/strict';
import test from 'node:test';
import { guardProtected, PROTECTED, REDIRECT, SIGNIN_HELD } from '../../src/seed/guard.js';
import {
  explicitlyHeld,
  flightHold,
  flying,
  hold,
  isHeld,
  landed,
  sweep,
} from '../../src/seed/held.js';
import {
  errorFrame,
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';
import { recoveryProtocol } from './guard-recovery-fixture.mjs';
import { assertSealedTree } from './guard-tree-expectations.mjs';

test('positive document evidence follows the browser, target, frame and loader across independent connections', async (t) => {
  const wire = recoveryProtocol(t),
    id = 'document-proof';
  const entry = wire.target(id);
  const first = await wire.connect();
  await first.attach(id);
  const owner = wire.calls.filter((c) => c.method === 'Fetch.enable').at(-1).sessionId;
  const second = await wire.connect(),
    s = await second.attach(id);
  const original = structuredClone(entry.tree.frame);
  entry.tree.frame = {
    ...original,
    unreachableUrl: 'https://vault.sliccy.ai/not-a-public-document',
  };
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: owner,
    params: { frame: entry.tree.frame },
  });
  await flush();
  first.close();
  await flush();
  entry.tree.frame = original;
  const read = await second.send('Runtime.evaluate', { expression: 'document.title' }, s);
  assert.equal(
    read.error?.message,
    PROTECTED,
    'the same-loader omission cannot reopen an already attached session'
  );
  const third = await wire.connect();
  assert.equal(
    (await third.send('Target.attachToTarget', { targetId: id, flatten: true })).error?.message,
    PROTECTED
  );
  const host = globalThis.sliccExtension;
  wire.replaceBrowser();
  try {
    const unrelated = await wire.connect();
    const independent = await unrelated.attach(id);
    assert.equal(
      (await unrelated.send('Runtime.evaluate', { expression: 'document.title' }, independent))
        .error,
      undefined
    );
    unrelated.close();
  } finally {
    Object.defineProperty(globalThis, 'sliccExtension', { configurable: true, value: host });
  }
  wire.commit(id, original.url + '?new', { loader: 'new-ordinary-loader' });
  const recovered = await third.attach(id);
  assert.equal(
    (await third.send('Runtime.evaluate', { expression: 'document.title' }, recovered)).error,
    undefined
  );
});

function listOnWire(wire) {
  wire.hold((m) => {
    if (m.method !== 'Target.getTargets') return false;
    queueMicrotask(() =>
      wire.release(m, {
        result: { targetInfos: [...wire.targets.values()].map((entry) => entry.info) },
      })
    );
    return true;
  });
}

test('the active sign-in flight reserves a newly attached popup before the marker, not just at the next list', async (t) => {
  const w = protocol(t);
  listOnWire(w);
  w.target('flight-seven', 'page', {
    ...plainFrame('flight-seven'),
    url: 'https://seven.sliccy.ai/os/',
    securityOrigin: 'https://seven.sliccy.ai',
    loaderId: 'flight-document',
  });
  const g = w.inner();
  g.learn({ targetId: 'flight-seven', type: 'page', url: ordinary });
  const child = w.target('flight-child');
  child.info.openerId = 'flight-seven';
  const mark = 'guard-final-review-flight';
  flying(Date.now, undefined, mark);
  try {
    const response = await w.send('Target.attachToTarget', {
      targetId: 'flight-child',
      flatten: true,
    });
    assert.equal(response.error?.message, SIGNIN_HELD);
    assert.ok(
      isHeld('flight-child'),
      'stale ordinary opener must not miss the current Seven loader'
    );
    const root = w.targets.get('flight-seven');
    root.tree.frame = { ...plainFrame('flight-seven'), loaderId: 'ordinary-replacement' };
    root.info.url = ordinary;
    g.learn({ ...root.info, url: 'https://seven.sliccy.ai/os/' });
    const free = w.target('not-reserved');
    free.info.openerId = 'flight-seven';
    assert.equal(
      (await w.send('Target.getTargetInfo', { targetId: 'not-reserved' })).error,
      undefined,
      'stale Seven is not evidence of a flight opener'
    );
    assert.equal(isHeld('not-reserved'), false);
    assert.equal(
      (await w.send('Target.getTargetInfo', { targetId: 'flight-child' })).error,
      undefined,
      'the earlier loader no longer owns a reservation'
    );
    assert.equal(isHeld('flight-child'), false);
    assert.equal(
      w.clients().some((m) => m.method === 'Target.attachToTarget'),
      false
    );
  } finally {
    landed(mark);
  }
  const free = w.target('outside-flight');
  free.info.openerId = 'flight-seven';
  assert.equal(
    (await w.send('Target.attachToTarget', { targetId: 'outside-flight', flatten: true })).error,
    undefined
  );
});

for (const first of ['watcher', 'client'])
  for (const release of ['loader', 'flight'])
    test(`${first}-first markerless reservation expires with its ${release}, unlike an explicit owner hold`, async (t) => {
      const w = protocol(t);
      listOnWire(w);
      const key = first + release,
        opener = 'opener-' + key,
        child = 'child-' + key,
        marker = 'marker-' + key;
      const parent = w.target(opener, 'page', {
        ...plainFrame(opener),
        url: 'https://seven.sliccy.ai/os/',
        securityOrigin: 'https://seven.sliccy.ai',
        loaderId: 'original',
      });
      w.target(child).info.openerId = opener;
      const open = async () => ({
        close() {},
        send(text) {
          const { id, method, params } = JSON.parse(text);
          const result =
            {
              'Target.getTargets': { targetInfos: [...w.targets.values()].map((v) => v.info) },
              'Target.getTargetInfo': { targetInfo: w.targets.get(params?.targetId)?.info },
              'Target.attachToTarget': { sessionId: 'probe' },
              'Page.getFrameTree': { frameTree: parent.tree },
            }[method] ?? {};
          this.onmessage(JSON.stringify({ id, result }));
        },
      });
      const scan = () => sweep({ hosts: () => ({ devtools: open }) });
      const admit = () => w.send('Target.attachToTarget', { targetId: child, flatten: true });
      flying(Date.now, undefined, marker);
      try {
        if (first === 'watcher') await scan();
        else assert.equal((await admit()).error?.message, SIGNIN_HELD);
        assert.ok(isHeld(child));
        assert.equal(explicitlyHeld(child), false);
        assert.equal(flightHold(child).loaderId, 'original');
        if (first === 'client') await scan();
        else assert.equal((await admit()).error?.message, SIGNIN_HELD);
        hold('explicit-' + key);
        if (release === 'flight') landed(marker);
        else {
          parent.tree.frame = { ...plainFrame(opener), loaderId: 'replacement' };
          parent.info.url = ordinary;
        }
        await scan();
        assert.equal(isHeld(child), false);
        assert.ok(isHeld('explicit-' + key));
        assert.equal((await admit()).error, undefined);
      } finally {
        landed(marker);
      }
    });

for (const initial of ['', 'about:blank', 'https://ordinary.invalid/previous'])
  test(`a published popup URL and title are not rolled back to ${initial || 'empty'} by a delayed attachment`, async (t) => {
    const w = protocol(t);
    w.target('publication-carrier');
    const carrier = await w.attach('publication-carrier');
    const id = 'loading-popup';
    const page = w.target(id, 'page', {
      ...plainFrame(id),
      url: initial,
      securityOrigin: URL.parse(initial)?.origin ?? '://',
      loaderId: 'initial',
    });
    const session = 'client-' + id;
    w.hold((m) => m.method === 'Page.getFrameTree' && m.sessionId === session);
    w.attached(id, carrier);
    await flush();
    const pending = w.held.find((m) => m.method === 'Page.getFrameTree' && m.sessionId === session);
    assert.ok(pending, 'attachment is waiting for document verification');
    const url = 'https://ordinary.invalid/popup';
    page.tree.frame = { ...plainFrame(id), url, loaderId: 'landed' };
    page.info = { ...page.info, url, title: 'Ordinary popup' };
    w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: page.info } });
    await flush();
    await flush();
    const change = w.delivered.findIndex(
      (m) => m.method === 'Target.targetInfoChanged' && m.params.targetInfo.url === url
    );
    assert.notEqual(change, -1);
    assert.ok(
      !w.delivered.some(
        (m) => m.method === 'Target.attachedToTarget' && m.params.sessionId === session
      )
    );
    w.hold(() => false);
    w.release(pending);
    await flush();
    await flush();
    const attached = w.delivered
      .slice(change + 1)
      .find((m) => m.method === 'Target.attachedToTarget' && m.params.sessionId === session);
    assert.equal(attached?.params.targetInfo.url, url);
    assert.equal(attached.params.targetInfo.title, 'Ordinary popup');
    assert.equal(attached.params.targetInfo.attached, true);
  });

test('an unsolicited attachment never publishes the leaf of an unresolved reservation chain', async (t) => {
  const w = protocol(t);
  listOnWire(w);
  hold('reserved-H');
  w.target('reserved-H');
  w.target('reserved-C').info.openerId = 'reserved-H';
  w.target('reserved-G').info.parentId = 'reserved-C';
  const session = w.attached('reserved-G');
  await flush();
  await flush();
  assert.equal(isHeld('reserved-G'), true);
  assert.ok(
    !w.delivered.some(
      (m) => m.method === 'Target.attachedToTarget' && m.params.sessionId === session
    )
  );
  assert.equal(
    (await w.send('Runtime.evaluate', { expression: 'document.title' }, session)).error?.message,
    SIGNIN_HELD
  );
});

test('a named worker owner frame takes precedence over the ordinary page carrying its attachment', (t) => {
  const g = protocol(t).inner();
  g.learn({ targetId: 'carrier', type: 'page', url: ordinary });
  g.sessions.set('delivery', { targetId: 'carrier' });
  const url = 'https://vault.sliccy.ai/worker-owner';
  g.ownDocument(
    undefined,
    { id: 'named-owner', url, securityOrigin: new URL(url).origin, loaderId: 'owner-loader' },
    true,
    true
  );
  for (const late of [false, true]) {
    const worker = { targetId: 'empty-' + late, type: 'worker', url: '' };
    if (late) g.noteWorkerOwner(worker, 'delivery');
    worker.openerFrameId = 'named-owner';
    g.noteWorkerOwner(worker, 'delivery');
    assert.equal(g.privateWorker(worker.targetId, worker), true);
  }
});

test('nonempty dedicated script facts: an ordinary HTTPS script is not an inherited origin; blob carries its origin, data is opaque', (t) => {
  const w = protocol(t),
    g = w.inner();
  g.learn({ targetId: 'seven', type: 'iframe', url: 'https://seven.sliccy.ai/os/' });
  g.sessions.set('s', { targetId: 'seven' });
  for (const [url, expected] of [
    [ordinary, false],
    ['blob:https://seven.sliccy.ai/id', true],
    ['data:text/javascript,0', false],
  ]) {
    const info = { targetId: 'worker-' + url, type: 'worker', url };
    g.noteWorkerOwner(info, 's');
    g.learn(info);
    assert.equal(g.privateWorker(info.targetId, info), expected, url);
    assert.equal(g.workerOwnerOrigins.has(info.targetId), false);
  }
});

for (const route of ['devtools', 'extension', 'link'])
  test(`BIOS on ${route} distinguishes its own sealed document, its ordinary parent’s projected tree, and an independently ordinary child of Seven`, async (t) => {
    const w = protocol(t, (raw, own) => guardProtected(raw, own, new Map(), { kind: route }));
    listOnWire(w);
    const root = w.target('meta-parent', 'page', {
      ...plainFrame('meta-parent'),
      loaderId: 'outer',
    });
    const failed = {
      ...errorFrame('failed-child', 'meta-parent'),
      loaderId: 'child-error',
      name: 'secret-title',
    };
    root.tree.childFrames = [{ frame: failed, resources: [{ url: failed.unreachableUrl }] }];
    const s = await w.attach('meta-parent');
    for (const method of ['Page.getFrameTree', 'Page.getResourceTree']) {
      if (method === 'Page.getResourceTree')
        w.hold((m) => {
          if (m.method !== method) return false;
          queueMicrotask(() => w.release(m, { result: { frameTree: root.tree } }));
          return true;
        });
      const reply = await w.send(method, {}, s);
      const child = reply.result?.frameTree?.childFrames[0];
      assert.equal(child?.frame.url, failed.url, JSON.stringify(reply));
      assert.ok(!JSON.stringify(child).includes('secret-title'));
      assert.ok(!JSON.stringify(child).includes(failed.unreachableUrl));
    }
    listOnWire(w);
    assert.equal((await w.send('DOM.getDocument', {}, s)).error?.message, PROTECTED);
    const top = w.target('error-top', 'page', {
      ...errorFrame('error-top'),
      loaderId: 'error-top-loader',
    });
    top.info.url = top.tree.frame.unreachableUrl;
    const leaf = w.target(
      'ordinary-child',
      'iframe',
      { ...plainFrame('ordinary-child', 'seven-parent'), loaderId: 'ordinary-child-loader' },
      'seven-parent'
    );
    w.target('seven-parent', 'page', {
      ...plainFrame('seven-parent'),
      url: protectedOrigin,
      securityOrigin: protectedOrigin,
      loaderId: 'seven-loader',
    });
    const list = (await w.send('Target.getTargets')).result.targetInfos.map(
      (info) => info.targetId
    );
    assert.ok(list.includes(top.info.targetId) && list.includes(leaf.info.targetId));
    const sealed = await w.attach(top.info.targetId);
    assertSealedTree(
      await w.send('Page.getFrameTree', {}, sealed),
      top.tree.frame,
      top.tree.frame.unreachableUrl
    );
    assert.equal(
      (await w.send('Target.closeTarget', { targetId: top.info.targetId })).error,
      undefined
    );
    const child = await w.attach(leaf.info.targetId);
    assert.equal(
      (await w.send('Runtime.evaluate', { expression: 'document.title' }, child)).error,
      undefined
    );
  });

test('a sealed child locks page-wide reads, not verified root Runtime and root-attributed dialog, window and download events', async (t) => {
  const w = protocol(t),
    host = w.target('mixed-root');
  host.tree.frame.loaderId = 'ordinary-loader';
  const s = await w.attach('mixed-root');
  await w.send('Page.enable', {}, s);
  await w.send('Runtime.enable', {}, s);
  const child = { ...errorFrame('mixed-child', 'mixed-root'), loaderId: 'sealed-loader' };
  host.tree.childFrames = [{ frame: child }];
  w.emit({ sessionId: s, method: 'Page.frameNavigated', params: { frame: child } });
  await flush();
  const context = {
    id: 63,
    uniqueId: 'root-world',
    name: '',
    origin: new URL(ordinary).origin,
    auxData: { frameId: 'mixed-root', isDefault: true, type: 'default' },
  };
  w.emit({ sessionId: s, method: 'Runtime.executionContextCreated', params: { context } });
  await flush();
  for (const selection of [{}, { contextId: 63 }, { uniqueContextId: 'root-world' }])
    assert.equal(
      (await w.send('Runtime.evaluate', { expression: 'document.title', ...selection }, s)).error,
      undefined
    );
  assert.equal(
    (await w.send('Runtime.evaluate', { expression: 'document.title', contextId: 99 }, s)).error
      ?.message,
    PROTECTED
  );
  for (const method of [
    'DOM.getDocument',
    'DOMSnapshot.captureSnapshot',
    'Accessibility.getFullAXTree',
    'Page.captureScreenshot',
    'HeapProfiler.takeHeapSnapshot',
  ])
    assert.equal((await w.send(method, {}, s)).error?.message, PROTECTED, method);
  for (const method of [
    'Page.javascriptDialogOpening',
    'Page.javascriptDialogClosed',
    'Page.windowOpen',
    'Page.downloadWillBegin',
  ]) {
    for (const [frameId, visible] of [
      ['mixed-root', true],
      ['mixed-child', false],
      [undefined, false],
    ]) {
      const params = {
        ...(frameId ? { frameId } : {}),
        url: ordinary,
        message: 'ordinary message',
      };
      const mark = w.delivered.length;
      w.emit({ sessionId: s, method, params });
      await flush();
      assert.equal(
        w.delivered.slice(mark).some((m) => m.method === method),
        visible,
        method + ':' + frameId
      );
    }
  }
});

test('the guard refuses protected document Location headers before the write, without consuming the ordinary pause', async (t) => {
  const w = protocol(t);
  w.target('landing');
  const s = await w.attach('landing');
  const origin = 'https://vault.sliccy.ai/private';
  for (const [i, headers] of [
    [0, { responseHeaders: [{ name: 'Location', value: origin }] }],
    [1, { responseHeaders: [{ name: 'lOcAtIoN', value: '//seven.sliccy.ai/landing' }] }],
    [2, { binaryResponseHeaders: Buffer.from('LOCATION:' + origin).toString('base64') }],
  ]) {
    const id = 'doc-' + i;
    w.emit({
      sessionId: s,
      method: 'Fetch.requestPaused',
      params: { requestId: id, resourceType: 'Document', request: { url: ordinary } },
    });
    await flush();
    const start = w.sent.length;
    const bad = await w.send(
      'Fetch.fulfillRequest',
      { requestId: id, responseCode: 302, ...headers },
      s
    );
    assert.equal(bad.error?.message, REDIRECT);
    assert.equal(
      w.clients(start).some((m) => m.method === 'Fetch.fulfillRequest'),
      false
    );
    const good = await w.send(
      'Fetch.fulfillRequest',
      {
        requestId: id,
        responseCode: 302,
        responseHeaders: [{ name: 'Location', value: '/local' }],
      },
      s
    );
    assert.equal(good.error, undefined);
  }
});

test('a private-frame report of a protected or protected-failure child locks AX and isolated-world access, not just DOM', async (t) => {
  const w = protocol(t),
    g = w.inner();
  const host = w.target('host');
  const s = await w.attach(host.info.targetId);
  g.extensionFrames = true;
  const scope = g.scope('host');
  scope.remoteBackendOwners.set(81, {});
  for (const facts of [{ kind: 'protected' }, { kind: 'error', errorProtected: true }]) {
    g.privateFrames = async () => ({ revision: 1, frames: [facts] });
    await g.placePrivateFrames('host', Date.now() + 2000);
    for (const method of ['Accessibility.getFullAXTree', 'Page.createIsolatedWorld']) {
      const start = w.sent.length;
      const out = await w.send(method, { frameId: 'remote' }, s);
      assert.equal(out.error?.message, PROTECTED, method);
      assert.ok(!w.clients(start).some((m) => m.id === out.id));
    }
  }
});
