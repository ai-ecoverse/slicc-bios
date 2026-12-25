import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { READS_HOMES } from '../../src/seed/guest-homes.js';
import { ready, toolsSettled } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ timeout: 120000 });
after(() => chrome.close());

const KEY = '0123456789';
const GUEST = `guest-${KEY}`;
const AGENT = `guest:${KEY}`;
const SEAT = `/var/lib/slicc/agent/guests/${KEY}.json`;

async function asGuest({ user, agentId, seat, kernelModule, agent }) {
  const root = await globalThis.sliccKernelClient();
  const { kernelSource } = await import('/os/users.js');
  const { attachKernel } = await import(kernelModule);
  const source = kernelSource(window.probeKernel, undefined, attachKernel, { agent });
  const client = async (options) => attachKernel(await source.connect(options));
  const failed = (call) =>
    call.then(
      () => 'no error',
      ({ code }) => code
    );
  const work = { user, agentId, sudo: false };
  const reading = {
    user: 'cone',
    agentId: `${agentId}:reads`,
    readonly: true,
    spawn: false,
    sudo: false,
  };
  const said = { noSeat: await failed(source.connect(work)) };
  const write = 'umask 077 && mkdir -p "${1%/*}" && printf %s "$2" > "$1"';
  const text = JSON.stringify({ v: 1, cone: 'cone', expiresAt: null });
  said.wrote = await root.run(['bash', '-c', write, 'seat', seat, text], { cwd: '/' });
  const { home } = await source.users.add({ name: user, homeMode: 0o700, umask: 0o077 });
  const guest = await client(work);
  const run = (script) => guest.run(['bash', '-c', script], { cwd: home });
  said.home = home;
  said.who = await run('id -un && echo hi > ~/note && stat -c %a ~ ~/note');
  said.sudo = await run('sudo -n true');
  said.offline = window.probeKernel.supports('connect-network-false');
  said.web = await run('curl -sS -w " %{http_code}" https://example.com/');
  said.stores = await window.probeKernel.users.quota(user);
  const start = performance.now();
  said.pnpm = await run('pnpm add is-odd');
  said.pnpmSeconds = (performance.now() - start) / 1000;
  said.note = await guest.fs.readText(`${home}/note`);
  said.port = await failed(guest.dial({ port: 9222 }));

  const cone = await client({ user: 'cone', agentId: 'cone:cone' });
  await cone.fs.writeFile('/home/cone/mine.md', 'mine');
  const reads = await client(reading);
  said.mine = await reads.fs.readText('/home/cone/mine.md');
  said.stored = await failed(reads.fs.writeFile('/home/cone/mine.md', 'x'));
  said.temporary = await run('f=$(mktemp) && echo "${f%/*}"');
  said.outside = [];
  for (const folder of ['/tmp', '/home', '/var/guests', '/var/log', '/var/lib/slicc/agent'])
    said.outside.push(await failed(guest.fs.readdir(folder)));
  said.theirs = await failed(reads.fs.readFile(`${home}/note`));

  const until = async (check) => {
    const from = performance.now();
    while (!(await check()) && performance.now() - from < 20_000)
      await new Promise((resolve) => setTimeout(resolve, 10));
    return Math.round(performance.now() - from);
  };
  const loop =
    'echo on; n=0; until [ -e ~/stop ]; do { read -r x < /late/x; } 2>/dev/null && n=$((n + 1)); done; echo $n';
  let read = '';
  const looping = await guest.spawn(['bash', '-c', loop], {
    cwd: home,
    onStdout: (bytes) => {
      read += new TextDecoder().decode(bytes);
    },
  });
  await until(() => read.includes('on'));
  const moved = 'mkdir /usr/late && echo x > /usr/late/x && mv /usr/late /late';
  said.moved = await root.run(['bash', '-c', moved], { cwd: '/' });
  said.lateMs = await until(async () => ((await root.fs.stat('/late')).mode & 0o7777) === 0o705);
  said.late = await failed(guest.fs.readFile('/late/x'));
  await guest.fs.writeFile(`${home}/stop`, '');
  await looping.ended;
  said.lateReads = read.trim().split('\n').at(-1);
  for (const each of [guest, reads]) await each.close();
  return said;
}

test('in the page, a guest’s programs run as their own kernel user without sudo and without the internet, and its cone’s files are read over a connection that does nothing else', async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    window.sliccKernelDebug = true;
    window.sliccCutoverKernel = (create) => async (options) => {
      window.probeKernel = await create(options);
      return window.probeKernel;
    };
    window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
  });
  await page.goto('/');
  await ready(page);
  await toolsSettled(page);
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  const said = await page.evaluate(asGuest, {
    user: GUEST,
    agentId: AGENT,
    seat: SEAT,
    kernelModule: '/node_modules/@ai-ecoverse/slicc-kernel/dist/index.js',
    agent: READS_HOMES,
  });
  assert.equal(said.noSeat, 'ESTALE');
  assert.equal(said.wrote.status, 0, said.wrote.stderr);
  assert.equal(said.home, `/var/guests/${GUEST}`);
  assert.deepEqual([said.who.stdout, said.who.stderr], [`${GUEST}\n700\n600\n`, '']);
  assert.notEqual(said.sudo.status, 0);
  assert.equal(said.offline, true);
  assert.ok(said.stores?.limit > 0 && said.stores.used > 0, JSON.stringify(said.stores));
  assert.deepEqual([said.web.status, said.web.stdout], [7, ' 000']);
  assert.match(said.web.stderr, /Failed to connect to example\.com:443/);
  assert.notEqual(said.pnpm.status, 0);
  assert.match(said.pnpm.stderr, /ENETUNREACH/);
  assert.ok(said.pnpmSeconds < 30, `pnpm gave up after ${said.pnpmSeconds} s`);
  assert.equal(said.note, 'hi\n');
  assert.equal(said.port, 'EPERM');
  assert.deepEqual(
    [said.temporary.stdout, said.temporary.stderr],
    [`/var/guests/${GUEST}/tmp\n`, '']
  );
  assert.deepEqual(said.outside, Array(5).fill('EACCES'));
  assert.deepEqual([said.mine, said.stored, said.theirs], ['mine', 'EPERM', 'EACCES']);
  assert.equal(said.moved.status, 0, said.moved.stderr);
  console.log(`a folder moved into /: ${said.lateReads} reads, closed after ${said.lateMs} ms`);
  assert.equal(said.late, 'EACCES', `${said.lateReads} reads in ${said.lateMs} ms`);
  assert.deepEqual(page.errors, []);
});
