import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  biosApprovalId,
  createApprovals,
  endNotice,
  hostApprovals,
  mergeApprovalsPorts,
  routeSudo,
  SUDO_RUN_PROTOCOL,
  startNotice,
} from '../../src/seed/approvals.js';
import { agentReq, lone, timedOut, turn } from './approvals-run-now-fixture.mjs';

test('bios history and run stay empty for an ask the agent held, and own one bios timeout once', async () => {
  const bios = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => assert.fail('agent-held asks must not reach bios sudoRun'),
    }),
  });
  bios.own();
  const agentRecords = [];
  const sudo = routeSudo({
    judges: () => true,
    agent: () => ({
      approve: async (req, { signal } = {}) => {
        const id = `apr-${req.id}`;
        agentRecords.push({
          approval: {
            id,
            kind: 'sudo',
            requester: { kind: 'agent', name: req.user, agentId: 'cone' },
            command: req.path,
            createdAt: req.createdAt,
            expiresAt: req.expiresAt,
            always: false,
          },
          state: 'unanswered',
          reason: 'timeout',
          decidedAt: Date.now(),
          runnable: true,
        });
        await new Promise((resolve) => {
          if (signal?.aborted) resolve();
          else signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        return 'deny';
      },
    }),
    fallback: (...args) => bios.approve(...args),
  });
  const ended = new AbortController();
  const pending = sudo(agentReq({ id: 'kernel-agent-1' }), { signal: ended.signal });
  for (let i = 0; i < 20; i += 1) await turn();
  ended.abort('expired');
  assert.equal(await pending, 'deny');
  assert.equal(bios.port.history().length, 0);
  await assert.rejects(bios.port.run(biosApprovalId('kernel-agent-1')), /isn't here/);
  await assert.rejects(bios.port.run('apr-kernel-agent-1'), /isn't here/);
  assert.equal(agentRecords.length, 1);

  const calls = [];
  const host = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async (replay) => {
        calls.push(replay);
        return { pid: 31, pgid: 31, ended: Promise.resolve({ status: 0 }) };
      },
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    lick: async () => {},
  });
  host.own();
  const fallback = routeSudo({
    judges: () => false,
    agent: () => ({ approve: async () => assert.fail('agent without judge') }),
    fallback: (...args) => host.approve(...args),
  });
  const late = new AbortController();
  const hostPending = fallback(agentReq({ id: 'kernel-bios-1' }), { signal: late.signal });
  for (let i = 0; i < 50 && !host.port.list().length; i += 1) await turn();
  late.abort('expired');
  assert.equal(await hostPending, 'deny');
  const id = biosApprovalId('kernel-bios-1');
  assert.equal(host.port.history().length, 1);
  assert.equal(host.port.history()[0].approval.id, id);
  assert.equal(host.port.history()[0].state, 'unanswered');
  await host.port.run(id);
  for (let i = 0; i < 50 && host.port.history()[0]?.run?.state !== 'done'; i += 1) await turn();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, 'kernel-bios-1');
  await assert.rejects(host.port.run(id), /already ran/);

  let agentRuns = 0;
  const merged = mergeApprovalsPorts(host.port, {
    history: () => agentRecords,
    run: async () => {
      agentRuns += 1;
    },
    stopRun: async () => assert.fail('merged stop must not hit the agent for a bios id'),
  });
  assert.equal(merged.history().length, 2);
  assert.equal(
    merged.history().filter((entry) => entry.approval.id === 'apr-kernel-agent-1').length,
    1
  );
  assert.equal(merged.history().filter((entry) => entry.approval.id === id).length, 1);
  await assert.rejects(merged.run(id), /already ran/);
  assert.equal(calls.length, 1);
  await merged.run('apr-kernel-agent-1');
  assert.equal(agentRuns, 1);
  assert.equal(calls.length, 1);
});

test('approvalRunNotice facts fire on start and end with the exact shape', async () => {
  const notices = [];
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => ({ pid: 3, pgid: 3, ended: Promise.resolve({ status: 0 }) }),
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    lick: async (notice) => notices.push(notice),
  });
  approvals.own();
  const { id, record } = await timedOut(approvals, agentReq({ id: 'sudo-lick' }));
  await approvals.port.run(id);
  for (let i = 0; i < 50 && record()?.run?.state !== 'done'; i += 1) await turn();
  for (let i = 0; i < 50 && notices.length < 2; i += 1) await turn();
  assert.equal(notices.length, 2);
  assert.match(id, /^bios:/);
  assert.equal(notices[0].phase, 'start');
  assert.equal(notices[0].id, id);
  assert.equal(notices[0].agentId, 'cone:cone');
  assert.equal(typeof notices[0].command, 'string');
  assert.equal(typeof notices[0].requestedAt, 'number');
  assert.equal(typeof notices[0].at, 'number');
  assert.equal(notices[0].pid, 3);
  assert.equal(notices[0].channel, undefined);
  assert.equal(notices[0].eventId, undefined);
  assert.equal(notices[0].text, undefined);
  assert.equal(notices[1].phase, 'end');
  assert.equal(notices[1].id, id);
  assert.equal(notices[1].status, 0);
  assert.equal(typeof notices[1].endedAt, 'number');
  assert.equal(typeof notices[1].stdout, 'string');
  assert.equal(typeof notices[1].stderr, 'string');
  assert.ok(Array.isArray(notices[0].tags));
  assert.ok(Array.isArray(notices[1].tags));
  assert.deepEqual(Object.keys(notices[0]).sort(), [
    'agentId',
    'argv',
    'at',
    'command',
    'id',
    'phase',
    'pid',
    'requestedAt',
    'stderr',
    'stdout',
    'tags',
  ]);
  assert.deepEqual(notices[0].argv, ['/usr/bin/true']);
  assert.deepEqual(notices[1].argv, ['/usr/bin/true']);
  assert.equal(
    startNotice(
      record(),
      { stdout: notices[0].stdout, stderr: notices[0].stderr },
      {
        pid: 3,
        at: notices[0].at,
      }
    ).id,
    id
  );
  assert.equal(
    endNotice(
      record(),
      { stdout: notices[1].stdout, stderr: notices[1].stderr },
      { status: 0, endedAt: notices[1].endedAt }
    ).phase,
    'end'
  );
});

test('a kernel-refused run sends no approvalRunNotice', async () => {
  const notices = [];
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => {
        throw Object.assign(new Error("sudo: that isn't a sudo request this kernel can run"), {
          code: 'EINVAL',
        });
      },
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    lick: async (notice) => notices.push(notice),
  });
  approvals.own();
  const { id, record } = await timedOut(approvals, agentReq({ id: 'sudo-refuse' }));
  await assert.rejects(
    approvals.port.run(id),
    /isn't a sudo request|refused|EINVAL|changed|root-only|may no longer/i
  );
  for (let i = 0; i < 50 && record()?.run?.state !== 'failed'; i += 1) await turn();
  assert.equal(record()?.run?.state, 'failed');
  assert.equal(notices.length, 0);
});

test('hostApprovals delivers through approvalRunNotice and warns once when missing or undelivered', async () => {
  const seen = [];
  const warnings = [];
  const debug = { sliccKernelDebug: true };
  const withMethod = hostApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => ({ pid: 9, pgid: 9, ended: Promise.resolve({ status: 0 }) }),
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    deliver: async (notice) => {
      seen.push(notice);
      return { delivered: true };
    },
    debug,
    warn: (...args) => warnings.push(args.join(' ')),
  });
  withMethod.own();
  const ok = await timedOut(withMethod, agentReq({ id: 'sudo-deliver' }));
  await withMethod.port.run(ok.id);
  for (let i = 0; i < 50 && ok.record()?.run?.state !== 'done'; i += 1) await turn();
  for (let i = 0; i < 200 && seen.length < 2; i += 1) await turn();
  assert.equal(seen.length, 2);
  assert.equal(seen[0].phase, 'start');
  assert.equal(seen[1].phase, 'end');
  assert.equal(debug.sliccApprovalRunNotices?.length, 2);
  assert.equal(warnings.length, 0);

  const undelivered = [];
  const falseDeliver = hostApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => ({ pid: 10, pgid: 10, ended: Promise.resolve({ status: 0 }) }),
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    deliver: async (notice) => {
      undelivered.push(notice);
      return { delivered: false, reason: 'target gone' };
    },
    debug: { sliccKernelDebug: true },
    warn: (...args) => warnings.push(args.join(' ')),
  });
  falseDeliver.own();
  const late = await timedOut(falseDeliver, agentReq({ id: 'sudo-undelivered' }));
  await falseDeliver.port.run(late.id);
  for (let i = 0; i < 50 && late.record()?.run?.state !== 'done'; i += 1) await turn();
  for (let i = 0; i < 200 && undelivered.length < 2; i += 1) await turn();
  assert.equal(undelivered.length, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /target gone/);

  const missingWarn = [];
  const missing = [];
  const noMethod = hostApprovals({
    channel: lone(),
    kernel: () => ({
      protocol: SUDO_RUN_PROTOCOL,
      sudoRun: async () => ({ pid: 11, pgid: 11, ended: Promise.resolve({ status: 0 }) }),
      run: async () => ({ status: 0, stdout: '', stderr: '' }),
    }),
    deliver: async (notice) => {
      missing.push(notice);
      return { delivered: false, reason: 'this slicc-agent has no approvalRunNotice' };
    },
    debug: { sliccKernelDebug: true },
    warn: (...args) => missingWarn.push(args.join(' ')),
  });
  noMethod.own();
  const old = await timedOut(noMethod, agentReq({ id: 'sudo-old-agent' }));
  await noMethod.port.run(old.id);
  for (let i = 0; i < 50 && old.record()?.run?.state !== 'done'; i += 1) await turn();
  for (let i = 0; i < 200 && missing.length < 2; i += 1) await turn();
  assert.equal(missing.length, 2);
  assert.equal(missingWarn.length, 1);
  assert.match(missingWarn[0], /no approvalRunNotice/);
});
