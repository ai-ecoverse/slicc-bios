import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { protocol } from './guard-state-fixture.mjs';

test('the guard refuses before forwarding, with the catalog text for that command', async (t) => {
  const wire = protocol(t);
  for (const [method, params, reason] of [
    ['Fetch.enable', {}, 'session.pageOnly'],
    [
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: false },
      'session.flatten',
    ],
    ['Network.setRequestInterception', { patterns: [] }, 'request.legacy'],
    ['Page.addScriptToEvaluateOnNewDocument', { source: '1' }, 'capability.persistence'],
  ]) {
    const start = wire.sent.length;
    const answer = await wire.send(method, params);
    assert.equal(answer.error?.message, catalog.refusals[reason], method);
    assert.ok(!wire.sent.slice(start).some((msg) => msg.id === answer.id && msg.method === method));
  }
});
