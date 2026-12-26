import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { closeAtStart, GUESTS_GID } from '../../src/seed/guest-folders.js';
import { kernelSource } from '../../src/seed/users.js';
import { bounded } from './full-storage-security-fixture.mjs';
import { GUEST, guestKernel, NO_LISTS, SPEC, WORK } from './security-guest-user-fixture.mjs';

const STATE = '/var/lib/slicc';
const AGENT = `${STATE}/agent`;
const FOLDERS = [
  '/etc/fnox',
  '/etc/slicc',
  '/opt/user',
  '/run',
  '/srv',
  '/var/lib/bios',
  '/var/log',
  '/var/spool',
  '/work',
  `${STATE}/optional`,
  `${AGENT}/requests`,
];
const PASSED = ['/home', STATE, AGENT];
const READ = [`${AGENT}/prompts`, `${AGENT}/skills`];
const OPEN = 0o755;
const DENIED = 'EACCES EACCES EACCES';
const NOBODY = { cone: 'cone', scoop: 'scoop-a', 'an ordinary user': 'ada', root: 'root' };

const folder = (path, mode = OPEN) => [
  ['mkdir', path, { recursive: true }],
  ['chmod', path, mode],
  ['writeFile', `${path}/note`, 'text'],
];
const stock = [...FOLDERS, ...PASSED, ...READ, '/tmp'];
const layout = [
  ...stock.filter((path) => path !== '/tmp').flatMap((path) => folder(path)),
  ['writeFile', '/tmp/note', 'text'],
];

async function rights(kernel, user, folders) {
  const ran = kernel.run(['rights', ...folders], { cwd: '/', user });
  const { status, stdout, stderr } = await bounded(ran, `the rights of ${user}`, 30_000);
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
}

async function everybody(kernel) {
  const got = {};
  for (const [who, user] of Object.entries(NOBODY)) got[who] = await rights(kernel, user, stock);
  return got;
}

async function started(t, prepare = async () => {}) {
  const warned = [];
  const made = await guestKernel(t, {
    without: NO_LISTS,
    storage: { warn: (line) => warned.push(line) },
    async prepare(kernel) {
      const { status, stderr } = await kernel.run(['files', JSON.stringify(layout)], { cwd: '/' });
      assert.equal(status, 0, stderr);
      await prepare(kernel);
    },
  });
  await made.seat();
  await made.kernel.users.add(SPEC);
  const stat = async (path) => {
    const { uid, gid, mode } = await made.rootClient.fs.lstat(path);
    return [uid, gid, (mode & 0o7777).toString(8)];
  };
  const guest = async (...folders) => {
    const client = await made.client(WORK);
    const { status, stdout, stderr } = await made.run(client, ['rights', ...folders]);
    assert.equal(status, 0, stderr);
    await client.close();
    return JSON.parse(stdout);
  };
  return { ...made, guest, stat, warned };
}

const each = (paths, value) => Object.fromEntries(paths.map((path) => [path, value]));
const closed = [0, GUESTS_GID, '705'];

test('a guest’s programs can’t list, read or write a folder outside the guest’s own and SLICC’s programs, and read SLICC’s skills and prompts', async (t) => {
  const { guest, stat, files, warned } = await started(t);
  assert.deepEqual(warned, []);
  for (const path of FOLDERS) assert.deepEqual(await stat(path), closed, path);
  for (const path of PASSED) assert.deepEqual(await stat(path), [0, GUESTS_GID, '715'], path);
  assert.deepEqual(await stat('/tmp'), [0, GUESTS_GID, '1707']);
  const hidden = [...FOLDERS, STATE, AGENT, '/tmp'];
  assert.deepEqual(await guest(...hidden), each(hidden, DENIED));
  assert.match((await guest('/home'))['/home'], /^EACCES /);
  assert.deepEqual(await guest(...READ), each(READ, 'ok ok EACCES'));
  assert.deepEqual(await guest('/node_modules/guest-probe'), {
    '/node_modules/guest-probe': 'ok ENOENT EACCES',
  });

  await files(
    ...folder('/srv/archive', 0o777),
    ['chmod', '/srv/archive/note', 0o666],
    ...folder('/later'),
    ...folder('/later/below', 0o777),
    ...folder(`${AGENT}/later`),
    ['writeFile', `${STATE}/note.new`, 'text'],
    ['rename', `${STATE}/note.new`, `${STATE}/note`]
  );
  assert.deepEqual(await stat(`${STATE}/note`), [0, 0, '644']);
  const later = ['/srv/archive', '/later', '/later/below', `${AGENT}/later`, STATE];
  assert.deepEqual(await guest(...later), each(later, DENIED));
  assert.deepEqual(await stat('/later'), closed);
  assert.deepEqual(await stat('/later/below'), [0, 0, '777']);
  assert.deepEqual(await stat(`${STATE}/note`), [0, GUESTS_GID, '604']);
});

test('root, cones, scoops and the owner’s own users can do in every folder what they could before', async (t) => {
  let before;
  const { kernel, guest } = await started(t, async (kernel) => {
    before = await everybody(kernel);
  });
  assert.equal(before.cone['/srv'], 'ok ok EACCES');
  assert.equal(before.cone['/tmp'], 'ok ok ok');
  assert.deepEqual(await everybody(kernel), before);
  await guest('/srv');
  assert.deepEqual(await everybody(kernel), before);
});

test('a folder that SLICC doesn’t know in /opt, /var, /var/lib or /var/guests is closed to guests, and only to them, and so is a file in /var/guests', async (t) => {
  const { kernel, client, files, guest, stat } = await started(t);
  const made = ['/opt/other', '/var/cache', '/var/lib/other'];
  const inside = ['/var/guests/before', '/var/guests/note'];
  const programs = ['/opt/agent', '/opt/slicc'];
  const kept = ['/opt', '/var', '/var/lib', ...programs];
  await files(
    ...[...made, inside[0], ...programs].flatMap((path) => folder(path)),
    ...folder('/var/tmp', 0o1777),
    ['writeFile', inside[1], 'text', { mode: 0o644 }]
  );
  const before = await Promise.all(kept.map(stat));
  const paths = [...made, '/var/tmp'];
  const all = async () => {
    const got = {};
    for (const [who, user] of Object.entries(NOBODY)) got[who] = await rights(kernel, user, paths);
    return got;
  };
  const could = await all();
  assert.equal(could.cone['/var/tmp'], 'ok ok ok');

  assert.deepEqual(await guest(...paths, inside[0]), each([...paths, inside[0]], DENIED));
  for (const path of [...made, inside[0]]) assert.deepEqual(await stat(path), closed, path);
  assert.deepEqual(await stat('/var/tmp'), [0, GUESTS_GID, '1707']);
  assert.deepEqual(await stat(inside[1]), [0, GUESTS_GID, '604']);
  assert.deepEqual(await all(), could);
  assert.deepEqual(await Promise.all(kept.map(stat)), before);
  assert.deepEqual(await guest(...programs), each(programs, 'ok ok EACCES'));
  const work = await client(WORK);
  await assert.rejects(work.fs.readText(inside[1]), { code: 'EACCES' });
});

test('folders that are closed to guests stay exactly as they are, and so does everything below the agent’s requests', async (t) => {
  const { kernel, files, guest, stat } = await started(t);
  const users = await kernel.users.list();
  const { uid, gid } = users.find(({ name }) => name === 'cone');
  const kept = [
    ['/team', 0, gid, 0o2770],
    ['/cones', 0, gid, 0o750],
    ['/private', 0, 0, 0o700],
    ['/theirs', uid, gid, 0o700],
    [`${AGENT}/guests`, 0, 0, 0o700],
    [`${AGENT}/copies`, 0, 0, 0o700],
    [`${AGENT}/requests/cone`, uid, gid, 0o700],
    [`${AGENT}/requests/all`, 0, 0, 0o755],
  ];
  for (const [path, owner, group, mode] of kept)
    await files(
      ['mkdir', path, { recursive: true }],
      ['chown', path, owner, group],
      ['chmod', path, mode]
    );
  const paths = kept.map(([path]) => path);
  assert.deepEqual(await guest(...paths), {
    ...each(paths, DENIED),
  });
  await closeAtStart(kernel, attachKernel, { warn: assert.fail });
  for (const [path, owner, group, mode] of kept)
    assert.deepEqual(await stat(path), [owner, group, mode.toString(8)], path);
});

test('a folder an agent made in / is closed to guests, and everybody else can do there what they could before', async (t) => {
  const { kernel, files, guest, stat } = await started(t);
  const users = new Map((await kernel.users.list()).map((user) => [user.name, user]));
  const [cone, scoop] = [users.get('cone'), users.get('scoop-a')];
  const made = [
    ['/workspace', cone.uid, cone.gid],
    ['/by-sudo', cone.uid, 0],
    ['/by-scoop', scoop.uid, scoop.gid],
  ];
  const paths = made.map(([path]) => path);
  for (const [path, uid, gid] of made)
    await files(...folder(path), ['chown', path, uid, gid], ['chmod', path, OPEN]);
  const all = async () => {
    const got = {};
    for (const [who, user] of Object.entries(NOBODY)) got[who] = await rights(kernel, user, paths);
    return got;
  };
  const before = await all();
  assert.equal(before.cone['/workspace'], 'ok ok ok');
  assert.equal(before.scoop['/workspace'], 'ok ok EACCES');
  assert.deepEqual(await guest(...paths), each(paths, DENIED));
  for (const [path, uid] of made)
    assert.deepEqual(await stat(path), [uid, GUESTS_GID, '705'], path);
  assert.deepEqual(await all(), before);
});

test('SLICC leaves a folder it can’t close without changing it for others, connects no guest, and what it says to do helps', async (t) => {
  const { kernel, rootClient, files, guest, stat, run } = await started(t);
  const users = await kernel.users.list();
  const cone = users.find(({ name }) => name === 'cone');
  const ada = users.find(({ name }) => name === 'ada');
  const { uid } = users.find(({ name }) => name === GUEST);
  const regroup = 'chgrp slicc-guests and then chmod g-rwx';
  const cases = [
    ['a folder of an ordinary user', '/team', ada.uid, ada.gid, 0o755, 'chmod o-rwx'],
    ['a folder an agent shares with its group', '/team', cone.uid, cone.gid, 0o775, 'chmod o-rwx'],
    [
      'a folder that passes on an agent’s group',
      '/team',
      cone.uid,
      cone.gid,
      0o2755,
      'chmod o-rwx',
    ],
    ['a folder of the guest', '/theirs', uid, 0, 0o700, 'chown root'],
    ['a folder with its own group', '/team', 0, cone.gid, 0o755, 'chmod o-rwx'],
    ['a folder of the group users', '/team', 0, 100, 0o750, 'chmod g-rwx'],
    ['a folder root’s group may write', '/srv', 0, 0, 0o775, regroup],
    ['a folder that passes on its group', '/srv', 0, 0, 0o2755, regroup],
    ['a folder guests may write', '/srv', 0, GUESTS_GID, 0o775, 'chmod g-rwx'],
    ['a home folder others may write', '/home', 0, 100, 0o755, 'chmod g-rw'],
    ['a name that needs quotes', "/a 'b'\n$(who)", 0, 0, 0o775, regroup],
  ];
  for (const [what, path, owner, group, mode, advice] of cases) {
    await files(
      ['mkdir', path, { recursive: true }],
      ['chown', path, owner, group],
      ['chmod', path, mode]
    );
    const shown = path.includes('\n') ? JSON.stringify(path) : path;
    await assert.rejects(
      guest(),
      { code: 'ENOTSUP', message: `Guests could open ${shown}. Run ${advice} on it first.` },
      what
    );
    assert.deepEqual(await stat(path), [owner, group, mode.toString(8)], what);
    for (const command of advice.split(' and then ')) {
      const { status, stderr } = await run(rootClient, [...command.split(' '), path]);
      assert.equal(status, 0, stderr);
    }
    assert.match((await guest(path))[path], /^EACCES /, what);
    if (!['/srv', '/home'].includes(path)) await rootClient.fs.rm(path);
  }

  await kernel.mount({ type: 'tmpfs', source: 'none', target: '/memory' }).catch(async () => {
    await files(['mkdir', '/memory', {}]);
    await kernel.mount({ type: 'tmpfs', source: 'none', target: '/memory' });
  });
  await assert.rejects(guest(), { code: 'ENOTSUP', message: /^Guests could open \/memory\. / });
  await kernel.umount('/memory');
  await guest();
});

test('a link in place of a folder is fine while it leads where guests can’t go', async (t) => {
  const { files, guest } = await started(t);
  await files(['rename', '/srv', '/moved'], ['symlink', '/moved', '/srv']);
  assert.deepEqual(await guest('/srv'), { '/srv': DENIED });
  await files(['unlink', '/srv'], ...folder('/usr/moved'), ['symlink', '/usr/moved', '/srv']);
  await assert.rejects(guest(), { code: 'ENOTSUP', message: /^Guests could open \/srv\. / });
  await files(['unlink', '/srv'], ['symlink', '/nowhere', '/srv']);
  await guest();
});

test('a guest connects only once every folder is closed, also after SLICC was interrupted', async (t) => {
  let broken = null;
  const { kernel, guest, files, stat, warned } = await started(t, (kernel) => {
    const { chmod, run } = kernel;
    kernel.run = async (argv, options) =>
      broken === 'chgrp' && argv[0] === 'chgrp'
        ? { status: 1, stdout: '', stderr: 'chgrp: no answer\n' }
        : run(argv, options);
    kernel.chmod = async (path, mode) => {
      if (broken === 'chmod') throw new Error('chmod: no answer');
      return chmod(path, mode);
    };
  });
  const line = (path, why, advice) =>
    `Guests could open ${path}, because SLICC couldn't close it (${why}: no answer). Run ${advice} on it first.`;
  for (const [name, left, advice] of [
    ['chgrp', [0, 0, '755'], 'chgrp slicc-guests and then chmod g-rwx'],
    ['chmod', [0, GUESTS_GID, '755'], 'chmod g-rwx'],
  ]) {
    const path = `/new-${name}`;
    await files(...folder(path));
    broken = name;
    await assert.rejects(guest(), { code: 'ENOTSUP', message: line(path, name, advice) }, name);
    assert.deepEqual(await stat(path), left);
    await closeAtStart(kernel, attachKernel, { warn: (said) => warned.push(said) });
    assert.deepEqual(warned.splice(0), [`guests: ${line(path, name, advice)}`]);
    broken = null;
    assert.deepEqual(await guest(path), { [path]: DENIED });
    assert.deepEqual(await stat(path), closed);
  }
});

test('a guest doesn’t connect while SLICC can’t look at the folders', async (t) => {
  const { kernel } = await started(t);
  const source = kernelSource(kernel, undefined, async (port) => {
    const client = await attachKernel(port);
    const readdir = async (path) => {
      throw Object.assign(new Error(`EIO: ${path}`), { code: 'EIO' });
    };
    return { ...client, fs: { ...client.fs, readdir } };
  });
  await assert.rejects(source.connect(WORK), { code: 'EIO' });
});
