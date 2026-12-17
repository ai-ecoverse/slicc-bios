import assert from 'node:assert/strict';
import { test } from 'node:test';
import { biosApprovalId, SUDO_RUN_PROTOCOL } from '../../src/seed/approvals.js';
import { ask, broke, owner, quiet, row, warnings, watched } from './access-subscribers-fixture.mjs';
import { eventually } from './bios.mjs';

const UNSHOWN_RUN = "A panel failed to show this run, so SLICC didn't start it.";

function sudoKernel() {
  const calls = { sudoRun: [] };
  return {
    calls,
    protocol: SUDO_RUN_PROTOCOL,
    async sudoRun(replay, options) {
      calls.sudoRun.push({ replay, options });
      return { pid: 41, pgid: 41, ended: new Promise(() => {}) };
    },
    run: async () => ({ status: 0, stdout: '', stderr: '' }),
  };
}

const endedOn = (channel, id) =>
  channel.posted.filter((message) => message.ended?.id === id).map(({ ended }) => ended.reason);

async function timedOut(approvals, name) {
  const id = biosApprovalId(name);
  const expiry = new AbortController();
  const answer = watched(approvals.approve(ask(name), { signal: expiry.signal }));
  expiry.abort('expired');
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.equal(row(approvals.port.history(), id).runnable, true);
  return id;
}

test('an approvals subscriber that throws on a new sudo request, registered before a healthy one, shows the healthy one the request, and the request is withdrawn and refused, as it was refused when the error reached it', async (t) => {
  const warned = quiet(t);
  const { approvals, channel } = owner();
  const id = biosApprovalId('sudo-shown');
  const seen = [];
  const ended = [];
  approvals.port.on('approvals', broke);
  approvals.port.on('approvals', (list) => seen.push(list.map((item) => item.id)));
  approvals.port.on('ended', (event) => ended.push(event));
  const answer = watched(approvals.approve(ask('sudo-shown')));
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.deepEqual(seen, [[id], [], []]);
  assert.deepEqual(ended, [{ id, reason: 'withdrawn' }]);
  assert.equal(row(approvals.port.history(), id).state, 'withdrawn');
  assert.deepEqual(endedOn(channel, id), ['withdrawn']);
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test('a sudo request a subscriber approves while it is being shown, with a later subscriber failing to show it, is withdrawn and refused: the failed publication wins over the decision', async (t) => {
  const warned = quiet(t);
  const { approvals, channel } = owner();
  const id = biosApprovalId('sudo-raced');
  approvals.port.on('history', (records) => {
    if (row(records, id)?.state === 'pending') void approvals.port.decide(id, 'once');
  });
  approvals.port.on('approvals', (list) => {
    if (list.some((item) => item.id === id)) broke();
  });
  const answer = watched(approvals.approve(ask('sudo-raced')));
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.equal(row(approvals.port.history(), id).state, 'withdrawn');
  assert.deepEqual(endedOn(channel, id), ['withdrawn']);
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test('a sudo request a subscriber approves while it is being shown, with every subscriber showing it, is approved once it has been shown', async () => {
  const { approvals } = owner();
  const id = biosApprovalId('sudo-early');
  const states = [];
  approvals.port.on('history', (records) => {
    const state = row(records, id)?.state;
    states.push(state);
    if (state === 'pending') void approvals.port.decide(id, 'once');
  });
  const answer = watched(approvals.approve(ask('sudo-early')));
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'once' }));
  assert.deepEqual(states, ['pending', 'approved']);
});

test('a sudo request a subscriber approves while it is being shown, and whose program withdraws it in the same moment, is withdrawn and refused', async () => {
  const { approvals } = owner();
  const id = biosApprovalId('sudo-gone');
  const leaving = new AbortController();
  approvals.port.on('history', (records) => {
    if (row(records, id)?.state !== 'pending') return;
    void approvals.port.decide(id, 'once');
    leaving.abort('withdrawn');
  });
  const answer = watched(approvals.approve(ask('sudo-gone'), { signal: leaving.signal }));
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.equal(row(approvals.port.history(), id).state, 'withdrawn');
});

test("a history subscriber that throws on the owner's approval of a sudo request, registered before a healthy one, leaves decide() answering, and the request is withdrawn and refused rather than approved", async (t) => {
  const warned = quiet(t);
  const { approvals, channel } = owner();
  const id = biosApprovalId('sudo-approved');
  const states = [];
  const ended = [];
  approvals.port.on('history', (records) => {
    if (row(records, id)?.state === 'approved') broke();
  });
  approvals.port.on('history', (records) => states.push(row(records, id)?.state));
  approvals.port.on('ended', (event) => ended.push(event));
  const answer = watched(approvals.approve(ask('sudo-approved')));
  await approvals.port.decide(id, 'once');
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.deepEqual(states, ['pending', 'approved', 'withdrawn']);
  assert.deepEqual(ended, [{ id, reason: 'withdrawn' }]);
  assert.deepEqual(endedOn(channel, id), ['withdrawn']);
  assert.deepEqual(approvals.port.list(), []);
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test("a history subscriber that throws on the owner's denial of a sudo request, registered before a healthy one, leaves decide() answering and the request refused, and the healthy one sees the denial", async (t) => {
  const warned = quiet(t);
  const { approvals } = owner();
  const id = biosApprovalId('sudo-denied');
  const states = [];
  approvals.port.on('history', (records) => {
    if (row(records, id)?.state === 'rejected') broke();
  });
  approvals.port.on('history', (records) => states.push(row(records, id)?.state));
  const answer = watched(approvals.approve(ask('sudo-denied')));
  await approvals.port.decide(id, 'deny');
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.deepEqual(states, ['pending', 'rejected']);
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test("with every approvals subscriber healthy, the owner's approval of a sudo request grants it once", async () => {
  const { approvals } = owner();
  const id = biosApprovalId('sudo-healthy');
  const states = [];
  approvals.port.on('history', (records) => states.push(row(records, id)?.state));
  const answer = watched(approvals.approve(ask('sudo-healthy')));
  await approvals.port.decide(id, 'once');
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'once' }));
  assert.deepEqual(states, ['pending', 'approved']);
});

test('an ended subscriber that throws when a sudo request expires, registered before a healthy one, leaves the healthy one and the other tabs hearing that it expired', async (t) => {
  const warned = quiet(t);
  const { approvals, channel } = owner();
  const id = biosApprovalId('sudo-expired');
  const ended = [];
  approvals.port.on('ended', broke);
  approvals.port.on('ended', (event) => ended.push(event));
  const expiry = new AbortController();
  const answer = watched(approvals.approve(ask('sudo-expired'), { signal: expiry.signal }));
  expiry.abort('expired');
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.deepEqual(ended, [{ id, reason: 'expired' }]);
  assert.deepEqual(endedOn(channel, id), ['expired']);
  assert.equal(row(approvals.port.history(), id).state, 'unanswered');
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test("a history subscriber that throws when Run now starts a timed-out sudo request keeps the command from running: the run fails, saying why, and the kernel's sudoRun is never called", async (t) => {
  const warned = quiet(t);
  const kernel = sudoKernel();
  const { approvals } = owner(kernel);
  const id = await timedOut(approvals, 'sudo-run');
  const runs = [];
  approvals.port.on('history', (records) => {
    if (row(records, id)?.run?.state === 'starting') broke();
  });
  approvals.port.on('history', (records) => runs.push(row(records, id)?.run?.state));
  const ran = watched(approvals.port.run(id));
  await eventually(() => assert.deepEqual(ran, { state: 'rejected', error: UNSHOWN_RUN }));
  assert.deepEqual(kernel.calls.sudoRun, []);
  assert.deepEqual(runs, ['starting', 'failed']);
  assert.equal(row(approvals.port.history(), id).run.error, UNSHOWN_RUN);
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test('with every history subscriber healthy, Run now of a timed-out sudo request runs it in the kernel', async () => {
  const kernel = sudoKernel();
  const { approvals } = owner(kernel);
  const id = await timedOut(approvals, 'sudo-ran');
  await approvals.port.run(id);
  assert.equal(kernel.calls.sudoRun.length, 1);
  assert.equal(row(approvals.port.history(), id).run.state, 'running');
});
