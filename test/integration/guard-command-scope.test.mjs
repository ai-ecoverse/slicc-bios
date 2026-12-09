import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { browserHook } from '../../src/seed/cdp.js';
import * as guard from '../../src/seed/guard.js';
import { routeGlobals, routeMemory } from './guard-route-memory.mjs';
import { flush, protocol } from './guard-state-fixture.mjs';

const screens = 'Emulation.getScreenInfos';
const version = 'Browser.getVersion';
const certificates = [
  ['Security.setIgnoreCertificateErrors', 'ignore'],
  ['Security.setOverrideCertificateErrors', 'override'],
];
const wildcardMember = {
  'Cast.*': 'Cast.enable',
  'Extensions.*': 'Extensions.getExtensions',
  'Tethering.*': 'Tethering.unbind',
  'Tracing.*': 'Tracing.getCategories',
};
const visitor = 'preview:fixture:1';

test('the ordered command scope matches the v1.72.2 catalog snapshot', () => {
  assert.equal(
    createHash('sha256').update(JSON.stringify(guard.NEVER_FORWARD_1_72_2)).digest('hex'),
    '686e2ec95b091e763fb0bcf6f148437dd7b6c86ede5b21dda75a413268a9c758'
  );
});

function* refusals() {
  for (const [method, key] of certificates)
    for (const value of [true, false, null]) yield [method, { [key]: value }];
  for (const pattern of guard.NEVER_FORWARD_1_72_2) {
    if (pattern === screens) continue;
    if (pattern.endsWith('.*')) {
      yield [wildcardMember[pattern], {}];
      yield [pattern.replace('*', 'fixtureMethod'), {}];
    } else yield [pattern, {}];
  }
}

function backend(targetId) {
  const result = { screenInfos: [{ id: targetId, label: 'recording backend' }] };
  let unavailable = false;
  const memory = routeMemory({
    targetId,
    announce: targetId === visitor,
    fallback(method) {
      if (method === version) return { product: `fixture/${targetId}` };
      if (method === screens && !unavailable) return result;
      if (method === screens || method.includes('Near') || method === 'Cast')
        throw new Error(`unsupported by ${targetId}`);
      return {};
    },
  });
  return { ...memory, result, targetId, failRead: (fail) => (unavailable = fail) };
}

for (const route of ['devtools', 'extension', 'link', 'preview', 'joined']) {
  test(`${route}: guarded command scope on browser and page sessions`, {
    timeout: 15000,
  }, async (t) => {
    const main = backend('1');
    const preview = backend(visitor);
    const visiting = route === 'preview' || route === 'joined';
    routeGlobals(
      t,
      route === 'extension' ? main.extension('7.15.0') : undefined,
      route === 'devtools' || route === 'joined'
        ? { webSocketDebuggerUrl: 'memory:host' }
        : undefined,
      main.Socket
    );
    const hook = browserHook(
      undefined,
      route === 'link' ? main.links('1.64.0') : undefined,
      [],
      undefined,
      () => (visiting ? { connection: () => preview.raw } : null)
    );
    const connection = await hook({ caller: { kind: route === 'link' ? 'device' : 'kernel' } });
    t.after(() => connection.close());
    const roots = route === 'joined' ? [main, preview] : [route === 'preview' ? preview : main];
    for (const wire of roots) {
      const { targetId } = wire;
      const attach = await main.request(connection, 'Target.attachToTarget', {
        targetId,
        flatten: true,
      });
      assert.equal(attach.error, undefined, `attach ${targetId}`);
      assert.equal(typeof attach.result.sessionId, 'string');
      for (const sessionId of [undefined, attach.result.sessionId]) {
        const addressed = route === 'joined' && wire === preview && !sessionId ? { targetId } : {};
        const call = (method, params = {}) =>
          main.request(connection, method, { ...params, ...addressed }, sessionId);
        for (const [method, params] of refusals()) {
          const start = [main.sent.length, preview.sent.length];
          const reply = await call(method, params);
          const matching = [main, preview].flatMap((side, i) =>
            side.sent.slice(start[i]).filter((m) => m.method === method)
          );
          assert.deepEqual(matching, [], method);
          const reason = method.startsWith('Emulation.') ? guard.HEADERS : guard.PROTECTED;
          assert.deepEqual(reply.error, { code: -32000, message: reason }, method);
          assert.equal(reply.result, undefined, method);
          assert.equal(reply.sessionId, sessionId, method);
        }
        const sent = async (method) => {
          const start = wire.sent.length;
          const reply = await call(method);
          assert.equal(reply.sessionId, sessionId, method);
          assert.deepEqual(
            wire.sent.slice(start).filter((m) => m.method === method),
            [{ method, params: addressed, sessionId }]
          );
          return reply;
        };
        wire.failRead(false);
        assert.deepEqual((await sent(screens)).result, wire.result);
        wire.failRead(true);
        const error = { code: -32000, message: `unsupported by ${targetId}` };
        assert.deepEqual((await sent(screens)).error, error);
        const kind = wire === preview ? 'preview' : route === 'joined' ? 'devtools' : route;
        assert.deepEqual((await sent(version)).result, {
          product: `fixture/${targetId}`,
          slicc: { route: kind },
        });
        for (const pattern of guard.NEVER_FORWARD_1_72_2.filter((entry) => entry.endsWith('.*'))) {
          assert.deepEqual((await sent(pattern.replace('.*', 'Near.fixtureMethod'))).error, error);
        }
        for (const method of [
          'Cast',
          'Security.setIgnoreCertificateErrorsNear',
          'Memory.getSamplingProfileNear',
        ])
          assert.deepEqual((await sent(method)).error, error);
      }
    }
  });
}

test('the tab control channel admits neither the screen read nor a catalog write', {
  timeout: 5000,
}, async (t) => {
  const wire = protocol(t);
  wire.target('tab', 'tab');
  const sessionId = wire.attached('tab');
  await flush();
  assert.ok(
    wire.delivered.some(
      (m) => m.method === 'Target.attachedToTarget' && m.params.sessionId === sessionId
    )
  );
  for (const method of [screens, 'Emulation.updateScreen']) {
    const request = wire.request(method, {}, sessionId);
    assert.deepEqual(await request.answer, {
      id: request.id,
      sessionId,
      error: { code: -32000, message: guard.TAB_ONLY },
    });
    assert.ok(!wire.sent.some((m) => m.method === method));
  }
});
