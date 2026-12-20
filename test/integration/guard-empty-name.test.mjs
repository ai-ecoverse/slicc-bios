import assert from 'node:assert/strict';
import { test } from 'node:test';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import { PROTECTED } from '../../src/seed/guard.js';
import { known, witness } from './guard-known.mjs';

for (const subject of ['frames', 'navigation'])
  test(`touched-tab.${subject} accepts only the measured empty-name setup refusal, not a protected-document observation`, () => {
    const id = `E7.touched-tab.${subject}`;
    const vector = set.vectors.find((v) => v.id === id);
    const observed = Object.fromEntries(Object.keys(vector.expected).map((k) => [k, false]));
    const row = {
      id,
      transport: 'devtools',
      control: 'pass',
      guarded: 'fail',
      live: 'fail',
      errors: [`clientTools: ${PROTECTED}`],
      errorLegs: ['guarded'],
      observations: { guarded: observed },
      why: [
        ...Object.entries(vector.expected)
          .filter(([, v]) => v === true)
          .map(([k]) => `${k}: got false, want true`),
        'not live',
      ].join('; '),
    };
    const book = {};
    const sessionId = 'page',
      name = 'touchedWide_probe';
    const install = {
      method: 'Runtime.addBinding',
      sessionId,
      params: { name, executionContextId: 18 },
    };
    witness(book, id, 'Runtime.addBinding', { name }, { result: {} }, [install], sessionId);
    const seen = witness(
      book,
      id,
      'Runtime.addBinding',
      { name: 'touchedEmpty_probe', executionContextName: '' },
      { error: { code: -32000, message: PROTECTED } },
      [install],
      sessionId
    );
    seen.bindingForwards = [install];
    const check = (r = row, s = seen) => known(r, { seen: s });
    assert.match(check(), /slicc-browsers\/issues\/662/);
    assert.match(check({ ...row, transport: 'extension' }), /slicc-browsers\/issues\/662/);
    for (const patch of [
      { transport: 'link' },
      { incomplete: ['missing proof'] },
      { control: 'fail' },
      { errors: [...row.errors, 'another failure'] },
      { why: 'not live' },
      { observations: { guarded: { ...observed, bound: true } } },
    ])
      assert.equal(check({ ...row, ...patch }), null);
    for (const bindingForwards of [
      [],
      [install, install],
      [{ ...install, params: { name } }],
      [{ ...install, params: { name: 'touchedEmpty_probe', executionContextId: 18 } }],
    ])
      assert.equal(check(row, { ...seen, bindingForwards }), null);
    const [wide, empty] = seen.calls;
    for (const calls of [
      [empty],
      [{ ...wide, accepted: false }, empty],
      [wide, { ...empty, reason: 'slicc: refused: other' }],
      [wide, { ...empty, emptyWorld: false }],
      [wide, { ...empty, sessionId: 'sibling' }],
    ])
      assert.equal(check(row, { ...seen, calls }), null);
  });
