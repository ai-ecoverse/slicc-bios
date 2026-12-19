import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devtoolsConnection } from '../../src/seed/cdp.js';

async function port(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const got = [];
  const ws = { send: (text) => sent.push(JSON.parse(text)), close() {} };
  const opening = devtoolsConnection('ws://fixture.invalid', { socket: () => ws });
  ws.onopen();
  const client = await opening;
  client.onmessage = (text) => got.push(JSON.parse(text));
  t.after(() => client.close());
  return {
    client,
    got,
    ask(id, method = 'Page.captureScreenshot', sessionId = 'page') {
      client.send(JSON.stringify({ id, method, sessionId }));
      assert.equal(sent.at(-1).method, method);
      return sent.at(-1).id;
    },
    hear: (message) => ws.onmessage({ data: JSON.stringify(message) }),
    drop: () => ws.onclose({ reason: 'closed' }),
  };
}

test('a browser port that never returns the screenshot gives one refusal; a late image cannot answer a reused id', async (t) => {
  const { ask, hear, got } = await port(t);
  const stalled = ask(25);
  const ordinary = ask(25, 'Page.captureScreenshot', 'other');
  hear({ id: ordinary, sessionId: 'other', result: { data: 'on time' } });
  t.mock.timers.tick(10000);
  assert.deepEqual(got, [
    { id: 25, sessionId: 'other', result: { data: 'on time' } },
    {
      id: 25,
      sessionId: 'page',
      error: {
        code: -32000,
        message: 'slicc: refused: the browser did not return a screenshot within 10 seconds',
      },
    },
  ]);
  const retry = ask(25);
  const other = ask(stalled, 'Page.getFrameTree');
  hear({ id: stalled, sessionId: 'page', result: { data: 'late' } });
  hear({ id: retry, sessionId: 'wrong', result: { data: 'wrong session' } });
  assert.equal(got.length, 2, 'neither the late image nor the wrong session answered a call');
  hear({ id: other, sessionId: 'page', result: { frameTree: {} } });
  hear({ id: retry, sessionId: 'page', result: { data: 'retry' } });
  t.mock.timers.tick(10000);
  assert.deepEqual(got.slice(2), [
    { id: stalled, sessionId: 'page', result: { frameTree: {} } },
    { id: 25, sessionId: 'page', result: { data: 'retry' } },
  ]);
});

test('a missing screenshot session answers its own caller, and closing the port cancels the deadline', async (t) => {
  const { ask, hear, got, drop } = await port(t);
  const attach = ask(3, 'Target.setAutoAttach');
  hear({ id: attach, sessionId: 'page', error: { code: -32601, message: 'Method not found' } });
  assert.match(got.pop().error.message, /Target.setAutoAttach is not supported/);
  const expired = ask(1);
  ask(1, 'Page.captureScreenshot', 'other');
  const error = { code: -32001, message: 'Session not found' };
  hear({ id: expired, error });
  drop();
  t.mock.timers.tick(10000);
  assert.deepEqual(got, [{ id: 1, sessionId: 'page', error }]);
});
