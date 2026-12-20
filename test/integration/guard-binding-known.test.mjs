import assert from 'node:assert/strict';
import { test } from 'node:test';
import { known } from './guard-known.mjs';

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
    const options = { seen, bundledCli: '1.96.4' };
    assert.equal(known(row, options), null);
    seen.calls[0].unscoped = true;
    const h = seen.bindingHistory;
    h.forward.named = false;
    h.blockedClean = true;
    Object.assign(row.observations.guarded, {
      admitted: false,
      forwardHidden: true,
      blockedClean: true,
    });
    row.why = 'admitted: got false, want true';
    assert.match(known(row, options), /slicc-cli\/pull\/1478/);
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
