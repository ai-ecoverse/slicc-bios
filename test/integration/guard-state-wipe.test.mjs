import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BLANKED, PROTECTED } from '../../src/seed/guard.js';
import { errorFrame, flush, ordinary, plainFrame, protocol } from './guard-state-fixture.mjs';

for (const replaced of [false, true]) {
  test(`an explicit recovery replaces the sealed loader, with a changed frame ID: ${replaced}`, async (t) => {
    const wire = protocol(t);
    const entry = wire.target('wipe-owner', 'page', plainFrame('wipe-root'));
    const session = await wire.attach('wipe-owner');
    entry.tree.frame = { ...errorFrame('wipe-root'), loaderId: 'error-loader' };
    entry.info.url = 'chrome-error://chromewebdata/';
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-wipe-owner',
      params: { frame: entry.tree.frame },
    });
    wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
    await flush();
    assert.equal((await wire.send('Runtime.evaluate', {}, session)).error?.message, PROTECTED);
    const wipedRoot = replaced ? 'wipe-replacement-root' : 'wipe-root';
    assert.equal(
      wire.sent.some((m) => m.method === 'Page.navigate' && m.params.url === BLANKED),
      false
    );
    assert.equal((await wire.send('Page.navigate', { url: BLANKED }, session)).error, undefined);
    entry.tree.frame = {
      ...plainFrame(wipedRoot),
      url: BLANKED,
      securityOrigin: 'null',
      loaderId: 'explicit-blank',
    };
    entry.info.url = BLANKED;
    entry.info.title = 'blocked';
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-wipe-owner',
      params: { frame: entry.tree.frame },
    });
    await flush();
    const listing = await wire.send('Target.getTargets');
    assert.equal(listing.error, undefined);
    assert.equal(listing.result.targetInfos[0].url, BLANKED);
    assert.equal(listing.result.targetInfos[0].title, 'blocked');
    assert.equal((await wire.send('Runtime.evaluate', {}, session)).error, undefined);
    const navigated = await wire.send('Page.navigate', { url: ordinary }, session);
    assert.equal(navigated.error, undefined);
    entry.tree.frame = { ...plainFrame(wipedRoot), loaderId: 'ordinary' };
    entry.info.url = ordinary;
    entry.info.title = 'ordinary';
    wire.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-wipe-owner',
      params: { frame: entry.tree.frame },
    });
    await flush();
    const read = await wire.send('Runtime.evaluate', {}, session);
    assert.equal(read.error, undefined);
    assert.equal(read.result.result.value, 'synthetic-content');
    assert.equal(
      (await wire.send('Target.getTargetInfo', { targetId: 'wipe-owner' })).result.targetInfo.url,
      ordinary
    );
  });
}
