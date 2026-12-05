import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import { errorFrame, flush, protocol } from './guard-state-fixture.mjs';

for (const tree of [{ error: { code: -32000, message: 'no frame tree' } }, { result: {} }]) {
  test(`restored state a failed frame probe refuses a previously ordinary read ${Boolean(tree.error)}`, async (t) => {
    const wire = protocol(t);
    wire.target('restored-probe');
    const session = await wire.attach('restored-probe');
    wire.hold((message) => {
      if (message.method !== 'Page.getFrameTree') return false;
      queueMicrotask(() => wire.release(message, tree));
      return true;
    });
    const mark = wire.sent.length;
    const answer = await wire.send('Runtime.evaluate', { expression: 'document.title' }, session);
    assert.equal(answer.error?.message, PROTECTED);
    assert.equal(wire.clients(mark).length, 0);
    assert.equal(
      wire.sent.slice(mark).filter((message) => message.method === 'Page.getFrameTree').length,
      3
    );
  });
}

for (const history of [
  { result: { currentIndex: 0 } },
  { result: { currentIndex: 0, entries: [] } },
  { result: { currentIndex: -1, entries: [{ id: 1, url: 'https://ordinary.invalid/page' }] } },
]) {
  test(`an incomplete history list cannot override current root evidence: ${JSON.stringify(history.result)}`, async (t) => {
    const wire = protocol(t);
    const entry = wire.target('restored-history');
    const session = await wire.attach('restored-history');
    wire.hold((message) => {
      if (message.method !== 'Page.getNavigationHistory') return false;
      queueMicrotask(() => wire.release(message, history));
      return true;
    });
    const mark = wire.sent.length;
    const answer = await wire.send('Runtime.evaluate', { expression: 'document.title' }, session);
    assert.equal(answer.error, undefined);
    assert.equal(answer.result?.result.value, 'synthetic-content');
    assert.equal(wire.clients(mark).filter((m) => m.method === 'Runtime.evaluate').length, 1);
    entry.tree.frame = { ...errorFrame('restored-history'), loaderId: 'error-without-history' };
    entry.info.url = entry.tree.frame.url;
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-restored-history',
      params: { frame: entry.tree.frame },
    });
    await flush();
    assert.equal(
      (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error
        ?.message,
      PROTECTED
    );
  });
}

for (const unreachableUrl of [undefined, '', 'https://ordinary.invalid/unavailable']) {
  test(`a missing or ordinary failed destination does not seal the error document: ${String(unreachableUrl)}`, async (t) => {
    const wire = protocol(t);
    const entry = wire.target('restored-error');
    const session = await wire.attach('restored-error');
    entry.tree.frame = { ...errorFrame('restored-error'), unreachableUrl };
    const mark = wire.sent.length;
    const answer = await wire.send('Runtime.evaluate', { expression: 'document.title' }, session);
    assert.equal(answer.error, undefined);
    assert.equal(answer.result.result.value, 'synthetic-content');
    assert.equal(
      wire.clients(mark).filter((message) => message.method === 'Runtime.evaluate').length,
      1
    );
  });
}

for (const unreachableUrl of ['https://protected.invalid/private', 'not a URL']) {
  test(`restored state an error discovered by a read probe stays closed ${String(unreachableUrl)}`, async (t) => {
    const wire = protocol(t);
    const entry = wire.target('restored-error');
    const session = await wire.attach('restored-error');
    entry.tree.frame = {
      ...errorFrame('restored-error'),
      loaderId: 'failed-loader',
      unreachableUrl,
    };
    const mark = wire.sent.length;
    const answer = await wire.send('Runtime.evaluate', { expression: 'document.title' }, session);
    assert.equal(answer.error?.message, PROTECTED);
    assert.equal(wire.clients(mark).length, 0);
    entry.tree.frame.url = 'https://ordinary.invalid/recovered';
    delete entry.tree.frame.unreachableUrl;
    assert.equal(
      (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error
        ?.message,
      PROTECTED
    );
    entry.tree.frame.loaderId = 'ordinary-loader';
    entry.tree.frame.securityOrigin = new URL(entry.tree.frame.url).origin;
    entry.info.url = entry.tree.frame.url;
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: session,
      params: { frame: entry.tree.frame },
    });
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-restored-error',
      params: { frame: entry.tree.frame },
    });
    await flush();
    assert.equal(
      (await wire.send('Runtime.evaluate', { expression: 'document.title' }, session)).error,
      undefined
    );
  });
}

for (const [unreachableUrl, refused] of [
  [undefined, false],
  ['https://protected.invalid/private', true],
]) {
  test(`restored state screenshot receipt checks the newly failed document ${String(unreachableUrl)}`, async (t) => {
    const wire = protocol(t);
    const entry = wire.target('restored-pixels');
    const session = await wire.attach('restored-pixels');
    wire.hold((message) => message.id < 2 ** 30 && message.method === 'Page.captureScreenshot');
    const pending = wire.request('Page.captureScreenshot', {}, session);
    await flush();
    entry.tree.frame = { ...errorFrame('restored-pixels'), unreachableUrl };
    wire.release(wire.held[0]);
    const shot = await pending.answer;
    if (refused) assert.equal(shot.error?.message, PROTECTED);
    else assert.equal(shot.result.data, 'c3ludGhldGlj');
  });
}
