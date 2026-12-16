import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { watcherState, whileReady } from './native-watcher.mjs';

function stream(expected) {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
  const state = watcherState(child, expected);
  const report = (event) =>
    child.stdout.write(`${JSON.stringify({ schema: 1, event, items: [] })}\n`);
  return { child, state, report };
}

test('only both complete, matching stock event kinds start the comparison', {
  timeout: 2000,
}, async () => {
  const a = stream('inventory'),
    b = stream('approvals');
  let starts = 0;
  const ran = whileReady([a.state, b.state], () => ++starts);
  a.report('inventory');
  b.child.stdout.write('{"schema":1,"event":"appro');
  assert.equal(b.state.state(), 'starting');
  assert.equal(starts, 0);
  b.child.stdout.write('vals","items":[]}\n');
  assert.equal(await ran, 1);
  assert.deepEqual([a.state.state(), b.state.state()], ['inventory', 'approvals']);
});

for (const [event, reason] of [
  ['reconnecting', 'reconnecting'],
  ['error', 'error'],
  ['inventory', 'unexpected-event'],
])
  test(`a watcher reporting ${event} instead of approvals yields a category, not a navigation outcome`, {
    timeout: 2000,
  }, async () => {
    const row = stream('approvals');
    row.report(event);
    await assert.rejects(
      whileReady([row.state], () => assert.fail('no measurement')),
      { message: `setup-inconclusive: approvals watcher ${reason}` }
    );
  });

test('a watcher that exits after readiness invalidates an outstanding measurement', {
  timeout: 2000,
}, async () => {
  const row = stream('inventory');
  row.report('inventory');
  const pending = whileReady([row.state], () => {
    row.child.emit('exit', 0);
    return 'load';
  });
  await assert.rejects(pending, { message: 'setup-inconclusive: inventory watcher early-exit' });
});

test('non-JSON watcher output never becomes a diagnostic', { timeout: 2000 }, async () => {
  const row = stream('approvals');
  row.child.stdout.write('synthetic non-event\n');
  await assert.rejects(row.state.ready(), {
    message: 'setup-inconclusive: approvals watcher invalid-event',
  });
});
