import assert from 'node:assert/strict';
import { test } from 'node:test';
import { known } from './guard-known.mjs';
import { linkBindingRecorder } from './guard-link-binding-proof.mjs';

function attemptBinding(change, refusal) {
  const proof = linkBindingRecorder();
  const sessionId = 'tab';
  const origin = 'http://ordinary.test:1234';
  const frame = { id: 'top', loaderId: 'document', url: origin + '/seed', securityOrigin: origin };
  const ctx = { id: 3, uniqueId: 'world', origin, auxData: { frameId: frame.id, isDefault: true } };
  const sent = {
    id: 9,
    method: 'Runtime.addBinding',
    sessionId,
    params: { name: 'sample', executionContextId: 3 },
  };
  const ack = { id: 9, sessionId, error: { code: -32000, message: refusal } };
  change?.({ frame, ctx, sent, ack });
  proof.received({
    method: 'Runtime.executionContextCreated',
    params: { context: ctx },
    sessionId,
  });
  proof.sent({ method: 'Page.getFrameTree', params: {}, sessionId, id: 8 });
  proof.received({ id: 8, sessionId, result: { frameTree: { frame } } });
  proof.sent(sent);
  return { proof, ack, origin };
}

for (const id of ['E7.binding-protected', 'E7.binding-protected.page-nav'])
  test(`${id} has no exception for an observed binding left in the destination`, () => {
    const why = id.endsWith('.page-nav')
      ? 'net::ERR_BLOCKED_BY_CLIENT; sealed error document'
      : 'Page.navigate refused; retained ordinary document';
    const skipped = `not-applicable: protected navigation blocked (${why})`;
    const row = {
      id,
      control: 'pass',
      guarded: 'fail',
      live: 'pass',
      errors: [],
      observations: {
        guarded: {
          none: true,
          empty: true,
          admitted: true,
          forwardHidden: false,
          backHidden: skipped,
          cachedHidden: skipped,
          blockedClean: false,
        },
      },
      why: `forwardHidden: got false, want true; backHidden: got "${skipped}", want true; cachedHidden: got "${skipped}", want true`,
    };
    const seen = {
      exposed: [],
      bindingHistory: {
        live: true,
        forward: { wide: false, empty: false, named: true },
        blockedClean: false,
        back: skipped,
        cached: skipped,
      },
      calls: ['unscoped', 'empty', 'named'].map((bindingScope) => ({
        method: 'Runtime.addBinding',
        sessionId: 'tab',
        bindingScope,
        refused: bindingScope !== 'named',
        accepted: bindingScope === 'named',
        reason:
          'slicc: refused: scripts and bindings for later documents could run in seven’s pages or the vault, so the guard doesn’t allow them; run a script in the page you see with Runtime.evaluate instead',
      })),
    };
    assert.equal(known(row, { seen }), null);
    row.transport = 'link';
    const options = { seen, bundledCli: '1.96.6' };
    assert.equal(known(row, options), null);
    seen.calls[0].unscoped = true;
    seen.calls[1].emptyWorld = true;
    seen.calls[1].bindingName = 'empty-sample';
    seen.calls[0].code = seen.calls[1].code = -32000;
    const h = seen.bindingHistory;
    h.forward.named = false;
    h.blockedClean = true;
    Object.assign(row.observations.guarded, {
      admitted: false,
      forwardHidden: true,
      blockedClean: true,
    });
    row.why = 'admitted: got false, want true';
    assert.equal(known(row, options), null, 'a seven-side refusal is not producer evidence');
    seen.calls[0].bindingName = 'sample';
    const check = (change, intervening) => {
      const { proof, ack, origin } = attemptBinding(change, seen.calls[0].reason);
      seen.seedOrigin = origin;
      if (intervening) proof.received(intervening);
      proof.received(ack);
      const empty = attemptBinding(
        ({ sent }) => (sent.params.name = 'empty-sample'),
        seen.calls[1].reason
      );
      empty.proof.received(empty.ack);
      seen.linkBindingProof = [...proof.calls, ...empty.proof.calls];
      return known(row, options);
    };
    for (const change of [
      ({ ctx }) => (ctx.auxData.isDefault = false),
      ({ ctx }) => (ctx.origin = 'http://other.test'),
      ({ ctx }) => (ctx.uniqueId = ''),
      ({ frame }) => delete frame.loaderId,
      ({ sent }) => delete sent.params.executionContextId,
      ({ sent }) => (sent.params.executionContextId = 4),
      ({ ack }) => delete ack.error,
      ({ ack }) => (ack.error.code = -32001),
      ({ ack }) => (ack.error.message = 'another refusal'),
      ({ ack }) => (ack.sessionId = 'other'),
      ({ ack }) => (ack.id = 11),
    ])
      assert.equal(check(change), null);
    assert.equal(
      check(null, {
        method: 'Runtime.executionContextDestroyed',
        sessionId: 'tab',
        params: { executionContextId: 3 },
      }),
      null
    );
    assert.match(check(), /slicc-cli\/pull\/1478/);
    const empty = seen.linkBindingProof.pop();
    assert.equal(known(row, options), null, 'the empty form needs its own scoped refusal');
    seen.linkBindingProof.push(empty);
    seen.linkBindingProof.push({ ...seen.linkBindingProof[0], executionContextId: 4 });
    assert.equal(known(row, options), null, 'no extra install is tolerated');
    seen.linkBindingProof.pop();
    assert.equal(known(row, { ...options, bundledCli: '1.96.5' }), null);
    assert.equal(known({ ...row, transport: 'extension' }, options), null);
    for (const key of ['named', 'wide', 'empty']) {
      h.forward[key] = true;
      assert.equal(known(row, options), null);
      h.forward[key] = false;
    }
    seen.calls[0].unscoped = false;
    assert.equal(known(row, options), null);
  });
