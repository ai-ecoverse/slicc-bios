import assert from 'node:assert/strict';
import { test } from 'node:test';
import { customHostBindingRefusal, linkBindingRecorder } from './guard-link-binding-proof.mjs';

test('the link wire witness needs a numbered install, a plain acknowledgement and the same published ordinary seed realm', () => {
  const origin = 'http://ordinary.test';
  const sessionId = 'page-session';
  const frame = { id: 'top', loaderId: 'loader', securityOrigin: origin };
  const context = {
    id: 3,
    uniqueId: 'realm',
    origin,
    auxData: { frameId: frame.id, isDefault: true },
  };
  const proof = (options = {}) => {
    const wire = linkBindingRecorder();
    wire.received({
      method: 'Runtime.executionContextCreated',
      sessionId,
      params: { context: { ...context, ...options.context } },
    });
    wire.sent({ method: 'Page.getFrameTree', sessionId, id: 1 });
    wire.received({
      sessionId,
      id: 1,
      result: { frameTree: { frame: { ...frame, ...options.frame } } },
    });
    wire.sent({
      method: 'Runtime.addBinding',
      sessionId,
      id: 2,
      params: { name: 'wide', executionContextId: 3, ...options.params },
    });
    if (options.event) wire.received({ sessionId, ...options.event });
    wire.received({ sessionId, id: 2, result: {}, ...options.reply });
    return wire.calls;
  };
  assert.deepEqual(proof(), [
    {
      name: 'wide',
      sessionId,
      executionContextId: 3,
      ack: true,
      frameId: 'top',
      loaderId: 'loader',
      uniqueId: 'realm',
      origin,
    },
  ]);
  const error = {
    code: -32000,
    message: "slicc: refused: can't verify the binding in its ordinary isolated world",
  };
  const refusal = { error, result: undefined };
  const refused = proof({ reply: refusal });
  assert.deepEqual(refused, [
    {
      name: 'wide',
      sessionId,
      executionContextId: 3,
      uniqueId: 'realm',
      origin,
      frameId: 'top',
      loaderId: 'loader',
      refusal: error,
    },
  ]);
  const root = { name: 'wide', origin, sessionId, frameId: frame.id };
  const known = (calls, expected = root, version = '1.96.8') =>
    customHostBindingRefusal(calls, expected, version);
  assert.equal(known(refused), 'https://github.com/ai-ecoverse/slicc-cli/issues/1485');
  assert.equal(known(refused, root, '1.96.7'), null);
  assert.equal(known(refused, root, '1.96.9'), null);
  assert.equal(known(proof()), null);
  assert.equal(customHostBindingRefusal(refused, root, undefined), null);
  assert.equal(known([...refused, ...refused]), null);
  for (const mismatch of [
    { name: 'other' },
    { sessionId: 'other' },
    { frameId: 'other' },
    { origin: 'http://other.test' },
  ])
    assert.equal(known(refused, { ...root, ...mismatch }), null);
  for (const bad of [
    { reply: { error } },
    { reply: { error: { ...error, code: -32001 }, result: undefined } },
    { reply: { error: { ...error, message: 'another refusal' }, result: undefined } },
    { params: { executionContextId: undefined } },
    { params: { executionContextName: '' } },
    { context: { uniqueId: '' } },
    { frame: { loaderId: '' } },
    { event: { method: 'Runtime.executionContextsCleared' } },
    { event: { method: 'Page.frameStartedNavigating', params: { frameId: frame.id } } },
    { event: { method: 'Target.detachedFromTarget', params: { sessionId } } },
  ])
    assert.equal(known(proof({ ...bad, reply: bad.reply ?? refusal })), null, JSON.stringify(bad));
  for (const bad of [
    { params: { executionContextId: undefined } },
    { params: { executionContextName: '' } },
    { params: { executionContextId: 4 } },
    { context: { uniqueId: '' } },
    { context: { origin: 'http://other.test' } },
    { context: { auxData: { frameId: 'child', isDefault: true } } },
    { context: { auxData: { frameId: frame.id, isDefault: false } } },
    { frame: { unreachableUrl: 'http://ordinary.test/failed' } },
    { frame: { parentId: 'parent' } },
    { frame: { loaderId: '' } },
    { reply: { result: [] } },
    { reply: { result: { acknowledged: true } } },
    { reply: { error: { code: -32000 } } },
    { reply: { error: { code: -32000 }, result: undefined } },
    { reply: { sessionId: 'other' } },
    { event: { method: 'Runtime.executionContextsCleared' } },
    { event: { method: 'Runtime.executionContextDestroyed', params: { executionContextId: 3 } } },
    { event: { method: 'Page.frameStartedNavigating', params: { frameId: frame.id } } },
    { event: { method: 'Target.detachedFromTarget', params: { sessionId } } },
  ])
    assert.equal(proof(bad)[0].ack, undefined, JSON.stringify(bad));
});
