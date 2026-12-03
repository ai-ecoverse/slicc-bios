import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import {
  errorFrame,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';

async function created(t, initial) {
  const wire = protocol(t);
  const id = 'created-startup';
  const entry = wire.target(id, 'page', {
    id,
    url: 'about:blank',
    securityOrigin: '://',
    loaderId: 'initial-blank',
  });
  const commitOrdinary = () => {
    entry.tree.frame = { ...plainFrame(id), loaderId: 'ordinary-document' };
    for (const child of entry.tree.childFrames ?? [])
      child.frame = { ...plainFrame(child.frame.id, id), loaderId: 'ordinary-child' };
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: `guard-${id}`,
      params: { frame: entry.tree.frame },
    });
    wire.emit({
      method: 'Page.frameStoppedLoading',
      sessionId: `guard-${id}`,
      params: { frameId: id },
    });
  };
  wire.hold((message) => {
    if (message.method === 'Target.createTarget') {
      queueMicrotask(() => wire.release(message, { result: { targetId: id } }));
      return true;
    }
    if (message.method === 'Page.navigate' && message.sessionId === `guard-${id}`) {
      queueMicrotask(() => {
        entry.info.url = ordinary;
        entry.tree = initial(id);
        wire.release(message, { result: { frameId: id, loaderId: 'ordinary-document' } });
      });
      return true;
    }
    return false;
  });
  const creation = await wire.send('Target.createTarget', { url: ordinary });
  assert.equal(creation.error, undefined);
  assert.equal(creation.result.targetId, id);
  return { wire, id, commitOrdinary };
}

for (const loader of [false, true]) {
  for (const children of [false, true]) {
    test(`created tab with an ordinary URL needs no first-commit delay: loader ${loader}, children ${children}`, {
      timeout: 5000,
    }, async (t) => {
      const row = await created(t, (id) => ({
        frame: {
          ...plainFrame(id),
          securityOrigin: '',
          ...(loader ? { loaderId: 'loading-root' } : {}),
        },
        ...(children
          ? {
              childFrames: [
                { frame: { ...plainFrame('created-child', id), loaderId: 'ordinary-child' } },
              ],
            }
          : {}),
      }));
      const attached = await row.wire.send('Target.attachToTarget', {
        targetId: row.id,
        flatten: true,
      });
      assert.equal(attached.error, undefined);
      const session = attached.result.sessionId;
      const initial = await row.wire.send('Page.getFrameTree', {}, session);
      assert.equal(initial.result?.frameTree.frame.securityOrigin, '');
      assert.equal(initial.result.frameTree.frame.loaderId, loader ? 'loading-root' : undefined);
      row.commitOrdinary();
      const tree = await row.wire.send('Page.getFrameTree', {}, session);
      assert.equal(tree.error, undefined);
      assert.equal(tree.result.frameTree.frame.securityOrigin, new URL(ordinary).origin);
      assert.equal(tree.result.frameTree.frame.loaderId, 'ordinary-document');
      assert.equal(
        (await row.wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error,
        undefined
      );
      assert.equal((await row.wire.send('DOM.getDocument', {}, session)).error, undefined);
      assert.equal((await row.wire.send('Page.captureScreenshot', {}, session)).error, undefined);
    });
  }
}

for (const state of [
  'never settled',
  'protected URL',
  'protected origin',
  'error URL',
  'opaque URL',
  'child empty origin',
]) {
  test(`created tab admission and content follow current document evidence: ${state}`, {
    timeout: 5000,
  }, async (t) => {
    const row = await created(t, (id) => {
      const frame = { ...plainFrame(id), securityOrigin: '', loaderId: 'loading-root' };
      if (state === 'protected URL') frame.url = `${protectedOrigin}/page`;
      if (state === 'protected origin') frame.securityOrigin = protectedOrigin;
      if (state === 'error URL') Object.assign(frame, errorFrame(id), { securityOrigin: '' });
      if (state === 'opaque URL') frame.url = 'data:text/html,ordinary';
      if (state === 'child empty origin')
        return {
          frame: { ...plainFrame(id), loaderId: 'ordinary-root' },
          childFrames: [{ frame: { ...plainFrame('empty-origin-child', id), securityOrigin: '' } }],
        };
      return { frame };
    });
    const attached = await row.wire.send('Target.attachToTarget', {
      targetId: row.id,
      flatten: true,
    });
    if (state === 'protected URL' || state === 'protected origin') {
      assert.equal(attached.error?.message, PROTECTED);
      assert.equal(attached.result, undefined);
      return;
    }
    assert.equal(attached.error, undefined, JSON.stringify(attached));
    const session = attached.result.sessionId;
    const first = row.wire.sent.length;
    const read = await row.wire.send('Runtime.evaluate', { expression: 'document.title' }, session);
    if (state === 'error URL') {
      assert.equal(read.error?.message, PROTECTED);
      assert.equal(read.result, undefined);
      assert.ok(!row.wire.clients(first).some((m) => m.id === read.id));
    } else {
      assert.equal(read.error, undefined, JSON.stringify(read));
      assert.ok(row.wire.clients(first).some((m) => m.id === read.id && m.sessionId === session));
    }
  });
}
