import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  biosApprovalId,
  createApprovals,
  hostApprovals,
  SUDO_RUN_PROTOCOL,
} from '../../src/seed/approvals.js';
import { endNotice, startNotice } from '../../src/seed/approvals-run.js';
import { eventually } from './bios.mjs';

const NO_ARGV = 'A run notice has no argv field.';
const GONE = 'The agent that asked is gone, so nobody was told.';

const legacyAgent = (notice) =>
  'argv' in notice ? { delivered: false, reason: NO_ARGV } : { delivered: true };

const lone = () => ({ postMessage() {}, onmessage: null });

const agentReq = (fields = {}) => ({
  id: 'sudo-argv-1',
  kind: 'sudo',
  path: '/usr/bin/printf',
  argv: ['printf', "it's %s\\n", 'two words'],
  user: 'cone',
  uid: 1000,
  tag: JSON.stringify({ kind: 'agent', agentId: 'cone:cone' }),
  target: 'root',
  cwd: '/home/cone',
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_000_060_000,
  always: false,
  stdin: 'none',
  rootOnly: { '/usr/bin/printf': true, '/home/cone': true },
  userWritable: [],
  ...fields,
});

const record = (command = '/usr/bin/true') => ({
  approval: {
    id: 'bios:sudo-argv',
    command,
    createdAt: 1,
    requester: { agentId: 'cone' },
  },
  run: { at: 2, pid: 7, stdout: '/home/cone/a.out', stderr: '/home/cone/a.err' },
});

const both = (replay) => [
  startNotice(record(), null, { pid: 7, at: 2, replay }),
  endNotice(record(), null, { status: 0, endedAt: 3 }, { replay }),
];

const kernel = () => ({
  protocol: SUDO_RUN_PROTOCOL,
  sudoRun: async () => ({ pid: 5, pgid: 5, ended: Promise.resolve({ status: 0 }) }),
  run: async () => ({ status: 0, stdout: '', stderr: '' }),
});

async function runLate(approvals, req) {
  approvals.own();
  const ended = new AbortController();
  const pending = approvals.approve(req, { signal: ended.signal });
  await eventually(() => assert.equal(approvals.port.list().length, 1));
  ended.abort('expired');
  assert.equal(await pending, 'deny');
  const id = biosApprovalId(req.id);
  const held = () => approvals.port.history().find((entry) => entry.approval.id === id);
  await eventually(() => assert.equal(held()?.state, 'unanswered'));
  await approvals.port.run(id);
  return held;
}

async function ran(req) {
  const notices = [];
  const approvals = createApprovals({
    channel: lone(),
    kernel,
    lick: async (notice) => notices.push(notice),
  });
  const held = await runLate(approvals, req);
  await eventually(() =>
    assert.deepEqual(
      notices.map((notice) => notice.phase),
      ['start', 'end']
    )
  );
  return { notices, record: held() };
}

async function hosted(req, answer) {
  const sent = [];
  const warnings = [];
  const debug = { sliccKernelDebug: true };
  const approvals = hostApprovals({
    channel: lone(),
    kernel,
    deliver: async (notice) => {
      sent.push(structuredClone(notice));
      return answer(notice);
    },
    debug,
    warn: (...args) => warnings.push(args.join(' ')),
  });
  await runLate(approvals, req);
  await eventually(() =>
    assert.deepEqual(
      debug.sliccApprovalRunNoticeAnswers?.map((told) => told.phase),
      ['start', 'end']
    )
  );
  return { sent, warnings, answers: debug.sliccApprovalRunNoticeAnswers };
}

test('a Run now start and end notice carry the request’s words as argv, path first, next to the command they quote', async () => {
  const req = agentReq();
  const { notices, record: held } = await ran(req);
  for (const notice of notices) {
    assert.deepEqual(notice.argv, ['/usr/bin/printf', "it's %s\\n", 'two words']);
    assert.equal(notice.command, held.approval.command);
    assert.equal(notice.command, `/usr/bin/printf 'it'\\''s %s\\n' 'two words'`);
    assert.notEqual(notice.argv, req.argv);
  }
  assert.deepEqual(req.argv, ['printf', "it's %s\\n", 'two words']);
});

test('argv starts with the request’s resolved path, and with argv[0] only when the request has no path', () => {
  const argv = ['ls', '-l', '/root'];
  for (const notice of both({ path: '/usr/bin/ls', argv })) {
    assert.deepEqual(notice.argv, ['/usr/bin/ls', '-l', '/root']);
  }
  for (const replay of [{ argv }, { path: null, argv }]) {
    for (const notice of both(replay)) assert.deepEqual(notice.argv, ['ls', '-l', '/root']);
  }
  for (const notice of both({ path: '/usr/bin/true', argv: [] })) {
    assert.deepEqual(notice.argv, ['/usr/bin/true']);
  }
  assert.deepEqual(argv, ['ls', '-l', '/root']);
});

test('argv of 256 words goes, and argv of 257 words is left out, never cut, and the command still goes', () => {
  const words = (count) => ['x', ...Array.from({ length: count - 1 }, (_, i) => `w${i}`)];
  for (const notice of both({ path: '/usr/bin/x', argv: words(256) })) {
    assert.deepEqual(notice.argv, ['/usr/bin/x', ...words(256).slice(1)]);
  }
  for (const notice of both({ path: '/usr/bin/x', argv: words(257) })) {
    assert.equal('argv' in notice, false, `argv: ${notice.argv?.length} words`);
    assert.equal(notice.command, '/usr/bin/true');
  }
});

test('a word of 1024 UTF-16 units goes, and a word of 1025 units, as path, argv[0] or an argument, leaves argv out, never cut', () => {
  const ascii = 'a'.repeat(1024);
  const wide = '\u{1F600}'.repeat(512);
  for (const full of [ascii, wide]) {
    for (const notice of both({ path: '/usr/bin/x', argv: ['x', full] })) {
      assert.deepEqual(notice.argv, ['/usr/bin/x', full]);
    }
  }
  for (const full of [ascii, wide]) {
    const over = `${full}a`;
    const path = `/${full}`;
    for (const replay of [
      { path: '/usr/bin/x', argv: ['x', over] },
      { path, argv: ['x'] },
      { argv: [over, 'y'] },
    ]) {
      for (const notice of both(replay)) {
        assert.equal('argv' in notice, false, `argv: ${notice.argv?.map((word) => word.length)}`);
        assert.equal(notice.command, '/usr/bin/true');
      }
    }
  }
});

test('without a request’s words, argv is left out: no replay, a sudo -v, a word that isn’t text', () => {
  for (const replay of [
    undefined,
    { path: '/usr/bin/true', argv: ['true'], validate: true },
    { path: '/usr/bin/true', argv: 'true' },
    { path: '/usr/bin/true', argv: ['true', 1] },
    { argv: [] },
  ]) {
    for (const notice of both(replay)) {
      assert.equal('argv' in notice, false, `replay: ${JSON.stringify(replay)}`);
      assert.equal(notice.command, '/usr/bin/true');
    }
  }
});

test('an agent before 8.4.2 that refuses argv gets each notice once more without it, the same otherwise, and nothing is warned', async () => {
  const req = agentReq({ id: 'sudo-argv-older' });
  const { sent, warnings, answers } = await hosted(req, legacyAgent);
  assert.deepEqual(
    sent.map((notice) => [notice.phase, 'argv' in notice]),
    [
      ['start', true],
      ['start', false],
      ['end', true],
      ['end', false],
    ]
  );
  for (const [withArgv, without] of [
    [sent[0], sent[1]],
    [sent[2], sent[3]],
  ]) {
    const { argv, ...rest } = withArgv;
    assert.deepEqual(argv, ['/usr/bin/printf', "it's %s\\n", 'two words']);
    assert.deepEqual(without, rest);
    assert.equal(without.command, `/usr/bin/printf 'it'\\''s %s\\n' 'two words'`);
  }
  assert.deepEqual(
    answers.map((told) => told.delivered),
    [true, true]
  );
  assert.deepEqual(warnings, []);
});

test('the resend without argv happens once: when it is refused for the same reason, nothing is sent a third time', async () => {
  const { sent, warnings, answers } = await hosted(agentReq({ id: 'sudo-argv-twice' }), () => ({
    delivered: false,
    reason: NO_ARGV,
  }));
  assert.deepEqual(
    sent.map((notice) => [notice.phase, 'argv' in notice]),
    [
      ['start', true],
      ['start', false],
      ['end', true],
      ['end', false],
    ]
  );
  assert.deepEqual(
    answers.map((told) => [told.delivered, told.reason]),
    [
      [false, NO_ARGV],
      [false, NO_ARGV],
    ]
  );
  assert.deepEqual(warnings, [`approval run notice: ${NO_ARGV}`]);
});

test('when the resend without argv is refused for another reason, that second reason is the one recorded and warned', async () => {
  const { sent, warnings, answers } = await hosted(agentReq({ id: 'sudo-argv-gone' }), (notice) =>
    'argv' in notice ? { delivered: false, reason: NO_ARGV } : { delivered: false, reason: GONE }
  );
  assert.deepEqual(
    sent.map((notice) => [notice.phase, 'argv' in notice]),
    [
      ['start', true],
      ['start', false],
      ['end', true],
      ['end', false],
    ]
  );
  assert.deepEqual(
    answers.map((told) => [told.delivered, told.reason]),
    [
      [false, GONE],
      [false, GONE],
    ]
  );
  assert.deepEqual(warnings, [`approval run notice: ${GONE}`]);
});

test('an answer that says delivered: true is never resent, even with the unknown argv field as its reason', async () => {
  const { sent, warnings, answers } = await hosted(agentReq({ id: 'sudo-argv-told' }), () => ({
    delivered: true,
    reason: NO_ARGV,
  }));
  assert.deepEqual(
    sent.map((notice) => [notice.phase, 'argv' in notice]),
    [
      ['start', true],
      ['end', true],
    ]
  );
  assert.deepEqual(
    answers.map((told) => [told.delivered, told.reason]),
    [
      [true, NO_ARGV],
      [true, NO_ARGV],
    ]
  );
  assert.deepEqual(warnings, []);
});

for (const reason of [
  'target gone',
  'A run notice has no argv field',
  'A run notice has no pid field.',
  'argv is a list of at most 256 words of at most 1024 characters.',
]) {
  test(`a refusal that isn't exactly the unknown argv field ("${reason}") is not retried and is reported as it came`, async () => {
    const { sent, warnings, answers } = await hosted(
      agentReq({ id: `sudo-argv-other-${reason.length}` }),
      () => ({ delivered: false, reason })
    );
    assert.deepEqual(
      sent.map((notice) => [notice.phase, 'argv' in notice]),
      [
        ['start', true],
        ['end', true],
      ]
    );
    assert.deepEqual(
      answers.map((told) => [told.delivered, told.reason]),
      [
        [false, reason],
        [false, reason],
      ]
    );
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].endsWith(reason), warnings[0]);
  });
}

test('a notice that already has no argv is not sent again, even when the agent says it has no argv field', async () => {
  const long = 'a'.repeat(1025);
  const { sent, answers } = await hosted(
    agentReq({ id: 'sudo-argv-none', argv: ['printf', long] }),
    () => ({ delivered: false, reason: NO_ARGV })
  );
  assert.deepEqual(
    sent.map((notice) => [notice.phase, 'argv' in notice]),
    [
      ['start', false],
      ['end', false],
    ]
  );
  assert.equal(answers.length, 2);
});
