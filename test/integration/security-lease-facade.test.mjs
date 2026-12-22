import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONTROL, linkFacade, permitted, record } from '../../src/seed/facade.js';
import { facadeLeases } from '../../src/seed/lease-facade.js';
import { leaseRequests } from '../../src/seed/lease-job.js';

const stamp = { users: 'enforce', user: 'alice', uid: 1010, groups: [27] };
const other = { ...stamp, user: 'bob', uid: 1011 };
const pin = 'ab'.repeat(32);
const jobPin = 'cd'.repeat(32);
const start = { op: 'start', allow: 'https://example.test', for: '2m' };
const success = (stdout = '') => ({ opened: { status: 0, stdout, stderr: '' } });
const signal = new AbortController().signal;

function connect(leases) {
  const hook = linkFacade({ check: (s) => permitted(s, 27), leases });
  return (open, caller = stamp, extra = {}) => {
    const conn = hook(caller);
    const done = Promise.withResolvers();
    conn.onmessage = (bytes) => {
      assert.equal(bytes[0], CONTROL);
      done.resolve(JSON.parse(new TextDecoder().decode(bytes.slice(5))));
    };
    conn.send(
      record(CONTROL, JSON.stringify({ v: 1, ...extra, open: { kind: 'lease', ...open } }))
    );
    return done.promise;
  };
}

function service(wizard = true) {
  const calls = [];
  let text = 'Synthetic invoice\n';
  let closed = 0;
  const make = () =>
    leaseRequests({
      hub: () => 'https://tray.example.test',
      wizard,
      module: { attachKernel: () => ({ fs: { readFile: () => new Uint8Array(1) }, close() {} }) },
      kernel: () => ({ connect() {} }),
      makeCertificate: () => ({ getFingerprints: () => [{ algorithm: 'sha-256', value: jobPin }] }),
      boot: () => ({
        client: {
          run: (args) => {
            calls.push(args);
            return { status: 0, stdout: args[1] === 'lease' ? 'Lease: h\n' : text, stderr: '' };
          },
        },
        close() {
          closed++;
        },
        on: () => () => {},
        status: () => ({ attached: false, pending: null, active: null }),
        pair: (broker) => {
          assert.equal(broker, pin);
          return { pairing: () => ({ joinUrl: 'https://tray.example.test/join/fixture' }) };
        },
      }),
    });
  return {
    make,
    calls,
    closed: () => closed,
    large: () => {
      text = 'x'.repeat(65536);
    },
  };
}

test('facade requester uses the existing holder and only emits scoped argv; the pairing reply is for the native wizard', {
  timeout: 15000,
}, async () => {
  const s = service();
  const call = connect(facadeLeases(s.make));
  assert.deepEqual(await call({ op: 'status' }), success('{"job":"none"}\n'));
  assert.match((await call({ op: 'pair', broker: pin })).reset, /^ENOENT:/);
  assert.match((await call(start)).opened.stdout, /Lease: h\n/);
  assert.deepEqual(s.calls, [
    ['playwright-cli', 'lease', 'request', '--allow', start.allow, '--for', '2m'],
  ]);
  assert.match((await call(start)).reset, /^EBUSY:/);
  assert.deepEqual(
    await call({ op: 'pair', broker: pin }),
    success(`slicc-pair-v1:${jobPin}:https://tray.example.test/join/fixture\n`)
  );
  assert.match((await call({ op: 'status' })).opened.stdout, /"paired":true/);
  for (const op of ['goto', 'snapshot']) {
    assert.deepEqual(
      await call({ op, handle: 'h', ...(op === 'goto' ? { url: start.allow } : {}) }),
      success('Synthetic invoice\n')
    );
  }
  assert.deepEqual(s.calls.slice(1), [
    ['playwright-cli', '--lease', 'h', 'goto', start.allow],
    ['playwright-cli', '--lease', 'h', 'snapshot'],
  ]);
  assert.deepEqual(await call({ op: 'status' }, other), success('{"job":"none"}\n'));
  for (const open of [{ op: 'stop' }, { op: 'snapshot', handle: 'h' }, { op: 'pair', broker: pin }])
    assert.match((await call(open, other)).reset, /^EACCES:/);
  assert.match((await call(start, other)).reset, /^EBUSY:/);
  s.large();
  assert.match((await call({ op: 'snapshot', handle: 'h' })).reset, /^EOVERFLOW:/);
  assert.deepEqual(await call({ op: 'stop' }), success());
  assert.equal(s.closed(), 1);
  assert.match((await call(start, other)).opened.stdout, /Lease: h/);
});

test('the facade refuses before dispatch: permissions, unknown verbs, extra fields and malformed operands', {
  timeout: 15000,
}, async () => {
  const call = connect(facadeLeases(() => assert.fail('created a job for a refused opener')));
  for (const open of [
    { op: 'grant' },
    { op: 'review' },
    { op: 'revoke' },
    { op: 'run', args: [] },
    { op: 'stop', uid: 0 },
    { op: 'goto', handle: 'h', url: 'file:///x' },
    { op: 'snapshot', handle: '--raw', args: [] },
    { ...start, for: '' },
    { op: 'pair', broker: 'short' },
  ])
    assert.match((await call(open)).reset, /^EINVAL:/);
  for (const who of [
    { ...stamp, users: 'off' },
    { ...stamp, groups: [] },
    { ...stamp, uid: -1 },
  ])
    assert.match((await call(start, who)).reset, /^EACCES:/);
  assert.match((await call(start, stamp, { join: 'do-not-route' })).reset, /^EINVAL:/);
  assert.match((await connect(null)(start)).reset, /^EOPNOTSUPP:/);
});

test('the embedder command keeps its existing separate review instructions and pairing format', async () => {
  const { handlers } = service(false).make();
  const review = await handlers['lease.start']({ options: start, signal });
  assert.match(review, /give it to SLICC: lease pair/);
  const pair = await handlers['lease.pair']({ options: { broker: pin }, signal });
  assert.match(pair, /^Join URL .*: https:\/\/tray\.example\.test\/join\/fixture\n$/);
  handlers['lease.stop']();
});

test('an outstanding or withdrawn start never lets another caller adopt the job', async () => {
  const ready = Promise.withResolvers();
  const cut = new AbortController();
  let closed = 0;
  const run = facadeLeases(() => ({
    handlers: { 'lease.start': () => ready.promise },
    close: () => closed++,
  }));
  const open = { kind: 'lease', ...start };
  const pending = run(open, stamp, cut.signal);
  await assert.rejects(run(open, other, signal), { code: 'EBUSY' });
  cut.abort();
  ready.resolve('started');
  await assert.rejects(pending, { code: 'ECONNRESET' });
  assert.equal(closed, 1);
  await assert.rejects(run(open, stamp, cut.signal), { code: 'ECONNRESET' });
  assert.equal((await run(open, other, signal)).stdout, 'started');
});
