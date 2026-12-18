import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApprovals } from '../../src/seed/approvals.js';
import {
  ask,
  expire,
  kernelOf,
  listing,
  lone,
  never,
  proc,
  row,
  UNSEEN,
  until,
} from './approvals-survivors-fixture.mjs';

function gated() {
  let answer;
  const answered = new Promise((resolve) => {
    answer = resolve;
  });
  return { answer: () => answer(), answered };
}

const copies = (rows) => rows.map((entry) => ({ ...entry }));

const passwd = 'root:x:0:0::/root:/bin/sh\nsvc:x:1001:1001::/home/svc:/bin/sh\n';

function rejectsOnce(rows) {
  let calls = 0;
  return () => ({
    ps: () => {
      calls += 1;
      if (calls === 1) return never;
      if (calls === 2) return Promise.reject(new Error('ps failed'));
      return Promise.resolve(copies(rows));
    },
  });
}

for (const [hang, procsOf] of [
  [
    'answer ps()',
    (gate, rows) => () => ({
      ps: () => gate.answered.then(() => rows.map((entry) => ({ ...entry }))),
    }),
  ],
  ['connect', (gate, rows) => () => gate.answered.then(() => listing(rows))],
]) {
  test(`a run whose kernel client doesn't ${hang} still ends and sends its end notice, and its survivors fill in once the client answers`, async () => {
    const told = [];
    const kernel = kernelOf(90);
    const rows = [];
    const gate = gated();
    const approvals = createApprovals({
      channel: lone(),
      kernel: () => kernel,
      procs: procsOf(gate, rows),
      pollMs: 5,
      lick: async (notice) => {
        told.push(notice);
      },
    });
    approvals.own();
    const id = await expire(approvals, ask(`sudo-survivors-hung-${hang.split(' ')[0]}`));
    await approvals.port.run(id);
    await until(() => row(approvals, id)?.run?.state === 'running', 'the run');
    rows.push(proc(91, 90, `sudo-run:${id}`));
    kernel.finish({ status: 0 });
    await until(
      () => row(approvals, id)?.run?.state === 'done',
      () =>
        `the run to end while its kernel client doesn't ${hang}, saw ${JSON.stringify(row(approvals, id)?.run)}`
    );
    assert.equal(row(approvals, id).run.status, 0);
    assert.equal(row(approvals, id).run.survivors, undefined);
    await until(() => told.some((notice) => notice.phase === 'end'), 'the end notice');
    assert.equal(told.find((notice) => notice.phase === 'end').survivors, undefined);
    gate.answer();
    await until(
      () => row(approvals, id)?.run?.survivors?.join() === '91',
      'the survivor once the client answers'
    );
    assert.equal(row(approvals, id).run.state, 'done');
    assert.equal(told.filter((notice) => notice.phase === 'end').length, 1);
    rows.length = 0;
    await until(() => row(approvals, id)?.run?.survivors === undefined, 'the survivor to clear');
    assert.equal(row(approvals, id).run.state, 'done');
  });
}

for (const [miss, target, uid, procsOf] of [
  ['ps() rejects', 'root', 0, rejectsOnce],
  [
    'the client fails to connect',
    'root',
    0,
    (rows) => {
      let calls = 0;
      return () => {
        calls += 1;
        if (calls === 1) return never;
        if (calls === 2) return Promise.reject(new Error('connect failed'));
        return listing(rows);
      };
    },
  ],
  [
    "/etc/passwd can't be read",
    'svc',
    1001,
    (rows) => {
      let calls = 0;
      let reads = 0;
      return () => ({
        ps: () => {
          calls += 1;
          return calls === 1 ? never : Promise.resolve(copies(rows));
        },
        fs: {
          readText: async () => {
            reads += 1;
            if (reads === 1) throw new Error('EIO');
            return passwd;
          },
        },
      });
    },
  ],
]) {
  test(`after a timed-out lookup, survivors fill in when ${miss} once and then the list answers`, async () => {
    const kernel = kernelOf(130);
    const rows = [];
    const approvals = createApprovals({
      channel: lone(),
      kernel: () => kernel,
      procs: procsOf(rows),
      pollMs: 5,
      lick: async () => {},
    });
    approvals.own();
    const name = miss.replace(/\W+/g, '-').replace(/^-|-$/g, '');
    const id = await expire(approvals, { ...ask(`sudo-survivors-miss-${name}`), target });
    await approvals.port.run(id);
    await until(() => row(approvals, id)?.run?.state === 'running', 'the run');
    rows.push(proc(131, 130, `sudo-run:${id}`, uid));
    kernel.finish({ status: 0 });
    await until(
      () => row(approvals, id)?.run?.survivors?.join() === '131',
      () => `the survivor after ${miss} once, saw ${JSON.stringify(row(approvals, id)?.run)}`
    );
    assert.equal(row(approvals, id).run.state, 'done');
    rows.length = 0;
    await until(() => row(approvals, id)?.run?.survivors === undefined, 'the survivor to clear');
    assert.equal(row(approvals, id).run.state, 'done');
  });
}

for (const [outcome, state, end] of [
  ['fails', 'failed', (approvals, id, kernel) => kernel.fail(new Error('the kernel lost the run'))],
  [
    'was stopped',
    'stopped',
    async (approvals, id, kernel) => {
      await approvals.port.stopRun(id);
      kernel.finish({ status: 143, signal: 'SIGTERM' });
    },
  ],
]) {
  test(`after a timed-out lookup for a run that ${outcome}, survivors fill in when ps() rejects once and then the list answers`, async () => {
    const kernel = kernelOf(140);
    const rows = [];
    const approvals = createApprovals({
      channel: lone(),
      kernel: () => kernel,
      procs: rejectsOnce(rows),
      pollMs: 5,
      lick: async () => {},
    });
    approvals.own();
    const id = await expire(approvals, ask(`sudo-survivors-miss-${state}`));
    await approvals.port.run(id);
    await until(() => row(approvals, id)?.run?.state === 'running', 'the run');
    rows.push(proc(141, 141, `sudo-run:${id}`));
    await end(approvals, id, kernel);
    await until(
      () => row(approvals, id)?.run?.survivors?.join() === '141',
      () => `the survivor after ps() rejects once, saw ${JSON.stringify(row(approvals, id)?.run)}`
    );
    assert.equal(row(approvals, id).run.state, state);
    rows.length = 0;
    await until(() => row(approvals, id)?.run?.survivors === undefined, 'the survivor to clear');
    assert.equal(row(approvals, id).run.state, state);
  });
}

test("a run whose leader fails while its kernel client doesn't answer ps() still fails, and its survivors fill in once the client answers", async () => {
  const kernel = kernelOf(120);
  const rows = [];
  const gate = gated();
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => kernel,
    procs: () => ({ ps: () => gate.answered.then(() => rows.map((entry) => ({ ...entry }))) }),
    pollMs: 5,
    lick: async () => {},
  });
  approvals.own();
  const id = await expire(approvals, ask('sudo-survivors-hung-failed'));
  await approvals.port.run(id);
  await until(() => row(approvals, id)?.run?.state === 'running', 'the run');
  rows.push(proc(121, 120, `sudo-run:${id}`));
  kernel.fail(new Error('the kernel lost the run'));
  await until(
    () => row(approvals, id)?.run?.state === 'failed',
    () =>
      `the run to fail while its kernel client doesn't answer ps(), saw ${JSON.stringify(row(approvals, id)?.run)}`
  );
  assert.equal(row(approvals, id).run.error, 'the kernel lost the run');
  assert.equal(row(approvals, id).run.survivors, undefined);
  gate.answer();
  await until(
    () => row(approvals, id)?.run?.survivors?.join() === '121',
    'the survivor once the client answers'
  );
  assert.equal(row(approvals, id).run.state, 'failed');
  rows.length = 0;
  await until(() => row(approvals, id)?.run?.survivors === undefined, 'the survivor to clear');
  assert.equal(row(approvals, id).run.state, 'failed');
});

test("a stopped run whose leader exits while its kernel client doesn't answer ps() reports its survivors once the client answers", async () => {
  const kernel = kernelOf(110);
  const rows = [];
  const gate = gated();
  let asked = 0;
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => kernel,
    procs: () => ({
      ps: () => {
        asked += 1;
        return gate.answered.then(() => rows.map((entry) => ({ ...entry })));
      },
    }),
    pollMs: 5,
    lick: async () => {},
  });
  approvals.own();
  const id = await expire(approvals, ask('sudo-survivors-hung-stopped'));
  await approvals.port.run(id);
  await until(() => row(approvals, id)?.run?.state === 'running', 'the run');
  await approvals.port.stopRun(id);
  assert.equal(row(approvals, id).run.state, 'stopped');
  rows.push(proc(111, 111, `sudo-run:${id}`));
  kernel.finish({ status: 143, signal: 'SIGTERM' });
  await until(
    () => asked >= 2,
    () => `the lookup to give up and the check to ask again, saw ${asked} ps() calls`
  );
  gate.answer();
  await until(
    () => row(approvals, id)?.run?.survivors?.join() === '111',
    () => `the survivor once the client answers, saw ${JSON.stringify(row(approvals, id)?.run)}`
  );
  assert.equal(row(approvals, id).run.state, 'stopped');
  rows.length = 0;
  await until(() => row(approvals, id)?.run?.survivors === undefined, 'the survivor to clear');
  assert.equal(row(approvals, id).run.state, 'stopped');
});

test('Stop on survivors says the process list is unavailable when the read before a kill fails, and kills no pid it could not read', async () => {
  const kernel = kernelOf(100);
  const tagged = [];
  let reads = 0;
  let failFrom = Number.POSITIVE_INFINITY;
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => kernel,
    procs: () => ({
      ps: async () => {
        reads += 1;
        if (reads >= failFrom) throw new Error('kernel gone');
        return tagged.map((entry) => ({ ...entry }));
      },
    }),
    pollMs: 60_000,
    lick: async () => {},
  });
  approvals.own();
  const id = await expire(approvals, ask('sudo-survivors-unread'));
  await approvals.port.run(id);
  await until(() => row(approvals, id)?.run?.state === 'running', 'the run');
  tagged.push(proc(101, 101, `sudo-run:${id}`), proc(102, 102, `sudo-run:${id}`));
  kernel.finish({ status: 0 });
  await until(() => row(approvals, id)?.run?.survivors?.join() === '101,102', 'the survivors');
  failFrom = reads + 3;
  await assert.rejects(approvals.port.stopRun(id), { message: UNSEEN });
  assert.deepEqual(kernel.kills, [['kill', '-TERM', '101']]);
  assert.deepEqual(row(approvals, id).run.survivors, [101, 102]);
});
