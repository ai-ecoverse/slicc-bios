import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askRelay, DISMISSED_ASK, REST_MS, resting } from '../../src/seed/secrets.js';
import { agentTag, followerTag } from '../../src/seed/tags.js';

const CANCELLED_AT = 1_800_000_000_000;
const TERMINAL = {
  pid: 52,
  ppid: 1,
  uid: 0,
  gid: 0,
  user: 'root',
  users: 'enforce',
  groups: [0],
  tag: '{"kind":"user","where":"terminal:tab-1"}',
};
const ASK = {
  v: 1,
  op: 'ask',
  name: 'TIDE_TOKEN',
  reveal: false,
  replace: false,
  requester: {
    exe: '/usr/bin/sealed',
    argv: ['sealed', 'ask', 'TIDE_TOKEN'],
    cwd: '/root',
    tty: '/dev/pts/0',
    stdin: 'tty',
  },
};
const CANCELLED = { v: 1, state: 'cancelled' };
const DONE = { v: 1, state: 'done', placeholder: `fnox_proxy_${'a'.repeat(24)}`, record: 'ready' };
const RESTING = { v: 1, error: { code: 'EACCES', message: DISMISSED_ASK } };

test('secret asks name a guest’s run and refuse an unidentified cone before reaching the vault', async () => {
  const seen = [];
  const ask = askRelay({
    device: (id) => (id === 'phone' ? 'on my phone' : undefined),
    call: async (_op, { req }) => {
      const { kind, name, where } = req.requester;
      seen.push([kind, name, where]);
      return { reply: DONE };
    },
  });
  const cone = { ...TERMINAL, user: 'cone-2', uid: 1001 };
  const label = agentTag('cone:cone-2');
  const guest = 'slicc-taint:seat-1';
  for (const tags of [[], [guest], [agentTag('cone:cone'), guest]]) {
    const reply = await ask(ASK, { ...cone, tag: tags[0], tags });
    assert.deepEqual(reply.error, {
      code: 'EACCES',
      message: "SLICC can't identify this agent process",
    });
  }
  assert.deepEqual(seen, []);
  for (const [caller, tags, expected] of [
    [cone, [label], ['agent', 'cone-2', 'cone-2']],
    [cone, [label, 'job:42', guest], ['agent', 'a guest’s run on cone-2', undefined]],
    [cone, [guest, label], ['agent', 'a guest’s run on cone-2', undefined]],
    [TERMINAL, [label, guest], ['agent', 'a guest’s run on cone-2', undefined]],
    [TERMINAL, [label], ['agent', 'root', 'cone-2']],
    [TERMINAL, [guest], ['agent', 'a guest’s run', undefined]],
    [cone, [followerTag('phone')], ['user', 'cone-2', 'on my phone']],
    [TERMINAL, [], ['user', 'root', undefined]],
  ]) {
    await ask(ASK, { ...caller, tag: tags[0], tags });
    assert.deepEqual(seen.pop(), expected);
  }
});

function cancelledOnAFakeClock() {
  let now = CANCELLED_AT;
  const reached = [];
  const replies = [CANCELLED];
  const ask = askRelay({
    call: async (op, { stamp }) => {
      reached.push({ op, after: now - CANCELLED_AT, stamp });
      return { reply: replies.shift() ?? DONE };
    },
    rest: resting({ now: () => now }),
  });
  return {
    reached,
    after: (ms) => {
      now = CANCELLED_AT + ms;
      return ask(ASK, TERMINAL);
    },
  };
}

test('on a fake clock, after the fake vault answers a terminal’s ask cancelled, that terminal’s asks at 0 ms and 9,999 ms are refused with the dismissed text without reaching the vault, and its ask at exactly 10,000 ms reaches it', async () => {
  assert.equal(REST_MS, 10_000);
  const terminal = cancelledOnAFakeClock();
  assert.deepEqual(await terminal.after(0), CANCELLED);
  assert.deepEqual(await terminal.after(0), RESTING);
  assert.deepEqual(await terminal.after(REST_MS - 1), RESTING);
  assert.deepEqual(await terminal.after(REST_MS), DONE);
  assert.deepEqual(terminal.reached, [
    { op: 'sealed', after: 0, stamp: TERMINAL },
    { op: 'sealed', after: REST_MS, stamp: TERMINAL },
  ]);
});

test('on a fake clock, after the fake vault answers a terminal’s ask cancelled, that terminal’s ask at 10,001 ms reaches the vault', async () => {
  const terminal = cancelledOnAFakeClock();
  assert.deepEqual(await terminal.after(0), CANCELLED);
  assert.deepEqual(await terminal.after(REST_MS + 1), DONE);
  assert.deepEqual(terminal.reached, [
    { op: 'sealed', after: 0, stamp: TERMINAL },
    { op: 'sealed', after: REST_MS + 1, stamp: TERMINAL },
  ]);
});
