import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ci } from './approvals-survivors-fixture.mjs';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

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
        tag: JSON.stringify({ kind: 'agent', agentId: 'cone:cone' }),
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
