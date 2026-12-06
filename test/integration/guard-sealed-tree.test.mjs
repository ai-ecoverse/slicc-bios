import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import {
  errorFrame,
  failed,
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';

test('resource-tree evidence is released only for the same frame and loader and a current generation', {
  timeout: 5000,
}, async (t) => {
  const w = protocol(t);
  const root = { ...plainFrame('root'), loaderId: 'root-loader' };
  const page = w.target('page', 'page', root);
  const frame = {
    id: 'editor',
    parentId: 'root',
    loaderId: 'editor-loader',
    url: 'about:srcdoc',
    securityOrigin: '://',
  };
  page.tree = { frame: root, resources: [], childFrames: [{ frame, resources: [] }] };
  const session = await w.attach('page');
  const g = w.inner();
  const issue = async () => {
    w.hold((m) => m.id < 2 ** 30 && m.method === 'Page.getResourceTree');
    const read = w.request('Page.getResourceTree', {}, session);
    await flush();
    const sent = w.held.find((m) => m.id === read.id);
    assert.ok(sent, JSON.stringify(w.delivered.slice(-2)));
    return { read, sent };
  };
  const first = await issue();
  const positive = { ...frame, url: protectedOrigin + '/private', securityOrigin: protectedOrigin };
  w.release(first.sent, {
    result: {
      frameTree: { frame: root, resources: [], childFrames: [{ frame: positive, resources: [] }] },
    },
  });
  assert.match((await first.read.answer).error?.message ?? '', /^slicc: refused:/);
  const evidence = g.savedDocument('page', frame).evidence;
  assert.equal(evidence.source, 'resourceTree');
  assert.equal(evidence.frameId, frame.id);
  assert.equal(evidence.loaderId, frame.loaderId);
  assert.ok(evidence.generation > 0);
  const next = await issue();
  w.release(next.sent, {
    result: {
      frameTree: {
        frame: root,
        resources: [],
        childFrames: [
          {
            frame: { ...frame, name: 'private-name' },
            resources: [{ url: protectedOrigin + '/private' }],
          },
        ],
      },
    },
  });
  const out = await next.read.answer;
  assert.equal(out.error, undefined, JSON.stringify(out));
  assert.deepEqual(out.result.frameTree.childFrames, [
    {
      frame: {
        id: frame.id,
        parentId: root.id,
        loaderId: frame.loaderId,
        url: protectedOrigin,
        securityOrigin: protectedOrigin,
      },
      resources: [],
    },
  ]);
});

for (const method of catalog.protectedOrigins.documentLock.projectedTreeReads) {
  test(`a history-locked public top projects ${method} and refuses a retired session`, {
    timeout: 5000,
  }, async (t) => {
    const w = protocol(t);
    const root = {
      ...plainFrame('root'),
      loaderId: 'L',
      url: ordinary + '?private-path',
      name: 'private-root',
    };
    const child = {
      ...plainFrame('child', root.id),
      loaderId: 'C',
      url: protectedOrigin + '/private-child',
      securityOrigin: protectedOrigin,
      name: 'private-name',
    };
    const resources = [{ url: protectedOrigin + '/private-resource', type: 'Script' }];
    const page = w.target('page', 'page', root);
    page.tree = { frame: root, resources, childFrames: [{ frame: child, resources }] };
    const session = await w.attach('page');
    const g = w.inner();
    g.pendingHistory.add(session);
    const mark = w.sent.length;
    w.hold((m) => m.id < 2 ** 30 && m.method === method);
    const request = w.request(method, {}, session);
    await flush();
    const forwarded = w.held.find((m) => m.id === request.id && m.sessionId === session);
    assert.ok(forwarded, method + ' must reach the browser on the public session');
    w.release(forwarded, { result: { frameTree: page.tree, extra: 'private-envelope' } });
    const allowed = await request.answer;
    assert.equal(allowed.error, undefined, JSON.stringify(allowed));
    const tree = allowed.result.frameTree;
    assert.equal(tree.frame.id, root.id);
    assert.equal(tree.frame.url, new URL(root.url).origin);
    assert.equal(tree.childFrames[0].frame.url, protectedOrigin);
    assert.equal(JSON.stringify(allowed).includes('private-'), false);
    if (method === 'Page.getResourceTree') {
      assert.deepEqual(tree.resources, []);
      assert.deepEqual(tree.childFrames[0].resources, []);
    }
    assert.equal(w.clients(mark).filter((m) => m.id === allowed.id).length, 1);
    w.hold(() => false);
    g.blocked.add(session);
    const gone = await w.send(method, {}, session);
    assert.match(gone.error?.message ?? '', /^slicc: refused:/);
    assert.equal(gone.result, undefined);
    assert.equal(
      w.clients(mark).some((m) => m.id === gone.id),
      false
    );
  });
}

for (const method of ['Page.getFrameTree', 'Page.getResourceTree']) {
  test(`sealed top forwards ${method} but only releases the engine projection`, {
    timeout: 5000,
  }, async (t) => {
    const w = protocol(t);
    const id = 'tree-page',
      root = 'physical-root';
    const entry = w.target(id, 'page', { ...plainFrame(root), loaderId: 'first' });
    const session = await w.attach(id);
    await w.send('Page.enable', {}, session);
    const secret = 'private-tree-metadata';
    const frame = { ...errorFrame(root), loaderId: 'failed-doc', name: secret, title: secret };
    const child = {
      ...plainFrame('child', root),
      loaderId: 'child-doc',
      url: protectedOrigin + '/child',
      securityOrigin: protectedOrigin,
      name: secret,
    };
    const tree = {
      frame,
      resources: [{ url: failed, type: 'Document' }],
      childFrames: [{ frame: child, resources: [{ url: failed, type: 'Script' }] }],
    };
    entry.tree = tree;
    entry.info = { ...entry.info, url: failed, title: secret };
    w.emit({ method: 'Page.frameNavigated', sessionId: 'guard-' + id, params: { frame } });
    await flush();
    const mark = w.sent.length;
    const publicRead = (m) => m.method === method && m.id < 2 ** 30;
    const invalid = await w.send(method, { depth: -1 }, session);
    assert.match(invalid.error?.message ?? '', /^slicc: refused:/);
    assert.equal(w.clients(mark).some(publicRead), false);
    w.hold(publicRead);
    const read = w.request(method, {}, session);
    await flush();
    const sent = w.held.find(publicRead);
    assert.ok(
      sent,
      'stock tree request must reach the browser: ' + JSON.stringify(w.delivered.slice(-2))
    );
    assert.equal(sent.id, read.id);
    w.release(sent, { result: { frameTree: tree, privateTop: secret } });
    const out = await read.answer;
    assert.equal(out.error, undefined, JSON.stringify(out));
    assert.equal(out.result.frameTree.frame.id, root);
    assert.equal(out.result.frameTree.frame.url, protectedOrigin);
    assert.equal(out.result.frameTree.childFrames[0].frame.url, protectedOrigin);
    assert.ok(!JSON.stringify(out).includes(secret));
    assert.ok(!JSON.stringify(out).includes(failed));
    if (method === 'Page.getResourceTree') assert.deepEqual(out.result.frameTree.resources, []);
    for (const raw of [
      { error: { code: -32000, message: secret } },
      { result: { unexpected: secret } },
      { result: { frameTree: { ...tree, frame: { ...frame, loaderId: 'stale' } } } },
    ]) {
      const attempt = w.request(method, {}, session);
      await flush();
      const held = w.held.find(publicRead);
      assert.ok(held);
      w.release(held, raw);
      const denied = await attempt.answer;
      assert.match(denied.error?.message ?? '', /^slicc: refused:/);
      assert.equal(denied.result, undefined);
      assert.ok(!JSON.stringify(denied).includes(secret));
    }
    const second = w.request(method, {}, session);
    await flush();
    const later = w.held.find(publicRead);
    assert.ok(later);
    entry.tree = { frame: { ...plainFrame(root), loaderId: 'new-ordinary' } };
    entry.info = { ...entry.info, url: ordinary };
    w.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-' + id,
      params: { frame: entry.tree.frame },
    });
    await flush();
    w.release(later, { result: { frameTree: tree } });
    const stale = await second.answer;
    assert.match(stale.error?.message ?? '', /^slicc: refused:/);
    assert.equal(stale.result, undefined);
    assert.equal(w.clients(mark).filter(publicRead).length, 5);
  });
}
