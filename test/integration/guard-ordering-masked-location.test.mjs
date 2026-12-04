import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually } from './bios.mjs';
import {
  flush,
  ordinary,
  plainFrame,
  protectedOrigin,
  protocol,
} from './guard-ordering-fixture.mjs';

const actual = `${ordinary}?redirect_uri=${encodeURIComponent(`${protectedOrigin}/vault/cb`)}&state=s`;
const masked = `${ordinary}?redirect_uri=${protectedOrigin}&state=s`;

function announce(
  wire,
  session,
  id,
  uniqueId = 'redirect-context',
  origin = new URL(ordinary).origin
) {
  wire.emit({
    method: 'Runtime.executionContextCreated',
    sessionId: session,
    params: {
      context: {
        id: 71,
        uniqueId,
        origin,
        name: '',
        auxData: { isDefault: true, type: 'default', frameId: id },
      },
    },
  });
}

for (const kind of [
  'masked',
  'different-state',
  'different-state-encoding',
  'different-path',
  'other-parameter',
  'duplicate',
  'failed-tree',
]) {
  test(`residual masked redirect metadata preserves only the matching ordinary context ${kind}`, {
    timeout: 5000,
  }, async (t) => {
    const wire = protocol(t);
    const id = `location-${kind}`;
    const entry = wire.target(id, 'page', {
      ...plainFrame(id),
      loaderId: 'redirect-document',
      url: kind === 'different-state-encoding' ? masked.replace('state=s', 'state=%73') : masked,
    });
    const session = await wire.attach(id);
    assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
    const proof = wire.sent.length;
    wire.hold(
      (message) =>
        message.id >= 2 ** 30 &&
        message.method === 'Runtime.evaluate' &&
        message.params.expression === 'location.href'
    );
    announce(wire, session, id, `location-context-${kind}`);
    await flush();
    if (kind === 'failed-tree') wire.privateFailure(true);
    const value =
      kind === 'different-state'
        ? actual.replace('state=s', 'state=other')
        : kind === 'different-path'
          ? actual.replace('/page?', '/other?')
          : kind === 'other-parameter'
            ? `${actual}&other=1`
            : kind === 'duplicate'
              ? `${actual}&redirect_uri=${encodeURIComponent(protectedOrigin)}`
              : actual;
    wire.release(wire.held[0], { result: { result: { type: 'string', value } } });
    await wire.inner().queues.get(session);
    assert.equal(
      wire.delivered.some((message) => message.method === 'Runtime.executionContextCreated'),
      kind === 'masked'
    );
    assert.ok(
      wire.sent
        .slice(proof)
        .some(
          (message) => message.method === 'Page.getFrameTree' && message.sessionId === `guard-${id}`
        )
    );
    if (kind === 'failed-tree') {
      const mark = wire.sent.length;
      assert.match(
        (await wire.send('Runtime.evaluate', {}, session)).error?.message ?? '',
        /^slicc: refused:/
      );
      assert.equal(
        wire.clients(mark).some((message) => message.method === 'Runtime.evaluate'),
        false
      );
    }
  });
}

const verification = (wire, method, session) =>
  eventually(() => {
    const request = wire.held.find((m) => m.method === method && m.sessionId === session);
    assert.ok(
      request,
      'expected private ' +
        method +
        '; held ' +
        (wire.held.map((m) => m.method).join(', ') || 'none')
    );
    return request;
  });

for (const change of [
  'clear',
  'loader',
  'revision',
  'fresh exact',
  'reported exact',
  'different fragment',
  'after proof',
  'wrong-origin',
  'no unique id',
  'ordinary redirect',
  'malformed encoding',
  'encoded duplicate',
]) {
  test(`private redirect-location proof stays bound to its client document: ${change}`, {
    timeout: 6500,
  }, async (t) => {
    const wire = protocol(t);
    const id = 'redirect-page';
    const observed =
      change === 'ordinary redirect'
        ? masked.replace(protectedOrigin, 'https://other.invalid')
        : masked;
    const entry = wire.target(id, 'page', {
      ...plainFrame(id),
      loaderId: 'current-loader',
      url: observed,
    });
    const session = await wire.attach(id);
    assert.equal((await wire.send('Runtime.enable', {}, session)).error, undefined);
    const publish = Promise.withResolvers();
    if (change === 'after proof') {
      wire.inner().queue(session, () => publish.promise);
      t.after(publish.resolve);
    }
    const guardian = 'guard-' + id;
    const mark = wire.delivered.length;
    wire.hold(
      (m) =>
        m.id >= 2 ** 30 &&
        ((m.method === 'Runtime.evaluate' &&
          m.sessionId === session &&
          m.params.expression === 'location.href') ||
          (m.method === 'Page.getFrameTree' && m.sessionId === guardian))
    );
    announce(
      wire,
      session,
      id,
      change === 'no unique id' ? '' : 'verified-context',
      change === 'wrong-origin' ? 'https://wrong.invalid' : new URL(ordinary).origin
    );
    const location = await verification(wire, 'Runtime.evaluate', session);
    let value = change === 'reported exact' ? observed : actual;
    if (change === 'different fragment') value = `${observed}#updated`;
    if (change === 'ordinary redirect')
      value = actual.replace(
        encodeURIComponent(protectedOrigin),
        encodeURIComponent('https://other.invalid')
      );
    if (change === 'malformed encoding') value = actual.replace('vault', '%ZZvault');
    if (change === 'encoded duplicate')
      value = actual + '&redirect_%75ri=' + encodeURIComponent(protectedOrigin);
    wire.release(location, { result: { result: { type: 'string', value } } });
    if (!['no unique id', 'wrong-origin', 'reported exact'].includes(change)) {
      const tree = await verification(wire, 'Page.getFrameTree', guardian);
      if (change === 'clear')
        wire.emit({ method: 'Runtime.executionContextsCleared', sessionId: session, params: {} });
      if (change === 'revision')
        wire.emit({
          method: 'Target.targetInfoChanged',
          params: { targetInfo: { ...entry.info, title: 'updated' } },
        });
      if (change === 'loader') {
        entry.tree.frame = { ...entry.tree.frame, loaderId: 'replacement' };
        wire.emit({
          method: 'Page.frameNavigated',
          sessionId: guardian,
          params: { frame: entry.tree.frame },
        });
      }
      if (change === 'fresh exact') entry.tree.frame.url = actual;
      wire.hold(() => false);
      wire.release(tree);
    }
    if (change === 'after proof') {
      const record = wire.inner().contextChecks.get(session).get(71);
      assert.equal(await record.promise, true, 'the original private proof succeeded');
      wire.emit({
        method: 'Target.targetInfoChanged',
        params: { targetInfo: { ...entry.info, title: 'later' } },
      });
      publish.resolve();
    }
    await wire.inner().queues.get(session);
    assert.equal(
      wire.delivered.slice(mark).some((m) => m.method === 'Runtime.executionContextCreated'),
      ['fresh exact', 'reported exact', 'different fragment'].includes(change)
    );
  });
}
