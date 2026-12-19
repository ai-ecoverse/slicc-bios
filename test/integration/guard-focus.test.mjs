import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flush, passed } from './guard-fake.mjs';
import { canvas, mixedBrowser, painted } from './guard-mixed-fixture.mjs';

const FOCUS = 'Emulation.setFocusEmulationEnabled';
const SHOT = 'Page.captureScreenshot';
const WHEEL = 'Input.dispatchMouseEvent';
const wheel = { type: 'mouseWheel', x: 2, y: 3, deltaX: 0, deltaY: 10 };

function hidden(t, options) {
  const browser = mixedBrowser(t, options);
  const evaluate = browser.replies.get('Runtime.evaluate');
  browser.replies.set('Runtime.evaluate', (params) =>
    params.expression === 'document.hidden' ? { result: { value: true } } : evaluate(params)
  );
  return browser;
}

test('a hidden mixed page still goes through screenshot projection', async (t) => {
  canvas(t);
  const browser = hidden(t);
  const session = await browser.attach('top');
  const shot = await browser.request(SHOT, {}, session);
  assert.deepEqual(painted(shot.result.data).fills, [[32, 32, 96, 64]]);
});

test('a hidden tab gets one actionable refusal for a stuck screenshot, and no late or cross-session pixels', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const browser = hidden(t, { child: null });
  const sessionId = await browser.attach('top');
  browser.replies.set(SHOT, 'hold');
  const request = { id: 100, sessionId, method: SHOT, params: {} };
  const capture = async () => {
    browser.client.send(JSON.stringify(request));
    await flush();
    return browser.sent.filter((m) => m.method === SHOT).at(-1).id;
  };
  const replies = () => browser.got.filter(({ id }) => id === 100);
  const late = await capture();
  browser.emit({ id: late, sessionId: 'wrong', result: { data: 'foreign' } });
  await flush();
  assert.deepEqual(replies(), []);
  t.mock.timers.tick(9999);
  await flush();
  assert.deepEqual(replies(), [], 'the browser still has the full ten seconds to paint');
  t.mock.timers.tick(1);
  await flush();
  assert.equal(replies().length, 1);
  assert.match(
    replies()[0].error.message,
    /10 seconds; run playwright-cli tab-select <index> --foreground and retry/
  );
  const retry = await capture();
  browser.emit({ id: late, sessionId, result: { data: 'late' } });
  browser.emit({ id: retry, sessionId, result: { data: 'on time' } });
  await flush();
  assert.deepEqual(replies().slice(1), [{ id: 100, sessionId, result: { data: 'on time' } }]);
  const lost = await capture();
  const error = { code: -32001, message: 'Session not found' };
  browser.emit({ id: lost, error });
  await flush();
  assert.deepEqual(replies().slice(2), [{ id: 100, sessionId, error }]);
});

test('overlapping wheel input and an isolated user gesture borrow focus only for their own tab and give it back even on error', async (t) => {
  const browser = mixedBrowser(t, { child: null });
  const session = await browser.attach('top');
  const second = await browser.attach('top');
  const changes = () => browser.internal(FOCUS).map((m) => [m.sessionId, m.params.enabled]);
  const guardian = browser.guardian('top');
  assert.deepEqual(changes(), []);
  const made = await passed(
    browser,
    'Page.createIsolatedWorld',
    { frameId: 'top', worldName: 'driver' },
    second
  );
  const method = 'Runtime.callFunctionOn';
  browser.replies.set(method, 'hold');
  browser.replies.set(WHEEL, 'hold');
  const call = browser.request(
    method,
    {
      executionContextId: made.result.executionContextId,
      userGesture: true,
      awaitPromise: true,
      functionDeclaration: '() => 42',
    },
    second
  );
  const scroll = browser.request(WHEEL, wheel, session);
  await flush();
  assert.deepEqual(changes(), [[guardian, true]]);
  const { id } = browser.forwarded(WHEEL)[0];
  browser.emit({ id, sessionId: session, result: {} });
  await scroll;
  assert.deepEqual(changes(), [[guardian, true]]);
  browser.emit({
    id: browser.forwarded(method)[0].id,
    sessionId: second,
    error: { code: -32000, message: 'gone' },
  });
  assert.equal((await call).error.message, 'gone');
  assert.deepEqual(changes(), [
    [guardian, true],
    [guardian, false],
  ]);
});

test('a gesture whose reply never comes cannot keep the tab focused', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const browser = mixedBrowser(t, { child: null });
  const session = await browser.attach('top');
  browser.replies.set(WHEEL, 'hold');
  void browser.request(WHEEL, wheel, session);
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(
    browser.internal(FOCUS).map((m) => m.params.enabled),
    [true, false]
  );
});
