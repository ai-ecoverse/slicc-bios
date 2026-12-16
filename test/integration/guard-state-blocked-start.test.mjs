import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BLANKED, PROTECTED } from '../../src/seed/guard.js';
import { errorFrame, failed, flush, protocol } from './guard-state-fixture.mjs';

const guardian = 'guard-walked';
const wipes = (wire) =>
  wire.sent.filter(
    (message) => message.method === 'Page.navigate' && message.params.url === BLANKED
  );

async function walked(t, started) {
  const wire = protocol(t);
  const entry = wire.target('walked');
  const session = await wire.attach('walked');
  await wire.send('Page.enable', {}, session);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const sessionId of [guardian, session])
    wire.emit({
      method: 'Page.frameStartedNavigating',
      sessionId,
      params: {
        frameId: 'walked',
        url: started,
        loaderId: started === failed ? 'walk-loader' : 'other-loader',
        navigationType: 'differentDocument',
      },
    });
  wire.emit({
    method: 'Fetch.requestPaused',
    sessionId: guardian,
    params: {
      requestId: 'walk',
      frameId: 'walked',
      resourceType: 'Document',
      request: { url: failed },
    },
  });
  await flush();
  return { wire, entry, session };
}

async function errorCommit(wire, entry, session) {
  entry.tree.frame = { ...errorFrame('walked'), loaderId: 'walk-loader' };
  entry.info.url = failed;
  for (const sessionId of [guardian, session])
    wire.emit({ method: 'Page.frameNavigated', sessionId, params: { frame: entry.tree.frame } });
  wire.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
  wire.emit({
    method: 'Page.frameStoppedLoading',
    sessionId: guardian,
    params: { frameId: 'walked' },
  });
  await flush();
}

test('a top walk blocked while its own protected start is pending is blanked after the same-session proof', async (t) => {
  const { wire, entry, session } = await walked(t, failed);
  await errorCommit(wire, entry, session);
  assert.equal((await wire.send('Runtime.evaluate', {}, session)).error?.message, PROTECTED);
  const mark = wire.sent.length;
  t.mock.timers.tick(4999);
  await flush();
  assert.equal(wipes(wire).length, 0);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(wipes(wire).length, 1);
  assert.equal(wipes(wire)[0].sessionId, guardian);
  const after = wire.sent.slice(mark);
  const proof = after.findIndex(
    (message) => message.method === 'Page.getFrameTree' && message.sessionId === guardian
  );
  assert.ok(proof >= 0 && proof < after.indexOf(wipes(wire)[0]));
});

test('a top walk blocked while a different protected start is pending stays sealed after that start ends', async (t) => {
  const elsewhere = `${failed}?elsewhere`;
  const { wire, entry, session } = await walked(t, elsewhere);
  wire.emit({
    method: 'Network.requestWillBeSent',
    sessionId: guardian,
    params: {
      requestId: 'other-loader',
      loaderId: 'other-loader',
      frameId: 'walked',
      type: 'Document',
      request: { url: elsewhere },
      documentURL: elsewhere,
    },
  });
  wire.emit({
    method: 'Network.loadingFailed',
    sessionId: guardian,
    params: { requestId: 'other-loader', type: 'Document', errorText: 'net::ERR_ABORTED' },
  });
  await errorCommit(wire, entry, session);
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(wipes(wire).length, 0);
  assert.equal((await wire.send('Runtime.evaluate', {}, session)).error?.message, PROTECTED);
});
