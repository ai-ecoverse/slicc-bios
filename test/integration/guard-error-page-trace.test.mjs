import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import { archiveErrorPage, errorPageTrace, tracesErrorPage } from './guard-error-page-trace.mjs';

test('the linked fragment keeps only its failed diagnostics across immediate retries and workflow attempts, outside the flake verdict', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'guard-trace-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const row = { id: 'C8.protected-error-page.fragment', target: 'seven', variant: 'prompt' };
  const save = (attempt, retry, withheld, method) =>
    archiveErrorPage(
      'link',
      {
        ...row,
        observations: { guarded: { preEnabledEventsWithheld: withheld } },
      },
      { events: [{ method }] },
      { RUNNER_TEMP: temp, GITHUB_RUN_ATTEMPT: attempt, SLICC_TEST_RETRY: retry }
    );
  save('1', '', false, 'DOM.documentUpdated');
  save('1', '1', false, 'Runtime.executionContextsCleared');
  save('2', '', false, 'Log.entryAdded');
  save('2', '1', true, 'Page.frameNavigated');
  const dir = join(temp, 'slicc-flaky', 'failed');
  const kept = readdirSync(dir)
    .sort()
    .map((name) => {
      const { failed, attempt, trace } = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      assert.deepEqual(failed, []);
      return [name, attempt, trace.events[0].method];
    });
  assert.deepEqual(kept, [
    ['c8-fragment-1-initial.json', 1, 'DOM.documentUpdated'],
    ['c8-fragment-1-retry.json', 1, 'Runtime.executionContextsCleared'],
    ['c8-fragment-2-initial.json', 2, 'Log.entryAdded'],
  ]);
});

test('all error-page vectors, including both sticky and non-sticky fragments, select the trace', () => {
  assert.deepEqual(
    set.vectors.filter((v) => tracesErrorPage(v.id)).map((v) => v.id),
    set.vectors
      .filter(
        (v) => v.trigger.some((step) => step.errorPage) && v.id !== 'C8.protected-document-restore'
      )
      .map((v) => v.id)
  );
  assert.equal(tracesErrorPage('C8.protected-error-page-sticky.fragment'), true);
  assert.equal(tracesErrorPage('C8.protected-error-page.fragment'), true);
  assert.ok(!tracesErrorPage(undefined));
});

test('a row artifact identifies the explicitly attached client, both observer samples and the cut without payloads or raw identifiers', async () => {
  const frame = { id: 'private-tab', loaderId: 'private-loader', unreachableUrl: 'private-url' };
  const row = { evidence: { guarded: { errorPage: { errorCommit: { frame } } } } };
  const answer = Promise.resolve({ sessionId: 'private-client' });
  const client = { events: [], transportEvents: [], send: () => answer };
  let tree = Promise.resolve({ frameTree: { frame } });
  const trace = errorPageTrace(client, { send: () => tree });
  const event = (method, params, sessionId) => client.events.push({ method, params, sessionId });
  const sample = async (witness) => {
    assert.equal(trace.observer.send('Page.getFrameTree', {}, witness), tree);
    await tree;
    assert.equal(trace.observer.send('Runtime.enable', {}, witness), tree);
  };
  assert.deepEqual(trace.report({}), { sampled: false });
  event('Target.attachedToTarget', {
    sessionId: 'private-auto',
    targetInfo: { targetId: frame.id },
  });
  assert.equal(trace.guarded.send('Target.attachToTarget', { targetId: frame.id }), answer);
  await answer;
  event('Runtime.executionContextCreated', { secret: 'private-value' }, 'private-client');
  event('DOM.documentUpdated', {}, 'private-auto');
  event('Log.entryAdded', {}, 'other-target');
  await sample('private-reader');
  client.transportEvents.push(
    {
      clientIndex: 4,
      method: 'Page.frameNavigated',
      direction: 'in',
      target: frame.id,
      errorPage: true,
      sessionId: 'private-guardian',
    },
    {
      clientIndex: 4,
      method: 'Target.detachFromTarget',
      direction: 'out',
      sessionId: 'private-client',
    },
    { clientIndex: 4, method: 'Fetch.requestPaused', direction: 'in', sessionId: 'other-target' }
  );
  event('Target.detachedFromTarget', { sessionId: 'private-client', targetId: frame.id });
  event('Accessibility.nodesUpdated', { secret: 'private-value' }, 'private-client');
  await sample('private-reader');
  tree = Promise.resolve({ frameTree: { frame: { ...frame, loaderId: 'private-sticky' } } });
  await sample('private-second-reader');
  const report = trace.report(row);
  assert.equal(report.sampled, true);
  assert.doesNotMatch(JSON.stringify(report), /private|other-target/);
  const { measured, documents, events, wire } = report;
  assert.deepEqual(
    documents.map((d) => d.at),
    [4, 6]
  );
  assert.equal(documents[0].loader, report.firstLoader);
  assert.notEqual(documents[0].session, documents[1].session);
  assert.notEqual(documents[0].loader, documents[1].loader);
  assert.deepEqual(
    events.map((e) => [e.at, e.method]),
    [
      [0, 'Target.attachedToTarget'],
      [1, 'Runtime.executionContextCreated'],
      [2, 'DOM.documentUpdated'],
      [4, 'Target.detachedFromTarget'],
      [5, 'Accessibility.nodesUpdated'],
    ]
  );
  assert.equal(events[1].session, measured);
  assert.notEqual(events[2].session, measured);
  assert.equal(events[3].session, 'root');
  assert.equal(events[3].child, measured);
  assert.equal(events[4].session, measured);
  assert.deepEqual(
    wire.map((m) => [m.at, m.direction, m.method]),
    [
      [4, 'in', 'Page.frameNavigated'],
      [4, 'out', 'Target.detachFromTarget'],
    ]
  );
  assert.equal(wire[0].errorDocument, true);
  assert.notEqual(wire[0].session, measured);
  assert.equal(wire[1].session, measured);
});
