import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { bounded } from './full-storage-security-fixture.mjs';
import {
  AGENT,
  DREAM,
  groupsOf,
  kernelOf,
  OTHER,
  PLACEHOLDER,
  READS,
  SPEC,
} from './security-dreams-fixture.mjs';

const PRIVILEGED = ['cone', 'cone-2', 'sudo', 'dialout', 'plugdev', 'bluetooth', 'audio'];

test('the calls a knowledge-base dream makes all work on the real kernel, its user joins no privileged group, and cones and scoops keep their groups', async (t) => {
  const { kernel, source, client, run } = await kernelOf(t);
  await source.users.add({ name: 'cone-2', groups: ['sudo'], homeMode: 0o710, umask: 0o077 });
  await source.users.add({ name: 'scoop-a', groups: ['cone'], homeGroup: 'cone', umask: 0o027 });
  const people = ['cone', 'cone-2', 'scoop-a'];
  const memberships = async () => Promise.all(people.map((name) => groupsOf(kernel, name)));
  const before = await memberships();
  assert.deepEqual(before, [
    ['audio', 'bluetooth', 'dialout', 'plugdev', 'sudo', 'users'],
    ['audio', 'bluetooth', 'cone', 'dialout', 'plugdev', 'sudo', 'users'],
    ['audio', 'bluetooth', 'cone', 'dialout', 'plugdev', 'users'],
  ]);

  const added = await source.users.add(SPEC);
  assert.equal(added.home, `/home/${DREAM}`);
  assert.equal(added.umask, 0o002);
  assert.deepEqual(await groupsOf(kernel, DREAM), ['users']);
  await kernel.groups.add('friends', { gid: 700 });
  for (const group of ['cone', 'cone-2', 'friends', 'sudo']) {
    await source.groups.removeMember(group, DREAM);
    await kernel.groups.addMember(group, DREAM);
    await source.groups.removeMember(group, DREAM);
  }
  assert.deepEqual(await groupsOf(kernel, DREAM), ['users']);
  await assert.rejects(source.groups.removeMember(DREAM, DREAM), { code: 'EINVAL' });
  await assert.rejects(source.groups.removeMember('strangers', DREAM), { code: 'ENOENT' });

  const dream = await client(DREAM, AGENT);
  assert.equal((await run(dream, ['who'])).stdout, DREAM);
  await dream.fs.writeFile(`/home/${DREAM}/note.md`, 'filed');
  const cone = await client('cone', 'cone:cone');
  await cone.fs.writeFile('/home/cone/private.md', 'mine');
  await assert.rejects(dream.fs.readFile('/home/cone/private.md'), { code: 'EACCES' });
  await assert.rejects(dream.fs.writeFile('/home/cone/planted.md', 'x'), { code: 'EACCES' });
  assert.equal(await (await client('cone', READS)).fs.readText('/home/cone/private.md'), 'mine');
  assert.equal((await (await client('cone-2', READS)).fs.stat('/home/cone-2')).isDirectory, true);
  assert.deepEqual(await memberships(), before);
  assert.deepEqual(await groupsOf(kernel, DREAM), ['users']);
});

test('every other call for a dream is refused with EPERM and changes no group', async (t) => {
  const { kernel, source } = await kernelOf(t);
  await source.users.add(SPEC);
  await source.users.add({ name: 'scoop-a', groups: ['cone'], homeGroup: 'cone' });
  await kernel.users.add({ name: OTHER });
  const before = await kernel.groups.list();
  const refusals = {
    groups: () => source.users.add({ ...SPEC, groups: [] }),
    'groups cone': () => source.users.add({ ...SPEC, groups: ['cone'] }),
    'groups sudo': () => source.users.add({ ...SPEC, groups: ['sudo'] }),
    homeGroup: () => source.users.add({ ...SPEC, homeGroup: 'cone' }),
    home: () => source.users.add({ ...SPEC, home: '/home/cone' }),
    'a short key': () => source.users.add({ ...SPEC, name: 'dream-012345678' }),
    'an upper-case key': () => source.users.add({ ...SPEC, name: 'dream-0123456ABC' }),
    'a longer name': () => source.users.add({ ...SPEC, name: `${DREAM}-x` }),
    'a cone whose home is a dream’s': () =>
      source.users.add({ name: 'cone-2', groups: ['sudo'], homeGroup: DREAM }),
    'a scoop in a dream’s group': () => source.users.add({ name: 'scoop-b', groups: [DREAM] }),
    'removing the user': () => source.users.remove(DREAM),
    'the dream with another key': () =>
      source.connect({ user: DREAM, agentId: 'dream:9876543210' }),
    'the dream as a reader': () => source.connect({ user: DREAM, agentId: READS }),
    'the dream as a cone': () => source.connect({ user: DREAM, agentId: 'cone:cone' }),
    'the dream without an agent': () => source.connect({ user: DREAM }),
    'the dream with a null agent': () => source.connect({ user: DREAM, agentId: null }),
    'the cone as a dream': () => source.connect({ user: 'cone', agentId: AGENT }),
    'a scoop as a reader': () => source.connect({ user: 'scoop-a', agentId: READS }),
    'root as a reader': () => source.connect({ user: 'root', agentId: READS }),
    'a reader without a key': () => source.connect({ user: 'cone', agentId: 'dream:reads' }),
    'a reader that isn’t text': () => source.connect({ user: 'cone', agentId: [READS] }),
    ...Object.fromEntries(
      [...PRIVILEGED, 'users', 'root', OTHER, 'scoop-a'].map((group) => [
        `joining ${group}`,
        () => source.groups.addMember(group, DREAM),
      ])
    ),
    ...Object.fromEntries(
      ['cone', 'scoop-a', OTHER, DREAM, 'root', 'nobody'].map((user) => [
        `${user} in the dream's group`,
        () => source.groups.addMember(DREAM, user),
      ])
    ),
    'the cone leaving the dream’s group': () => source.groups.removeMember(DREAM, 'cone'),
    'a cone leaving sudo': () => source.groups.removeMember('sudo', 'cone'),
    'a scoop leaving sudo': () => source.groups.removeMember('sudo', 'scoop-a'),
    'nobody leaving the cone’s group': () => source.groups.removeMember('cone', 'nobody'),
  };
  for (const [what, call] of Object.entries(refusals))
    await assert.rejects(
      async () => call(),
      (error) => error.code === 'EPERM' && /^bios refuses /.test(error.message),
      what
    );
  assert.deepEqual(await kernel.groups.list(), before);
});

test('a dream user an earlier version left in privileged groups leaves them at boot, on add and before it connects, and nobody else does', async (t) => {
  const { kernel, source, client, boot } = await kernelOf(t);
  await source.users.add({ name: 'cone-2', groups: ['sudo'] });
  await source.users.add({ name: 'scoop-a', groups: ['cone'] });
  for (const name of [DREAM, OTHER]) await kernel.users.add({ name });
  await kernel.groups.add('friends', { gid: 700 });
  const before = await kernel.groups.list();
  const privilege = async () => {
    for (const group of [...PRIVILEGED, 'scoop-a', OTHER])
      await kernel.groups.addMember(group, DREAM);
    assert.equal((await groupsOf(kernel, DREAM)).length, PRIVILEGED.length + 3);
  };

  await privilege();
  await kernel.groups.addMember('sudo', OTHER);
  await boot();
  assert.deepEqual(await kernel.groups.list(), before);

  await privilege();
  await source.users.add(SPEC);
  assert.deepEqual(await kernel.groups.list(), before);

  await privilege();
  await kernel.groups.addMember('friends', DREAM);
  await client(DREAM, AGENT);
  assert.deepEqual(await groupsOf(kernel, DREAM), ['friends', 'users']);
});

test('the connection that reads as the cone only reads files: it starts no program, not even a sudo command the cone may run unasked, writes nothing, sends no request and sees no /proc, /dev or /sys', async (t) => {
  const { kernel, source, client, run, asked } = await kernelOf(t);
  await source.users.add(SPEC);
  await kernel.writeFile('/etc/sudoers.d/cone', 'NOPASSWD cone Cmnd *\n');
  const cone = await client('cone', 'cone:cone');
  assert.equal((await run(cone, ['sudo', '-n', 'who'])).stdout, 'root');
  await cone.fs.writeFile('/home/cone/private.md', 'mine');
  const tree = async () => [
    await cone.fs.readdir('/home/cone'),
    await cone.fs.readText('/home/cone/private.md'),
  ];
  const before = await tree();

  const reads = await client('cone', READS);
  assert.equal(await reads.fs.readText('/home/cone/private.md'), 'mine');
  for (const method of ['stat', 'lstat'])
    assert.equal((await reads.fs[method]('/home/cone/private.md')).size, 4, method);
  assert.equal(await reads.fs.realpath('/home/cone/private.md'), '/home/cone/private.md');
  await assert.rejects(reads.fs.readText('/home/cone/none.md'), { code: 'ENOENT' });
  for (const path of ['/proc/self/environ', '/dev/clipboard', '/dev/sealed', '/sys/class/dmi/id'])
    await assert.rejects(reads.fs.readFile(path), { code: 'ENOENT' }, path);

  const file = '/home/cone/private.md';
  const request = { url: 'https://example.test/', method: 'GET', headers: [] };
  const refusals = {
    'a program': () => reads.run(['who'], { cwd: '/' }),
    sudo: () => reads.run(['sudo', '-n', 'who'], { cwd: '/' }),
    'a terminal': () => reads.openTerminal(['who'], { cwd: '/' }),
    'a signal': () => reads.kill(1, 'SIGTERM'),
    'the processes': () => reads.ps(),
    'a listing': () => reads.fs.readdir('/home/cone'),
    'a check that a file exists': () => reads.fs.exists(file),
    'a link’s target': () => reads.fs.readlink(file),
    'a write': () => reads.fs.writeFile(file, 'x'),
    'a new file': () => reads.fs.writeFile('/home/cone/.bashrc', 'x'),
    'a folder': () => reads.fs.mkdir('/home/cone/new'),
    'a removal': () => reads.fs.rm(file),
    'a rename': () => reads.fs.rename(file, '/home/cone/moved.md'),
    'a link': () => reads.fs.symlink('/etc/passwd', '/home/cone/link'),
    'a mount': () => reads.mount({ type: 'fsa', source: 'none', target: '/home/cone' }),
    'a kernel port': () => reads.dial({ port: 9222 }),
    'the network': () => reads.fetch(request),
  };
  for (const [what, call] of Object.entries(refusals))
    await assert.rejects(bounded(call(), `the answer to ${what}`, 10_000), (error) => {
      const said = `bios refuses ${READS} anything but reading files`;
      assert.deepEqual([error.message, error.code], [said, 'EPERM'], what);
      return true;
    });
  assert.deepEqual(await tree(), before);
  assert.deepEqual(asked, []);

  await reads.close();
  await bounded(reads.closed, 'the end of the reader', 10_000);
  const left = await client('cone', READS);
  await kernel.terminate();
  await bounded(left.closed, 'the end of a reader whose kernel stopped', 10_000);
});

test('sudo of a dream, known by its user or by any dream tag, is refused and nobody is asked, while the cone’s sudo asks', async (t) => {
  const { kernel, source, client, tagged, plain, run, asked } = await kernelOf(t);
  await source.users.add(SPEC);
  const refused = async (user, agentId, why) => {
    const { status, stdout, stderr } = await run(await tagged(user, agentId), ['sudo', 'who']);
    assert.deepEqual({ status, stdout, stderr }, { status: 1, stdout: '', stderr: `${why}\n` });
  };
  await refused('cone', READS, "sudo: a knowledge-base dream can't use sudo");
  await refused(DREAM, AGENT, `sudo: ${DREAM} is not allowed to run who as root`);
  await kernel.writeFile('/etc/sudoers.d/owner', 'ALL Cmnd *\n');
  await refused(DREAM, AGENT, "sudo: a knowledge-base dream can't use sudo");
  const byUser = await run(await plain(DREAM), ['sudo', 'who']);
  assert.equal(byUser.stderr, "sudo: a knowledge-base dream can't use sudo\n");
  assert.deepEqual(asked, []);

  const cone = await client('cone', 'cone:cone');
  assert.equal((await run(cone, ['sudo', 'who'])).stdout, 'root');
  assert.equal(asked.length, 1);
  assert.equal((await kernel.run(['sudo', 'who'], { cwd: '/', user: 'cone' })).stdout, 'root');
  assert.equal(asked.length, 2);
});

test('today a NOPASSWD rule the owner wrote for every user also covers a dream’s own user, because the kernel applies it without asking SLICC', async (t) => {
  const { kernel, source, client, run, asked } = await kernelOf(t);
  await source.users.add(SPEC);
  const dream = await client(DREAM, AGENT);
  assert.equal((await run(dream, ['sudo', 'who'])).status, 1);
  await kernel.writeFile('/etc/sudoers.d/owner', 'NOPASSWD ALL Cmnd /usr/bin/who\n');
  const { status, stdout, stderr } = await run(dream, ['sudo', 'who']);
  assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: 'root', stderr: '' });
  assert.deepEqual(asked, []);
});

test('the agent’s root connection, which names no user, runs a command as a bundle’s owner with sudo -u, and nobody is asked', async (t) => {
  const { kernel, source, run, asked } = await kernelOf(t);
  await kernel.users.add({ name: 'owner' });
  for (const options of [undefined, {}]) {
    const root = await attachKernel(await source.connect(options));
    for (const owner of ['cone', 'owner']) {
      const { status, stdout, stderr } = await run(root, ['sudo', '-u', owner, '--', 'who']);
      assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: owner, stderr: '' });
    }
  }
  assert.deepEqual(asked, []);
});

test('a program of a dream, known by its user or by any dream tag, gets no clipboard, device, browser, other SLICC, page request or secret, a shell-granted command still runs, and the cone keeps all of them', async (t) => {
  const { source, client, tagged, plain, run, pages, copied, sealing } = await kernelOf(t);
  await source.users.add(SPEC);
  const reach = async (on) => JSON.parse((await run(on, ['reach'])).stdout);

  const own = await reach(await client('cone', 'cone:cone'));
  assert.equal(own.clipboard, 'on the clipboard');
  assert.equal(own.device, 'opened');
  assert.match(own.browser, /no browser to drive/);
  assert.equal(own.link, '{"opened":{"tray":"ready"}}');
  assert.equal(own.page, 'opened a page');
  assert.match(own.list, /ENOTSUP/);
  assert.equal(own.credential, 'sent with the secret');
  assert.deepEqual([pages.length, sealing.forwards.length, copied], [1, 1, ['copied']]);

  for (const [connect, user, agentId, device] of [
    [client, DREAM, AGENT, /EACCES/],
    [plain, DREAM, 'by user', /EACCES/],
    [tagged, 'cone', READS, /a knowledge-base dream can't open a device/],
  ]) {
    const got = await reach(await connect(user, agentId));
    assert.match(got.clipboard, /a knowledge-base dream can't read the clipboard/, agentId);
    assert.match(got.device, device, agentId);
    assert.match(got.browser, /a knowledge-base dream can't drive a browser/, agentId);
    assert.match(got.link, /a knowledge-base dream can't reach another SLICC/, agentId);
    assert.match(got.page, /ENOTSUP/, agentId);
    for (const op of ['list', 'named'])
      assert.match(got[op], /a knowledge-base dream can't use SLICC's vault/, `${agentId} ${op}`);
    assert.match(got.oauth, /EACCES/, agentId);
    assert.deepEqual(got.grants.real, {}, agentId);
    assert.equal(got.grants.status, 0, agentId);
    assert.equal(got.grants.out, `${user} ${PLACEHOLDER}`, agentId);
    assert.match(
      got.credential,
      /SLICC refuses HTTP requests from a knowledge-base dream/,
      agentId
    );
  }
  assert.deepEqual([pages.length, sealing.forwards.length, copied], [1, 1, ['copied']]);
});

test('without enforced kernel users a dream doesn’t connect at all', async (t) => {
  for (const users of ['off', 'report']) {
    const { source } = await kernelOf(t, { users });
    for (const [user, agentId] of [
      [DREAM, AGENT],
      ['cone', READS],
    ])
      await assert.rejects(async () => source.connect({ user, agentId }), {
        code: 'EPERM',
        message: `bios refuses ${agentId}: a dream needs kernel users to be 'enforce'`,
      });
  }
});
