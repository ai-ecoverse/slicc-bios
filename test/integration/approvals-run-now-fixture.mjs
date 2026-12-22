import assert from 'node:assert/strict';
import { biosApprovalId } from '../../src/seed/approvals.js';

export const turn = () => new Promise((resolve) => setImmediate(resolve));

export const lone = () => ({ postMessage() {}, onmessage: null });

export const agentReq = (fields = {}) => ({
  id: 'sudo-late-1',
  kind: 'sudo',
  path: '/usr/bin/true',
  argv: ['true'],
  user: 'cone',
  uid: 1000,
  tag: JSON.stringify({ kind: 'agent', agentId: 'cone:cone' }),
  target: 'root',
  cwd: '/home/cone',
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_000_060_000,
  always: false,
  stdin: 'none',
  rootOnly: { '/usr/bin/true': true, '/home/cone': true },
  userWritable: [],
  ...fields,
});

export async function timedOut(approvals, req = agentReq(), at = Date.now()) {
  const ended = new AbortController();
  const pending = approvals.approve(req, { signal: ended.signal });
  for (let i = 0; i < 50 && !approvals.port.list().length; i += 1) await turn();
  ended.abort('expired');
  assert.equal(await pending, 'deny');
  const id = biosApprovalId(req.id);
  const record = () => approvals.port.history().find((entry) => entry.approval.id === id);
  for (let i = 0; i < 50 && record()?.state !== 'unanswered'; i += 1) await turn();
  return { id, record, at };
}

export const ROUTE = 'a'.repeat(64);

export const CHAIN = '0123456789abcdef'.repeat(4);

export const FILE = 'f'.repeat(64);

export const ci = Boolean(process.env.CI);
