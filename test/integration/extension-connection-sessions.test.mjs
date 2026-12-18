import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionConnection as stockConnection } from '../../src/seed/cdp.js';
import {
  CASES,
  extension,
  loadConnection,
  MUTANT_ROWS,
} from './extension-connection-sessions-fixture.mjs';

for (const [name, run] of Object.entries(CASES))
  test(`extension sessions: ${name}`, { timeout: 30000 }, async (t) => {
    (await run(t, stockConnection))();
  });

for (const [mutant, name, reason] of MUTANT_ROWS)
  test(`extension sessions mutant: ${mutant}`, { timeout: 30000 }, async (t) => {
    const check = await CASES[name](t, await loadConnection(mutant));
    assert.throws(check, reason);
  });

test('extension sessions: a command queued before a detach is still sent by the adapter alone', {
  timeout: 30000,
}, async (t) => {
  const fake = extension(t, stockConnection);
  const { sessionId } = (
    await fake.request('Target.attachToTarget', { targetId: 'page-1', flatten: true })
  ).result;
  fake.hold(({ method }) => method === 'Target.getTargets');
  const gate = fake.request('Target.getTargets');
  const queued = fake.request('Runtime.evaluate', { expression: '1' }, sessionId);
  fake.emit({ method: 'Target.detachedFromTarget', params: { sessionId, targetId: 'page-1' } });
  fake.release();
  await gate;
  await queued;
  assert.equal(
    fake.sent.some((entry) => entry.method === 'Runtime.evaluate' && entry.sessionId === sessionId),
    true,
    'the adapter alone still sends a command queued before the detach'
  );
});
