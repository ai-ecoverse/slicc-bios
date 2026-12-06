import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  errorFrame,
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';

const setup = (t, id) => {
  const wire = protocol(t);
  const entry = wire.target(id);
  entry.tree.frame.loaderId = 'settled-parent';
  entry.tree.childFrames = ['blank-editor', 'srcdoc-editor'].map((child) => ({
    frame: { ...plainFrame(child, id), url: '', securityOrigin: new URL(ordinary).origin },
  }));
  return { wire, entry };
};

for (const delay of [200, 1200]) {
  test(`residual a settled ordinary parent's editor children committing after ${delay} ms do not hold its attach`, {
    timeout: 6000,
  }, async (t) => {
    const { wire, entry } = setup(t, 'loading-editor-parent');
    const timer = setTimeout(() => {
      entry.tree.childFrames.forEach((child, index) => {
        child.frame.url = index === 0 ? 'about:blank' : 'about:srcdoc';
        child.frame.loaderId = 'settled-editor';
      });
    }, delay);
    t.after(() => clearTimeout(timer));
    const started = Date.now();
    const answer = await wire.send('Target.attachToTarget', {
      targetId: entry.info.targetId,
      flatten: true,
    });
    assert.equal(answer.error, undefined);
    assert.ok(Date.now() - started < delay);
    await new Promise((resolve) => setTimeout(resolve, delay + 50));
    const tree = await wire.send('Page.getFrameTree', {}, answer.result.sessionId);
    assert.equal(tree.error, undefined);
    assert.deepEqual(
      tree.result.frameTree.childFrames.map((child) => child.frame.url),
      ['about:blank', 'about:srcdoc']
    );
    assert.equal(
      (
        await wire.send(
          'Runtime.evaluate',
          { expression: 'document.title' },
          answer.result.sessionId
        )
      ).error,
      undefined
    );
  });
}

test('residual editor children of a parent without loader are ordinary once the tree settles', {
  timeout: 15000,
}, async (t) => {
  const { wire, entry } = setup(t, 'editor-parent without loader');
  delete entry.tree.frame.loaderId;
  const answer = await wire.send('Target.attachToTarget', {
    targetId: entry.info.targetId,
    flatten: true,
  });
  assert.equal(answer.error, undefined, JSON.stringify(answer));
  for (const method of ['Runtime.evaluate', 'DOM.getDocument', 'Page.captureScreenshot'])
    assert.equal(
      (await wire.send(method, { expression: 'document.title' }, answer.result.sessionId)).error,
      undefined
    );
});

test('editor children with a protected default origin deny that world but not the settled root', async (t) => {
  const { wire, entry } = setup(t, 'editor protected child');
  const child = entry.tree.childFrames[0].frame;
  child.securityOrigin = protectedOrigin;
  const session = await wire.attach(entry.info.targetId);
  assert.equal(
    (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error,
    undefined
  );
  assert.match(
    (await wire.send('Page.createIsolatedWorld', { frameId: child.id }, session)).error?.message ??
      '',
    /^slicc: refused:/
  );
});

for (const origin of [new URL(ordinary).origin, '://']) {
  test(`residual unresolved editor children gate neither the page nor root Runtime ${origin}`, {
    timeout: 10000,
  }, async (t) => {
    const { wire, entry } = setup(t, 'editor-root-gating');
    for (const child of entry.tree.childFrames) child.frame.securityOrigin = origin;
    const started = Date.now();
    const session = await wire.attach(entry.info.targetId);
    assert.ok(Date.now() - started < 1000);
    assert.equal(
      (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error,
      undefined
    );
    for (const method of ['DOM.getDocument', 'Page.captureScreenshot'])
      assert.equal((await wire.send(method, {}, session)).error, undefined);
    for (const [index, child] of entry.tree.childFrames.entries()) {
      child.frame.url = index === 0 ? 'about:blank' : 'about:srcdoc';
      child.frame.securityOrigin = new URL(ordinary).origin;
      child.frame.loaderId = 'editor-commit';
      wire.emit({
        method: 'Page.frameNavigated',
        sessionId: 'guard-editor-root-gating',
        params: { frame: child.frame },
      });
    }
    await flush();
    for (const method of ['DOM.getDocument', 'Page.captureScreenshot'])
      assert.equal((await wire.send(method, {}, session)).error, undefined);
  });
}

for (const commit of ['ordinary', 'protected', 'error']) {
  test(`residual an initial child context preserves root Runtime before a ${commit} commit`, {
    timeout: 6000,
  }, async (t) => {
    const wire = protocol(t);
    const id = 'editor-context-owner';
    const entry = wire.target(id);
    entry.tree.frame.loaderId = 'ordinary-context-root';
    const session = await wire.attach(id);
    await wire.send('Runtime.enable', {}, session);
    const child = {
      ...plainFrame('context-editor', id),
      url: 'about:blank',
      loaderId: 'initial-editor-loader',
      securityOrigin: '://',
    };
    entry.tree.childFrames = [{ frame: child }];
    wire.emit({
      method: 'Page.frameAttached',
      sessionId: `guard-${id}`,
      params: { frameId: child.id, parentFrameId: id },
    });
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: `guard-${id}`,
      params: { frame: child },
    });
    wire.hold(
      (message) =>
        message.id >= 2 ** 30 &&
        message.method === 'Runtime.evaluate' &&
        message.params.expression === 'self.origin' &&
        message.params.uniqueContextId === 'initial-editor-context'
    );
    wire.emit({
      method: 'Runtime.executionContextCreated',
      sessionId: session,
      params: {
        context: {
          id: 401,
          uniqueId: 'initial-editor-context',
          origin: '://',
          auxData: { frameId: child.id, isDefault: true, type: 'default' },
        },
      },
    });
    await flush();
    const pending = wire.held.find((message) => message.method === 'Runtime.evaluate');
    assert.ok(pending);
    wire.hold(() => false);
    wire.release(pending, { result: { result: { type: 'string', value: 'null' } } });
    const read = await wire.send('Runtime.evaluate', { expression: 'document.title' }, session);
    assert.equal(read.error, undefined);
    const forwarded = wire.clients().filter((message) => message.method === 'Runtime.evaluate');
    assert.equal(forwarded.at(-1).params.uniqueContextId, undefined);
    assert.equal(
      wire.delivered.some(
        (message) => message.params?.context?.uniqueId === 'initial-editor-context'
      ),
      true,
      'the successful opaque-origin read does not seal the editor'
    );
    const selectors = [{ contextId: 401 }, { uniqueContextId: 'initial-editor-context' }];
    const evaluate = (selector) =>
      wire.send('Runtime.evaluate', { expression: '1', ...selector }, session);
    for (const selector of selectors) {
      const mark = wire.sent.length;
      const read = await evaluate(selector);
      assert.equal(read.error, undefined, JSON.stringify(read));
      assert.ok(wire.clients(mark).some((m) => m.id === read.id && m.sessionId === session));
    }
    for (const method of ['DOM.getDocument', 'Page.captureScreenshot'])
      assert.equal((await wire.send(method, {}, session)).error, undefined);
    entry.tree.childFrames[0].frame =
      commit === 'error'
        ? errorFrame(child.id, id)
        : {
            ...plainFrame(child.id, id),
            loaderId: 'editor-context-commit',
            ...(commit === 'protected'
              ? { url: `${protectedOrigin}/page`, securityOrigin: protectedOrigin }
              : {}),
          };
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: `guard-${id}`,
      params: { frame: entry.tree.childFrames[0].frame },
    });
    await flush();
    for (const method of ['DOM.getDocument', 'Page.captureScreenshot']) {
      const answer = await wire.send(method, {}, session);
      if (commit === 'ordinary') assert.equal(answer.error, undefined);
      else assert.match(answer.error?.message ?? '', /^slicc: refused:/);
    }
    if (commit === 'protected') {
      const root = await wire.send('Runtime.evaluate', { expression: 'document.title' }, session);
      assert.equal(root.error, undefined, JSON.stringify(root));
    }
    const mark = wire.sent.length;
    for (const selector of selectors) {
      const answer = await evaluate(selector);
      assert.match(answer.error?.message ?? '', /^slicc: refused:/, JSON.stringify(answer));
      assert.equal(
        wire.clients(mark).some((m) => m.id === answer.id),
        false
      );
    }
    if (commit === 'ordinary') {
      wire.emit({
        method: 'Runtime.executionContextCreated',
        sessionId: session,
        params: {
          context: {
            id: 401,
            uniqueId: 'new-editor-context',
            origin: new URL(ordinary).origin,
            auxData: { frameId: child.id, isDefault: true, type: 'default' },
          },
        },
      });
      await flush();
      for (const selector of [{ contextId: 401 }, { uniqueContextId: 'new-editor-context' }])
        assert.equal((await evaluate(selector)).error, undefined);
      assert.match((await evaluate(selectors[1])).error?.message ?? '', /^slicc: refused:/);
    }
  });
}

test('residual a loading editor is not waited on, and its later protected commit locks the page', {
  timeout: 6000,
}, async (t) => {
  const { wire, entry } = setup(t, 'editor-changed-origin');
  const started = Date.now();
  const answer = await wire.send('Target.attachToTarget', {
    targetId: entry.info.targetId,
    flatten: true,
  });
  assert.equal(answer.error, undefined);
  assert.ok(Date.now() - started < 1000);
  const frame = {
    ...entry.tree.childFrames[0].frame,
    url: `${protectedOrigin}/page`,
    securityOrigin: protectedOrigin,
    loaderId: 'editor-protected',
  };
  entry.tree.childFrames[0].frame = frame;
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-editor-changed-origin',
    params: { frame },
  });
  await flush();
  for (const method of ['DOM.getDocument', 'Page.captureScreenshot'])
    assert.match(
      (await wire.send(method, {}, answer.result.sessionId)).error?.message ?? '',
      /^slicc: refused:/
    );
  assert.equal(
    wire.sent.some((message) => message.method === 'Target.closeTarget'),
    false
  );
});
