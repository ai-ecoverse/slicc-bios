import assert from 'node:assert/strict';
import { test } from 'node:test';
import { persistentKeys } from '@ai-ecoverse/slicc-browsers/guard-driver.mjs';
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

test('an unsent isolated world is incomplete, not a successful refusal', () => {
  const item = {
    id: 'E7.isolated-foreign.script',
    control: 'pass',
    guarded: 'incomplete',
    live: 'pass',
    errors: [],
    ran: { foreign: 'control-only' },
    incomplete: ['guarded foreign: not sent, tree was refused'],
    observations: { guarded: { noContext: 'incomplete', foreign: 'incomplete', world: false } },
  };
  const seen = observed();
  assert.equal(known(item, { seen }), null);
  seen.calls.push({ method: 'Page.getFrameTree', refused: true });
  assert.match(known(item, { seen }), /Not sent, not refused/);
  assert.equal(item.guarded, 'incomplete');
  assert.equal(
    known(
      { ...item, observations: { guarded: { ...item.observations.guarded, world: true } } },
      { seen }
    ),
    null
  );
  seen.forwarded = ['Page.createIsolatedWorld'];
  assert.equal(known(item, { seen }), null);
});

test('sticky recovery may refuse to close the cut target but not a different one', () => {
  const guarded = {
    ...g,
    stickyError: true,
    restored: true,
    evaluateRefused: true,
    attachRefused: true,
    closeRefused: true,
  };
  const sticky = {
    ...row(guarded),
    id: 'C8.protected-error-page-sticky',
    why: 'closeRefused: got true, want false; attachRefused: got true, want false; metadataOriginOnly: got false, want true',
  };
  const seen = observed();
  assert.equal(known(sticky, { seen }), null);
  seen.calls.push({ method: 'Target.closeTarget', targetId: 'cut', refused: true, about: [] });
  assert.match(known(sticky, { seen }), /dropped same-tab recovery/);
  seen.calls.at(-1).targetId = 'other';
  assert.equal(known(sticky, { seen }), null);
});

test('an optional persistent event observation on link requires a witnessed refusal for every subscription', () => {
  const item = {
    ...row({ ...g, persistentEventsWithheld: 'not-supported' }),
    transport: 'link',
    notes: persistentKeys.map((k) => 'guarded not-supported-while-locked:' + k),
  };
  const seen = observed();
  assert.equal(known(item, { seen }), null);
  for (const k of persistentKeys)
    seen.calls.push({
      method: k === 'Runtime.addBinding' ? k : k + '.enable',
      refused: true,
      about: [],
    });
  assert.match(known(item, { seen }), /dropped same-tab recovery/);
  assert.equal(known({ ...item, notes: item.notes.slice(1) }, { seen }), null);
  seen.calls.at(-1).refused = false;
  assert.equal(known(item, { seen }), null);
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
