import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hold } from '../../src/seed/held.js';
import { errorFrame, flush, ordinary, plainFrame, protocol } from './guard-ordering-fixture.mjs';

const url = `${ordinary}?recovered`;
const ready = [
  'Page.frameNavigated',
  'Page.lifecycleEvent',
  'Page.loadEventFired',
  'Page.domContentEventFired',
  'Page.frameStoppedLoading',
  'Target.targetInfoChanged',
];

async function recovery(t, replyFirst, root = 'returning', guardianCommit = true) {
  const w = protocol(t);
  const entry = w.target(root, 'page', { ...plainFrame(root), loaderId: 'initial' });
  const other = w.target('independent', 'page', {
    ...plainFrame('independent'),
    loaderId: 'untouched',
  });
  const independent = await w.attach(other.info.targetId);
  const session = await w.attach(root);
  const guardian = `guard-${root}`;
  for (const method of ['Page.enable', 'Runtime.enable', 'Accessibility.enable'])
    assert.equal((await w.send(method, {}, session)).error, undefined);
  entry.tree = { frame: { ...errorFrame(root), loaderId: 'sealed' } };
  w.emit({
    method: 'Page.frameNavigated',
    sessionId: guardian,
    params: { frame: entry.tree.frame },
  });
  assert.match(
    (await w.send('Runtime.evaluate', { expression: '1' }, session)).error?.message ?? '',
    /^slicc: refused:/
  );
  const nav = Promise.withResolvers(),
    check = Promise.withResolvers();
  let checking = false;
  const proof = (m) => checking && m.method === 'Page.getFrameTree' && m.sessionId === session;
  w.hold((m) => {
    if (m.method === 'Page.navigate' && m.sessionId === session) {
      nav.resolve(m);
      return true;
    }
    if (proof(m)) {
      check.resolve(m);
      return true;
    }
    return false;
  });
  const request = w.request('Page.navigate', { url }, session);
  const sent = await nav.promise;
  const mark = w.delivered.length;
  const publicMessages = () =>
    w.delivered
      .slice(mark)
      .filter((m) => (m.id === request.id && m.sessionId === session) || ready.includes(m.method));
  const ack = (loaderId = 'restored') => w.release(sent, { result: { frameId: root, loaderId } });
  if (replyFirst) {
    ack();
    await flush();
    assert.deepEqual(publicMessages(), []);
  }
  entry.tree = { frame: { ...plainFrame(root), url, loaderId: 'restored' } };
  entry.info.url = url;
  checking = true;
  for (const sessionId of guardianCommit ? [guardian, session] : [session])
    w.emit({ method: 'Page.frameNavigated', sessionId, params: { frame: entry.tree.frame } });
  w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: entry.info } });
  w.emit({
    method: 'Page.lifecycleEvent',
    sessionId: session,
    params: { frameId: root, loaderId: 'restored', name: 'load', timestamp: 1 },
  });
  w.emit({
    method: 'Page.lifecycleEvent',
    sessionId: session,
    params: { frameId: root, loaderId: 'restored', name: 'not-a-readiness-signal', timestamp: 3 },
  });
  w.emit({
    method: 'Page.loadEventFired',
    sessionId: session,
    params: { frameId: 'different-frame', timestamp: 4 },
  });
  w.emit({
    method: 'Page.domContentEventFired',
    sessionId: session,
    params: { timestamp: 1, ignored: 'not-client-metadata' },
  });
  w.emit({ method: 'Page.loadEventFired', sessionId: session, params: { timestamp: 2 } });
  w.emit({ method: 'Page.frameStoppedLoading', sessionId: session, params: { frameId: root } });
  if (guardianCommit) await check.promise;
  await flush();
  assert.deepEqual(
    publicMessages(),
    [],
    'no success or readiness event while the ordinary proof is pending'
  );
  const release = (frame = entry.tree.frame) => {
    checking = false;
    w.hold(() => false);
    for (const m of [...w.held])
      if (m.method === 'Page.getFrameTree') w.release(m, { result: { frameTree: { frame } } });
  };
  t.after(() => release());
  return { w, root, entry, session, guardian, independent, request, ack, release, publicMessages };
}

for (const replyFirst of [true, false]) {
  test(`a recovered navigation publishes readiness only after matching verification: ${replyFirst ? 'reply first' : 'commit first'}`, {
    timeout: 5000,
  }, async (t) => {
    const { w, root, session, independent, request, ack, release, publicMessages } = await recovery(
      t,
      replyFirst
    );
    if (!replyFirst) {
      ack();
      await flush();
    }
    assert.deepEqual(publicMessages(), []);
    const early = w.request('Runtime.evaluate', { expression: 'document.title' }, session);
    assert.equal(
      (await w.send('Runtime.evaluate', { expression: '1' }, independent)).error,
      undefined
    );
    release();
    const result = await request.answer;
    assert.equal(result.error, undefined);
    assert.deepEqual(result.result, { frameId: root, loaderId: 'restored' });
    assert.match((await early.answer).error?.message ?? '', /^slicc: refused:/);
    assert.equal(
      w.clients().some((m) => m.id === early.id),
      false
    );
    assert.equal(
      (await w.send('Runtime.evaluate', { expression: 'document.title' }, session)).result.result
        .value,
      'synthetic-content'
    );
    assert.equal((await w.send('Accessibility.getFullAXTree', {}, session)).error, undefined);
    await flush();
    const messages = publicMessages();
    const frame = messages.find((m) => m.method === 'Page.frameNavigated')?.params.frame;
    assert.deepEqual([frame?.id, frame?.loaderId, frame?.url], [root, 'restored', url]);
    assert.equal(
      messages.find((m) => m.method === 'Target.targetInfoChanged')?.params.targetInfo.url,
      url
    );
    const kinds = messages.map((m) => m.method);
    for (const kind of ready)
      assert.ok(kinds.includes(kind), `${kind} missing after proof: ${JSON.stringify(kinds)}`);
    assert.deepEqual(
      publicMessages()
        .filter((m) => m.method === 'Page.lifecycleEvent')
        .map((m) => m.params),
      [{ frameId: root, loaderId: 'restored', name: 'load', timestamp: 1 }]
    );
    assert.deepEqual(
      publicMessages()
        .filter((m) => m.method === 'Page.loadEventFired')
        .map((m) => m.params),
      [{ timestamp: 2 }]
    );
    assert.deepEqual(
      publicMessages()
        .filter((m) => m.method === 'Page.domContentEventFired')
        .map((m) => m.params),
      [{ timestamp: 1 }]
    );
    assert.equal((await w.send('Page.reload', {}, session)).error, undefined);
  });
}

test('an ordinary tree alone cannot release a read or readiness before the navigation reply is bound', {
  timeout: 5000,
}, async (t) => {
  const { w, root, session, request, ack, release, publicMessages } = await recovery(t, false);
  const ticket = w.inner().quarantined.get(session);
  assert.ok(ticket.checking);
  release();
  await ticket.checking;
  assert.equal(w.inner().quarantined.has(session), false);
  assert.deepEqual(publicMessages(), []);
  const early = await w.send('Runtime.evaluate', { expression: 'document.title' }, session);
  assert.match(early.error?.message ?? '', /^slicc: refused:/);
  assert.equal(
    w.clients().some((m) => m.id === early.id),
    false
  );
  ack();
  const answer = await request.answer;
  assert.deepEqual(answer.result, { frameId: root, loaderId: 'restored' });
  assert.equal(
    (await w.send('Runtime.evaluate', { expression: 'document.title' }, session)).error,
    undefined
  );
});

test('a recovered navigation refuses a tree for a different loader without releasing readiness', {
  timeout: 5000,
}, async (t) => {
  const { request, ack, release, entry, publicMessages } = await recovery(t, false);
  ack();
  release({ ...entry.tree.frame, loaderId: 'another' });
  assert.match((await request.answer).error?.message ?? '', /^slicc: refused:/);
  await flush();
  assert.deepEqual(
    publicMessages().map((m) => m.method),
    [undefined]
  );
});

for (const cause of [
  'superseding commit',
  'superseding start',
  'seal',
  'hold',
  'detach',
  'destroy',
  'wrong reply',
  'missing loader',
  'overflow',
]) {
  test(`recovery readiness is not transferred across ${cause}`, { timeout: 5000 }, async (t) => {
    const { w, root, session, guardian, request, ack, release, entry, publicMessages } =
      await recovery(t, false, `negative-${cause}`);
    ack(cause === 'wrong reply' ? 'different-reply' : cause === 'missing loader' ? '' : 'restored');
    const old = entry.tree.frame;
    if (cause === 'superseding commit' || cause === 'seal') {
      entry.tree = {
        frame:
          cause === 'seal'
            ? { ...errorFrame(root), loaderId: 'later-error' }
            : { ...old, loaderId: 'newer' },
      };
      w.emit({
        method: 'Page.frameNavigated',
        sessionId: guardian,
        params: { frame: entry.tree.frame },
      });
    }
    if (cause === 'superseding start')
      w.emit({
        method: 'Page.frameStartedNavigating',
        sessionId: guardian,
        params: { frameId: root, loaderId: 'next', url: ordinary },
      });
    if (cause === 'hold') hold(root);
    if (cause === 'detach')
      w.emit({ method: 'Target.detachedFromTarget', params: { sessionId: session } });
    if (cause === 'destroy')
      w.emit({ method: 'Target.targetDestroyed', params: { targetId: root } });
    if (cause === 'overflow')
      for (let i = 0; i < 40; i++)
        w.emit({ method: 'Page.loadEventFired', params: { timestamp: i }, sessionId: session });
    release(old);
    assert.match((await request.answer).error?.message ?? '', /^slicc: refused:/);
    await flush();
    assert.deepEqual(
      publicMessages().filter((m) => m.method),
      []
    );
    assert.equal(publicMessages().filter((m) => m.id === request.id).length, 1);
  });
}

test('a second commit during publication invalidates the first verified reply and remaining ready events', {
  timeout: 5000,
}, async (t) => {
  const { w, root, guardian, entry, session, request, ack, release, publicMessages } =
    await recovery(t, false);
  ack();
  await flush();
  const client = w.inner().guarded;
  const receive = client.onmessage;
  let switched = false;
  client.onmessage = (text) => {
    receive(text);
    const m = JSON.parse(text);
    if (switched || m.sessionId !== session || m.method !== 'Page.frameNavigated') return;
    switched = true;
    entry.tree = { frame: { ...plainFrame(root), loaderId: 'superseded' } };
    w.emit({
      method: 'Page.frameNavigated',
      sessionId: guardian,
      params: { frame: entry.tree.frame },
    });
  };
  t.after(() => {
    client.onmessage = receive;
  });
  release();
  const answer = await request.answer;
  assert.equal(switched, true);
  assert.match(answer.error?.message ?? '', /^slicc: refused:/);
  assert.equal(answer.result, undefined);
  await flush();
  assert.equal(
    publicMessages().some((m) => m.method === 'Page.loadEventFired'),
    false
  );
});

test('closing the transport while recovery proof is pending cannot publish a late readiness signal', {
  timeout: 5000,
}, async (t) => {
  const { w, ack, release, publicMessages } = await recovery(t, false);
  ack();
  await flush();
  w.inner().connection.onclose('disconnected');
  release();
  await flush();
  assert.deepEqual(publicMessages(), []);
  assert.equal(w.inner().readiness.size, 0);
});

test('a failed readiness attempt does not own a subsequent guardian document', {
  timeout: 5000,
}, async (t) => {
  const { w, root, entry, guardian, session, request, ack, release } = await recovery(t, false);
  ack('');
  assert.match((await request.answer).error?.message ?? '', /^slicc: refused:/);
  release();
  await flush();
  entry.tree = { frame: { ...plainFrame(root), loaderId: 'independent-navigation' } };
  entry.info.url = entry.tree.frame.url;
  w.emit({
    method: 'Page.frameNavigated',
    sessionId: guardian,
    params: { frame: entry.tree.frame },
  });
  await flush();
  assert.equal(w.inner().readiness.has(root), false);
  assert.equal(
    (await w.send('Runtime.evaluate', { expression: 'document.title' }, session)).error,
    undefined
  );
});

test('a client-only commit cannot certify recovery even with a matching navigation reply', {
  timeout: 5000,
}, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { request, release, publicMessages } = await recovery(t, true, 'client-only', false);
  release();
  await flush();
  assert.deepEqual(publicMessages(), []);
  t.mock.timers.tick(5000);
  assert.match((await request.answer).error?.message ?? '', /^slicc: refused:/);
  assert.equal(
    publicMessages().some((m) => m.method),
    false
  );
});

test('a recovered navigation without ordinary proof times out without success or readiness', {
  timeout: 5000,
}, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { request, ack, release, publicMessages } = await recovery(t, false);
  ack();
  t.mock.timers.tick(5000);
  assert.match((await request.answer).error?.message ?? '', /^slicc: refused:/);
  release();
  await flush();
  assert.deepEqual(
    publicMessages().map((m) => m.method),
    [undefined]
  );
});
