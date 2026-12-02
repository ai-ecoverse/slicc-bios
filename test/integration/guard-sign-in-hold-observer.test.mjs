import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signInHoldObserver } from './guard-sign-in-hold-observer.mjs';

const url = 'https://opener.example.test/doc?n=opener';
const hold = {
  expression: 'window.open()',
  userGesture: true,
  awaitPromise: true,
  returnByValue: true,
};
const missing = () => {
  const message = 'Cannot find context with specified id';
  return Object.assign(new Error(message), { cdp: { message } });
};

async function attached(evaluate, rowId) {
  const reader = {
    send(method, params, sessionId) {
      if (method === 'Target.createTarget') return { targetId: 'opener' };
      if (method === 'Target.attachToTarget') return { sessionId: 'session' };
      assert.equal(method, 'Runtime.evaluate');
      return evaluate(params, sessionId);
    },
  };
  const observer = signInHoldObserver(reader, rowId);
  const { targetId } = await observer.send('Target.createTarget', { url, newWindow: true });
  await observer.send('Target.attachToTarget', { targetId, flatten: true });
  return observer;
}

for (const kind of ['ordinary', 'held']) {
  test(`the ${kind} popup waits for the opener document and retries a lost default context on that session`, async () => {
    const documents = [
      ['about:blank', 'complete'],
      [url, 'loading'],
      [url, 'interactive'],
      [url, 'complete'],
    ];
    const answer = { result: { value: { opened: true } } };
    let attempts = 0;
    const observer = await attached((params, sessionId) => {
      assert.equal(sessionId, 'session');
      if (params === hold) {
        assert.ok(documents.length <= 1);
        if (++attempts === 1) throw missing();
        return answer;
      }
      assert.deepEqual(params, {
        expression: '[location.href, document.readyState]',
        returnByValue: true,
      });
      return { result: { value: documents.shift() } };
    }, `C7.sign-in-hold.${kind}-popup`);
    assert.equal(await observer.send('Runtime.evaluate', hold, 'session'), answer);
    assert.equal(attempts, 2);
    assert.deepEqual(documents, []);
  });
}

test('a persistently missing opener context rejects with the last Chrome error', async (t) => {
  let now = 0;
  let attempts = 0;
  let last;
  t.mock.method(performance, 'now', () => now);
  const observer = await attached((params) => {
    if (params !== hold) return { result: { value: [url, 'complete'] } };
    now += 2500;
    attempts++;
    last = missing();
    throw last;
  }, 'C7.sign-in-hold.held-popup');
  await assert.rejects(observer.send('Runtime.evaluate', hold, 'session'), (e) => e === last);
  assert.equal(attempts, 2);
});

test('other reads, sessions and explicit contexts do not retry; a hold timeout does not replay window.open', async () => {
  const timeout = new Error('Runtime.evaluate got no answer from Chrome');
  const lost = missing();
  const calls = [];
  const observer = await attached((params) => {
    calls.push(params);
    if (params.expression === '[location.href, document.readyState]')
      return { result: { value: [url, 'complete'] } };
    throw params === hold ? timeout : lost;
  }, 'C7.sign-in-hold.held-popup');
  for (const params of [
    { ...hold, expression: 'document.title' },
    { ...hold, userGesture: false },
    { ...hold, contextId: 7 },
    { ...hold, uniqueContextId: 'old-world' },
  ]) {
    await assert.rejects(observer.send('Runtime.evaluate', params, 'session'), (e) => e === lost);
    assert.deepEqual(calls.splice(0), [params]);
  }
  await assert.rejects(
    observer.send('Runtime.evaluate', hold, 'other-session'),
    (e) => e === timeout
  );
  assert.deepEqual(calls.splice(0), [hold]);
  await assert.rejects(observer.send('Runtime.evaluate', hold, 'session'), (e) => e === timeout);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], hold);
  const reader = {};
  assert.equal(signInHoldObserver(reader, 'C7.sign-in-hold.callback'), reader);
});
