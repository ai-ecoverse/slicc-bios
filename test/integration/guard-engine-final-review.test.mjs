import assert from 'node:assert/strict';
import test from 'node:test';
import { PROTECTED, REDIRECT, SIGNIN_HELD } from '../../src/seed/guard.js';
import { flying, hold, isHeld, landed } from '../../src/seed/held.js';
import { flush, ordinary, plainFrame, protocol } from './guard-ordering-fixture.mjs';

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
