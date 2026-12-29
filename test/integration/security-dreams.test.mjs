import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { GUESTS } from '../../src/seed/guest-folders.js';
import { deviceGroups, kernelSource } from '../../src/seed/users.js';
import { eventually } from './bios.mjs';
import {
  GUEST,
  WORK as GUEST_WORK,
  groupsOf,
  guestKernel,
  KINDS,
  OTHER,
  SPEC,
} from './security-guest-user-fixture.mjs';

const KEY = '0123456789';
const NAME = `dream-${KEY}`;
const DREAM = { name: NAME, homeMode: 0o700, umask: 0o002 };
const WORK = { user: NAME, agentId: `dream:${KEY}` };
const READS = { user: 'cone', agentId: `dream:${KEY}:reads` };
const MINE = '/home/cone/mine.md';
const NEEDED = [
  'connect-sudo-false',
  'connect-spawn-false',
  'connect-readonly',
  'connect-network-false',
];
const OWN = [`/home/${NAME}`, `/var/lib/slicc/agent/dreams/${KEY}`];
const FOLDER = { type: 'hostfs', source: 'laptop/docs' };

async function dreaming(t, options) {
  const made = await guestKernel(t, options);
  await made.source.users.add(DREAM);
  const cone = await made.client({ user: 'cone', agentId: 'cone:cone' });
  await cone.fs.writeFile(MINE, 'mine');
  return { ...made, cone };
}

test('a dream’s programs run as a kernel user of their own, without sudo, crontabs, a network and anything of the page', async (t) => {
  const { kernel, source, client, cone, run, seen } = await dreaming(t);
  await kernel.writeFile('/etc/sudoers.d/owner', 'NOPASSWD ALL Cmnd *\n');
  await source.groups.removeMember('cone', NAME);
  const dream = await client(WORK);
  assert.equal((await run(dream, ['who'])).stdout, NAME);
  const home = `/home/${NAME}`;
  assert.equal((await dream.fs.stat(home)).mode & 0o7777, 0o700);
  await assert.rejects(cone.fs.readdir(home), { code: 'EACCES' });
  await assert.rejects(dream.fs.readFile(MINE), { code: 'ENOENT' });
  await assert.rejects(dream.fs.writeFile('/home/cone/planted.md', 'x'), { code: 'ENOENT' });
  await dream.fs.writeFile(`${home}/note.md`, 'a note');
  assert.equal((await dream.fs.stat(`${home}/note.md`)).mode & 0o777, 0o664);

  const said = JSON.parse((await run(dream, ['reach', ...KINDS])).stdout);
  for (const what of ['http', 'proxy', 'dial', 'websocket', 'browser', 'runtime', 'facade'])
    assert.match(
      said[what],
      /ENETUNREACH|^fetch failed$|^this connection may not use the network$/,
      what
    );
  for (const what of ['vault', 'paste', 'copy', 'device'])
    assert.match(said[what], /EACCES|A dream can't do that in SLICC/, what);
  for (const kind of KINDS) assert.match(said[kind], /no page answers requests/, kind);
  const sudo = await run(dream, ['sudo', '-n', 'who']);
  assert.deepEqual([sudo.status, sudo.stdout], [1, '']);
  const crontab = await run(dream, ['crontab', '-'], { stdin: '* * * * * who\n' });
  assert.notEqual(crontab.status, 0);
  const retries = await run(dream, ['variable', 'pnpm_config_fetch_retries']);
  assert.equal(retries.stdout, '0');
  assert.deepEqual([seen.sudo, seen.used], [[], []]);
  await source.groups.removeMember(NAME, 'cone');
  assert.deepEqual(await groupsOf(kernel, NAME), ['users']);
});

test('the connection that reads a cone’s files for a dream resolves and reads them, and does nothing else', async (t) => {
  const { kernel, source, client, cone, run, files, seen } = await dreaming(t);
  await source.users.add(SPEC);
  const users = new Map((await kernel.users.list()).map((user) => [user.name, user]));
  const { uid, gid } = users.get('cone');
  const reads = await client(READS);
  assert.equal(await reads.fs.readText(MINE), 'mine');
  assert.equal((await reads.fs.stat(MINE)).size, 4);
  assert.equal((await reads.fs.lstat(MINE)).size, 4);
  assert.equal(await reads.fs.realpath('/home/cone/../cone/mine.md'), MINE);
  for (const path of ['/proc/1/environ', '/dev/clipboard', '/dev/sealed'])
    await assert.rejects(reads.fs.readFile(path), { code: 'ENOENT' }, path);

  const owned = { '/srv/dream': [NAME, 0o755], '/srv/guest': [GUEST, 0o755] };
  for (const [folder, [owner, mode]] of Object.entries(owned))
    await files(
      ['mkdir', folder, { recursive: true }],
      ['writeFile', `${folder}/a.txt`, 'text', { mode: 0o644 }],
      ['chown', folder, users.get(owner).uid, 0],
      ['chmod', folder, mode]
    );
  await files(
    ['mkdir', '/srv/bundle', { recursive: true }],
    ['writeFile', '/srv/bundle/a.txt', 'text', { mode: 0o644 }],
    ['chown', '/srv/bundle', uid, users.get(NAME).gid],
    ['chmod', '/srv/bundle', 0o775],
    ['writeFile', '/tmp/a.txt', 'text', { mode: 0o644 }],
    ['symlink', MINE, '/home/cone/link.md'],
    ['mkdir', '/mnt/laptop', { recursive: true }]
  );
  for (const path of [
    '/srv/dream/a.txt',
    '/srv/guest/a.txt',
    '/srv/bundle/a.txt',
    '/tmp/a.txt',
    '/home/cone/link.md',
    '/home/cone',
  ])
    await assert.rejects(reads.fs.readFile(path), { code: 'EACCES' }, path);
  const options = { uid: String(uid), gid: String(gid) };
  await kernel.mount({ ...FOLDER, target: '/mnt/laptop', options });
  await assert.rejects(reads.fs.readFile('/mnt/laptop/a.txt'), { code: 'ENOTSUP' });

  const refusals = {
    'a program': () => run(reads, ['who']),
    'a terminal': () => reads.openTerminal(['who'], { cwd: '/' }),
    'the processes': () => reads.ps(),
    'whether a file exists': () => reads.fs.exists(MINE),
    'a write': () => reads.fs.writeFile(MINE, 'x'),
    'a removal': () => reads.fs.rm(MINE),
    'a kernel port': () => reads.dial({ port: 9222 }),
    'a request': () => reads.fetch({ url: 'https://example.test/', method: 'GET', headers: [] }),
  };
  for (const [what, call] of Object.entries(refusals))
    await assert.rejects(call(), { code: 'EPERM', message: /^bios refuses dream:/ }, what);
  assert.equal(await cone.fs.readText(MINE), 'mine');
  assert.deepEqual(seen.used, []);
});

test('a dream lists the folders its cone can list, by the rules for reading a file, and a refused one ends nothing', async (t) => {
  const { kernel, source, client, cone, files, seen } = await dreaming(t);
  await source.users.add(SPEC);
  const users = new Map((await kernel.users.list()).map((user) => [user.name, user]));
  const { uid, gid } = users.get('cone');
  const folder = (path, owner, group, mode) => [
    ['mkdir', path, { recursive: true }],
    ['writeFile', `${path}/a.txt`, 'text', { mode: 0o644 }],
    ['chown', path, owner, group],
    ['chmod', path, mode],
  ];
  const refused = {
    '/srv/dream': [users.get(NAME).uid, 0, 0o755],
    '/srv/guest': [users.get(GUEST).uid, 0, 0o755],
    '/srv/guest/deep': [uid, gid, 0o700],
    '/srv/bundle': [uid, users.get(NAME).gid, 0o775],
    '/srv/users': [0, 100, 0o775],
    '/srv/open': [0, 0, 0o777],
    '/tmp/cone': [uid, gid, 0o700],
    '/srv/closed': [0, 0, 0o700],
    '/srv/passed': [0, 0, 0o711],
  };
  await cone.fs.mkdir('/home/cone/kb/deep');
  await cone.fs.writeFile('/home/cone/kb/a.md', 'a note');
  await files(
    ...Object.entries({ ...refused, '/srv/team': [0, gid, 0o775] }).flatMap(([path, rights]) =>
      folder(path, ...rights)
    ),
    ['mkdir', '/mnt/laptop', { recursive: true }],
    ['symlink', '/home/cone/kb', '/home/cone/linked']
  );
  const reads = await client(READS);
  const lists = async () => {
    assert.deepEqual((await reads.fs.readdir('/home/cone/kb')).sort(), ['a.md', 'deep']);
    assert.deepEqual(await reads.fs.readdir('/home/cone/kb/deep'), []);
  };
  await lists();
  assert.ok((await reads.fs.readdir('/home/cone')).includes('linked'));
  assert.equal((await reads.fs.lstat('/home/cone/linked')).isSymbolicLink, true);
  assert.ok((await reads.fs.readdir('/')).includes('home'));
  assert.deepEqual(await reads.fs.readdir('/srv/team'), ['a.txt']);

  const others = ['/tmp', '/dev', '/dev/shm', `/home/${NAME}`, `/home/${GUEST}`];
  others.push('/home/cone/linked', '/home/cone/linked/deep', '/home/cone/kb/../kb', 'home/cone/kb');
  for (const path of [...Object.keys(refused), ...others])
    await assert.rejects(reads.fs.readdir(path), { code: 'EACCES' }, path);
  for (const path of ['/proc', '/sys', '/home/cone/none'])
    await assert.rejects(reads.fs.readdir(path), { code: 'ENOENT' }, path);

  const options = { uid: String(uid), gid: String(gid) };
  await kernel.mount({ ...FOLDER, target: '/mnt/laptop', options });
  assert.equal((await reads.fs.stat('/mnt/laptop/a.txt')).size, 6);
  await assert.rejects(reads.fs.readdir('/mnt/laptop'), { code: 'ENOTSUP' });
  assert.deepEqual(await reads.fs.readdir('/mnt'), ['laptop']);
  await lists();
  assert.deepEqual(seen.used, []);
});

test('SLICC sets a dream’s limits itself, and takes the same ones from the agent', async (t) => {
  const { kernel, requests } = await guestKernel(t);
  await kernel.users.add(DREAM);
  const limits = [];
  const connect = (options) => {
    if (/^dream:/.test(JSON.parse(options.tag).agentId)) limits.push(options);
    return kernel.connect(options);
  };
  const { users, groups, supports, mounts } = kernel;
  const source = kernelSource({ users, groups, supports, mounts, connect }, requests, attachKernel);
  const work = { sudo: false, network: false };
  const reads = { readonly: true, spawn: false, sudo: false };
  for (const [options, wanted, asked] of [
    [WORK, work, [{}, { sudo: false }, work, { ...work, network: undefined }]],
    [READS, reads, [{}, { readonly: true }, reads]],
  ])
    for (const more of asked) {
      await source.connect({ ...options, ...more });
      const { user, agentId } = options;
      const tag = JSON.stringify({ kind: 'agent', agentId });
      const { folders = null, ...rights } = limits.pop();
      assert.deepEqual(rights, { user, tag, ...wanted }, JSON.stringify(more));
      assert.deepEqual(folders?.slice(0, OWN.length) ?? null, options === WORK ? OWN : null);
    }
});

test('SLICC refuses with EPERM any other way to add or connect a dream, never removes one, and only takes it out of groups', async (t) => {
  const { kernel, source } = await dreaming(t);
  const before = await kernel.groups.list();
  const refusals = {
    'another umask': () => source.users.add({ ...DREAM, umask: 0o077 }),
    'another home mode': () => source.users.add({ ...DREAM, homeMode: 0o755 }),
    'no umask': () => source.users.add({ name: NAME, homeMode: 0o700 }),
    groups: () => source.users.add({ ...DREAM, groups: ['sudo'] }),
    'a home': () => source.users.add({ ...DREAM, home: '/home/cone' }),
    'a short key': () => source.users.add({ ...DREAM, name: 'dream-012345678' }),
    'an upper-case key': () => source.users.add({ ...DREAM, name: 'dream-0123456ABC' }),
    'a longer name': () => source.users.add({ ...DREAM, name: `${NAME}-x` }),
    removal: () => source.users.remove(NAME),
    'joining the cone': () => source.groups.addMember('cone', NAME),
    'joining the dream': () => source.groups.addMember(NAME, 'cone'),
    'sudo allowed': () => source.connect({ ...WORK, sudo: true }),
    'a network': () => source.connect({ ...WORK, network: true }),
    'sudo allowed without a network': () => source.connect({ ...WORK, sudo: true, network: false }),
    'an option of the reader': () => source.connect({ ...WORK, readonly: true }),
    'a list of folders': () => source.connect({ ...WORK, folders: ['/'] }),
    'an unknown option': () => source.connect({ ...WORK, requests: {} }),
    'another dream’s key': () => source.connect({ ...WORK, agentId: 'dream:9876543210' }),
    'the dream as the agent': () => source.connect({ ...WORK, agentId: 'root' }),
    'the dream as nobody': () => source.connect({ ...WORK, agentId: null }),
    'the dream without an agent': () => source.connect({ user: NAME }),
    'root as nobody': () => source.connect({ user: 'root', agentId: null }),
    'root without an agent': () => source.connect({ user: 'root' }),
    'the dream as a guest': () => source.connect({ ...WORK, agentId: `guest:${KEY}` }),
    'the dream as the reader': () => source.connect({ ...READS, user: NAME }),
    'the cone as the dream': () => source.connect({ ...WORK, user: 'cone' }),
    'a reader that may write': () => source.connect({ ...READS, readonly: false }),
    'a reader that may start programs': () => source.connect({ ...READS, spawn: true }),
    'a reader with an option of the work': () => source.connect({ ...READS, network: false }),
    'root as the reader': () => source.connect({ ...READS, user: 'root' }),
    'a scoop as the reader': () => source.connect({ ...READS, user: 'scoop-a' }),
    'a reader without a key': () => source.connect({ ...READS, agentId: 'dream:reads' }),
  };
  for (const [what, call] of Object.entries(refusals))
    await assert.rejects(async () => call(), { code: 'EPERM', message: /^bios refuses / }, what);
  assert.deepEqual(await kernel.groups.list(), before);

  await kernel.groups.add('helpers', { gid: 5000 });
  for (const group of ['cone', 'sudo', 'dialout', 'helpers'])
    await kernel.groups.addMember(group, NAME);
  for (const { name, members } of await source.groups.list())
    if (members.includes(NAME) && ![NAME, 'users'].includes(name))
      await source.groups.removeMember(name, NAME);
  assert.deepEqual(await groupsOf(kernel, NAME), ['users']);
  await source.users.add(SPEC);
  await kernel.groups.addMember('helpers', GUEST);
  for (const group of ['helpers', 'cone', GUEST])
    await assert.rejects(async () => source.groups.removeMember(group, GUEST), { code: 'EPERM' });
  assert.deepEqual(await groupsOf(kernel, GUEST), ['helpers', GUESTS, 'users']);
  for (const users of ['off', 'report']) {
    const other = await guestKernel(t, { users });
    for (const options of [WORK, READS])
      await assert.rejects(async () => other.source.connect(options), { code: 'EPERM' }, users);
  }
});

test('a kernel that can’t connect without a network runs no dream, while a guest still works', async (t) => {
  const { kernel, requests } = await guestKernel(t);
  for (const lacks of NEEDED) {
    const source = kernelSource(
      {
        users: kernel.users,
        groups: kernel.groups,
        supports: (name) => name !== lacks,
        connect: assert.fail,
      },
      requests,
      assert.fail
    );
    for (const call of [
      () => source.users.add(DREAM),
      () => source.connect(WORK),
      () => source.connect(READS),
    ])
      await assert.rejects(
        async () => call(),
        { code: 'ENOSYS', message: new RegExp(`this kernel has no ${lacks}$`) },
        lacks
      );
  }
  const older = await guestKernel(t, { without: ['connect-network-false'] });
  await older.seat();
  await older.source.users.add(SPEC);
  await (await older.client(GUEST_WORK)).close();
  const name = 'dream-9876543210';
  await assert.rejects(async () => older.source.users.add({ ...DREAM, name }), { code: 'ENOSYS' });
  assert.ok((await older.kernel.users.list()).every((user) => user.name !== name));
});

test('a dream’s user is in no agent’s group, no device group and not in sudo after a boot, after it is added and when it connects', async (t) => {
  const { kernel, source } = await dreaming(t);
  await kernel.users.add({ name: OTHER });
  const joins = async () => {
    for (const group of ['sudo', 'cone', 'dialout', OTHER])
      await kernel.groups.addMember(group, NAME);
    assert.deepEqual(await groupsOf(kernel, NAME), ['cone', 'dialout', OTHER, 'sudo', 'users']);
  };
  for (const [what, leaves] of [
    ['at boot', () => deviceGroups(kernel)],
    ['on add', () => source.users.add(DREAM)],
    ['on connect', () => source.connect(WORK)],
  ]) {
    await joins();
    await leaves();
    assert.deepEqual(await groupsOf(kernel, NAME), ['users'], what);
  }
});

test('a dream connects only while mounted folders are open to agents alone', async (t) => {
  const { kernel, source, files } = await dreaming(t);
  await files(['mkdir', '/srv/docs', { recursive: true }], ['chmod', '/srv/docs', 0o755]);
  await kernel.mount({ ...FOLDER, target: '/srv/docs' });
  await assert.rejects(async () => source.connect(WORK), {
    code: 'ENOTSUP',
    message: /^Every user could open the folder at \/srv\/docs\. Mount it under \/mnt/,
  });
  await kernel.umount('/srv/docs');
  await source.connect(WORK);
});

test('the agent copies a dream’s bundle as its owner over its root connection, and nobody is asked', async (t) => {
  const { kernel, source, run, seen } = await dreaming(t);
  await kernel.users.add({ name: 'ada' });
  const root = await attachKernel(await source.connect());
  for (const owner of ['cone', 'ada']) {
    const { status, stdout, stderr } = await run(root, ['sudo', '-u', owner, '--', 'who']);
    assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: owner, stderr: '' });
  }
  assert.deepEqual(seen.sudo, []);
  await eventually(async () => assert.deepEqual(await root.ps(), []));
});
