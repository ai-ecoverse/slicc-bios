import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { biosApprovalId, createApprovals, SUDO_RUN_PROTOCOL } from '../../src/seed/approvals.js';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

const UNSEEN = "The kernel's process list isn't available, so it can't be stopped.";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, what, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await pause(1);
  }
  assert.fail(`waited ${ms} ms for ${typeof what === 'function' ? what() : what}`);
}

function tabs() {
  const open = new Set();
  return () => {
    const end = {
      onmessage: null,
      postMessage(data) {
        for (const other of open)
          if (other !== end)
            setImmediate(() => {
              if (open.has(other)) other.onmessage?.({ data: structuredClone(data) });
            });
      },
      close() {
        open.delete(end);
      },
    };
    open.add(end);
    return end;
  };
}

const lone = () => ({ postMessage() {}, onmessage: null });

const ask = (id) => ({
  id,
  kind: 'sudo',
  path: '/usr/local/bin/job',
  argv: ['/usr/local/bin/job'],
  user: 'cone',
  uid: 1000,
  tag: JSON.stringify({ kind: 'agent', agentId: 'cone' }),
  target: 'root',
  cwd: '/',
  createdAt: Date.now(),
  expiresAt: Date.now() + 60_000,
  always: false,
  stdin: 'none',
  rootOnly: { '/': true },
  userWritable: [],
});

function kernelOf(pid) {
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

function listing(rows) {
  return { ps: async () => rows.map((entry) => ({ ...entry })) };
}

const proc = (pid, pgid, tag, uid = 0) => ({ pid, pgid, uid, state: 'S', tags: [tag] });

async function expire(approvals, req) {
  const ended = new AbortController();
  const pending = approvals.approve(req, { signal: ended.signal });
  const id = biosApprovalId(req.id);
  await until(() => approvals.port.list().some((item) => item.id === id), `${id} to be asked`);
  ended.abort('expired');
  assert.equal(await pending, 'deny');
  return id;
}

const row = (approvals, id) => approvals.port.history().find((entry) => entry.approval.id === id);

test('a run whose leader exits with processes left reports them as survivors, Stop signals exactly those, and the list clears once they are gone', async () => {
  const told = [];
  const kernel = kernelOf(50);
  const rows = [];
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => kernel,
    procs: () => listing(rows),
    pollMs: 5,
    lick: async (notice) => {
      told.push(notice);
    },
  });
  approvals.own();
  const id = await expire(approvals, ask('sudo-survivors-done'));
  const tag = `sudo-run:${id}`;
  await approvals.port.run(id);
  await until(() => row(approvals, id)?.run?.state === 'running', 'the run');
  rows.push(
    { ...proc(50, 50, tag), state: 'Z' },
    proc(51, 50, tag),
    proc(52, 52, tag),
    proc(53, 53, 'sudo-run:bios:another'),
    proc(54, 54, tag, 1000)
  );
  kernel.finish({ status: 0 });
  await until(() => row(approvals, id)?.run?.state === 'done', 'the leader to end');
  assert.equal(row(approvals, id).run.status, 0);
  assert.deepEqual(row(approvals, id).run.survivors, [51, 52]);
  await until(() => told.some((notice) => notice.phase === 'end'), 'the end notice');
  assert.deepEqual(told.find((notice) => notice.phase === 'end').survivors, [51, 52]);
  await approvals.port.stopRun(id);
  assert.deepEqual(kernel.kills, [
    ['kill', '-TERM', '51'],
    ['kill', '-TERM', '52'],
  ]);
  rows.length = 0;
  await until(() => row(approvals, id)?.run?.survivors === undefined, 'the survivors to clear');
  assert.equal(row(approvals, id).run.state, 'done');
  await assert.rejects(approvals.port.stopRun(id), /This request isn't running\./);
  assert.equal(kernel.kills.length, 2);
});

test('a stopped run whose processes outlive the stop reports them, and Stop on survivors a kill could not reach says why', async () => {
  const kernel = kernelOf(60);
  const rows = [];
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => kernel,
    procs: () => listing(rows),
    pollMs: 5,
    lick: async () => {},
  });
  approvals.own();
  const id = await expire(approvals, ask('sudo-survivors-stopped'));
  const tag = `sudo-run:${id}`;
  await approvals.port.run(id);
  await until(() => row(approvals, id)?.run?.state === 'running', 'the run');
  await approvals.port.stopRun(id);
  assert.deepEqual(kernel.kills, [['kill', '-TERM', '-60']]);
  assert.equal(row(approvals, id).run.state, 'stopped');
  rows.push(proc(61, 61, tag));
  kernel.finish({ status: 143, signal: 'SIGTERM' });
  await until(() => row(approvals, id)?.run?.survivors?.length === 1, 'the survivor');
  assert.deepEqual(row(approvals, id).run.survivors, [61]);
  assert.equal(row(approvals, id).run.state, 'stopped');
  kernel.answer = async () => ({
    status: 1,
    stdout: '',
    stderr: 'kill: (61) - Operation not permitted',
  });
  await assert.rejects(approvals.port.stopRun(id), {
    message: 'kill: (61) - Operation not permitted',
  });
  assert.deepEqual(row(approvals, id).run.survivors, [61]);
  kernel.answer = async () => {
    rows.length = 0;
    return { status: 1, stdout: '', stderr: 'kill: (61) - No such process' };
  };
  await approvals.port.stopRun(id);
  await until(() => row(approvals, id)?.run?.survivors === undefined, 'the survivor to clear');
  assert.equal(row(approvals, id).run.state, 'stopped');
});

test('Stop issues no kill for survivors that are forged, stale or foreign, and kills only the one that still carries the run', async () => {
  const open = tabs();
  const ownerEnd = open();
  const owner = createApprovals({ channel: ownerEnd, kernel: () => kernelOf(1), pollMs: 60_000 });
  owner.own();
  const next = kernelOf(2);
  const rows = [];
  const follower = createApprovals({
    channel: open(),
    kernel: () => next,
    procs: () => listing(rows),
    pollMs: 60_000,
    lick: async () => {},
  });
  const id = await expire(owner, ask('sudo-survivors-forged'));
  await until(() => row(follower, id)?.state === 'unanswered', 'the follower to see it');
  const tag = `sudo-run:${id}`;
  rows.push(
    { pid: 61, pgid: 61, uid: 0, state: 'S', tags: [] },
    proc(62, 62, 'sudo-run:bios:another'),
    proc(63, 63, tag, 1000),
    { ...proc(64, 64, tag), state: 'Z' },
    proc(66, 66, tag)
  );
  const forged = open();
  const history = follower.port.history().map((entry) =>
    entry.approval.id === id
      ? {
          ...entry,
          run: {
            state: 'done',
            by: 'you',
            at: Date.now(),
            pid: 60,
            survivors: [1, 61, 62, 63, 64, 65, 66],
          },
        }
      : entry
  );
  forged.postMessage({ history });
  await until(() => row(follower, id)?.run?.survivors?.length === 7, 'the forged survivors');
  forged.close();
  ownerEnd.close();
  follower.own();
  await follower.port.stopRun(id);
  assert.deepEqual(next.kills, [['kill', '-TERM', '66']]);
});

test('Stop issues no kill for a survivor whose pid an untagged process took over between the list and the kill', async () => {
  const kernel = kernelOf(80);
  const tagged = [];
  let reads = 0;
  let reuseAfter = Number.POSITIVE_INFINITY;
  const approvals = createApprovals({
    channel: lone(),
    kernel: () => kernel,
    procs: () => ({
      ps: async () => {
        reads += 1;
        const rows = tagged.map((entry) => ({ ...entry }));
        if (reads >= reuseAfter) tagged[0] = { pid: 81, pgid: 81, uid: 0, state: 'S', tags: [] };
        return rows;
      },
    }),
    pollMs: 60_000,
    lick: async () => {},
  });
  approvals.own();
  const id = await expire(approvals, ask('sudo-survivors-reused'));
  await approvals.port.run(id);
  await until(() => row(approvals, id)?.run?.state === 'running', 'the run');
  tagged.push(proc(81, 81, `sudo-run:${id}`));
  kernel.finish({ status: 0 });
  await until(() => row(approvals, id)?.run?.survivors?.join() === '81', 'the survivor');
  reuseAfter = reads + 1;
  await approvals.port.stopRun(id);
  assert.deepEqual(kernel.kills, []);
  assert.equal(tagged[0].tags.length, 0);
});

test('survivors a closed owner reported clear in the tab that takes over once its kernel lists processes', async () => {
  const open = tabs();
  const ownerEnd = open();
  const kernel = kernelOf(70);
  const rows = [];
  const owner = createApprovals({
    channel: ownerEnd,
    kernel: () => kernel,
    procs: () => listing(rows),
    pollMs: 5,
    lick: async () => {},
  });
  owner.own();
  let list = null;
  const follower = createApprovals({
    channel: open(),
    kernel: () => kernelOf(80),
    procs: () => list,
    pollMs: 5,
    lick: async () => {},
  });
  const id = await expire(owner, ask('sudo-survivors-handoff'));
  await owner.port.run(id);
  rows.push(proc(71, 70, `sudo-run:${id}`));
  kernel.finish({ status: 0 });
  await until(
    () => row(follower, id)?.run?.survivors?.join() === '71',
    'the follower to see the survivor'
  );
  ownerEnd.close();
  follower.own();
  await assert.rejects(follower.port.stopRun(id), { message: UNSEEN });
  assert.deepEqual(row(follower, id).run.survivors, [71]);
  list = listing([]);
  await until(() => row(follower, id)?.run?.survivors === undefined, 'the survivor to clear');
  assert.equal(row(follower, id).run.state, 'done');
});

function gated() {
  let answer;
  const answered = new Promise((resolve) => {
    answer = resolve;
  });
  return { answer: () => answer(), answered };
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

const never = new Promise(() => {});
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

const ci = Boolean(process.env.CI);

test('browser: a Run now whose script leaves a background process shows it as a survivor until Stop ends it', {
  skip: !ci && 'CI only, no local Chrome',
  timeout: 900_000,
}, async (t) => {
  const chrome = await launch({ timeout: 120_000 });
  after(() => chrome.close());
  const page = await chrome.page(t);
  await page.init(`() => {
    globalThis.sliccKernelDebug = true;
    globalThis.sliccApprovalRunNotice = (notice) => {
      (globalThis.survivorNotices ??= []).push(notice);
      return { delivered: true };
    };
  }`);
  await boot(page);
  const made = await page.evaluate(async () => {
    const approvals = globalThis.sliccApprovals;
    const client = await globalThis.sliccKernelClient();
    const who = await client.run(['id', '-u', 'cone']);
    if (who.status !== 0) throw new Error(who.stderr || 'no cone user');
    const path = '/usr/local/bin/slicc-survivor';
    const install = await client.run([
      'bash',
      '-c',
      [
        'mkdir -p /usr/local/bin',
        `printf '#!/bin/sh\\nsleep 600 &\\necho left\\n' > ${path}`,
        `chown 0:0 /usr /usr/local /usr/local/bin ${path}`,
        `chmod 0755 /usr /usr/local /usr/local/bin ${path}`,
      ].join(' && '),
    ]);
    if (install.status !== 0) throw new Error(install.stderr || install.stdout || 'no install');
    const asked = [];
    globalThis.sliccSudoAgent = {
      approve: async (req) => {
        asked.push(req);
        return 'deny';
      },
    };
    let req;
    try {
      const tried = await client.run(['bash', '-c', `sudo ${path} </dev/null`], {
        user: 'cone',
        cwd: '/',
        tag: JSON.stringify({ kind: 'agent', agentId: 'cone' }),
      });
      req = asked.find((entry) => entry.argv[0] === path);
      if (!req) throw new Error(tried.stderr || tried.stdout || `no sudo request for ${path}`);
    } finally {
      delete globalThis.sliccSudoAgent;
    }
    if (req.uid !== Number(who.stdout.trim())) throw new Error(`asked as uid ${req.uid}`);
    const id = `bios:${req.id}`;
    const ended = new AbortController();
    const pending = approvals.approve(req, { signal: ended.signal });
    for (let i = 0; i < 200 && !approvals.port.list().some((item) => item.id === id); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    ended.abort('expired');
    await pending;
    await approvals.port.run(id);
    return id;
  });

  const left = await page.evaluate(async (id) => {
    const runOf = () =>
      globalThis.sliccApprovals.port.history().find((entry) => entry.approval.id === id)?.run;
    const client = await globalThis.sliccKernelClient();
    const deadline = Date.now() + 60_000;
    let seen = null;
    while (Date.now() < deadline) {
      const run = runOf();
      const rows = run?.survivors?.length ? await client.ps() : [];
      const shown = (run?.survivors ?? []).map((pid) => {
        const found = rows.find((entry) => entry.pid === pid);
        return found
          ? {
              pid,
              ppid: found.ppid,
              pgid: found.pgid,
              uid: found.uid,
              argv: found.argv,
              tags: found.tags ?? (found.tag ? [found.tag] : []),
            }
          : { pid };
      });
      seen = {
        run,
        shown,
        notice: (globalThis.survivorNotices ?? []).find(
          (notice) => notice.id === id && notice.phase === 'end'
        ),
      };
      const sleeping = shown.some((entry) => /\bsleep 600$/.test(entry.argv?.join(' ') ?? ''));
      if (run?.state === 'done' && sleeping && seen.notice) return { ...seen, ready: true };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { ...seen, ready: false };
  }, made);
  t.diagnostic(`survivors: ${JSON.stringify(left.shown)}`);
  assert.equal(left.ready, true, `a sleep 600 survivor: ${JSON.stringify(left)}`);
  assert.equal(left.run.status, 0);
  for (const entry of left.shown) {
    assert.ok(entry.tags?.includes(`sudo-run:${made}`), JSON.stringify(entry));
    assert.equal(entry.uid, 0, JSON.stringify(entry));
    assert.notEqual(entry.pid, left.run.pid);
  }
  assert.ok(left.notice.survivors?.length, JSON.stringify(left.notice));
  for (const pid of left.notice.survivors) assert.ok(left.run.survivors.includes(pid));

  await page.evaluate((id) => globalThis.sliccApprovals.port.stopRun(id), made);
  const cleared = await page.evaluate(
    async ({ id, pids }) => {
      const runOf = () =>
        globalThis.sliccApprovals.port.history().find((entry) => entry.approval.id === id)?.run;
      const client = await globalThis.sliccKernelClient();
      const deadline = Date.now() + 60_000;
      let seen = null;
      while (Date.now() < deadline) {
        const rows = await client.ps();
        const alive = rows
          .filter((entry) => pids.includes(entry.pid) && entry.state !== 'Z')
          .map((entry) => ({ pid: entry.pid, argv: entry.argv }));
        seen = { run: runOf(), alive };
        if (!seen.run?.survivors && !alive.length) return { ...seen, ready: true };
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return { ...seen, ready: false };
    },
    { id: made, pids: left.run.survivors }
  );
  assert.equal(cleared.ready, true, `Stop to end the survivors: ${JSON.stringify(cleared)}`);
  assert.equal(cleared.run.state, 'done');
  assert.deepEqual(page.errors, []);
});
