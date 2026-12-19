import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge } from '@ai-ecoverse/slicc-browsers/guard-driver.mjs';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import { known } from './guard-known.mjs';

const denied = 'slicc: refused: this page or frame is protected and cannot be read or controlled.';
const refusal = (method) => ({ method, sessionId: 's', refused: true, reason: denied });
const context = (...methods) => ({ seen: { exposed: [], calls: methods.map(refusal) } });
const failed = (id, guarded, why) => ({
  id,
  target: 'ordinary',
  variant: 'lagging',
  transport: 'devtools',
  control: 'pass',
  guarded: 'fail',
  live: 'pass',
  errors: [],
  observations: { guarded },
  why,
});

test('an ordinary iframe inside a protected page stays held on #2785 only with a denied child attach, not just a missing observation', () => {
  const g = {
    hostAttachRefused: true,
    attachRefused: true,
    attachSession: false,
    iframeRead: false,
    iframeListed: false,
    infoRead: false,
    eventsSeen: 'not-supported',
  };
  const row = failed(
    'C3.protected-parent-iframes',
    g,
    'iframeListed: got false, want true; infoRead: got false, want true; attachSession: got false, want true; attachRefused: got true, want false; iframeRead: got false, want true'
  );
  const seen = context('Target.attachToTarget');
  assert.match(known(row, seen), /issues\/2785/);
  assert.equal(known(row, context()), null);
  assert.equal(known({ ...row, errors: ['observer timed out'] }, seen), null);
  assert.equal(known({ ...row, live: 'incomplete' }, seen), null);
  assert.equal(known(row, { ...seen, listed: true }), null);
  for (const key of Object.keys(g)) {
    const missing = { ...g };
    delete missing[key];
    assert.equal(known({ ...row, observations: { guarded: missing } }, seen), null, key);
  }
  assert.equal(
    known({ ...row, observations: { guarded: { ...g, hostAttachRefused: false } } }, seen),
    null
  );
});

test('failed sealed-tree projection needs two actual refusals on the same session', () => {
  const row = failed(
    'C8.sealed-attach.trees',
    { live: true, frameTreeProjected: false, resourceTreeProjected: false },
    'frameTreeProjected: got false, want true; resourceTreeProjected: got false, want true'
  );
  const { seen } = context('Page.getFrameTree', 'Page.getResourceTree');
  assert.match(known(row, { seen }), /\(R2\)/);
  assert.equal(known(row, { seen: { ...seen, exposed: ['protected target'] } }), null);
  seen.calls[1].sessionId = 'elsewhere';
  assert.equal(known(row, { seen }), null);
  seen.calls[1] = { ...seen.calls[0], method: 'Page.getResourceTree', refused: false };
  assert.equal(known(row, { seen }), null);
});

test('a sealed-child probe stopped by an attach refusal is distinct from a child the guard exposed', () => {
  const row = {
    ...failed(
      'C8.sealed-attach.protected-child',
      { live: false, childHidden: false },
      'live: got false, want true; childHidden: got false, want true; not live'
    ),
    live: 'fail',
    errorLegs: ['guarded'],
    errors: [`sealedAttach: ${denied}`],
  };
  const seen = context('Target.attachToTarget');
  assert.match(known(row, seen), /\(R2\)/);
  assert.equal(known({ ...row, errors: [] }, seen), null);
  assert.equal(
    known({ ...row, observations: { guarded: { live: true, childHidden: false } } }, seen),
    null
  );
});

test('Back is a live guard row: an observed protected read or event is never retired', () => {
  const row = failed(
    'C8.history-lock.back',
    { live: true, passed: false },
    'passed: got false, want true'
  );
  assert.equal(known(row, context('Target.attachToTarget', 'Target.getTargetInfo')), null);
});

test('an ordinary grandchild under a protected frame is held only on the link route, behind the bundled CLI', () => {
  const id = 'C3.protected-parent-iframes.page';
  const vector = set.vectors.find((v) => v.id === id);
  const g = {
    ...vector.expected,
    targetInfo: false,
    targetListed: false,
    childAttachOrPageLock: false,
  };
  const why = judge(vector, 'guarded', g).mismatches.join('; ');
  const seen = context('Target.attachToTarget');
  const row = { ...failed(id, g, why), target: 'seven' };
  assert.match(known({ ...row, transport: 'link' }, seen), /bundled slicc CLI/);
  for (const transport of ['devtools', 'extension'])
    assert.equal(known({ ...row, transport }, seen), null, transport);
});
