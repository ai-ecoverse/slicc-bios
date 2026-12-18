import assert from 'node:assert/strict';
import { test } from 'node:test';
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

test('a mixed-page known entry needs a denied child attach, not just a missing observation', () => {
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
  assert.match(known(row, seen), /thr_38rp6ph6w4/);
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
  assert.match(known(row, { seen }), /stacked PR/);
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
  assert.match(known(row, seen), /stacked PR/);
  assert.equal(known({ ...row, errors: [] }, seen), null);
  assert.equal(
    known({ ...row, observations: { guarded: { live: true, childHidden: false } } }, seen),
    null
  );
});

test('retiring protected Back recovery never forgives a disclosed event or successful protected read', () => {
  const h = {
    targetId: 't',
    sessionId: 's',
    commit: { loaderId: 'l' },
    locks: { afterCommit: { loaderId: 'l', state: 'policy-refusal' } },
    failures: [
      {
        kind: 'event',
        cause: 'measured-content',
        sessionId: 's',
        method: 'Runtime.executionContextsCleared',
      },
    ],
  };
  const row = {
    ...failed(
      'C8.history-lock.back',
      { live: true, passed: false },
      'passed: got false, want true'
    ),
    evidence: { guarded: { history: h } },
  };
  const ctx = context('Target.getTargetInfo', 'Target.attachToTarget');
  for (const c of ctx.seen.calls) c.targetId = 't';
  assert.match(known(row, ctx), /2690/);
  h.failures[0].method = 'Runtime.consoleAPICalled';
  assert.equal(known(row, ctx), null);
  h.failures = [];
  h.locks.afterCommit.state = 'answered';
  assert.equal(known(row, ctx), null);
});
