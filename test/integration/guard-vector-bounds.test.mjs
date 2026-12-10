import assert from 'node:assert/strict';
import test from 'node:test';
import { connectSocket, OBSERVER_MS, observerReplies, rowBudget } from './guard-vector-bounds.mjs';

function observer(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const socket = new EventTarget();
  socket.readyState = WebSocket.OPEN;
  socket.send = t.mock.fn();
  const deadlines = [];
  const replies = observerReplies(socket, (why) => deadlines.push(why));
  return { socket, replies, deadlines };
}

test('an unanswered observer read fails instead of turning into a guard refusal; its late reply is not an event', async (t) => {
  const { socket, replies, deadlines } = observer(t);
  const missing = assert.rejects(
    replies.send('Page.getFrameTree', {}, 'frame'),
    /observer Page.getFrameTree \(frame\): no reply in 10000 ms/
  );
  const valid = replies.send('Target.getTargets');
  const sent = socket.send.mock.calls.map(({ arguments: [wire] }) => JSON.parse(wire));
  const real = { id: sent[1].id, result: { targetInfos: [] } };
  assert.equal(replies.receive({ method: 'Target.targetCreated' }), false);
  assert.equal(replies.receive(real), true);
  assert.deepEqual(await valid, real);
  t.mock.timers.tick(OBSERVER_MS - 1);
  assert.deepEqual(deadlines, []);
  t.mock.timers.tick(1);
  await missing;
  assert.equal(deadlines.length, 1);
  assert.equal(replies.receive({ id: sent[0].id, result: {} }), true);
});

test('a closed observer immediately rejects pending and future reads without using their timeout', async (t) => {
  const { socket, replies, deadlines } = observer(t);
  const pending = assert.rejects(replies.send('Target.getTargets'), /socket closed before reply/);
  socket.readyState = WebSocket.CLOSED;
  socket.dispatchEvent(new Event('close'));
  await pending;
  await assert.rejects(replies.send('Target.getTargets'), /socket is not open/);
  assert.equal(socket.send.mock.callCount(), 1);
  t.mock.timers.tick(OBSERVER_MS);
  assert.deepEqual(deadlines, []);
});

test('a silent vector observer fails at its own deadline, before either row deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const socket = { readyState: 0, close: t.mock.fn() };
  const opened = connectSocket(socket, 'test observer');
  const failure = assert.rejects(
    opened,
    /test observer: socket did not open \(state 0, budget 10000 ms\)/
  );
  t.mock.timers.tick(OBSERVER_MS - 1);
  assert.equal(socket.close.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await failure;
  assert.equal(socket.close.mock.callCount(), 1);
  assert.ok(OBSERVER_MS < rowBudget('prompt'));
  assert.ok(rowBudget('prompt') < rowBudget('lagging'));
  assert.ok(rowBudget('lagging') < 3 * 60_000);
});

for (const event of ['open', 'close', 'error'])
  test(
    'a socket ' + event + ' settles immediately and cancels the vector observer deadline',
    async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const socket = { readyState: 0, close: t.mock.fn() };
      const opened = connectSocket(socket, 'control');
      socket['on' + event]();
      if (event === 'open') await opened;
      else await assert.rejects(opened, /control: socket (closed|errored) before opening/);
      t.mock.timers.tick(OBSERVER_MS);
      assert.equal(socket.close.mock.callCount(), 0);
      assert.equal(socket.onopen, null);
      assert.equal(socket.onclose, null);
      assert.equal(socket.onerror, null);
    }
  );
