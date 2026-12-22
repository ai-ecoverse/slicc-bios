import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import {
  biosApprovalId,
  createApprovals,
  hostApprovals,
  kernelGate,
  RUN_REASONS,
  runnable,
  SUDO_RUN_PROTOCOL,
} from '../../src/seed/approvals.js';
import { memory } from './access-subscribers-fixture.mjs';
import {
  agentReq,
  CHAIN,
  FILE,
  lone,
  ROUTE,
  timedOut,
  turn,
} from './approvals-run-now-fixture.mjs';
import { eventually } from './bios.mjs';
import { machine } from './guest-sudo-fixture.mjs';

function replaying(marks) {
  const calls = [];
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async (replay) => {
        calls.push(structuredClone(replay));
        const pid = 60 + calls.length;
        return { pid, pgid: pid, ended: Promise.resolve({ status: 0 }) };
      },
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    lick: async () => {},
    marks,
  });
  approvals.own();
  return { approvals, calls };
}

async function ranLate(approvals, req) {
  const { id, record } = await timedOut(approvals, req);
  assert.equal(record().runnable, true);
  await approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'done'; i += 1) await turn();
  assert.equal(record().run.state, 'done');
}

test('Run now refuses a request without a mark once the agent marks its runs, says why, and starts nothing; a marked one still runs', async () => {
  let marks = false;
  const { approvals, calls } = replaying(() => marks);
  const { id, record } = await timedOut(approvals, agentReq());
  assert.equal(record().runnable, true);
  marks = true;
  const reason =
    "SLICC can't tell which program asked, so it must be asked again. If it was a scheduled job from before the agent's update, its cone must set the job up again first.";
  assert.deepEqual(record().runnable, { reason });
  await assert.rejects(approvals.port.run(id), { message: reason });
  assert.deepEqual(calls, []);
  const { tag } = agentReq();
  for (const mark of ['slicc-clean:7f0c', 'slicc-taint:guest-1'])
    await ranLate(approvals, agentReq({ id: `sudo-${mark}`, tags: [tag, mark] }));
  assert.equal(calls.length, 2);
});

test('Run now makes the folder for the output with the marks of the run that asked', async (t) => {
  const box = await machine(t);
  await box.kernel.writeFile(
    '/node_modules/folders/package.json',
    JSON.stringify({ slicc: { commands: { mkdir: { abi: 'js', module: 'mkdir.mjs' } } } })
  );
  await box.kernel.writeFile(
    '/node_modules/folders/mkdir.mjs',
    `export default async function (ctx) { await ctx.sudo(['hello']); return 0; }`
  );
  const asked = [];
  const sudo = async (req) => {
    asked.push(req);
    return 'deny';
  };
  await box.page(memory(), null, { sudo });
  const approvals = hostApprovals({
    channel: lone(),
    kernel: () => box.kernel,
    attach: attachKernel,
    deliver: async () => ({ delivered: true }),
  });
  approvals.own();
  const cone = await box.agentOf('cone');
  await cone.fs.mkdir('/home/cone/.slicc/sudo-runs', { recursive: true });
  for (const mark of ['slicc-clean:7f0c', 'slicc-taint:guest-1']) {
    await cone.run(['sudo', 'hello'], { cwd: '/', tag: mark });
    const { id, record } = await timedOut(approvals, asked.pop());
    await approvals.port.run(id);
    const { user, tags } = asked.pop();
    assert.deepEqual([user, tags], ['cone', [agentReq().tag, mark]]);
    await eventually(() => assert.equal(record().run.state, 'done', record().run.error));
    assert.equal(record().run.status, 0);
  }
});

test('runnable is true only for a timed-out agent sudo with a replay the kernel can re-check', () => {
  const base = {
    approval: {
      id: 'a',
      kind: 'sudo',
      requester: { kind: 'agent', name: 'cone', agentId: 'cone' },
      command: '/usr/bin/true',
      target: 'root',
      cwd: '/home/cone',
      createdAt: 1,
      expiresAt: 2,
      always: false,
    },
    state: 'unanswered',
    reason: 'timeout',
    decidedAt: 3,
  };
  const replay = {
    id: 'a',
    kind: 'sudo',
    user: 'cone',
    uid: 1000,
    target: 'root',
    argv: ['true'],
    path: '/usr/bin/true',
    cwd: '/home/cone',
    stdin: 'none',
    rootOnly: { '/usr/bin/true': true },
    userWritable: [],
  };
  assert.equal(runnable(base, 4, { kernel: true, replay }), true);
  assert.deepEqual(runnable({ ...base, state: 'pending' }, 4, { kernel: true, replay }), {
    reason: RUN_REASONS.open,
  });
  assert.deepEqual(
    runnable(
      {
        ...base,
        approval: {
          ...base.approval,
          requester: { kind: 'user', name: 'root', where: 'a terminal' },
        },
      },
      4,
      { kernel: true, replay }
    ),
    { reason: RUN_REASONS.terminal }
  );
  assert.deepEqual(runnable(base, 4, { kernel: true, replay: { ...replay, validate: true } }), {
    reason: RUN_REASONS.validate,
  });
  assert.deepEqual(runnable(base, 4, { kernel: true, replay: { ...replay, stdin: 'pipe' } }), {
    reason: RUN_REASONS.stdin,
  });
  assert.deepEqual(
    runnable(base, 4, { kernel: true, replay: { ...replay, rootOnly: undefined } }),
    {
      reason: RUN_REASONS.old,
    }
  );
  assert.deepEqual(runnable(base, 4, { kernel: RUN_REASONS.kernel, replay }), {
    reason: RUN_REASONS.kernel,
  });
  assert.deepEqual(runnable(base, 4, { kernel: true, maxAgeMinutes: 0, replay }), {
    reason: RUN_REASONS.off,
  });
  assert.deepEqual(
    runnable(base, 3 + 1440 * 60_000 + 1, { kernel: true, maxAgeMinutes: 1440, replay }),
    { reason: 'It timed out over 24 h ago, so it must be asked again.' }
  );
  assert.deepEqual(
    runnable({ ...base, run: { state: 'running', by: 'you', at: 3, pid: 1 } }, 4, {
      kernel: true,
      replay,
    }),
    { reason: RUN_REASONS.running }
  );
  assert.deepEqual(
    runnable({ ...base, run: { state: 'done', by: 'you', at: 3, status: 0 } }, 4, {
      kernel: true,
      replay,
    }),
    { reason: RUN_REASONS.ran }
  );
});

test('kernelGate follows sudoRun and protocol 1.16', () => {
  assert.equal(kernelGate({ sudoRun: async () => {}, protocol: SUDO_RUN_PROTOCOL }), true);
  assert.equal(kernelGate({ sudoRun: async () => {}, protocol: [1, 15] }), RUN_REASONS.kernel);
  assert.equal(kernelGate({}), RUN_REASONS.kernel);
});

test('history records and history events track pending, decided and timed-out sudo', async () => {
  const seen = [];
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({ sudoRun: async () => {} }),
  });
  approvals.own();
  approvals.port.on('history', (list) => seen.push(list.map((entry) => entry.state)));
  const ended = new AbortController();
  const pending = approvals.approve(agentReq({ id: 'sudo-hist' }), { signal: ended.signal });
  for (let i = 0; i < 50 && !approvals.port.list().length; i += 1) await turn();
  assert.equal(approvals.port.history()[0].state, 'pending');
  await approvals.port.decide(biosApprovalId('sudo-hist'), 'once');
  assert.equal(await pending, 'once');
  assert.equal(approvals.port.history()[0].state, 'approved');
  assert.equal(approvals.port.history()[0].answer, 'once');
  const late = await timedOut(approvals, agentReq({ id: 'sudo-hist-2' }));
  assert.equal(late.record().state, 'unanswered');
  assert.equal(late.record().reason, 'timeout');
  assert.equal(late.record().runnable, true);
  assert.ok(seen.some((states) => states.includes('unanswered')));
});

test('run calls sudoRun and refuses when the record is not runnable', async () => {
  const calls = [];
  const ended = { status: 0 };
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async (replay, options) => {
        calls.push({ replay, options });
        return { pid: 42, pgid: 42, ended: Promise.resolve(ended) };
      },
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    lick: async () => {},
  });
  approvals.own();
  const { id, record } = await timedOut(approvals);
  assert.equal(record().runnable, true);
  await approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'done'; i += 1) await turn();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].replay.path, '/usr/bin/true');
  assert.equal(calls[0].options.tag, `sudo-run:${id}`);
  assert.equal(record().run.state, 'done');
  assert.equal(record().run.pid, 42);
  assert.equal(record().run.status, 0);
  await assert.rejects(approvals.port.run(id), /already ran|already running/);

  const terminal = createApprovals({
    channel: lone(),
    kernel: () => ({ sudoRun: async () => assert.fail('ran') }),
  });
  terminal.own();
  const user = agentReq({
    id: 'sudo-term',
    tag: JSON.stringify({ kind: 'user', where: 'terminal:1' }),
  });
  const late = await timedOut(terminal, user);
  assert.deepEqual(late.record().runnable, { reason: RUN_REASONS.terminal });
  await assert.rejects(terminal.port.run(late.id), /terminal/);
});

test("Run now hands sudoRun the kernel's routeSha256 and chainSha256 unchanged, with the rest of the request as approve got it", async () => {
  const { approvals, calls } = replaying();
  const asked = agentReq({
    id: 'sudo-digests',
    path: '/home/cone/job.sh',
    argv: ['/home/cone/link.sh'],
    pid: 77,
    timestamp: true,
    userWritable: [{ path: '/home/cone/job.sh', sha256: FILE }],
    routeSha256: ROUTE,
    chainSha256: CHAIN,
  });
  const sent = structuredClone(asked);
  await ranLate(approvals, asked);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].routeSha256, ROUTE);
  assert.equal(calls[0].chainSha256, CHAIN);
  assert.deepEqual(calls[0], sent);
  assert.deepEqual(asked, sent);
});

test('Run now adds no digest the approval lacked and still passes every other field of the request as it came', async () => {
  const { approvals, calls } = replaying();
  const asked = agentReq({ id: 'sudo-no-digests', pid: 78, timestamp: true });
  const chained = agentReq({ id: 'sudo-chain-only', pid: 79, chainSha256: CHAIN });
  await ranLate(approvals, asked);
  await ranLate(approvals, chained);
  assert.equal(calls.length, 2);
  assert.equal('routeSha256' in calls[0], false);
  assert.equal('chainSha256' in calls[0], false);
  assert.deepEqual(calls[0], asked);
  assert.equal('routeSha256' in calls[1], false);
  assert.equal(calls[1].chainSha256, CHAIN);
  assert.deepEqual(calls[1], chained);
});

test('a replay an older seven kept, without the kind and digests the kernel sent, must be asked again', () => {
  const item = {
    id: 'bios:sudo-kept',
    kind: 'sudo',
    requester: { kind: 'agent', name: 'cone', agentId: 'cone' },
    command: '/usr/local/bin/job',
    target: 'root',
    cwd: '/',
    createdAt: 1,
    expiresAt: 2,
    always: false,
  };
  const record = { approval: item, state: 'unanswered', reason: 'timeout', decidedAt: 3 };
  const kept = {
    id: 'sudo-kept',
    user: 'cone',
    uid: 1000,
    target: 'root',
    argv: ['/usr/local/bin/job'],
    path: '/usr/local/bin/job',
    cwd: '/',
    stdin: 'none',
    rootOnly: { '/': true },
    userWritable: [],
    tag: JSON.stringify({ kind: 'agent', agentId: 'cone' }),
  };
  assert.equal(
    RUN_REASONS.partial,
    'An older version of SLICC kept only part of this request, so it must be asked again.'
  );
  assert.deepEqual(runnable(record, 4, { kernel: true, replay: kept }), {
    reason: RUN_REASONS.partial,
  });
  assert.equal(
    runnable(record, 4, {
      kernel: true,
      replay: { ...kept, kind: 'sudo', chainSha256: CHAIN },
    }),
    true
  );
});
