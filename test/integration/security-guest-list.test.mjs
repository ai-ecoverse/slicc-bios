import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { READS_HOMES } from '../../src/seed/guest-homes.js';
import { kernelSource } from '../../src/seed/users.js';
import { eventually } from './bios.mjs';
import { bounded } from './full-storage-security-fixture.mjs';
import {
  addPackage,
  GUEST,
  guestKernel,
  NO_LISTS,
  SPEC,
  WORK,
} from './security-guest-user-fixture.mjs';

const HOME = `/var/guests/${GUEST}`;
const GONE = 'ENOENT ENOENT';
const FOUND = 'ok ok';
const CLOSED = { closed: true, why: null };
const ZONES = '/opt/slicc/tools/node_modules/@ai-ecoverse/tzdata/share/zoneinfo';
const SKILL = '/var/lib/slicc/agent/skills/demo/SKILL.md';

const links = (path) =>
  `The computer or program behind the folder at ${path} may follow links, so each step needs approval. Unmount it, or mount it under /mnt instead.`;
const names = (path) =>
  `SLICC's kernel checks owner and mode by name in the folder at ${path}, so each step needs approval. Unmount it, or mount it under /mnt instead.`;

const folder = (path) => [
  ['mkdir', path, { recursive: true }],
  ['chmod', path, 0o777],
  ['writeFile', `${path}/x`, 'text'],
  ['chmod', `${path}/x`, 0o666],
];
const each = (paths, value) => Object.fromEntries(paths.map((path) => [path, value]));

async function started(t, { without, agent = READS_HOMES } = {}) {
  const warned = [];
  const storage = { agent, warn: (line) => warned.push(line) };
  const prepare = ({ users }) => users.remove(GUEST);
  const made = await guestKernel(t, { without, prepare, storage });
  const { kernel, requests, rootClient, run } = made;
  const asked = [];
  const calls = [];
  const { connect } = kernel;
  kernel.connect = async (options) => {
    asked.push(options);
    return connect.call(kernel, options);
  };
  const attach = async (port) => {
    const client = await attachKernel(port);
    const counted = (from) =>
      Object.fromEntries(
        Object.entries(from).map(([name, value]) => [
          name,
          typeof value !== 'function'
            ? value
            : (...args) => {
                calls.push(name);
                return value(...args);
              },
        ])
      );
    return { ...client, ...counted({ ps: client.ps, kill: client.kill }), fs: counted(client.fs) };
  };
  const source = kernelSource(kernel, requests, attach, storage);
  await made.seat();
  const { home } = await source.users.add(SPEC);
  const client = async () => attachKernel(await source.connect(WORK));
  const seek = async (guest, ...paths) => {
    const { status, stdout, stderr } = await run(guest, ['seeks', '/', ...paths]);
    assert.equal(status, 0, stderr);
    const { said } = JSON.parse(stdout);
    return Object.fromEntries(paths.map((path) => [path, said[path].join()]));
  };
  return { ...made, rootClient, source, client, seek, home, warned, asked, calls };
}

test('what root makes anywhere while a guest’s program runs isn’t there for it, not even for a moment, and SLICC leaves it as it is', async (t) => {
  const { files, client, rootClient, warned, calls, home } = await started(t);
  assert.equal(home, HOME);
  const guest = await client();
  const places = ['', '/etc', '/opt', '/usr', '/usr/local', '/usr/local/share', '/usr/share'];
  places.push('/usr/local/share/pnpm', '/var', '/var/lib', '/var/lib/slicc/agent', '/var/guests');
  const made = places.flatMap((place) => ['late', 'moved'].map((name) => `${place}/${name}`));
  const loose = places.map((place) => `${place}/note`);
  const paths = [...made, ...made.map((path) => `${path}/x`), ...loose];
  await files(...made.flatMap((path) => (path.endsWith('moved') ? folder(`/root${path}`) : [])));
  let text = '';
  let begun = '';
  const program = await guest.spawn(['seeks', `${HOME}/last`, ...paths], {
    cwd: '/',
    onStdout: (bytes) => {
      text += new TextDecoder().decode(bytes);
    },
    onStderr: (bytes) => {
      begun += new TextDecoder().decode(bytes);
    },
  });
  await eventually(() => assert.equal(begun, 'started'));
  for (const place of places) {
    await files(...folder(`${place}/late`), ['rename', `/root${place}/moved`, `${place}/moved`]);
    await files(['writeFile', `${place}/note`, 'text'], ['chmod', `${place}/note`, 0o666]);
  }
  await rootClient.fs.writeFile(`${HOME}/last`, '');
  const { status } = await bounded(program.ended, 'the guest’s program', 60_000);
  assert.equal(status, 0);
  const { rounds, said } = JSON.parse(text);
  t.diagnostic(`${rounds} rounds over ${paths.length} names`);
  assert.deepEqual(said, each(paths, [GONE]));
  for (const path of made) {
    const { gid, mode } = await rootClient.fs.lstat(path);
    assert.deepEqual([gid, mode & 0o7777], [0, 0o777], path);
  }
  assert.deepEqual(warned, []);
  assert.deepEqual(
    calls.filter((name) => ['watch', 'ps', 'kill'].includes(name)),
    []
  );
});

test('a guest’s programs find their own folder, SLICC’s programs, skills and prompts and a few files in /etc, and nothing the owner put beside them', async (t) => {
  const { files, client, run, seek } = await started(t);
  const theirs = {
    [`${ZONES}/UTC`]: 'zone',
    '/opt/slicc/os-release': 'ID=slicc',
    '/os/runtimes/node_modules/stub/package.json': '{}',
    '/usr/local/share/pnpm/global/v11/a/node_modules/tool/index.js': '0',
    '/usr/share/skills/team/SKILL.md': 'team',
    '/usr/share/agent-plugins/team/plugin.json': '{}',
    [SKILL]: 'demo',
    '/var/lib/slicc/agent/prompts/demo.md': 'demo',
    '/etc/profile': ':',
    '/etc/profile.d/slicc.sh': ':',
    '/etc/ssl/certs/slicc-kernel-ca.pem': 'certificate',
  };
  const owners = ['/usr/local/bin/mine', '/usr/local/share/pnpm/store/x', '/usr/share/mine/x'];
  owners.push('/etc/profile.d/mine.sh', '/etc/ssl/private/x', '/etc/app.conf', '/os/x');
  owners.push('/opt/agent/x', '/opt/user/x', '/var/lib/slicc/x', '/var/lib/slicc/agent/x');
  owners.push('/mnt/x', '/tmp/x', '/run/x', '/srv/x', '/root/x', '/home/cone/x', '/dev/shm/x');
  const parent = (path) => ['mkdir', path.replace(/\/[^/]+$/, ''), { recursive: true }];
  await files(
    ...Object.entries(theirs).flatMap(([path, text]) => [parent(path), ['writeFile', path, text]]),
    ...owners.flatMap((path) => [
      parent(path),
      ['writeFile', path, 'mine'],
      ['chmod', path, 0o666],
    ]),
    ['symlink', ZONES, '/usr/share/zoneinfo'],
    ['symlink', '/usr/share/zoneinfo/UTC', '/etc/localtime'],
    ['symlink', '/opt/slicc/os-release', '/etc/os-release']
  );
  const guest = await client();
  const linked = ['/etc/localtime', '/etc/os-release', '/usr/share/zoneinfo/UTC', '/etc/mtab'];
  const read = [...Object.keys(theirs), ...linked, '/etc/passwd', '/etc/group'];
  assert.deepEqual(await seek(guest, ...read), each(read, FOUND));
  assert.deepEqual(await seek(guest, ...owners), each(owners, GONE));
  const list = async (path) => (await guest.fs.readdir(path)).sort().join(' ');
  assert.equal(await list('/'), 'bin etc node_modules opt os usr var');
  assert.equal(await list('/etc/profile.d'), 'slicc.sh');
  assert.equal(await list('/usr/local/share/pnpm'), 'global');
  const { stdout } = await run(guest, ['rights', '/', '/etc', '/var', '/usr/share/skills']);
  assert.deepEqual(JSON.parse(stdout), {
    ...each(['/', '/etc', '/var'], 'ok ENOENT ENOENT'),
    '/usr/share/skills': 'ok ENOENT EACCES',
  });
});

test('links, other programs’ folders in /proc and the list of mounts lead a guest’s programs nowhere else', async (t) => {
  const { kernel, files, client, run, seek, rootClient } = await started(t);
  await files(
    ...['/root/open', '/home/cone/open', '/etc/slicc/open', '/srv/open'].flatMap(folder),
    ['chmod', '/root', 0o755],
    ['chmod', '/home/cone', 0o755]
  );
  await files(['mkdir', '/mnt/private', { recursive: true }]);
  await kernel.mount({ type: 'hostfs', source: 'laptop/private', target: '/mnt/private' });
  const guest = await client();
  const links = { root: '/root/open', cone: '/home/cone/open', etc: '/etc/slicc/open', top: '/' };
  const calls = Object.entries(links).map(([name, to]) => ['symlink', to, `${HOME}/${name}`]);
  const made = await run(guest, ['files', JSON.stringify(calls)]);
  assert.equal(made.status, 0, made.stderr);
  const through = ['root', 'root/x', 'cone/x', 'etc/x', 'top/root/open/x', 'top/srv/open/x'];
  const paths = through.map((path) => `${HOME}/${path}`);
  assert.deepEqual(await seek(guest, ...paths), {
    ...each(paths, GONE),
    [paths[0]]: 'ok ENOENT',
  });
  for (const call of ['link', 'rename'])
    assert.notEqual(
      (await run(guest, ['files', JSON.stringify([[call, '/srv/open/x', `${HOME}/x`]])])).status,
      0
    );

  await files(['chmod', '/srv', 0o755]);
  const same = await attachKernel(await kernel.connect({ user: GUEST, sudo: false }));
  for (const other of [rootClient, same]) {
    const { pid } = await other.spawn(['stay'], { cwd: '/srv/open', env: { HOME } });
    const names = ['cwd/x', 'root/srv/open/x', 'fd/0/x'].map((name) => `/proc/${pid}/${name}`);
    for (const [name, said] of Object.entries(await seek(guest, ...names)))
      assert.doesNotMatch(said, /ok/, name);
  }
  const own = ['/proc/self/root/srv/open/x', '/proc/self/cwd/srv/open/x'];
  assert.deepEqual(await seek(guest, ...own), each(own, GONE));
  await addPackage(kernel, 'wasm-coreutils', ['cat', 'df']);
  for (const argv of [['cat', '/proc/mounts'], ['cat', '/etc/mtab'], ['df']]) {
    const { status, stdout, stderr } = await run(guest, argv);
    assert.deepEqual([status, stderr], [0, ''], argv.join(' '));
    assert.match(stdout, / \/( |$)/m, argv.join(' '));
    assert.doesNotMatch(stdout, /laptop|private|shm/, argv.join(' '));
  }
});

test('every connection for a guest’s programs has the list, and SLICC refuses the guest when the kernel doesn’t take it', async (t) => {
  const { kernel, client, asked, source, warned } = await started(t);
  await (await client()).close();
  const theirs = asked.filter((options) => options?.user === GUEST);
  assert.equal(theirs.length, 2);
  for (const { folders, user, ...rights } of theirs) {
    assert.equal(folders[0], HOME);
    assert.deepEqual(
      folders.filter((path) => /^\/(dev|home|mnt|root|run|srv|tmp|var|etc|opt|usr)?$/.test(path)),
      []
    );
    assert.deepEqual([rights.sudo, rights.network], [false, false], user);
  }
  asked.length = 0;
  const { connect } = kernel;
  kernel.connect = async (options) => {
    if (options?.folders) throw Object.assign(new Error('no lists'), { code: 'ENOSYS' });
    assert.notEqual(options?.user, GUEST);
    return connect(options);
  };
  await assert.rejects(source.connect(WORK), { code: 'ENOSYS' });
  assert.deepEqual(warned, []);
});

test('a kernel without lists gets none, and SLICC watches for new folders there', async (t) => {
  const { client, asked, calls } = await started(t, { without: NO_LISTS });
  await (await client()).close();
  const theirs = asked.filter((options) => options?.user === GUEST);
  assert.equal(theirs.length, 2);
  for (const options of theirs) assert.equal('folders' in options, false);
  assert.ok(calls.includes('watch'));
});

test('with the list, SLICC answers at once that everything is closed to a guest, without looking at a folder, once the guest’s folder has moved', async (t) => {
  const { kernel, files, source, calls, requests } = await started(t);
  assert.deepEqual(await source.guests.closed(GUEST), CLOSED);
  calls.length = 0;
  await files(['mkdir', '/team', {}], ['chown', '/team', 0, 100], ['chmod', '/team', 0o775]);
  await kernel.mount({ type: 'hostfs', source: 'laptop/docs', target: '/team' });
  assert.deepEqual(await source.guests.closed(GUEST), CLOSED);
  assert.deepEqual(calls, []);
  await files(['mkdir', '/usr/share/skills/docs', { recursive: true }]);
  await kernel.mount({ type: 'hostfs', source: 'laptop/docs', target: '/usr/share/skills/docs' });
  const { closed, why } = await source.guests.closed(GUEST);
  assert.equal(closed, false);
  assert.match(why, /^Every user could open the folder at \/usr\/share\/skills\/docs\. /);
  await assert.rejects(source.connect(WORK), { code: 'ENOTSUP', message: why });
  await kernel.umount('/usr/share/skills/docs');
  assert.deepEqual(await source.guests.closed(GUEST), CLOSED);
  assert.match((await source.guests.closed('guest-9876543210')).why, /no user guest-9876543210/);
  const earlier = kernelSource(kernel, requests, attachKernel, { agent: '10.16.7' });
  assert.match((await earlier.guests.closed(GUEST)).why, /^This agent doesn't find the folder/);
});

test('a guest asks at each step while a mount whose host may follow links, or where the kernel checks owner and mode by name, is in or around a folder of their list, also one that comes while they work; one elsewhere or without these fields changes nothing', async (t) => {
  const { kernel, files, source, client, home } = await started(t);
  const { mounts } = kernel;
  let marked = {};
  kernel.mounts = async () =>
    (await mounts.call(kernel)).map(({ followsLinks, checksByName, ...mount }) => ({
      ...mount,
      ...marked[mount.target],
    }));
  const guest = await client();
  for (const [target, listed] of [
    ['/usr/share/skills/docs', true],
    [`${home}/photos`, true],
    ['/usr/local/share/pnpm', true],
    ['/mnt/laptop', false],
    ['/usr/share/skills-of-mine', false],
  ]) {
    await files(['mkdir', target, { recursive: true }]);
    const options = { noother: '1' };
    await kernel.mount({ type: 'hostfs', source: 'laptop/docs', target, options });
    marked = {};
    assert.deepEqual(await source.guests.closed(GUEST), CLOSED, target);
    for (const [fields, why] of [
      [{ followsLinks: true }, links],
      [{ checksByName: true }, names],
      [{ followsLinks: true, checksByName: true }, links],
    ]) {
      marked = { [target]: fields };
      const said = listed ? { closed: false, why: why(target) } : CLOSED;
      const what = `${target} ${Object.keys(fields)}`;
      assert.deepEqual(await source.guests.closed(GUEST), said, what);
      await guest.fs.writeFile(`${home}/a.txt`, what);
      await (await client()).close();
    }
    await kernel.umount(target);
    assert.deepEqual(await source.guests.closed(GUEST), CLOSED, target);
  }
});

test('a guest asks when the kernel itself says that a computer’s folder in a folder of their list may follow links or is checked by name', async (t) => {
  const { kernel, files, source } = await started(t);
  const target = '/usr/share/skills/docs';
  await files(['mkdir', target, { recursive: true }]);
  const options = { noother: '1' };
  await kernel.mount({ type: 'hostfs', source: 'laptop/docs', target, options });
  const mount = (await kernel.mounts()).find((one) => one.target === target);
  assert.equal(mount?.type, 'hostfs');
  let said = CLOSED;
  if (mount.checksByName) said = { closed: false, why: names(target) };
  if (mount.followsLinks) said = { closed: false, why: links(target) };
  assert.deepEqual(await source.guests.closed(GUEST), said);
  await kernel.umount(target);
  assert.deepEqual(await source.guests.closed(GUEST), CLOSED);
});

test('a folder that SLICC can’t close to others keeps no guest from working, and the guest doesn’t find it; the others are still closed when a guest connects', async (t) => {
  const { files, client, seek, rootClient, warned } = await started(t);
  await files(...folder('/team'), ['chown', '/team', 0, 100], ...folder('/late'));
  await files(['chmod', '/late', 0o755]);
  const why = 'guests: Guests could open /team. Run chmod g-rwx on it first.';
  for (let times = 0; times < 2; times += 1) {
    const guest = await client();
    assert.deepEqual(await seek(guest, '/team/x', '/late/x'), each(['/team/x', '/late/x'], GONE));
    await guest.close();
    assert.deepEqual(warned, [why]);
  }
  assert.equal((await rootClient.fs.lstat('/late')).mode & 0o7777, 0o705);
});

test('a guest whose folder is still in /home has the list too, and one whose record names another folder doesn’t connect', async (t) => {
  const { kernel, client, home, seek, source, asked } = await started(t, { agent: '10.16.7' });
  assert.equal(home, `/home/${GUEST}`);
  const guest = await client();
  await guest.fs.writeFile(`${home}/a.txt`, 'mine');
  const paths = [`${home}/a.txt`, '/home/cone', '/home/ada'];
  assert.deepEqual(await seek(guest, ...paths), {
    ...each(paths, GONE),
    [paths[0]]: FOUND,
  });
  assert.match((await source.guests.closed(GUEST)).why, /^SLICC hasn't moved the guests' folders/);
  for (const other of ['/', '/srv/shared', '/home']) {
    const list = kernel.users.list;
    kernel.users.list = async () =>
      (await list()).map((user) => (user.name === GUEST ? { ...user, home: other } : user));
    asked.length = 0;
    const message = `${GUEST} has its home in ${other}, where SLICC keeps no guest's folder.`;
    await assert.rejects(client(), { code: 'ENOTSUP', message });
    assert.deepEqual(await source.guests.closed(GUEST), { closed: false, why: message });
    assert.equal(asked.filter((options) => options?.user === GUEST).length, 0);
    kernel.users.list = list;
  }
});
