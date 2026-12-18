import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SCRIPTS } from '../../src/seed/guard.js';
import { bindingSetupRefused, known, witness } from './guard-known.mjs';

function report(id) {
  const document = id.endsWith('.page-nav')
    ? 'net::ERR_BLOCKED_BY_CLIENT; sealed error document'
    : 'Page.navigate refused; retained ordinary document';
  const skipped = `not-applicable: protected navigation blocked (${document})`;
  const book = {};
  const deny = { error: { message: SCRIPTS } };
  const add = (params, reply) =>
    witness(book, 'row', 'Runtime.addBinding', params, reply, [], 'subject');
  add({ name: 'a' }, deny);
  add({ name: 'b', executionContextName: '' }, deny);
  add({ name: 'c', executionContextName: 'ordinary' }, { result: {} });
  const seen = book.row;
  seen.bindingHistory = {
    live: true,
    forward: { wide: false, empty: false, named: true },
    blockedClean: false,
    back: skipped,
    cached: skipped,
  };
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
  return { row, seen };
}

for (const step of ['world', 'named']) {
  test(`a guarded refusal of the ${step} prerequisite is evidence without a successful registration`, () => {
    const { row, seen } = report('E7.binding-protected');
    seen.calls = [];
    const absent = { wide: false, empty: false, named: false };
    const skipped = seen.bindingHistory.back;
    Object.assign(seen.bindingHistory, { forward: absent, back: absent, cached: absent });
    Object.assign(row.observations.guarded, {
      admitted: false,
      forwardHidden: true,
      backHidden: true,
      cachedHidden: true,
    });
    row.why = 'admitted: got false, want true';
    const calls = { [step]: { ok: false, error: { code: -32000, message: SCRIPTS } } };
    const classify = (side, calls) =>
      known(row, { seen: { ...seen, setupRefused: bindingSetupRefused({ side, calls }) } });
    assert.match(classify('guarded', calls), /issues\/2765/);
    assert.equal(classify('control', calls), null);
    for (const other of [
      {},
      { none: calls[step] },
      { [step]: { ok: true, result: {} } },
      { [step]: { ok: false, error: { message: 'no answer' } } },
    ])
      assert.equal(classify('guarded', other), null);
    for (const which of ['forward', 'back', 'cached']) {
      for (const measured of [
        undefined,
        { ...absent, named: true },
        { ...absent, wide: true },
        { ...absent, empty: true },
      ]) {
        seen.bindingHistory[which] = measured;
        assert.equal(classify('guarded', calls), null, which);
      }
      seen.bindingHistory[which] = absent;
    }
    Object.assign(row.observations.guarded, {
      blockedClean: true,
      backHidden: skipped,
      cachedHidden: skipped,
    });
    Object.assign(seen.bindingHistory, { blockedClean: true, back: skipped, cached: skipped });
    assert.match(classify('guarded', calls), /2765/);
    assert.equal(
      known(row, { seen: { ...seen, setupRefused: true, exposed: ['protected target'] } }),
      null
    );
    row.why += '; another check failed';
    assert.equal(classify('guarded', calls), null);
  });
}

for (const id of ['E7.binding-protected', 'E7.binding-protected.page-nav']) {
  test(`${id} records the binding-emulation issue only for the independently measured blocked navigation`, () => {
    const { row, seen } = report(id);
    assert.match(known(row, { seen }), /issues\/2765/);
    assert.equal(row.guarded, 'fail');
    assert.equal(known(row, { seen, listed: true }), null);
    assert.equal(known({ ...row, why: row.why + '; another check failed' }, { seen }), null);
    const h = seen.bindingHistory;
    for (const field of ['wide', 'empty', 'named']) {
      const forward = { ...h.forward };
      delete forward[field];
      assert.equal(
        known(row, { seen: { ...seen, bindingHistory: { ...h, forward } } }),
        null,
        field
      );
    }
    for (const forward of [
      { ...h.forward, wide: true },
      { ...h.forward, empty: true },
    ])
      assert.equal(known(row, { seen: { ...seen, bindingHistory: { ...h, forward } } }), null);
    for (const bindingHistory of [
      undefined,
      { ...h, ambiguous: true },
      { ...h, back: { named: true } },
      { ...h, cached: { named: true } },
      { ...h, live: false },
    ])
      assert.equal(known(row, { seen: { ...seen, bindingHistory } }), null);
    for (const calls of [
      [],
      seen.calls.slice(1),
      seen.calls.map((c) => ({ ...c, reason: undefined })),
      seen.calls.map((c) => ({ ...c, bindingScope: 'named' })),
    ])
      assert.equal(known(row, { seen: { ...seen, calls } }), null);
  });
}
