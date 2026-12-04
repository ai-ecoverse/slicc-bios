import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED } from '../../src/seed/guard.js';
import { protocol } from './guard-state-fixture.mjs';

const name = 'regression rows for refused Target methods';
const targetId = 'ordinary';
const rows = [
  ['Target.sendMessageToTarget', { message: '{}' }],
  ['Target.sendMessageToTarget', { message: '{}', targetId }],
  ['Target.attachToBrowserTarget', {}],
  ['Target.attachToBrowserTarget', { extra: true }],
  ['Target.exposeDevToolsProtocol', { targetId }],
  ['Target.exposeDevToolsProtocol', { targetId, bindingName: 'fixture' }],
];

for (const scope of ['root', 'page']) {
  test(`${name} (${scope})`, { timeout: 5000 }, async (t) => {
    const wire = protocol(t);
    const { info } = wire.target(targetId);
    const sessionId = scope === 'page' ? await wire.attach(targetId) : undefined;
    if (scope === 'page') assert.equal(typeof sessionId, 'string');
    const listed = await wire.send('Target.getTargets', {}, sessionId);
    assert.equal(listed.error, undefined);
    assert.deepEqual(listed.result, { targetInfos: [info] });

    for (const [index, [method, params]] of rows.entries()) {
      await t.test(`${name} (${index + 1})`, async () => {
        const start = wire.sent.length;
        const reply = await wire.send(method, params, sessionId);
        assert.deepEqual(reply.error, { code: -32000, message: PROTECTED }, method);
        assert.equal(reply.result, undefined);
        assert.deepEqual(wire.clients(start), [], method);
        const forwarded = wire.sent.slice(start).filter((sent) => sent.method === method);
        assert.deepEqual(forwarded, [], method);
      });
    }
  });
}
