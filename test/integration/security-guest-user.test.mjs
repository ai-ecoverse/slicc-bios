import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel, memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { closeAtStart, GUESTS } from '../../src/seed/guest-folders.js';
import { byUser, userGlobals } from '../../src/seed/packages.js';
import { deviceGroups, kernelSource } from '../../src/seed/users.js';
import { eventually } from './bios.mjs';
import {
  GUEST,
  groupsOf,
  guestKernel,
  KINDS,
  OTHER,
  READING,
  SEAT,
  SEATS,
  SPEC,
  WORK,
} from './security-guest-user-fixture.mjs';

const RETRIES = 'pnpm_config_fetch_retries';
const KERNELS = [
  {
    kernel: 'a kernel that connects without a network',
    without: [],
    http: /ENETUNREACH|^fetch failed$/,
  },
  {
    kernel: 'an earlier kernel',
    without: ['connect-network-false'],
    http: /^Programs a guest starts can't go online in SLICC\.$/,
  },
];
const ALL_RULE = 'NOPASSWD ALL Cmnd *\n';

for (const { kernel: name, without, http } of KERNELS) {
  test(`a guest’s programs run as a kernel user of their own, without sudo, crontabs and the network, and may ask for captures, with ${name}`, async (t) => {
    const { kernel, source, client, run, seat, seen } = await guestKernel(t, { without });
    await kernel.writeFile('/etc/sudoers.d/owner', ALL_RULE);
    await seat();
    const { uid, home, groups } = await source.users.add(SPEC);
    assert.equal(home, `/home/${GUEST}`);
    assert.deepEqual(
      [groups.includes(27), await groupsOf(kernel, GUEST)],
      [false, [GUESTS, 'users']]
    );
    const guest = await client(WORK);
    assert.equal((await run(guest, ['who'])).stdout, GUEST);
    const { mode, uid: owner } = await guest.fs.stat(home);
    assert.deepEqual([mode & 0o7777, owner], [0o700, uid]);
    const cone = await client({ user: 'cone', agentId: 'cone:cone' });
    await assert.rejects(cone.fs.readdir(home), { code: 'EACCES' });
    assert.equal((await run(cone, ['sudo', '-n', 'who'])).stdout, 'root');

    const said = JSON.parse((await run(guest, ['reach', ...KINDS])).stdout);
    assert.match(said.http, http);
    assert.equal(said['capture.screen'], 'answered');
    assert.match(said['open.url'], /EACCES/);
    const sudo = await run(guest, ['sudo', '-n', 'who']);
    assert.deepEqual([sudo.status, sudo.stdout], [1, '']);
    const crontab = await run(guest, ['crontab', '-'], { stdin: '* * * * * who\n' });
    assert.notEqual(crontab.status, 0);
    assert.deepEqual([seen.sudo, seen.used], [[], []]);
  });

  test(`a program a guest leaves running keeps the guest’s rights after the connection closes, with ${name}`, async (t) => {
    const { kernel, source, client, rootClient, run, seat, seen } = await guestKernel(t, {
      without,
    });
    await kernel.writeFile('/etc/sudoers.d/owner', ALL_RULE);
    await seat();
    const { home } = await source.users.add(SPEC);
    const guest = await client(WORK);
    assert.equal((await run(guest, ['leave'])).status, 0);
    await eventually(async () => assert.equal(await rootClient.fs.exists(`${home}/waiting`), true));
    await guest.close();
    await rootClient.fs.writeFile(`${home}/go`, '');
    await eventually(async () => assert.equal(await rootClient.fs.exists(`${home}/said`), true));
    const said = JSON.parse(await rootClient.fs.readText(`${home}/said`));
    assert.match(said.http, http);
    assert.match(said.sudo, /not allowed/);
    assert.deepEqual([seen.sudo, seen.used], [[], []]);
  });
}

for (const { kernel: name, without } of KERNELS)
  test(`pnpm doesn’t repeat a guest’s requests on a connection without a network, unless the guest says so, with ${name}`, async (t) => {
    const { source, client, run, seat } = await guestKernel(t, { without });
    const preset = without.length ? 'unset' : '0';
    await seat();
    await source.users.add(SPEC);
    const variable = async (who, options) =>
      (await run(who, ['variable', RETRIES], options)).stdout;
    const guest = await client(WORK);
    assert.equal(await variable(guest), preset);
    assert.equal(await variable(guest, { env: { OTHER: '1' } }), preset);
    assert.equal(await variable(guest, { env: { [RETRIES]: '2' } }), '2');
    assert.equal(await variable(await client({ user: 'cone', agentId: 'cone:cone' })), 'unset');
  });

test('a guest’s connection takes the calls its tools make and refuses every other one', async (t) => {
  const { source, client, run, seat, seen } = await guestKernel(t);
  await seat();
  const { home, uid } = await source.users.add(SPEC);
  const guest = await client(WORK);
  const file = `${home}/notes/a.txt`;
  await guest.fs.mkdir(`${home}/notes`);
  await guest.fs.writeFile(file, 'one');
  assert.equal(await guest.fs.readText(file), 'one');
  assert.equal((await guest.fs.stat(file)).uid, uid);
  assert.equal((await guest.fs.lstat(file)).size, 3);
  assert.equal(await guest.fs.realpath(file), file);
  await guest.fs.rename(file, `${home}/notes/b.txt`);
  assert.deepEqual(await guest.fs.readdir(`${home}/notes`), ['b.txt']);
  await guest.fs.rm(`${home}/notes`);
  assert.equal(await guest.fs.exists(file), false);
  const traced = [];
  const trace = await guest.trace('a run', ({ events }) => void traced.push(...events));
  const stay = await guest.spawn(['stay'], { cwd: '/', tag: 'a run' });
  await eventually(() => assert.ok(traced.length > 0));
  assert.deepEqual(
    (await guest.ps()).map((row) => [row.pid, row.uid]),
    [[stay.pid, uid]]
  );
  await guest.kill(stay.pid, 'SIGKILL');
  assert.equal((await stay.ended).signal, 'SIGKILL');
  await trace.close();

  const refusals = {
    'a program as a user it names': () => run(guest, ['who'], { user: GUEST }),
    'a terminal': () => guest.openTerminal(['who'], { cwd: '/' }),
    'a watch': () => guest.fs.watch([home], {}, () => {}),
    'a link': () => guest.fs.symlink('/etc/passwd', `${home}/link`),
    'a link’s target': () => guest.fs.readlink(`${home}/link`),
    'a mount': () => guest.mount({ type: 'tmpfs', source: 'none', target: home }),
    'an unmount': () => guest.umount(home),
    'the mounts': () => guest.mounts(),
    'a kernel port': () => guest.dial({ port: 3128 }),
    'a request': () => guest.fetch({ url: 'https://example.test/', method: 'GET', headers: [] }),
    'a browser': () => guest.serveCdp(() => {}),
    'a facade': () => guest.serveFacade('linux', () => {}),
    'a sudo run': () => guest.sudoRun({}, {}),
  };
  for (const [what, call] of Object.entries(refusals))
    await assert.rejects(call(), { code: 'EPERM', message: /^bios refuses guest:/ }, what);
  assert.deepEqual(seen.used, []);

  const port = await source.connect(WORK);
  const answers = [];
  port.addEventListener('message', ({ data }) => answers.push(data));
  port.start();
  port.postMessage({ hello: { protocol: [1, 18], requests: { 'open.url': {} }, devices: true } });
  await eventually(() => assert.ok(answers.some(({ hello }) => hello && !hello.error)));
  port.postMessage({ id: 1, op: 'ps', net: 'fetch', nid: 7, url: 'https://example.test/' });
  port.postMessage({ embedderReply: 1 });
  port.postMessage({ id: 2, op: 'fs', method: 'exists', args: ['/etc/passwd'] });
  await eventually(() => assert.deepEqual(answers.at(-1), { id: 2, result: true }));
  assert.deepEqual(answers.at(-2), { id: 1, result: [] });
  assert.deepEqual(seen.used, []);
});

test('SLICC refuses with EPERM any other way to add or connect a guest, and never removes one or puts it in a group', async (t) => {
  const { kernel, source, seat } = await guestKernel(t);
  await seat();
  await source.users.add(SPEC);
  const before = await kernel.groups.list();
  const { sudo: _sudo, ...noSudo } = WORK;
  const { spawn: _spawn, ...noSpawn } = READING;
  const refusals = {
    'another umask': () => source.users.add({ ...SPEC, umask: 0o022 }),
    'another home mode': () => source.users.add({ ...SPEC, homeMode: 0o755 }),
    'no home mode': () => source.users.add({ name: GUEST, umask: 0o077 }),
    groups: () => source.users.add({ ...SPEC, groups: [] }),
    'a home': () => source.users.add({ ...SPEC, home: '/home/cone' }),
    'a home group': () => source.users.add({ ...SPEC, homeGroup: 'cone' }),
    'a short key': () => source.users.add({ ...SPEC, name: 'guest-012345678' }),
    'an upper-case key': () => source.users.add({ ...SPEC, name: 'guest-0123456ABC' }),
    'a longer name': () => source.users.add({ ...SPEC, name: `${GUEST}-x` }),
    'a dream': () => source.users.add({ ...SPEC, name: 'dream-0123456789' }),
    removal: () => source.users.remove(GUEST),
    'joining the cone': () => source.groups.addMember('cone', GUEST),
    'leaving the cone': () => source.groups.removeMember('cone', GUEST),
    'joining the guest': () => source.groups.addMember(GUEST, 'cone'),
    'no option': () => source.connect(noSudo),
    'sudo allowed': () => source.connect({ ...WORK, sudo: true }),
    'one option more': () => source.connect({ ...WORK, network: true }),
    'another guest’s key': () => source.connect({ ...WORK, agentId: 'guest:9876543210' }),
    'the guest as the agent': () => source.connect({ ...WORK, agentId: 'root' }),
    'the guest as nobody': () => source.connect({ ...WORK, agentId: null }),
    'the guest as the reader': () => source.connect({ ...READING, user: GUEST }),
    'the cone as the guest': () => source.connect({ ...WORK, user: 'cone' }),
    'the reader without an option': () => source.connect(noSpawn),
    'the reader that may write': () => source.connect({ ...READING, readonly: false }),
    'root as the reader': () => source.connect({ ...READING, user: 'root' }),
    'a scoop as the reader': () => source.connect({ ...READING, user: 'scoop-a' }),
    'a reader without a key': () => source.connect({ ...READING, agentId: 'guest:reads' }),
    'a dream that connects': () =>
      source.connect({ user: 'dream-0123456789', agentId: 'dream:0123456789' }),
  };
  for (const [what, call] of Object.entries(refusals))
    await assert.rejects(async () => call(), { code: 'EPERM', message: /^bios refuses / }, what);
  assert.deepEqual(await kernel.groups.list(), before);
});

test('a kernel that lacks one of the options, or doesn’t say what it has, runs nothing for a guest', async (t) => {
  const { kernel, requests, seat } = await guestKernel(t);
  await seat();
  const asking = (supports) =>
    kernelSource(
      { users: kernel.users, groups: kernel.groups, supports, connect: assert.fail },
      requests,
      assert.fail
    );
  const options = ['connect-sudo-false', 'connect-spawn-false', 'connect-readonly'];
  for (const [what, supports] of [
    ['no answer', undefined],
    ['a wrong answer', () => 'yes'],
    ...options.map((lacks) => [lacks, (name) => name !== lacks]),
  ]) {
    const source = asking(supports);
    assert.equal(
      source.supports('connect-sudo-false'),
      what.startsWith('connect-') && what !== options[0]
    );
    for (const call of [
      () => source.users.add(SPEC),
      () => source.connect(WORK),
      () => source.connect(READING),
    ])
      await assert.rejects(async () => call(), { code: 'ENOSYS' }, what);
  }
  for (const users of ['off', 'report']) {
    const other = await guestKernel(t, { users });
    assert.equal(other.source.supports('connect-readonly'), true);
    for (const options of [WORK, READING])
      await assert.rejects(async () => other.source.connect(options), { code: 'EPERM' }, users);
  }
});

test('a guest connects while its seat’s file says that the seat is live, and reads its own cone’s files', async (t) => {
  const { kernel, rootClient, source, files, seat } = await guestKernel(t);
  const ended = (what, options = WORK) =>
    assert.rejects(async () => source.connect(options), { code: 'ESTALE' }, what);
  await kernel.users.add(SPEC);
  await ended('no folder');
  await seat({}, `${SEATS}/9876543210.json`);
  await ended('no file');
  for (const fields of [
    { expiresAt: 0 },
    { expiresAt: Date.now() - 1000 },
    { expiresAt: '2999-01-01' },
    { expiresAt: undefined },
    { v: 2 },
    { cone: 'root' },
    { cone: undefined },
  ]) {
    await seat(fields);
    await ended(JSON.stringify(fields));
    await ended(JSON.stringify(fields), READING);
  }
  const broken = {
    'no JSON': () => kernel.writeFile(SEAT, '{"v":1'),
    null: () => kernel.writeFile(SEAT, 'null'),
    'a file others can read': () => kernel.chmod(SEAT, 0o644),
    'a file its group can write': () => kernel.chmod(SEAT, 0o620),
    'a folder others can enter': () => kernel.chmod(SEATS, 0o755),
    'a file of another user': () => files(['chown', SEAT, 1000, 0]),
    'a file of another group': () => files(['chown', SEAT, 0, 1000]),
    'a folder of another user': () => files(['chown', SEATS, 1000, 0]),
    'a link': () => files(['rename', SEAT, `${SEATS}/moved`], ['symlink', 'moved', SEAT]),
    'a folder in its place': () => files(['unlink', SEAT], ['mkdir', SEAT, { mode: 0o600 }]),
  };
  for (const [what, breaks] of Object.entries(broken)) {
    await rootClient.fs.rm(SEATS);
    await seat();
    await source.connect(WORK);
    await breaks();
    await ended(what);
  }
  await rootClient.fs.rm(SEATS);
  await seat({ expiresAt: Date.now() + 60_000, cone: 'cone-2' });
  await source.connect(WORK);
  await kernel.users.add({ name: 'cone-2' });
  await source.connect({ ...READING, user: 'cone-2' });
  await assert.rejects(async () => source.connect(READING), { code: 'EPERM' });
});

test('a seat counts again after SLICC couldn’t read its file once', async (t) => {
  const { kernel, seat } = await guestKernel(t);
  await seat();
  await kernel.users.add(SPEC);
  let broken = true;
  const source = kernelSource(kernel, undefined, async (port) => {
    if (broken) throw new Error('no answer');
    return attachKernel(port);
  });
  await assert.rejects(async () => source.connect(WORK), { code: 'ESTALE' });
  broken = false;
  await source.connect(WORK);
});

test('a guest’s user is in the guests’ group, in no agent’s group, no device group and not in sudo after a boot, after it is added and when it connects', async (t) => {
  const { kernel, source, client, seat } = await guestKernel(t);
  await seat();
  await kernel.users.add({ name: OTHER });
  await kernel.users.add(SPEC);
  await kernel.groups.add('friends', { gid: 700 });
  await kernel.groups.removeMember('sudo', GUEST);
  await closeAtStart(kernel, attachKernel);
  const listed = async () =>
    (await kernel.groups.list()).map((group) => ({ ...group, members: group.members.sort() }));
  const before = await listed();
  const groups = ['cone', 'sudo', 'dialout', 'plugdev', 'bluetooth', 'audio', 'scoop-a', OTHER];
  const steps = {
    'at boot': async () => {
      await deviceGroups(kernel);
      await closeAtStart(kernel, attachKernel);
    },
    'when added': () => source.users.add(SPEC),
    'before it connects': () => client(WORK),
  };
  for (const [when, step] of Object.entries(steps)) {
    for (const group of groups) await kernel.groups.addMember(group, GUEST);
    await kernel.groups.removeMember(GUESTS, GUEST);
    await step();
    assert.deepEqual(await listed(), before, when);
  }
  await kernel.groups.addMember('friends', GUEST);
  await client(WORK);
  assert.deepEqual(await groupsOf(kernel, GUEST), ['friends', GUESTS, 'users']);
});

test('Install / Update looks for packages in no guest’s home', async () => {
  const root = memoryRoot();
  const put = async (path, text) => {
    const names = path.split('/');
    const name = names.pop();
    let folder = root;
    for (const part of names) folder = await folder.getDirectoryHandle(part, { create: true });
    const file = await (await folder.getFileHandle(name, { create: true })).createWritable();
    await file.write(text);
    await file.close();
  };
  const users = ['cone', GUEST, 'dream-0123456789', 'ada'];
  const rows = users.map((name, at) => `${name}:x:${1000 + at}:${1000 + at}::/home/${name}:`);
  await put('etc/passwd', [...rows, 'broken:x:1004'].join('\n'));
  for (const user of users) {
    const at = `home/${user}/.local/share/pnpm/global/v11/one`;
    await put(`${at}/package.json`, '{"dependencies":{"tool":"1.0.0"}}');
    await put(`${at}/node_modules/tool/package.json`, '{"version":"1.0.0"}');
  }
  const owned = byUser(await userGlobals(root));
  assert.deepEqual(
    owned.get('tool').map(({ user }) => user),
    ['cone', 'ada']
  );
});
