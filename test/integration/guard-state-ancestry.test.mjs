import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorFrame, failed, flush, plainFrame, protocol } from './guard-state-fixture.mjs';

const opaque = Buffer.from(failed).toString('base64');

for (const recovery of ['remove', 'ordinary-commit']) {
  test(`state linked pending ${recovery}: a protected error child target leaves new parent captures admitted`, {
    timeout: 5000,
  }, async (t) => {
    const wire = protocol(t);
    wire.target('parent', 'page', plainFrame('parent-root'));
    wire.target('child', 'iframe', plainFrame('child-root'));
    const parent = await wire.attach('parent');
    const child = await wire.attach('child');
    await wire.send('Page.enable', {}, parent);
    wire.hold((m) => m.id < 2 ** 30 && m.method === 'Page.captureScreenshot');
    const original = wire.request('Page.captureScreenshot', {}, parent);
    await flush();
    const shot = wire.held.find((m) => m.id === original.id);
    assert.ok(shot);
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-child',
      params: { frame: errorFrame('child-root') },
    });
    wire.emit({
      method: 'Page.frameAttached',
      sessionId: parent,
      params: { frameId: 'child-root', parentFrameId: 'parent-root' },
    });
    await flush();
    assert.match(
      (await wire.send('Runtime.evaluate', { expression: '1' }, child)).error?.message ?? '',
      /^slicc: refused:/,
      'the protected error child stays unreachable on its own session'
    );
    if (recovery === 'remove')
      wire.emit({
        method: 'Page.frameDetached',
        sessionId: parent,
        params: { frameId: 'child-root', reason: 'remove' },
      });
    else
      wire.emit({
        method: 'Page.frameNavigated',
        sessionId: 'guard-child',
        params: { frame: plainFrame('child-root') },
      });
    wire.release(shot, { result: { data: opaque } });
    const answer = await original.answer;
    assert.match(
      answer.error?.message ?? '',
      /^slicc: refused:/,
      'a capture pending across the re-placement is refused, as for an ordinary child'
    );
    assert.equal(JSON.stringify(answer).includes(opaque), false);
    wire.hold(() => false);
    assert.equal(
      (await wire.send('Page.captureScreenshot', {}, parent)).error,
      undefined,
      'new parent captures are admitted'
    );
  });
}
