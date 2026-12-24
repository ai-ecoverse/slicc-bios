import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GUEST,
  guestKernel,
  OTHER,
  READING,
  READS,
  SPEC,
  WORK,
} from './security-guest-user-fixture.mjs';

const MINE = '/home/cone/work/mine.md';

async function reader(t) {
  const made = await guestKernel(t);
  await made.seat();
  await made.source.users.add(SPEC);
  const cone = await made.client({ user: 'cone', agentId: 'cone:cone' });
  await cone.fs.mkdir('/home/cone/work');
  await cone.fs.writeFile(MINE, 'mine');
  return { ...made, cone, reads: await made.client(READING) };
}

test('the connection that reads a cone’s files for a guest resolves and reads them, and does nothing else', async (t) => {
  const { reads, run, cone, seen } = await reader(t);
  assert.equal(await reads.fs.readText(MINE), 'mine');
  assert.equal((await reads.fs.stat(MINE)).size, 4);
  assert.equal((await reads.fs.lstat(MINE)).size, 4);
  assert.equal(await reads.fs.realpath('/home/cone/../cone/work/mine.md'), MINE);
  await assert.rejects(reads.fs.stat('/home/cone/none.md'), { code: 'ENOENT' });
  for (const path of ['/etc/shadow', '/proc/1/environ', '/dev/clipboard', '/dev/sealed'])
    await assert.rejects(reads.fs.readFile(path), { code: 'ENOENT' }, path);
  const refusals = {
    'a program': () => run(reads, ['who']),
    'a terminal': () => reads.openTerminal(['who'], { cwd: '/' }),
    'the processes': () => reads.ps(),
    'a signal': () => reads.kill(1),
    'a trace': () => reads.trace('a run', () => {}),
    'a listing': () => reads.fs.readdir('/home/cone'),
    'whether a file exists': () => reads.fs.exists(MINE),
    'a link’s target': () => reads.fs.readlink(MINE),
    'a write': () => reads.fs.writeFile(MINE, 'x'),
    'a folder': () => reads.fs.mkdir('/home/cone/new'),
    'a removal': () => reads.fs.rm(MINE),
    'a rename': () => reads.fs.rename(MINE, '/home/cone/moved.md'),
    'a watch': () => reads.fs.watch(['/home/cone'], {}, () => {}),
    'a kernel port': () => reads.dial({ port: 9222 }),
    'a request': () => reads.fetch({ url: 'https://example.test/', method: 'GET', headers: [] }),
  };
  for (const [what, call] of Object.entries(refusals))
    await assert.rejects(
      call(),
      (error) => error.code === 'EPERM' && error.message.startsWith(`bios refuses ${READS} `),
      what
    );
  assert.deepEqual(await cone.fs.readdir('/home/cone/work'), ['mine.md']);
  assert.deepEqual(seen.used, []);
});

test('it reads regular files at their own path, in folders that only root, the cone or their groups can write', async (t) => {
  const { kernel, reads, files } = await reader(t);
  await kernel.users.add({ name: OTHER });
  const users = new Map((await kernel.users.list()).map((user) => [user.name, user]));
  const { uid, gid } = users.get('cone');
  const folder = async (path, owner, group, mode) => {
    await files(
      ['mkdir', path, { recursive: true }],
      ['writeFile', `${path}/a.txt`, 'text', { mode: 0o644 }],
      ['chown', path, owner, group],
      ['chmod', path, mode]
    );
    return `${path}/a.txt`;
  };
  const outside = {
    'a folder of the guest': await folder('/srv/guest', users.get(GUEST).uid, 0, 0o755),
    'a folder of another guest': await folder('/srv/other', users.get(OTHER).uid, 0, 0o755),
    'a folder everybody may write': await folder('/srv/open', 0, 0, 0o777),
    'a folder below /tmp': await folder('/tmp/cone', uid, gid, 0o700),
    'a folder of the group users': await folder('/srv/users', 0, 100, 0o775),
    'a folder of a guest’s own group': await folder('/srv/own', 0, users.get(GUEST).gid, 0o775),
    'the guest’s home': `/home/${GUEST}/a.txt`,
    'a file in /tmp': '/tmp/a.txt',
  };
  await files(
    ['writeFile', `/home/${GUEST}/a.txt`, 'text'],
    ['writeFile', '/tmp/a.txt', 'text', { mode: 0o644 }],
    ['chown', '/tmp/a.txt', uid, gid],
    ['mkdir', '/srv/guest/deep', { recursive: true }],
    ['writeFile', '/srv/guest/deep/a.txt', 'text'],
    ['symlink', MINE, '/home/cone/link.md'],
    ['symlink', '/home/cone/work', '/home/cone/linked']
  );
  const refused = {
    ...outside,
    'a folder below one of the guest': '/srv/guest/deep/a.txt',
    'a link to a file': '/home/cone/link.md',
    'a linked folder': '/home/cone/linked/mine.md',
    'an unresolved path': '/home/cone/../cone/work/mine.md',
    'a relative path': 'home/cone/work/mine.md',
    'a folder': '/home/cone/work',
  };
  for (const [what, path] of Object.entries(refused))
    await assert.rejects(reads.fs.readFile(path), { code: 'EACCES' }, `${what}: ${path}`);
  await assert.rejects(reads.fs.readFile('/home/cone/none.md'), { code: 'ENOENT' });

  const shared = await folder('/srv/team', 0, gid, 0o775);
  assert.equal(await reads.fs.readText(shared), 'text');
  await files(['chmod', MINE, 0], ['chown', MINE, 0, 0]);
  await assert.rejects(reads.fs.readFile(MINE), { code: 'EACCES' });

  await files(['mkdir', '/mnt/laptop', { recursive: true }]);
  await kernel.mount({
    type: 'hostfs',
    source: 'laptop/docs',
    target: '/mnt/laptop',
    options: { uid: String(uid), gid: String(gid) },
  });
  assert.equal((await reads.fs.stat('/mnt/laptop/a.txt')).size, 6);
  await assert.rejects(reads.fs.readFile('/mnt/laptop/a.txt'), { code: 'ENOTSUP' });
});

test('while a folder keeps changing, reading a file in it is refused', async (t) => {
  const { cone, client, reads, run } = await reader(t);
  await cone.fs.mkdir('/home/cone/private');
  await cone.fs.writeFile('/home/cone/private/a.txt', 'private');
  const guest = await client(WORK);
  const home = `/home/${GUEST}`;
  const at = `${home}/shared/at`;
  await guest.fs.mkdir(at);
  await guest.fs.writeFile(`${at}/a.txt`, 'harmless');
  const open = [
    ['chmod', home, 0o755],
    ['chmod', `${home}/shared`, 0o755],
    ['chmod', at, 0o755],
    ['chmod', `${at}/a.txt`, 0o644],
  ];
  assert.equal((await run(guest, ['files', JSON.stringify(open)])).status, 0);
  const started = Promise.withResolvers();
  const changing = await guest.spawn(['change', at, '/home/cone/private'], {
    cwd: '/',
    onStdout: started.resolve,
  });
  await started.promise;
  const seen = new Set();
  const read = () => reads.fs.readText(`${at}/a.txt`).catch(({ code }) => code);
  for (let turn = 0; turn < 60; turn += 1)
    for (const got of await Promise.all(Array.from({ length: 25 }, read))) seen.add(got);
  await changing.signal('SIGKILL');
  assert.deepEqual(
    [...seen].filter((got) => !['EACCES', 'ENOENT'].includes(got)),
    []
  );
  assert.ok(seen.has('EACCES'), [...seen].join());
  assert.equal(await reads.fs.readText('/home/cone/private/a.txt'), 'private');
});
