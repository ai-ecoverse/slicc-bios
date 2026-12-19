import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devtoolsConnection } from '../../src/seed/cdp.js';
import { guardProtected } from '../../src/seed/guard.js';
import { flush, ORDINARY, OTHER } from './guard-fake.mjs';
import { mixedBrowser } from './guard-mixed-fixture.mjs';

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
    ws,
    ask(id, method = 'Page.captureScreenshot', sessionId = 'page') {
      client.send(JSON.stringify({ id, method, sessionId }), true);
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

test('on a visible page only a protected-frame screenshot gets a paint deadline; a slow ordinary frame still paints', async (t) => {
  const { client, ws } = await port(t);
  const browser = mixedBrowser(t, {
    protect(raw, ...args) {
      ws.send = (text) => raw.send(text);
      raw.onmessage = (data) => ws.onmessage({ data });
      return guardProtected(client, ...args);
    },
  });
  browser.page('plain', ORDINARY, {
    frames: [
      { id: 'plain', url: ORDINARY, loaderId: 'root' },
      { id: 'inner', parentId: 'plain', url: OTHER, loaderId: 'inner' },
    ],
  });
  const evaluate = browser.replies.get('Runtime.evaluate');
  browser.replies.set('Runtime.evaluate', (params) =>
    params.expression === 'document.hidden' ? { result: { value: false } } : evaluate(params)
  );
  const plain = await browser.attach('plain');
  const mixed = await browser.attach('top');
  browser.replies.set('Page.captureScreenshot', 'hold');
  const before = browser.got.length;
  const replies = () => browser.got.slice(before).filter(({ id }) => id !== undefined);
  for (const session of [plain, mixed]) void browser.request('Page.captureScreenshot', {}, session);
  await flush();
  const shots = browser.sent.filter(({ method }) => method === 'Page.captureScreenshot');
  assert.deepEqual(new Set(shots.map((shot) => shot.sessionId)), new Set([plain, mixed]));
  t.mock.timers.tick(9999);
  await flush();
  assert.deepEqual(replies(), [], 'neither capture was refused before the ten-second deadline');
  t.mock.timers.tick(5001);
  await flush();
  assert.deepEqual(
    replies().map((reply) => reply.sessionId),
    [mixed]
  );
  assert.match(replies()[0].error?.message ?? '', /^slicc: refused: .*screenshot/);
  const { id } = shots.find((shot) => shot.sessionId === plain);
  browser.emit({ id, sessionId: plain, result: { data: browser.scene.shot } });
  await flush();
  assert.deepEqual(replies()[1], { id, sessionId: plain, result: { data: browser.scene.shot } });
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
