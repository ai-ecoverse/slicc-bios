import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ci } from './approvals-run-now-fixture.mjs';
import { agentUp, ready } from './bios.mjs';
import { launch } from './chrome.mjs';

test('browser: timed-out agent sudo Run now goes through sudoRun, with notices and a hash refusal', {
  skip: !ci && 'CI only, no local Chrome',
  timeout: 900_000,
}, async (t) => {
  const chrome = await launch({
    agent: true,
    timeout: 120_000,
  });
  after(async () => {
    await chrome.close();
  });
  const page = await chrome.page(t);
  await page.init(`() => {
    globalThis.sliccKernelDebug = true;
  }`);
  await page.goto('/');
  await ready(page);
  await agentUp(page);
  const agentVersion = await page.evaluate(async () => {
    let dir = await navigator.storage.getDirectory();
    for (const part of ['opt', 'agent', 'node_modules', '@ai-ecoverse', 'slicc-agent'])
      dir = await dir.getDirectoryHandle(part);
    return JSON.parse(await (await (await dir.getFileHandle('package.json')).getFile()).text())
      .version;
  });
  t.diagnostic(`slicc-agent ${agentVersion}`);
  {
    const [major, minor] = agentVersion.split('.').map(Number);
    assert.ok(
      major > 7 || (major === 7 && minor >= 34),
      `need slicc-agent ≥ 7.34.0 for approvalRunNotice licks, got ${agentVersion}`
    );
  }

  const late = await page.evaluate(async () => {
    const approvals = globalThis.sliccApprovals;
    const client = await globalThis.sliccKernelClient();
    const idOut = await client.run(['id', '-u', 'cone']);
    if (idOut.status !== 0) throw new Error(idOut.stderr || 'no cone user');
    const coneUid = Number(idOut.stdout.trim());
    if (!Number.isInteger(coneUid)) throw new Error(`bad cone uid: ${idOut.stdout}`);
    const jobPath = '/home/cone/job.sh';
    const write = await client.run(
      [
        'bash',
        '-c',
        [
          `printf '#!/bin/sh\\necho one\\n' > ${jobPath}`,
          `chmod 755 ${jobPath}`,
          `test -x ${jobPath}`,
          `stat -c '%u %a' ${jobPath}`,
        ].join(' && '),
      ],
      { user: 'cone' }
    );
    if (write.status !== 0)
      throw new Error(write.stderr || write.stdout || 'could not write job.sh');
    const bytes = await client.fs.readFile(jobPath);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const sha256 = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    const okPath = '/usr/local/bin/slicc-run-now-ok';
    const install = await client.run([
      'bash',
      '-c',
      [
        'mkdir -p /usr/local/bin',
        `printf '#!/bin/sh\\nexit 0\\n' > ${okPath}`,
        'chown 0:0 /usr /usr/local /usr/local/bin',
        `chown 0:0 ${okPath}`,
        'chmod 0755 /usr /usr/local /usr/local/bin',
        `chmod 0755 ${okPath}`,
        `test -x ${okPath}`,
        `stat -c '%u %a' /usr /usr/local /usr/local/bin ${okPath}`,
      ].join(' && '),
    ]);
    if (install.status !== 0)
      throw new Error(install.stderr || install.stdout || `could not install ${okPath}`);
    const asked = [];
    globalThis.sliccSudoAgent = {
      approve: async (req) => {
        asked.push(req);
        return 'deny';
      },
    };
    const request = async (path) => {
      const tried = await client.run(['bash', '-c', `sudo ${path} </dev/null`], {
        user: 'cone',
        cwd: '/',
        tag: [
          JSON.stringify({ kind: 'agent', agentId: 'cone:cone' }),
          `slicc-clean:${crypto.randomUUID()}`,
        ],
      });
      const req = asked.find((entry) => entry.argv[0] === path);
      if (!req) throw new Error(tried.stderr || tried.stdout || `no sudo request for ${path}`);
      return req;
    };
    let ok;
    let bad;
    try {
      ok = await request(okPath);
      bad = await request(jobPath);
    } finally {
      delete globalThis.sliccSudoAgent;
    }
    if (ok.uid !== coneUid) throw new Error(`asked as uid ${ok.uid}, not ${coneUid}`);
    if (!bad.userWritable?.some((file) => file.path === jobPath && file.sha256 === sha256))
      throw new Error(`job.sh was asked with ${JSON.stringify(bad.userWritable)}, not ${sha256}`);
    const expire = async (req) => {
      const ended = new AbortController();
      const pending = approvals.approve(req, { signal: ended.signal });
      const approvalId = `bios:${req.id}`;
      for (
        let i = 0;
        i < 100 && !approvals.port.list().some((item) => item.id === approvalId);
        i += 1
      )
        await new Promise((resolve) => setTimeout(resolve, 0));
      ended.abort('expired');
      await pending;
    };
    await expire(ok);
    await expire(bad);
    const rewrite = await client.run(
      [
        'bash',
        '-c',
        [
          `printf '#!/bin/sh\\necho two\\n' > ${jobPath}`,
          `chmod 755 ${jobPath}`,
          `test -x ${jobPath}`,
        ].join(' && '),
      ],
      { user: 'cone' }
    );
    if (rewrite.status !== 0)
      throw new Error(rewrite.stderr || rewrite.stdout || 'could not rewrite job.sh');
    const after = await client.fs.readFile(jobPath);
    const afterDigest = await crypto.subtle.digest('SHA-256', after);
    const afterSha = [...new Uint8Array(afterDigest)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    if (afterSha === sha256) throw new Error('job.sh hash did not change after rewrite');
    const history = () =>
      document.querySelector('slicc-app').model.approvals.history?.() ?? approvals.port.history();
    return {
      okId: `bios:${ok.id}`,
      badId: `bios:${bad.id}`,
      okPath,
      jobPath,
      sha256,
      afterSha,
      history: history().map((entry) => ({
        id: entry.approval.id,
        state: entry.state,
        reason: entry.reason,
        runnable: entry.runnable,
        command: entry.approval.command,
        kind: entry.approval.requester.kind,
      })),
      surface: Boolean(
        document.querySelector('slicc-app')?.surfaces?.some((item) => item.id === 'approvals')
      ),
      hasHistory: typeof document.querySelector('slicc-app').model.approvals.history === 'function',
    };
  });

  assert.equal(late.surface, true);
  assert.equal(late.hasHistory, true);
  const okRow = late.history.find((entry) => entry.id === late.okId);
  const badRow = late.history.find((entry) => entry.id === late.badId);
  assert.equal(okRow?.state, 'unanswered');
  assert.equal(okRow?.runnable, true);
  assert.equal(okRow?.kind, 'agent');
  assert.equal(badRow?.runnable, true);

  await page.evaluate(() => document.querySelector('slicc-app').show?.('approvals'));
  await page.until((sel) => {
    const walk = (root) => {
      const found = root.querySelector(sel);
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return !!walk(document);
  }, 'slicc-approvals-panel');

  const sudoRunDump = (okId, before) =>
    page.evaluate(
      (id, prior) => {
        const allSudoRun = () => {
          const { agent } = document.querySelector('slicc-app').model;
          return agent
            .messages(agent.active())
            .filter((message) => message.role === 'lick' && message.channel === 'sudo-run')
            .map((message) => ({
              approval: message.approval,
              channel: message.channel,
              title: message.title ?? '',
              text: message.text ?? '',
              body: message.body ?? '',
            }));
        };
        const licks = allSudoRun()
          .filter((message) => message.approval === id)
          .slice(prior);
        const record = document
          .querySelector('slicc-app')
          .model.approvals.history()
          .find((entry) => entry.approval.id === id);
        return {
          run: record?.run,
          licks,
          allSudoRun: allSudoRun(),
          notices: globalThis.sliccApprovalRunNotices ?? null,
          answers: globalThis.sliccApprovalRunNoticeAnswers ?? null,
        };
      },
      okId,
      before
    );

  const before = await page.evaluate((okId) => {
    const { agent } = document.querySelector('slicc-app').model;
    return agent
      .messages(agent.active())
      .filter(
        (message) =>
          message.role === 'lick' && message.channel === 'sudo-run' && message.approval === okId
      ).length;
  }, late.okId);

  const startedAt = Date.now();
  const afterDone = await page.evaluate(async (okId) => {
    await document.querySelector('slicc-app').model.approvals.run(okId);
    const history = () => document.querySelector('slicc-app').model.approvals.history();
    for (
      let i = 0;
      i < 200 && history().find((entry) => entry.approval.id === okId)?.run?.state !== 'done';
      i += 1
    )
      await new Promise((resolve) => setTimeout(resolve, 20));
    const record = history().find((entry) => entry.approval.id === okId);
    return { run: record?.run };
  }, late.okId);
  const doneAt = Date.now();
  assert.equal(afterDone.run?.state, 'done');
  assert.equal(afterDone.run?.status, 0);
  assert.equal(typeof afterDone.run?.pid, 'number');

  const lickDeadline = Date.now() + 90_000;
  let ran = await sudoRunDump(late.okId, before);
  while (ran.licks.length < 2 && Date.now() < lickDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    ran = await sudoRunDump(late.okId, before);
  }
  ran = {
    ...ran,
    run: ran.run ?? afterDone.run,
    doneMs: doneAt - startedAt,
    lickWaitMs: Date.now() - doneAt,
  };

  assert.equal(
    ran.licks.length,
    2,
    `sudo-run licks for ${late.okId}: ${JSON.stringify({
      licks: ran.licks,
      allSudoRun: ran.allSudoRun,
      notices: ran.notices,
      answers: ran.answers,
      doneMs: ran.doneMs,
      lickWaitMs: ran.lickWaitMs,
    })}`
  );
  assert.equal(ran.licks[0].channel, 'sudo-run');
  assert.equal(ran.licks[0].approval, late.okId);
  assert.match(ran.licks[0].title, /sudo runs now/);
  assert.match(ran.licks[0].text, /the owner ran your timed-out sudo request/);
  assert.match(ran.licks[0].body, /Output: \//);
  assert.match(ran.licks[0].body, /\.slicc\/sudo-runs\//);
  assert.doesNotMatch(ran.licks[0].body, /Its output isn't shown here/);
  assert.equal(ran.licks[1].channel, 'sudo-run');
  assert.equal(ran.licks[1].approval, late.okId);
  assert.match(ran.licks[1].text, /your late sudo run ended: exit 0/);
  assert.match(ran.licks[1].body, /Its output isn't shown here/);
  assert.match(ran.licks[1].body, /\.slicc\/sudo-runs\//);
  assert.equal(ran.run.stdout, ran.licks[0].body.match(/Output: (\S+)/)?.[1]);
  assert.match(
    ran.licks[1].body,
    new RegExp(`${ran.run.stdout.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
  );
  assert.match(
    ran.licks[1].body,
    new RegExp(`${ran.run.stderr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
  );
  assert.deepEqual(
    ran.licks.map((lick) =>
      /sudo runs now/.test(lick.title)
        ? `${lick.approval}:start`
        : /late sudo run ended/.test(lick.text)
          ? `${lick.approval}:end`
          : null
    ),
    [`${late.okId}:start`, `${late.okId}:end`]
  );

  const refused = await page.evaluate(async (badId) => {
    const licksOf = (id) => {
      const { agent } = document.querySelector('slicc-app').model;
      return agent
        .messages(agent.active())
        .filter(
          (message) =>
            message.role === 'lick' && message.channel === 'sudo-run' && message.approval === id
        );
    };
    const before = licksOf(badId).length;
    const error = await document
      .querySelector('slicc-app')
      .model.approvals.run(badId)
      .then(
        () => null,
        (err) => err.message
      );
    const history = () => document.querySelector('slicc-app').model.approvals.history();
    for (let i = 0; i < 100; i += 1) {
      const record = history().find((entry) => entry.approval.id === badId);
      if (record?.run?.state === 'failed' || error) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    const record = history().find((entry) => entry.approval.id === badId);
    return {
      error,
      run: record?.run ?? null,
      licks: licksOf(badId).length - before,
    };
  }, late.badId);

  assert.match(refused.run?.error ?? refused.error ?? '', /changed since it was requested/);
  assert.equal(refused.run?.state, 'failed');
  assert.equal(refused.licks, 0);

  await page.evaluate((id) => {
    const walk = (root) => {
      const found = root.querySelector('slicc-approvals-panel');
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    const panel = walk(document);
    if (!panel) throw new Error('no slicc-approvals-panel');
    if (typeof panel.reveal === 'function') panel.reveal(id);
    else {
      panel.filter = 'timed-out';
      panel.shadowRoot?.querySelector('[data-filter="timed-out"]')?.click();
    }
  }, late.okId);

  const dumpApprovals = () =>
    page.evaluate((want) => {
      const walk = (root, visit) => {
        visit(root);
        for (const element of root.querySelectorAll?.('*') ?? []) {
          if (element.shadowRoot) walk(element.shadowRoot, visit);
        }
      };
      const rows = [];
      let panel = null;
      walk(document, (root) => {
        if (!panel && root.querySelector)
          panel = root.querySelector('slicc-approvals-panel') ?? panel;
        for (const row of root.querySelectorAll?.('li.row') ?? []) {
          rows.push({
            dataId: row.getAttribute('data-id'),
            state: row.getAttribute('data-state'),
            kind: row.getAttribute('data-kind'),
            text: (row.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
          });
        }
      });
      const history =
        document
          .querySelector('slicc-app')
          ?.model?.approvals?.history?.()
          ?.map((entry) => ({
            id: entry.approval?.id,
            state: entry.state,
            reason: entry.reason,
            runnable: entry.runnable,
            run: entry.run?.state,
          })) ?? null;
      return {
        want,
        filter: panel?.filter ?? null,
        dataFilterShown: panel?.shadowRoot
          ?.querySelector('[data-filter-shown]')
          ?.getAttribute('data-filter-shown'),
        filters: [...(panel?.shadowRoot?.querySelectorAll('[data-filter]') ?? [])].map((el) => ({
          filter: el.getAttribute('data-filter'),
          pressed: el.getAttribute('aria-pressed'),
          selected: el.classList.contains('selected'),
        })),
        empty: panel?.shadowRoot?.querySelector('[data-empty]')?.textContent?.trim() ?? null,
        rows,
        history,
      };
    }, late.okId);

  let row;
  try {
    row = await page.until((id) => {
      const walk = (root) => {
        const found = [...(root.querySelectorAll?.('li.row') ?? [])].find(
          (el) => el.getAttribute('data-id') === id
        );
        if (found) return found;
        for (const element of root.querySelectorAll?.('*') ?? []) {
          const inner = element.shadowRoot && walk(element.shadowRoot);
          if (inner) return inner;
        }
        return null;
      };
      return walk(document);
    }, late.okId);
  } catch (error) {
    const dump = await dumpApprovals().catch((dumpError) => ({
      dumpFailed: dumpError.message,
    }));
    throw new Error(`${error.message}\napprovals dump: ${JSON.stringify(dump, null, 2)}`);
  }
  assert.ok(row);

  assert.deepEqual(page.errors, []);
});
