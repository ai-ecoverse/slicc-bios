import assert from 'node:assert/strict';
import { biosApprovalId, SUDO_RUN_PROTOCOL } from '../../src/seed/approvals.js';

export const UNSEEN = "The kernel's process list isn't available, so it can't be stopped.";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, what, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await pause(1);
  }
  assert.fail(`waited ${ms} ms for ${typeof what === 'function' ? what() : what}`);
}

export const lone = () => ({ postMessage() {}, onmessage: null });

export const ask = (id) => ({
  id,
  kind: 'sudo',
  path: '/usr/local/bin/job',
  argv: ['/usr/local/bin/job'],
  user: 'cone',
  uid: 1000,
  tag: JSON.stringify({ kind: 'agent', agentId: 'cone:cone' }),
  target: 'root',
  cwd: '/',
  createdAt: Date.now(),
  expiresAt: Date.now() + 60_000,
  always: false,
  stdin: 'none',
  rootOnly: { '/': true },
  userWritable: [],
});

export function kernelOf(pid) {
  let finish;
  let fail;
  const ended = new Promise((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  const kernel = {
    kills: [],
    answer: async () => ({ status: 0, stdout: '', stderr: '' }),
    finish: (exit) => finish(exit),
    fail: (error) => fail(error),
    protocol: SUDO_RUN_PROTOCOL,
    sudoRun: async () => ({ pid, pgid: pid, ended }),
    async run(argv) {
      if (argv[0] !== 'kill') return { status: 0, stdout: '', stderr: '' };
      kernel.kills.push(argv);
      return kernel.answer(argv);
    },
  };
  return kernel;
}

export function listing(rows) {
  return { ps: async () => rows.map((entry) => ({ ...entry })) };
}

export const proc = (pid, pgid, tag, uid = 0) => ({ pid, pgid, uid, state: 'S', tags: [tag] });

export async function expire(approvals, req) {
  const ended = new AbortController();
  const pending = approvals.approve(req, { signal: ended.signal });
  const id = biosApprovalId(req.id);
  await until(() => approvals.port.list().some((item) => item.id === id), `${id} to be asked`);
  ended.abort('expired');
  assert.equal(await pending, 'deny');
  return id;
}

export const row = (approvals, id) =>
  approvals.port.history().find((entry) => entry.approval.id === id);

export const never = new Promise(() => {});

export const ci = Boolean(process.env.CI);
