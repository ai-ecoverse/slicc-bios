import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BLANKED, INHERITED, PROTECTED } from '../../src/seed/guard.js';
import {
  errorFrame,
  failed,
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-state-fixture.mjs';
import { assertSealedTree } from './guard-tree-expectations.mjs';

async function stranded(t, type = 'page', root = 'stranded') {
  const wire = protocol(t);
  const entry = wire.target('stranded', type, plainFrame(root));
  const session = await wire.attach('stranded');
  entry.info.url = `${failed}?private=query#fragment`;
  entry.tree.frame = {
    ...errorFrame(root),
    loaderId: 'failed-loader',
    unreachableUrl: entry.info.url,
  };
  entry.info.title = 'private error title';
  wire.emit({
    method: 'Page.frameNavigated',
    sessionId: 'guard-stranded',
    params: { frame: entry.tree.frame },
  });
  wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
  await flush();
  return { wire, entry, session };
}

function commit(wire, entry, frame) {
  frame = { ...frame, loaderId: frame.loaderId ?? 'new-loader' };
  entry.tree.frame = frame;
  entry.info.url = frame.url;
  wire.emit({ method: 'Page.frameNavigated', sessionId: 'guard-stranded', params: { frame } });
  wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
}

const browserExits = [
  'Target.getTargetInfo',
  'Target.attachToTarget',
  'Target.activateTarget',
  'Target.closeTarget',
];
const sessionExits = [
  'Page.navigate',
  'Page.reload',
  'Page.stopLoading',
  'Page.enable',
  'Page.disable',
  'Network.enable',
  'Page.getNavigationHistory',
];

for (const method of [...browserExits, ...sessionExits]) {
  test(`a verified sealed top-level document admits the control ${method} without exposing the failed address`, async (t) => {
    const { wire, session, entry } = await stranded(t);
    entry.history = {
      currentIndex: 1,
      entries: [
        { id: 1, url: ordinary, title: 'ordinary' },
        { id: 2, url: failed, userTypedURL: failed, title: 'private history title' },
      ],
    };
    assert.equal((await wire.send('DOM.getDocument', {}, session)).error?.message, PROTECTED);
    const mark = wire.sent.length;
    const answer =
      method === 'Page.navigate'
        ? await wire.navigate(session, { ...plainFrame('stranded'), loaderId: 'recovered' })
        : await wire.send(
            method,
            browserExits.includes(method)
              ? { targetId: 'stranded', flatten: true }
              : { url: ordinary },
            browserExits.includes(method) ? undefined : session
          );
    assert.equal(answer.error, undefined);
    if (browserExits.includes(method))
      assert.ok(
        wire.sent
          .slice(mark)
          .some((message) => message.id >= 2 ** 30 && message.method === 'Page.getFrameTree'),
        'a failed target URL is checked against its document'
      );
    assert.ok(!JSON.stringify(answer).includes('private=query'));
    if (method === 'Target.getTargetInfo') {
      assert.equal(answer.result.targetInfo.url, protectedOrigin);
      assert.equal(answer.result.targetInfo.title, protectedOrigin);
    }
    if (method === 'Target.attachToTarget') assert.ok(answer.result.sessionId);
    if (method === 'Page.getNavigationHistory') {
      assert.equal(answer.result.entries[0].url, ordinary);
      assert.equal(answer.result.entries[1].url, protectedOrigin);
      assert.equal(answer.result.entries[1].title, '');
    }
  });
}

test('a failed-URL target spelling with a different query is not proof of the protected target being a recoverable error', async (t) => {
  const { wire, entry } = await stranded(t);
  entry.info = { ...entry.info, url: failed + '?different-document' };
  wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
  await flush();
  for (const method of ['Target.getTargetInfo', 'Target.attachToTarget']) {
    assert.equal(
      (await wire.send(method, { targetId: 'stranded', flatten: true })).error?.message,
      PROTECTED
    );
  }
});

for (const root of ['stranded', 'separate-root']) {
  test(`a sealed top-level document publishes at most its failed origin on every metadata path: ${root}`, async (t) => {
    const { wire, entry } = await stranded(t, 'page', root);
    wire.emit({ method: 'Target.targetCreated', params: { targetInfo: entry.info } });
    await flush();
    const listed = await wire.send('Target.getTargets');
    assert.equal(listed.result.targetInfos.length, 1);
    assert.equal(listed.result.targetInfos[0].url, protectedOrigin);
    assert.equal(listed.result.targetInfos[0].title, protectedOrigin);
    const discovery = wire.delivered.filter((message) =>
      ['Target.targetInfoChanged', 'Target.targetCreated'].includes(message.method)
    );
    for (const event of discovery) {
      assert.ok(
        [protectedOrigin, 'chrome-error://chromewebdata/'].includes(event.params.targetInfo.url)
      );
      assert.equal(event.params.targetInfo.title, event.params.targetInfo.url);
    }
    for (const marker of [
      new URL(failed).pathname,
      'private=query',
      '#fragment',
      'private error title',
    ])
      assert.equal(JSON.stringify([listed, discovery]).includes(marker), false);
  });
}

test('stranded recovery clears the reported-URL latch but never admits inherited navigation', async (t) => {
  const { wire, session } = await stranded(t);
  assert.equal(
    (await wire.send('Page.navigate', { url: 'about:blank' }, session)).error?.message,
    INHERITED
  );
  assert.equal(
    (await wire.navigate(session, { ...plainFrame('stranded'), loaderId: 'new-loader' })).error,
    undefined
  );
  await flush();
  assert.equal(
    (await wire.send('Runtime.evaluate', {}, session)).result.result.value,
    'synthetic-content'
  );
  assert.equal(
    (await wire.send('Target.getTargetInfo', { targetId: 'stranded' })).result.targetInfo.url,
    ordinary
  );
});

for (const method of [
  'Runtime.evaluate',
  'DOM.getDocument',
  'Page.captureScreenshot',
  'Input.dispatchKeyEvent',
]) {
  test(`stranded non-exit ${method} remains sealed`, async (t) => {
    const { wire, session } = await stranded(t);
    assert.equal((await wire.send(method, {}, session)).error?.message, PROTECTED);
  });
}

test('stranded sealed top permits only origin-level frame tree metadata', async (t) => {
  const { wire, entry, session } = await stranded(t);
  assertSealedTree(
    await wire.send('Page.getFrameTree', {}, session),
    entry.tree.frame,
    entry.tree.frame.unreachableUrl
  );
});

for (const state of [
  'protected child',
  'committed then removed',
  'ordinary root',
  'pending',
  'iframe',
]) {
  test(`stranded proof fails closed or unlocks only at an ordinary main commit: ${state}`, async (t) => {
    const { wire, entry, session } = await stranded(t, state === 'iframe' ? 'iframe' : 'page');
    if (
      state === 'protected child' ||
      state === 'committed then removed' ||
      state === 'ordinary root'
    ) {
      const child = { ...plainFrame('private-child', 'stranded'), securityOrigin: protectedOrigin };
      entry.tree.childFrames = [{ frame: child }];
      wire.emit({
        method: 'Page.frameNavigated',
        sessionId: 'guard-stranded',
        params: { frame: child },
      });
      await flush();
      if (state !== 'protected child') {
        delete entry.tree.childFrames;
        wire.emit({
          method: 'Page.frameDetached',
          sessionId: 'guard-stranded',
          params: { frameId: child.id, reason: 'remove' },
        });
      }
      if (state === 'ordinary root') {
        commit(wire, entry, plainFrame('stranded'));
        await flush();
      }
    }
    if (state === 'pending') {
      wire.emit({
        method: 'Page.frameStartedNavigating',
        sessionId: 'guard-stranded',
        params: { frameId: 'stranded', url: failed, navigationType: 'restore' },
      });
      await flush();
    }
    const answer = await wire.send('Target.getTargetInfo', { targetId: 'stranded' });
    const withheld = state === 'pending' || state === 'iframe';
    assert.equal(answer.error?.message, withheld ? PROTECTED : undefined);
    if (!withheld)
      assert.equal(
        answer.result.targetInfo.url,
        state === 'ordinary root' ? ordinary : protectedOrigin
      );
    assert.equal(
      (await wire.send('Runtime.evaluate', {}, session)).error?.message,
      state === 'ordinary root' ? undefined : PROTECTED
    );
    assert.equal(
      (await wire.send('Page.reload', {}, session)).error?.message,
      state === 'iframe' ? PROTECTED : undefined
    );
  });
}

for (const payload of [
  { error: { code: -32000, message: 'no tree' } },
  { result: {} },
  { result: { frameTree: { frame: plainFrame('stranded'), childFrames: [{}] } } },
  { result: { frameTree: { frame: { ...plainFrame('stranded'), parentId: 'elsewhere' } } } },
]) {
  test(`stranded exit refuses invalid private evidence ${JSON.stringify(payload)}`, async (t) => {
    const { wire, session } = await stranded(t);
    wire.hold((message) => {
      if (message.method !== 'Page.getFrameTree' || message.id < 2 ** 30) return false;
      queueMicrotask(() => wire.release(message, payload));
      return true;
    });
    assert.equal((await wire.send('Page.reload', {}, session)).error?.message, PROTECTED);
  });
}

test('stranded proof cannot clear the latch when a protected load starts during its answer', async (t) => {
  const { wire, entry } = await stranded(t);
  wire.hold(
    (message) => message.method === 'Page.getFrameTree' && message.sessionId === 'guard-stranded'
  );
  const exit = wire.request('Target.getTargetInfo', { targetId: 'stranded' });
  await flush();
  const proof = wire.held.find((message) => message.sessionId === 'guard-stranded');
  assert.ok(proof);
  wire.emit({
    method: 'Page.frameStartedNavigating',
    sessionId: 'guard-stranded',
    params: { frameId: 'stranded', url: failed, navigationType: 'restore' },
  });
  wire.release(proof);
  assert.equal((await exit.answer).error?.message, PROTECTED);
  wire.hold(() => false);
  commit(wire, entry, { ...plainFrame('stranded'), url: BLANKED, securityOrigin: 'null' });
  await flush();
});
