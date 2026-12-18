import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApprovals, SUDO_RUN_PROTOCOL } from '../../src/seed/approvals.js';
import {
  startNotice as buildStart,
  NOTICE_COMMAND_MAX,
  NOTICE_PATH_MAX,
} from '../../src/seed/approvals-run.js';
import { agentReq, lone, timedOut, turn } from './approvals-run-now-fixture.mjs';

test('stopRun signals the running group', async () => {
  const killed = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => ({
        pid: 9,
        pgid: 9,
        ended: gate.then(() => ({ status: 143, signal: 'SIGTERM' })),
      }),
      kill: async (pid) => {
        killed.push(pid);
        release();
      },
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
  });
  approvals.own();
  const { id, record } = await timedOut(approvals, agentReq({ id: 'sudo-stop' }));
  const running = approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'running'; i += 1) await turn();
  assert.equal(record().run.state, 'running');
  await approvals.port.stopRun(id);
  await running.catch(() => undefined);
  assert.deepEqual(killed, [-9]);
  assert.equal(record().run.state, 'stopped');
});

test('a hanging start notice does not delay stopRun kill', async () => {
  const killed = [];
  let releaseEnd;
  const ended = new Promise((resolve) => {
    releaseEnd = resolve;
  });
  let releaseStart;
  const startGate = new Promise((resolve) => {
    releaseStart = resolve;
  });
  const notices = [];
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => ({
        pid: 70,
        pgid: 70,
        ended: ended.then(() => ({ status: 143, signal: 'SIGTERM' })),
      }),
      kill: async (pid) => {
        killed.push(pid);
        releaseEnd();
      },
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    lick: async (notice) => {
      notices.push(notice);
      if (notice.phase === 'start') await startGate;
    },
  });
  approvals.own();
  const { id, record } = await timedOut(approvals, agentReq({ id: 'sudo-hang-start' }));
  const running = approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'running'; i += 1) await turn();
  assert.equal(record().run.state, 'running');
  assert.equal(record().run.pid, 70);
  await approvals.port.stopRun(id);
  assert.deepEqual(killed, [-70]);
  assert.equal(record().run.state, 'stopped');
  assert.equal(notices.filter((notice) => notice.phase === 'start').length, 1);
  assert.equal(notices.filter((notice) => notice.phase === 'end').length, 0);
  releaseStart();
  for (let i = 0; i < 50 && notices.filter((notice) => notice.phase === 'end').length < 1; i += 1)
    await turn();
  assert.equal(notices.filter((notice) => notice.phase === 'end').length, 1);
  assert.deepEqual(
    notices.map((notice) => notice.phase),
    ['start', 'end']
  );
  await running.catch(() => undefined);
});

test('a fast exit still delivers start before end', async () => {
  const notices = [];
  let releaseStart;
  const startGate = new Promise((resolve) => {
    releaseStart = resolve;
  });
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => ({ pid: 72, pgid: 72, ended: Promise.resolve({ status: 0 }) }),
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    lick: async (notice) => {
      if (notice.phase === 'start') await startGate;
      notices.push(notice);
    },
  });
  approvals.own();
  const { id, record } = await timedOut(approvals, agentReq({ id: 'sudo-order' }));
  const running = approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'done'; i += 1) await turn();
  assert.equal(record()?.run?.state, 'done');
  assert.equal(notices.length, 0);
  releaseStart();
  for (let i = 0; i < 50 && notices.length < 2; i += 1) await turn();
  assert.deepEqual(
    notices.map((notice) => notice.phase),
    ['start', 'end']
  );
  await running.catch(() => undefined);
});

test('an exit during stopRun yields one end notice only', async () => {
  const notices = [];
  let releaseKill;
  const killGate = new Promise((resolve) => {
    releaseKill = resolve;
  });
  let resolveEnded;
  const ended = new Promise((resolve) => {
    resolveEnded = resolve;
  });
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => ({ pid: 71, pgid: 71, ended }),
      kill: async () => {
        resolveEnded({ status: 0 });
        await killGate;
      },
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    lick: async (notice) => notices.push(notice),
  });
  approvals.own();
  const { id, record } = await timedOut(approvals, agentReq({ id: 'sudo-double-end' }));
  const running = approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'running'; i += 1) await turn();
  const stopping = approvals.port.stopRun(id);
  for (let i = 0; i < 50 && notices.filter((n) => n.phase === 'end').length < 1; i += 1)
    await turn();
  releaseKill();
  await stopping;
  await running.catch(() => undefined);
  for (let i = 0; i < 20; i += 1) await turn();
  assert.equal(notices.filter((notice) => notice.phase === 'end').length, 1);
});

test('notice fields stay within agent checkNotice limits', () => {
  const longCommand = 'x'.repeat(5000);
  const longPath = `/${'y'.repeat(3000)}`;
  const notice = buildStart(
    {
      approval: {
        id: 'bios:sudo-cap',
        command: longCommand,
        createdAt: 1,
        requester: { agentId: 'cone' },
      },
      run: { at: 2 },
    },
    { stdout: longPath, stderr: '/home/cone/.slicc/sudo-runs/ok.err' },
    { pid: 1, at: 2 }
  );
  assert.equal(notice.command.length, NOTICE_COMMAND_MAX);
  assert.equal(notice.command.endsWith('...'), true);
  assert.equal(notice.stdout, undefined);
  assert.equal(notice.stderr, '/home/cone/.slicc/sudo-runs/ok.err');
  assert.ok(notice.stderr.length <= NOTICE_PATH_MAX);
  assert.ok(notice.id.length <= 128);
  assert.ok(notice.agentId.length <= 256);
});

test('a failed kill after the process exits still sends one end notice', async () => {
  const notices = [];
  let resolveEnded;
  const ended = new Promise((resolve) => {
    resolveEnded = resolve;
  });
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => ({ pid: 72, pgid: 72, ended }),
      kill: async () => {
        resolveEnded({ status: 0 });
        await turn();
        throw Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
      },
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    lick: async (notice) => notices.push(notice),
  });
  approvals.own();
  const { id, record } = await timedOut(approvals, agentReq({ id: 'sudo-kill-fail-exit' }));
  const running = approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'running'; i += 1) await turn();
  await assert.rejects(approvals.port.stopRun(id), /Operation not permitted/);
  for (let i = 0; i < 50 && notices.filter((n) => n.phase === 'end').length < 1; i += 1)
    await turn();
  assert.equal(notices.filter((notice) => notice.phase === 'start').length, 1);
  assert.equal(notices.filter((notice) => notice.phase === 'end').length, 1);
  assert.equal(notices.find((notice) => notice.phase === 'end')?.status, 0);
  assert.equal(record()?.run?.state, 'done');
  await running.catch(() => undefined);
});

test('stop during starting waits for sudoRun then signals the new pgid', async () => {
  const killed = [];
  let releaseRun;
  const gate = new Promise((resolve) => {
    releaseRun = resolve;
  });
  let releaseEnd;
  const ended = new Promise((resolve) => {
    releaseEnd = resolve;
  });
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => {
        await gate;
        return {
          pid: 21,
          pgid: 21,
          ended: ended.then(() => ({ status: 143, signal: 'SIGTERM' })),
        };
      },
      kill: async (pid) => {
        killed.push(pid);
        releaseEnd();
      },
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
  });
  approvals.own();
  const { id, record } = await timedOut(approvals, agentReq({ id: 'sudo-pending-stop' }));
  const started = approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'starting'; i += 1) await turn();
  assert.equal(record().run.state, 'starting');
  await approvals.port.stopRun(id);
  assert.equal(record().run.state, 'starting');
  assert.deepEqual(killed, []);
  releaseRun();
  await started;
  for (let i = 0; i < 50 && record()?.run?.state !== 'stopped'; i += 1) await turn();
  assert.deepEqual(killed, [-21]);
  assert.equal(record().run.state, 'stopped');
  assert.equal(record().run.pid, 21);
});

test('a failed stop stays running with the error and a retry can succeed', async () => {
  const kills = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => ({
        pid: 17,
        pgid: 17,
        ended: gate.then(() => ({ status: 143, signal: 'SIGTERM' })),
      }),
      run: async (argv) => {
        if (argv[0] === 'mkdir') return { status: 0, stdout: '', stderr: '' };
        kills.push(argv);
        if (kills.length === 1) return { status: 1, stderr: 'kill: (17) - No such process' };
        release();
        return { status: 0, stdout: '', stderr: '' };
      },
    }),
  });
  approvals.own();
  const { id, record } = await timedOut(approvals, agentReq({ id: 'sudo-stop-retry' }));
  const running = approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'running'; i += 1) await turn();
  await assert.rejects(approvals.port.stopRun(id), /No such process/);
  assert.equal(record().run.state, 'running');
  assert.match(record().run.error, /No such process/);
  assert.equal(record().run.pid, 17);
  await approvals.port.stopRun(id);
  await running.catch(() => undefined);
  assert.equal(kills.length, 2);
  assert.equal(record().run.state, 'stopped');
  assert.equal(record().run.error, undefined);
});

test('a pending stop whose kill fails keeps the run running with the error', async () => {
  const kills = [];
  let releaseRun;
  const gate = new Promise((resolve) => {
    releaseRun = resolve;
  });
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => {
        await gate;
        return {
          pid: 23,
          pgid: 23,
          ended: new Promise(() => {}),
        };
      },
      run: async (argv) => {
        if (argv[0] === 'mkdir') return { status: 0, stdout: '', stderr: '' };
        kills.push(argv);
        return { status: 1, stderr: 'kill: Operation not permitted' };
      },
    }),
  });
  approvals.own();
  const { id, record } = await timedOut(approvals, agentReq({ id: 'sudo-pending-kill-fail' }));
  const started = approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'starting'; i += 1) await turn();
  await approvals.port.stopRun(id);
  releaseRun();
  await started;
  for (let i = 0; i < 50 && record()?.run?.state !== 'running'; i += 1) await turn();
  assert.equal(record().run.state, 'running');
  assert.match(record().run.error, /Operation not permitted/);
  assert.equal(kills.length, 1);
  await assert.rejects(approvals.port.stopRun(id), /Operation not permitted/);
  assert.equal(record().run.state, 'running');
  assert.equal(kills.length, 2);
});
