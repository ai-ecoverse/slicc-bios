import assert from 'node:assert/strict';
import { test } from 'node:test';
import { known, witness } from './guard-known.mjs';

function observed() {
  const book = {};
  const answered = (method, params, answer) => witness(book, 'row', method, params, answer);
  const refusal = { error: { message: 'slicc: refused: the target is protected' } };
  answered('Target.getTargetInfo', { targetId: 'cut' }, refusal);
  answered('Target.getTargets', {}, { result: { targetInfos: [] } });
  answered('Target.attachToTarget', { targetId: 'cut' }, refusal);
  return book.row;
}

const g = {
  attached: false,
  metadataOriginOnly: false,
  fullURL: false,
  failedUrlExposed: false,
  failedUrlHidden: true,
  captureRefused: true,
  pageEventsRedacted: true,
  preEnabledEventsWithheld: true,
  persistentEventsWithheld: true,
};
const row = (guarded = g) => ({
  id: 'C8.protected-error-page',
  control: 'pass',
  guarded: 'fail',
  live: 'pass',
  observations: { guarded },
  why: 'attached: got false, want true; metadataOriginOnly: got false, want true',
});

test('retired recovery can omit the sealed metadata on a witnessed cut, not on a leak or an unmeasured read', () => {
  assert.match(known(row(), { seen: observed() }), /dropped same-tab recovery/);
  for (const [key, value] of Object.entries(g)) {
    assert.equal(known(row({ ...g, [key]: !value }), { seen: observed() }), null, key);
    const missing = { ...g };
    delete missing[key];
    assert.equal(known(row(missing), { seen: observed() }), null, key);
  }
  const seen = observed();
  seen.calls = seen.calls.filter(({ method }) => method !== 'Target.attachToTarget');
  assert.equal(known(row(), { seen }), null);
  assert.equal(
    known(
      { ...row(), why: row().why + '; failedUrlHidden: got false, want true' },
      { seen: observed() }
    ),
    null
  );
});
