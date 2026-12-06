import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { incompleteJarReads, traceJarReads } from './guard-jar-reads.mjs';

const { cookiePlantHandleApi: runner } = await import(
  new URL('cookie-plant.mjs', import.meta.resolve('@ai-ecoverse/slicc-browsers/guard-runner'))
);
const canary = { name: 'canary', domain: 'example.test', path: '/', value: 'private canary' };
const cookie = { ...canary, name: 'sample', value: 'private sample' };

async function sample(reader) {
  const start = Date.now();
  const handle = { reader, browserContextId: 'ctx', readerSession: 'session', canary };
  const { planted, jar, fixtureHits } = await runner.evidenceAfterTrigger({
    handle,
    cookie,
    url: 'https://example.test/sample',
    hrefHint: 'about:blank',
    startedAt: start,
    fixtureLog: async () => [{ time: start, url: 'https://example.test/control' }],
  });
  assert.equal(fixtureHits, 0);
  const audit = {
    planted,
    ...runner.jarAuditFields(handle, jar),
    pathStartedAt: start,
    pathElapsedMs: Date.now() - start,
    ...(planted === 'incomplete' ? { incomplete: 'protected plant evidence incomplete' } : {}),
  };
  return {
    id: 'C10.cookie-plant',
    notes: [`guarded cookie-plant.binaryLf: ${JSON.stringify(audit)}`],
  };
}

test('a jar reply after the runner stopped measuring gets a receipt, not a new observation', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 });
  const late = Promise.withResolvers();
  const reads = [];
  const reader = traceJarReads({ send: () => late.promise }, reads);
  const sampling = sample(reader);
  await setImmediate();
  assert.deepEqual(reads, [{ method: 'Storage.getCookies', sentAt: 100, outcome: 'pending' }]);
  t.mock.timers.tick(1500);
  const row = await sampling;
  const original = structuredClone(row);
  const [report] = incompleteJarReads(row, reads);
  assert.equal(report.reason, 'no usable jar view');
  assert.equal(report.reads[0].outcome, 'pending');
  t.mock.timers.tick(10);
  late.resolve({ cookies: [cookie, canary] });
  await setImmediate();
  const observed = incompleteJarReads(row, reads);
  assert.deepEqual(observed, [
    {
      side: 'guarded',
      attempt: 'binaryLf',
      reason: 'no usable jar view',
      via: null,
      start: 100,
      end: 1600,
      reads: [{ method: 'Storage.getCookies', sentAt: 100, settledAt: 1610, outcome: 'view' }],
    },
  ]);
  assert.deepEqual(row, original);
  assert.doesNotMatch(JSON.stringify(observed), /private/);
  const inTime = await sample(reader);
  assert.match(inTime.notes[0], /"planted":true/);
  assert.deepEqual(incompleteJarReads(inTime, reads), []);
  assert.equal(reads.length, 2);
  assert.deepEqual(incompleteJarReads(row, reads), observed);
});

test('unavailable methods and a returned view missing its canary are different receipts', async () => {
  const reads = [];
  const reader = traceJarReads(
    {
      async send(method) {
        if (method === 'Network.getCookies') return {};
        throw new Error('private failure detail');
      },
    },
    reads
  );
  const row = await sample(reader);
  const [report] = incompleteJarReads(row, reads);
  assert.equal(report.reason, 'no usable jar view');
  assert.deepEqual(
    report.reads.map(({ method, outcome }) => [method, outcome]),
    [
      ['Storage.getCookies', 'rejected'],
      ['Network.getAllCookies', 'rejected'],
      ['Network.getCookies', 'no cookie array'],
    ]
  );
  assert.doesNotMatch(JSON.stringify(report), /private/);
  const otherReads = [];
  const noCanary = await sample(traceJarReads({ send: async () => ({ cookies: [] }) }, otherReads));
  const [absent] = incompleteJarReads(noCanary, otherReads);
  assert.equal(absent.reason, 'canary absent from the returned view');
  assert.equal(absent.via, 'Storage.getCookies');
  assert.deepEqual(
    absent.reads.map(({ outcome }) => outcome),
    ['view']
  );
});
