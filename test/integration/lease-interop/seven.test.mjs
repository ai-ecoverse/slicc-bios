import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { findBrowser } from '@ai-ecoverse/slicc-cdp';
import { chromium } from 'playwright-core';
import { boot, eventually } from '../bios.mjs';
import { launch } from '../chrome.mjs';
import { startHub } from '../fake-hub.mjs';

const STEP = 60000;
const AGENT = JSON.stringify({ kind: 'agent', agentId: 'cone:cone' });

function required(name) {
  const path = process.env[name];
  if (!path?.startsWith('/')) throw new Error(`Missing verified fixture input: ${name}`);
  return path;
}

function terminal(t, argv, env) {
  const child = spawn('python3', ['-c', 'import pty,sys; pty.spawn(sys.argv[1:])', ...argv], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let screen = '';
  let seen = 0;
  const waiting = new Set();
  const look = () => {
    for (const wait of [...waiting]) wait();
  };
  child.stdout.on('data', (chunk) => {
    screen += chunk;
    look();
  });
  child.stderr.on('data', (chunk) => {
    screen += chunk;
    look();
  });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
  });
  return {
    screen: () => screen,
    wait(text, ms = STEP) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const at = screen.indexOf(text, seen);
          if (at === -1) return;
          waiting.delete(check);
          clearTimeout(timer);
          seen = at + text.length;
          resolve(screen.slice(0, seen));
        };
        const timer = setTimeout(() => {
          waiting.delete(check);
          reject(
            new Error(`the review never printed ${JSON.stringify(text)}; it showed:\n${screen}`)
          );
        }, ms);
        waiting.add(check);
        check();
      });
    },
    keys: (text) => child.stdin.write(text),
    exited,
  };
}

async function ownerBrowser(t, app, home) {
  const profile = join(home, 'owner');
  const owner = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH ?? (await findBrowser())?.executable,
    headless: true,
    args: [
      '--remote-debugging-port=0',
      '--use-mock-keychain',
      '--no-proxy-server',
      `--ignore-certificate-errors-spki-list=${app.spki}`,
      '--host-resolver-rules=MAP *.example.test 127.0.0.1, MAP cross.test 127.0.0.1',
    ],
  });
  t.after(() => owner.close());
  const page = owner.pages()[0];
  await page.goto(`${app.sites.billing}/owner-session`);
  await page.evaluate(() => window.invoiceReady);
  const session = (await owner.cookies(app.sites.billing))
    .filter((c) => c.name === '__Host-fixture')
    .map(({ httpOnly, secure, sameSite }) => ({ httpOnly, secure, sameSite }));
  assert.deepEqual(session, [{ httpOnly: true, secure: true, sameSite: 'Strict' }]);
  const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
  assert.ok(port > 1023 && (port < 9222 || port > 9229), `disposable owner port ${port}`);
  return { owner, page, endpoint: `http://127.0.0.1:${port}` };
}

async function installRequester(page) {
  const root = required('SLICC_LEASE_REQUESTER');
  const files = await Promise.all(
    ['bin/slicc.wasm', 'host/slicc-host.mjs', 'package.json'].map(async (path) => [
      path,
      (await readFile(join(root, path))).toString('base64'),
    ])
  );
  await page.evaluate(async (files) => {
    const client = await globalThis.sliccKernelClient();
    try {
      const dir = '/opt/user/node_modules/@ai-ecoverse/wasi-slicc';
      for (const [path, encoded] of files) {
        const dest = dir + '/' + path;
        await client.fs.mkdir(dest.slice(0, dest.lastIndexOf('/')), { recursive: true });
        await client.fs.writeFile(dest, Uint8Array.fromBase64(encoded));
      }
    } finally {
      await client.close();
    }
  }, files);
}

const hub = await startHub();
const chrome = await launch({ timeout: 120000 });
after(async () => {
  hub.close();
  await chrome.close();
});

test('an agent in seven asks for a lease, the owner approves it in the released slicc review, and the agent reads the signed-in page under it until revoke, disconnect and expiry', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const go = required('SLICC_LEASE_BROKER');
  const fixture = await import(pathToFileURL(required('SLICC_LEASE_PAGE_FIXTURE')).href);
  const app = await fixture.leasePageFixture({ sameSite: 'Strict' });
  t.after(() => app.close());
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
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_RUNTIME_DIR: home,
  };
  t.diagnostic(execFileSync(go, ['--version'], { env, encoding: 'utf8' }).trim());
  const { owner, page: original, endpoint } = await ownerBrowser(t, app, home);
  const { billing, receipt } = app.sites;

  const page = await chrome.page(t);
  await page.init(`() => {
    globalThis.sliccKernelDebug = true;
    localStorage.setItem('slicc-os.tray-hub', ${JSON.stringify(hub.url)});
  }`);
  await boot(page);
  await page.until(() => typeof globalThis.sliccRequestsClient === 'function');
  let wasi = false;
  const agent = (command) =>
    page.evaluate(
      async ([command, tag, wasi]) => {
        globalThis.agentClient ??= await globalThis.sliccRequestsClient();
        const { status, stdout, stderr } = await globalThis.agentClient.run(
          ['bash', '-c', command],
          { cwd: '/tmp', tag, ...(wasi ? { user: 'cone' } : {}) }
        );
        return { status, stdout, stderr };
      },
      [wasi && command.startsWith('lease ') ? 'slicc ' + command : command, AGENT, wasi]
    );
  const refused = async (command, reason) => {
    const r = await agent(command);
    assert.notEqual(r.status, 0, `${command}: ${JSON.stringify(r)}`);
    assert.equal(r.stdout, '', command);
    assert.match(r.stderr, new RegExp(`"reason":"${reason}"`), `${command}: ${r.stderr}`);
    return r;
  };
  t.diagnostic(`playwright-cli ${(await agent('playwright-cli --version')).stdout.trim()}`);

  const protectedStart = await agent('lease start --allow https://www.sliccy.ai --for 5m');
  assert.notEqual(protectedStart.status, 0);
  assert.match(protectedStart.stderr, /E_SCOPE/);
  assert.deepEqual(JSON.parse((await agent('lease status')).stdout), { job: 'none' });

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
    const pty = terminal(t, [go, 'lease', 'review', ...review[1].split(' ')], env);
    await pty.wait('literal loopback HTTP origin: ');
    pty.keys(`${endpoint}\n`);
    await pty.wait('Local link label: ');
    pty.keys(`${label}\n`);
    await pty.wait('not a page address): ');
    pty.keys(`${hub.url}\n`);
    const shown = await pty.wait('(not from the hub): ');
    const broker = /Broker SHA-256 fingerprint for \S+: ([0-9a-f]{64})/.exec(shown)?.[1];
    assert.ok(broker, shown);
    const paired = await agent(`lease pair ${broker}`);
    assert.equal(paired.status, 0, paired.stderr);
    const prefix = `slicc-pair-v1:` + seven + ':';
    const joinUrl = wasi
      ? paired.stdout.trim().startsWith(prefix) && paired.stdout.trim().slice(prefix.length)
      : /^Join URL .*: (\S+)$/m.exec(paired.stdout)?.[1];
    assert.ok(joinUrl, 'missing or mismatched synthetic requester pairing reply');
    pty.keys(`${seven}\n`);
    await pty.wait('join URL here');
    pty.keys(`${joinUrl}\n`);
    await pty.wait('type REVIEW: ');
    await refused(`lease exec playwright-cli --lease ${handle} goto ${billing}`, 'E_PENDING');
    assert.equal(owner.pages().length, 1, 'no task tab before approval');
    pty.keys('REVIEW\n');
    const decision = await pty.wait('APPROVE');
    assert.ok(decision.includes(`jkt:${review[2]}`), decision);
    pty.keys('APPROVE\n');
    await pty.wait(`Approved for ${approval}`);
    return handle;
  }

  const handle = await approved('seven', '5m', '5m0s');
  const tab = owner.waitForEvent('page', { timeout: STEP });
  const goto = await agent(`lease exec playwright-cli --lease ${handle} goto ${billing}`);
  assert.equal(goto.status, 0, goto.stderr);
  assert.equal(goto.stdout.trim(), 'OK');
  const task = await tab;
  await task.waitForFunction(() => window.invoiceReady);
  await task.evaluate(() => window.invoiceReady);
  for (const n of [1, 2]) {
    const snapshot = await agent(`lease exec playwright-cli --lease ${handle} snapshot`);
    assert.equal(snapshot.status, 0, snapshot.stderr);
    assert.match(snapshot.stdout, /Invoice 1042/, `snapshot ${n}: ${snapshot.stdout}`);
    assert.doesNotMatch(snapshot.stdout, /Synthetic session required|Support frame fixture only/);
    t.diagnostic(`snapshot ${n}: ${snapshot.stdout.replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  await refused(`lease exec playwright-cli --lease ${handle} goto ${receipt}/r/1042`, 'E_SCOPE');
  await refused(
    `lease exec playwright-cli --lease ${handle} goto https://seven.sliccy.ai/`,
    'E_SCOPE'
  );
  await refused(`lease exec playwright-cli --lease ${handle} click e1`, 'E_UNSUPPORTED');
  assert.equal(app.submitted(), 0);

  const status = execFileSync(go, ['lease', 'status'], { env, encoding: 'utf8' });
  const active = status
    .trim()
    .split('\n')
    .flatMap((line) => JSON.parse(line).active ?? []);
  assert.equal(active.length, 1, status);
  const [{ lease: jti }] = active;
  const closed = task.waitForEvent('close', { timeout: STEP });
  execFileSync(go, ['lease', 'revoke', jti], { env, stdio: 'pipe' });
  await closed;
  await refused(`lease exec playwright-cli --lease ${handle} snapshot`, 'E_REVOKED');
  await refused(`lease exec playwright-cli --lease ${handle} goto ${billing}`, 'E_REVOKED');
  assert.equal(owner.pages().length, 1, 'revoke closes only the task tab');
  assert.ok(owner.pages()[0] === original);
  assert.deepEqual(JSON.parse((await agent('lease status')).stdout), {
    job: 'running',
    paired: true,
    linked: true,
    pending: false,
    active: false,
  });

  async function stopFixtureFollower() {
    const followers = () =>
      execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' })
        .split('\n')
        .map((line) => line.trim().split(/\s+/))
        .filter(
          ([, binary, stdin, command, flag, browser]) =>
            binary === go &&
            stdin === '-' &&
            command === 'follow' &&
            flag === '--lease-browser' &&
            browser === endpoint
        )
        .map(([pid]) => Number(pid));
    const ours = followers();
    assert.equal(ours.length, 1, 'one fixture broker follower for the disposable browser');
    process.kill(ours[0], 'SIGTERM');
    await eventually(() =>
      assert.deepEqual(followers(), [], 'fixture broker follower should have exited')
    );
  }
  await stopFixtureFollower();
  const ended = await page.within(STEP, async () => {
    const client = globalThis.agentClient;
    const r = await client.run(['bash', '-c', 'lease status'], { cwd: '/tmp' });
    return JSON.parse(r.stdout).job === 'ended' && r.stdout;
  });
  assert.deepEqual(JSON.parse(ended), { job: 'ended', reason: 'E_REVOKED' });
  await refused(`lease exec playwright-cli --lease ${handle} snapshot`, 'E_REVOKED');

  const brief = await approved('seven-brief', '5s', '5s');
  const read = await agent(`lease exec playwright-cli --lease ${brief} goto ${billing}`);
  assert.equal(read.status, 0, read.stderr);
  const expired = await page.within(STEP, async () => {
    const r = await globalThis.agentClient.run(['bash', '-c', 'lease status'], { cwd: '/tmp' });
    return JSON.parse(r.stdout).job === 'ended' && r.stdout;
  });
  assert.deepEqual(JSON.parse(expired), { job: 'ended', reason: 'E_EXPIRED' });
  await refused(`lease exec playwright-cli --lease ${brief} snapshot`, 'E_EXPIRED');
  await stopFixtureFollower();
  await installRequester(page);
  wasi = true;
  const version = await agent('slicc --version');
  assert.equal(version.stdout.trim(), 'slicc 0.0.0-lease-interop', version.stderr);
  assert.deepEqual(JSON.parse((await agent('lease status')).stdout), { job: 'none' });
  const request = await approved('seven-wasi', '5m', '5m0s');
  const newTab = owner.waitForEvent('page', { timeout: STEP });
  const nav = await agent(`lease exec playwright-cli --lease ${request} goto ${billing}`);
  assert.equal(nav.status, 0, nav.stderr);
  const leasedTab = await newTab;
  await leasedTab.waitForFunction(() => window.invoiceReady);
  const snapshot = await agent(`lease exec playwright-cli --lease ${request} snapshot`);
  assert.equal(snapshot.status, 0, snapshot.stderr);
  assert.match(snapshot.stdout, /Invoice 1042/);
  await refused(`lease exec playwright-cli --lease ${request} goto ${receipt}/r/1042`, 'E_SCOPE');
  const registry = execFileSync(go, ['lease', 'status'], { env, encoding: 'utf8' });
  const issued = registry
    .trim()
    .split('\n')
    .flatMap((line) => JSON.parse(line).active ?? []);
  assert.equal(issued.length, 1);
  execFileSync(go, ['lease', 'revoke', issued[0].lease], { env, stdio: 'pipe' });
  await refused(`lease exec playwright-cli --lease ${request} snapshot`, 'E_REVOKED');
  await stopFixtureFollower();
  assert.equal((await agent('lease stop')).status, 0);
  assert.deepEqual(JSON.parse((await agent('lease status')).stdout), { job: 'none' });
  t.diagnostic(
    'journey: E_SCOPE for seven, E_PENDING, APPROVE, goto OK, 2 signed-in snapshots, E_SCOPE, E_UNSUPPORTED, E_REVOKED, ended on disconnect, ended on expiry'
  );
});
