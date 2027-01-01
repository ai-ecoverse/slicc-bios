import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { boot, eventually, toolsSettled } from './bios.mjs';
import { launch } from './chrome.mjs';
import { CLI } from './cli.mjs';
import { startHub } from './fake-hub.mjs';
import { followers, ownerBrowser, STEP, signedInSite, terminal } from './lease-cli-fixture.mjs';

const AGENT = JSON.stringify({ kind: 'agent', agentId: 'cone:cone' });

const hub = await startHub();
const chrome = await launch({ timeout: 120000 });
after(async () => {
  hub.close();
  await chrome.close();
});

test('an agent in seven asks for a lease, the owner approves it in slicc lease review, and the agent reads the signed-in page under it until the owner revokes it and until it runs out', {
  skip: !CLI,
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const site = await signedInSite();
  t.after(() => site.close());
  const home = await mkdtemp(join(tmpdir(), 'sl-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: home,
    TERM: 'dumb',
    SLICC_NO_UPDATE_CHECK: '1',
    SLICC_NO_TELEMETRY: '1',
    SLICC_DISCOVERY: 'isolated',
    SLICC_LEASE_HUB: hub.url,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_RUNTIME_DIR: home,
  };
  t.diagnostic(execFileSync(CLI, ['--version'], { env, encoding: 'utf8' }).trim());
  const { owner, page: original, endpoint } = await ownerBrowser(t, site, home);
  const { billing, receipt } = site.sites;

  const page = await chrome.page(t);
  await page.init(`() => {
    globalThis.sliccKernelDebug = true;
    localStorage.setItem('slicc-os.tray-hub', ${JSON.stringify(hub.url)});
  }`);
  await boot(page);
  await toolsSettled(page);
  await page.until(() => typeof globalThis.sliccRequestsClient === 'function');
  const agent = (command) =>
    page.evaluate(
      async ([command, tag]) => {
        globalThis.agentClient ??= await globalThis.sliccRequestsClient();
        const { status, stdout, stderr } = await globalThis.agentClient.run(
          ['bash', '-c', command],
          { cwd: '/tmp', tag }
        );
        return { status, stdout, stderr };
      },
      [command, AGENT]
    );
  const refused = async (command, reason) => {
    const r = await agent(command);
    assert.notEqual(r.status, 0, `${command}: ${JSON.stringify(r)}`);
    assert.equal(r.stdout, '', command);
    assert.match(r.stderr, new RegExp(`"reason":"${reason}"`), `${command}: ${r.stderr}`);
  };
  const jobStatus = async () => JSON.parse((await agent('lease status')).stdout);
  const ended = (reason) =>
    page
      .within(STEP, async () => {
        const r = await globalThis.agentClient.run(['bash', '-c', 'lease status'], { cwd: '/tmp' });
        return JSON.parse(r.stdout).job === 'ended' && r.stdout;
      })
      .then((seen) => assert.deepEqual(JSON.parse(seen), { job: 'ended', reason }));
  const granted = () =>
    execFileSync(CLI, ['lease', 'status'], { env, encoding: 'utf8' })
      .trim()
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => JSON.parse(line).active ?? []);
  async function stopFollower() {
    const ours = followers(endpoint);
    assert.equal(ours.length, 1, 'one lease-only follower for the owner browser');
    process.kill(ours[0], 'SIGTERM');
    await eventually(() => assert.deepEqual(followers(endpoint), [], 'the follower exited'));
  }

  const protectedStart = await agent('lease start --allow https://www.sliccy.ai --for 5m');
  assert.notEqual(protectedStart.status, 0);
  assert.match(protectedStart.stderr, /E_SCOPE/);
  assert.deepEqual(await jobStatus(), { job: 'none' });

  async function approved(label, ttl, approval) {
    const started = await agent(`lease start --allow ${billing} --for ${ttl}`);
    assert.equal(started.status, 0, started.stderr);
    t.diagnostic(`lease start:\n${started.stdout}`);
    const handle = /^Lease: ([\w-]+)$/m.exec(started.stdout)?.[1];
    const review = new RegExp(
      `^slicc lease review (--to jkt:([\\w-]{43}) --allow (\\S+) --for ${ttl})$`,
      'm'
    ).exec(started.stdout);
    const seven = /fingerprint \(the review asks for the requester's\): ([0-9a-f]{64})$/m.exec(
      started.stdout
    )?.[1];
    assert.ok(handle && review && seven, started.stdout);
    assert.equal(review[3], billing);
    await refused(`lease exec playwright-cli --lease ${handle} snapshot`, 'E_PENDING');
    const pty = terminal(t, [CLI, 'lease', 'review', ...review[1].split(' ')], env);
    await pty.wait('literal loopback HTTP origin: ');
    pty.keys(`${endpoint}\n`);
    await pty.wait('Local link label: ');
    pty.keys(`${label}\n`);
    const shown = await pty.wait('(not from the hub): ');
    const broker = /Broker SHA-256 fingerprint for \S+: ([0-9a-f]{64})/.exec(shown)?.[1];
    assert.ok(broker, shown);
    pty.keys(`${seven}\n`);
    const paired = await agent(`lease pair ${broker}`);
    assert.equal(paired.status, 0, paired.stderr);
    const joinUrl = /^Join URL .*: (\S+)$/m.exec(paired.stdout)?.[1];
    assert.ok(joinUrl, paired.stdout);
    await pty.wait('join URL here');
    pty.keys(`${joinUrl}\n`);
    await pty.wait('type REVIEW: ');
    await refused(`lease exec playwright-cli --lease ${handle} goto ${billing}`, 'E_PENDING');
    assert.equal(owner.pages().length, 1, 'no task tab before approval');
    pty.keys('REVIEW\n');
    const decision = await pty.wait('or Enter to cancel: ');
    assert.ok(decision.includes(`jkt:${review[2]}`), decision);
    pty.keys('APPROVE\n');
    await pty.wait(`Approved for ${approval} from approval.`);
    return handle;
  }

  const handle = await approved('seven', '5m', '5m0s');
  const tab = owner.waitForEvent('page', { timeout: STEP });
  const goto = await agent(`lease exec playwright-cli --lease ${handle} goto ${billing}`);
  assert.equal(goto.status, 0, goto.stderr);
  assert.equal(goto.stdout.trim(), 'OK');
  const task = await tab;
  for (const n of [1, 2]) {
    const snapshot = await agent(`lease exec playwright-cli --lease ${handle} snapshot`);
    assert.equal(snapshot.status, 0, snapshot.stderr);
    assert.match(snapshot.stdout, /Invoice 1042/, `snapshot ${n}: ${snapshot.stdout}`);
    assert.doesNotMatch(snapshot.stdout, /Sign in to see your invoices/);
  }
  await refused(`lease exec playwright-cli --lease ${handle} goto ${receipt}/r/1042`, 'E_SCOPE');
  await refused(
    `lease exec playwright-cli --lease ${handle} goto https://seven.sliccy.ai/`,
    'E_SCOPE'
  );
  await refused(`lease exec playwright-cli --lease ${handle} click e1`, 'E_UNSUPPORTED');
  assert.equal(site.submitted(), 0);

  const active = granted();
  assert.equal(active.length, 1, JSON.stringify(active));
  const closed = task.waitForEvent('close', { timeout: STEP });
  execFileSync(CLI, ['lease', 'revoke', active[0].lease], { env, stdio: 'pipe' });
  await closed;
  await refused(`lease exec playwright-cli --lease ${handle} snapshot`, 'E_REVOKED');
  await refused(`lease exec playwright-cli --lease ${handle} goto ${billing}`, 'E_REVOKED');
  assert.equal(owner.pages().length, 1, 'revoke closes only the task tab');
  assert.ok(owner.pages()[0] === original);
  assert.deepEqual(await jobStatus(), {
    job: 'running',
    paired: true,
    linked: true,
    pending: false,
    active: false,
  });
  await stopFollower();
  await ended('E_REVOKED');
  await refused(`lease exec playwright-cli --lease ${handle} snapshot`, 'E_REVOKED');

  const brief = await approved('seven-brief', '15s', '15s');
  const read = await agent(`lease exec playwright-cli --lease ${brief} goto ${billing}`);
  assert.equal(read.status, 0, read.stderr);
  const before = await agent(`lease exec playwright-cli --lease ${brief} snapshot`);
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stdout, /Invoice 1042/);
  await ended('E_EXPIRED');
  await refused(`lease exec playwright-cli --lease ${brief} snapshot`, 'E_EXPIRED');
  await stopFollower();
  assert.equal((await agent('lease stop')).status, 0);
  assert.deepEqual(await jobStatus(), { job: 'none' });
});
