import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorPageTrace } from './guard-error-page-trace.mjs';

test('error-page diagnostics count only methods from the measured session, without changing the reader reply', async () => {
  const frame = { id: 'tab', loaderId: 'loader', unreachableUrl: 'private-url' };
  const row = { evidence: { guarded: { errorPage: { errorCommit: { frame } } } } };
  const answer = Promise.resolve({ frameTree: { frame } });
  const reader = { send: () => answer };
  const client = { events: [] };
  const trace = errorPageTrace(client, reader);
  const event = (method, params = {}, sessionId = 'session') =>
    client.events.push({ method, sessionId, params });
  event('Target.attachedToTarget', { sessionId: 'session', targetInfo: { targetId: 'tab' } });
  assert.deepEqual(trace.report(row), { sampled: false });
  assert.equal(trace.observer.send('Page.getFrameTree', {}, 'witness'), answer);
  await answer;
  event('DOM.documentUpdated');
  assert.equal(trace.observer.send('Runtime.enable', {}, 'witness'), answer);
  event('DOM.documentUpdated', { text: 'private-value' });
  event('Log.entryAdded', {}, 'other');
  trace.observer.send('Runtime.enable', {}, 'witness');
  assert.deepEqual(trace.report(row), {
    sampled: true,
    clientCommit: false,
    methods: { 'DOM.documentUpdated': 1 },
  });
});
