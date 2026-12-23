import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEY } from '../../src/seed/mounts.js';
import { eventually } from './bios.mjs';
import { memoryStorage } from './crest-folders-fixture.mjs';
import { computer, GUEST, SPEC, USERS } from './security-mount-access-fixture.mjs';

const CLOSED = { read: 'EACCES', list: 'EACCES', cd: 'EACCES', write: 'EACCES', change: 'EACCES' };
const under = (target) => ({
  code: 'ENOTSUP',
  message: `Every user could open the folder at ${target}. Mount it under /mnt, which only agents can open.`,
});

test('a folder mounted under /mnt is open to agents only', async (t) => {
  const { files, look, user, guest, through, source, share } = await computer(t, {
    modes: { file: 0o666, folder: 0o777 },
  });
  await source.users.add(SPEC);
  await share('/mnt/laptop/docs');
  const client = await guest();
  await files(['mkdir', '/tmp/way', {}], ['chmod', '/tmp/way', 0o777]);
  const link = JSON.stringify([['symlink', '/mnt/laptop/docs', '/tmp/way/docs']]);
  assert.equal((await through(client)(['files', link])).status, 0);
  for (const folder of ['/mnt/laptop/docs', '/mnt/laptop/docs/deep', '/tmp/way/docs']) {
    assert.deepEqual(await look(through(client), folder), CLOSED, folder);
    assert.deepEqual(await look(user('ada'), folder), CLOSED, folder);
    for (const name of ['cone', 'cone-2', 'scoop-a']) {
      const { list, ...got } = await look(user(name), folder);
      const read = folder.endsWith('deep') ? 'deep' : 'linked';
      assert.ok(list.includes('a.txt'), `${name}: ${list}`);
      assert.deepEqual(got, { read, cd: '0', write: 'written', change: 'written' }, name);
      await files(['writeFile', `${folder}/a.txt`, read]);
    }
  }
});

test('a computer’s file modes still decide what agents may do in its folder', async (t) => {
  const { look, user, share } = await computer(t);
  await share('/mnt/laptop/docs');
  const read = { read: 'linked', cd: '0' };
  const { list: _mine, ...cone } = await look(user('cone'), '/mnt/laptop/docs');
  assert.deepEqual(cone, { ...read, write: 'written', change: 'written' });
  for (const name of ['cone-2', 'scoop-a']) {
    const { list: _list, ...got } = await look(user(name), '/mnt/laptop/docs');
    assert.deepEqual(got, { ...read, write: 'EACCES', change: 'EACCES' }, name);
  }
});

const HOSTFS = { type: 'hostfs', source: 'laptop/docs' };
const FSA = { type: 'fsa', source: 'none' };

const CASES = {
  'under /mnt': [{ ...HOSTFS, target: '/mnt/laptop/docs' }, true],
  elsewhere: [{ ...HOSTFS, target: '/srv/docs' }, false],
  'in a folder that is root’s alone': [{ ...HOSTFS, target: '/srv/root/docs' }, true],
  'in a folder of the group users': [{ ...HOSTFS, target: '/srv/users/docs' }, false],
  'in a folder of the guest': [{ ...HOSTFS, target: '/srv/guest/docs' }, false],
  'a drive without a mask': [{ ...FSA, target: '/srv/docs' }, false],
  'a drive with umask 007': [{ ...FSA, target: '/srv/docs', options: { umask: '007' } }, true],
  'a drive with umask 002': [{ ...FSA, target: '/srv/docs', options: { umask: '002' } }, false],
  'a drive with a mask for its folders only': [
    { ...FSA, target: '/srv/docs', options: { dmask: '007' } },
    false,
  ],
  'a drive with both masks': [
    { ...FSA, target: '/srv/docs', options: { dmask: '007', fmask: '117' } },
    true,
  ],
  'a drive of the group users': [
    { ...FSA, target: '/srv/docs', options: { umask: '007', gid: String(USERS) } },
    false,
  ],
  memory: [{ type: 'tmpfs', source: 'none', target: '/srv/docs' }, true],
  'an option this kernel doesn’t have': [
    { ...HOSTFS, target: '/srv/docs', options: { noother: '' } },
    false,
  ],
};

async function places(files, kernel) {
  const { uid } = (await kernel.users.list()).find(({ name }) => name === GUEST);
  for (const [name, owner, group, mode] of [
    ['root', 0, 0, 0o700],
    ['users', 0, USERS, 0o750],
    ['guest', uid, 0, 0o700],
  ])
    await files(
      ['mkdir', `/srv/${name}`, {}],
      ['mkdir', `/srv/${name}/docs`, {}],
      ['chown', `/srv/${name}`, owner, group],
      ['chmod', `/srv/${name}`, mode]
    );
}

test('a connection for a guest’s programs opens while only agents can open the mounted folders, and a refusal names the folder', async (t) => {
  const { kernel, source, files, guest } = await computer(t);
  await source.users.add(SPEC);
  await places(files, kernel);
  for (const [what, [spec, closed]] of Object.entries(CASES)) {
    await kernel.mount(spec);
    if (closed) await (await guest()).close();
    else await assert.rejects(guest(), under(spec.target), what);
    await kernel.umount(spec.target);
  }
  await kernel.mount(CASES['under /mnt'][0]);
  await files(['chmod', '/mnt', 0o755]);
  await assert.rejects(guest(), {
    code: 'ENOTSUP',
    message:
      'Every user could open the folder at /mnt/laptop/docs, because /mnt is open to them. Run chgrp cone /mnt && chmod 750 /mnt first.',
  });
});

test('with a guest user, a program mounts a folder where only agents can open it, and SLICC says where that is', async (t) => {
  const { kernel, folders, panel, source, files, refused } = await computer(t);
  const asks = (spec, op = 'mount') => folders.options.processMounts({ op, pid: 7, ...spec });
  for (const [what, [spec]] of Object.entries(CASES))
    if (!/root’s|users|the guest$/.test(what)) assert.equal(await asks(spec), true, what);
  assert.deepEqual(refused, []);
  await source.users.add(SPEC);
  await places(files, kernel);
  for (const [what, [spec, closed]] of Object.entries(CASES)) {
    refused.length = 0;
    assert.equal(await asks(spec), closed, what);
    assert.deepEqual(refused, closed ? [] : [spec.target], what);
    assert.equal(await asks(spec, 'umount'), true, what);
  }
  await assert.rejects(folders.mountLinked('laptop/../srv'), /is not a linked folder/);
  assert.equal(await folders.mountLinked('laptop/docs'), '/mnt/laptop/docs');
  await folders.ejectLinked('laptop/docs');
  await files(['chmod', '/mnt', 0o755]);
  assert.equal(await panel.mountFolder(), '/mnt/picked');
  await assert.rejects(folders.mountLinked('laptop/docs'), /because \/mnt is open to them/);
});

test('a mount that is still on its way counts like one that is there', async (t) => {
  const { kernel, folders, source, guest } = await computer(t);
  const spec = { ...HOSTFS, target: '/srv/docs' };
  assert.equal(await folders.options.processMounts({ op: 'mount', pid: 7, ...spec }), true);
  await source.users.add(SPEC);
  await assert.rejects(guest(), under('/srv/docs'));
  await kernel.mount(spec);
  await eventually(() => assert.deepEqual(folders.mountedAt('laptop/docs'), '/srv/docs'));
  await assert.rejects(guest(), under('/srv/docs'));
  await kernel.umount('/srv/docs');
  await (await guest()).close();
});

const remembered = (...entries) => memoryStorage({ [KEY]: JSON.stringify(entries) });

test('folders come back after a reload where they were, and count from the start', async (t) => {
  const first = await computer(t);
  assert.equal(await first.folders.mountLinked('laptop/docs'), '/mnt/laptop/docs');
  const saved = first.storage.json(KEY);
  assert.deepEqual(
    saved.map(({ target }) => target),
    ['/mnt/laptop/docs']
  );

  const again = await computer(t, { storage: remembered(...saved) });
  await again.source.users.add(SPEC);
  await again.folders.restore();
  await (await again.guest()).close();
  const { list: _list, ...cone } = await again.look(again.user('cone'), '/mnt/laptop/docs');
  assert.deepEqual(cone, { read: 'linked', cd: '0', write: 'written', change: 'written' });

  const elsewhere = { ...HOSTFS, target: '/srv/docs', options: { noother: '' } };
  const open = await computer(t, { storage: remembered(...saved, elsewhere) });
  await open.source.users.add(SPEC);
  const restored = open.folders.restore();
  await assert.rejects(open.guest(), under('/srv/docs'));
  await restored;
  await assert.rejects(open.guest(), under('/srv/docs'));
  const [entry] = (await open.kernel.mounts()).filter(({ target }) => target === '/srv/docs');
  assert.deepEqual(entry.options, { uid: String(open.ids.uid), gid: String(open.ids.gid) });
});

test('where the kernel has noother, SLICC sets it on every linked folder it mounts or brings back', async (t) => {
  const elsewhere = { ...HOSTFS, source: 'laptop/other', target: '/srv/docs', options: {} };
  const { kernel, folders, source, files, guest } = await computer(t, {
    storage: remembered(elsewhere),
    noOther: true,
  });
  await source.users.add(SPEC);
  await folders.restore();
  await folders.mountLinked('laptop/docs');
  const options = async () =>
    Object.fromEntries(
      (await kernel.mounts()).map((entry) => [entry.target, entry.options.noother])
    );
  assert.deepEqual(await options(), { '/srv/docs': '', '/mnt/laptop/docs': '' });
  await (await guest()).close();
  await kernel.umount('/srv/docs');
  await kernel.mount({ ...elsewhere, options: { noother: '1', gid: String(USERS) } });
  await assert.rejects(guest(), under('/srv/docs'));
  await kernel.umount('/srv/docs');
  await files(['chmod', '/mnt', 0o755]);
  await kernel.mount({ ...elsewhere, target: '/mnt/laptop/docs/deep', options: {} });
  await (await guest()).close();
});
