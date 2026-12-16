import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { walkerEvidence, walkerSetup, withWalkerEvidence } from './walker-evidence.mjs';

const start = 2 ** 30;
const blank = 'data:text/html,%3Ctitle%3Eblocked%3C%2Ftitle%3E';
const destination = 'https://stand.invalid/not-for-output?value=secret';
const target = 'identical-prefix-target';
const guardian = 'identical-prefix-private-session';
const caller = 'identical-prefix-public-session';
const loaderId = 'identical-prefix-loader';
const requestId = 'identical-prefix-request';
const bad = { message: 'private error text', code: -32000 };
const setup = {
  patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }],
};
const frame = {
  id: target,
  url: 'chrome-error://chromewebdata/',
  unreachableUrl: destination,
  loaderId,
  securityOrigin: '://',
};
function fixture() {
  const e = walkerEvidence(destination),
    seen = [],
    ack = {},
    raw = {
      onmessage: null,
      send(...args) {
        assert.equal(this, raw);
        seen.push(args);
        return ack;
      },
    };
  assert.equal(e.observe(raw), raw);
  assert.equal(raw.onmessage, null);
  raw.onmessage = function (...args) {
    assert.equal(this, raw);
    seen.push(args);
    return ack;
  };
  let last = start;
  const side = (fn, m) => {
    const args = [JSON.stringify(m), { notPublic: 'secret' }],
      count = seen.length;
    assert.equal(raw[fn](...args), ack);
    assert.equal(seen.length, count + 1);
    assert.deepEqual(seen.at(-1), args);
  };
  const receive = (m) => side('onmessage', m);
  const send = (method, params, sessionId, id = ++last) => {
    side('send', { id, method, params, sessionId });
    return id;
  };
  const pair = (method, params, sessionId, result) =>
    receive({ id: send(method, params, sessionId), sessionId, result });
  const attach = (t, s) =>
    pair('Target.attachToTarget', { targetId: t, flatten: true }, undefined, { sessionId: s });
  const arm = (s) => pair('Fetch.enable', setup, s, {});
  const pause = (s = guardian) =>
    receive({
      method: 'Fetch.requestPaused',
      sessionId: s,
      params: {
        frameId: target,
        requestId,
        resourceType: 'Document',
        request: { url: destination },
      },
    });
  const nav = (f, s = guardian) =>
    receive({ method: 'Page.frameNavigated', sessionId: s, params: { frame: f } });
  const publicReply = (v, id = 1, s = caller) => {
    e.poll(caller, id, { id, sessionId: s, ...v });
    return e.summary();
  };
  e.select(target);
  return {
    e,
    receive,
    send,
    pair,
    attach,
    arm,
    pause,
    nav,
    publicReply,
    begin() {
      attach(target, guardian);
      arm(guardian);
      e.attached(target, 1, { id: 1, result: { sessionId: caller } });
    },
  };
}

test('the walker summary categorizes only paired exchanges on the armed private session and the original public poll', () => {
  const w = fixture();
  w.begin();
  w.pause();
  w.pair('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, guardian, {});
  w.nav(frame);
  w.pair('Page.getFrameTree', {}, guardian, { frameTree: { frame } });
  w.pair('Page.navigate', { url: blank }, guardian, { frameId: target, loaderId: 'new' });
  w.nav({ ...frame, url: blank, unreachableUrl: undefined, loaderId: 'new' });
  w.publicReply({ error: bad }, 20);
  assert.deepEqual(w.publicReply({ result: { result: { value: blank } } }, 21), {
    guardianPause: true,
    failCall: true,
    failReply: 'matched',
    errorCommit: true,
    treeAfterError: true,
    treeReply: 'matched',
    blankCall: true,
    blankReply: 'matched',
    blankCommit: true,
    firstPoll: 'error',
    lastPoll: 'blank',
  });
});

test('an unrelated target, a public command or another recipient sharing a prefix does not become walker proof', () => {
  const w = fixture();
  w.begin();
  w.attach(target + '-different', guardian + '-other');
  w.arm(guardian + '-other');
  w.pause(guardian + '-other');
  w.arm(caller);
  w.pause(caller);
  w.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, guardian);
  w.nav(frame);
  w.pair('Page.getFrameTree', {}, guardian, { frameTree: { frame } });
  const info = w.publicReply({ error: bad }, 20, caller + '-other');
  assert.ok(Object.values(info).every((v) => v === 'unmeasured'));
});

test('unanswered, wrong-session and wrong-loader replies cannot establish matched walker results', () => {
  const w = fixture();
  w.begin();
  w.pause();
  const id = w.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, guardian);
  w.receive({ id, sessionId: caller, result: {} });
  w.nav(frame);
  w.pair('Page.getFrameTree', {}, guardian, {
    frameTree: { frame: { ...frame, loaderId: loaderId + '-other' } },
  });
  w.send('Page.navigate', { url: blank }, guardian);
  const info = w.publicReply({
    result: {
      exceptionDetails: { exception: { description: destination } },
      result: { value: 'body-secret' },
    },
  });
  assert.equal(info.failReply, 'unmeasured');
  assert.equal(info.treeReply, 'other-reply');
  assert.equal(info.blankReply, 'unmeasured');
  assert.equal(info.firstPoll, 'exception');
});

for (const reason of ['duplicate', 'detached', 'overflow']) {
  test(`walker observation becomes unmeasured on ${reason}, without affecting further deliveries`, () => {
    const w = fixture();
    w.begin();
    w.pause();
    if (reason === 'duplicate') w.pause();
    else if (reason === 'detached')
      w.receive({ method: 'Target.detachedFromTarget', params: { sessionId: guardian } });
    else
      for (let i = 0; i < 17; i++)
        w.send('Target.attachToTarget', { targetId: target, flatten: true });
    w.nav(frame);
    const out = w.publicReply({ result: { result: { value: 'private result' } } });
    assert.ok(Object.values(out).every((v) => v === 'unmeasured'));
  });
}

test('success does not consult or emit a summary; failure emits only allowlisted primitives and preserves the assertion error', async () => {
  const emitted = [],
    err = new Error('not for summary'),
    emit = (r) => emitted.push(r);
  assert.equal(
    await withWalkerEvidence(
      () => true,
      () => assert.fail('unexpected report'),
      emit
    ),
    true
  );
  assert.deepEqual(emitted, []);
  await assert.rejects(
    withWalkerEvidence(
      () => {
        throw err;
      },
      () => ({
        guardianPause: true,
        firstPoll: 'exception',
        lastPoll: destination,
        treeReply: bad,
        extra: requestId,
      }),
      emit
    ),
    (e) => e === err
  );
  assert.deepEqual(emitted, [
    {
      guardianPause: true,
      failCall: 'unmeasured',
      errorCommit: 'unmeasured',
      treeAfterError: 'unmeasured',
      blankCall: 'unmeasured',
      blankCommit: 'unmeasured',
      failReply: 'unmeasured',
      treeReply: 'unmeasured',
      blankReply: 'unmeasured',
      firstPoll: 'exception',
      lastPoll: 'unmeasured',
    },
  ]);
  assert.ok(JSON.stringify(emitted).length < 400);
});

test('the walker evidence setup uses the existing evaluate invocation with no transport of its own', () => {
  const fn = runInNewContext(
    `(${walkerSetup((e) => Object.keys(e))})`,
    {},
    { codeGeneration: { strings: false, wasm: false } }
  );
  assert.deepEqual(Array.from(fn(destination)), [
    'select',
    'attached',
    'observe',
    'isBlank',
    'poll',
    'summary',
  ]);
});
