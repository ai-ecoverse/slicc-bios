import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { KEY, layoutMnt } from '../../src/seed/mounts.js';
import { kernelSource } from '../../src/seed/users.js';
import { eventually } from './bios.mjs';
import { memoryStorage } from './crest-folders-fixture.mjs';
import { computer, GUEST, SPEC, USERS, WORK } from './security-mount-access-fixture.mjs';

const CLOSED = { read: 'EACCES', list: 'EACCES', cd: 'EACCES', write: 'EACCES', change: 'EACCES' };
const GONE = Object.fromEntries(Object.keys(CLOSED).map((name) => [name, 'ENOENT']));
const KERNELS = {
  'a kernel that limits a connection to folders': [true, GONE],
  'an earlier kernel': [false, CLOSED],
};
const under = (target) => ({
  code: 'ENOTSUP',
  message: `Every user could open the folder at ${target}. Mount it under /mnt, which only agents can open.`,
});

for (const [name, [lists, closed]] of Object.entries(KERNELS))
  test(`a folder mounted under /mnt is open to agents only, with ${name}`, async (t) => {
    const { files, look, user, guest, through, source, share } = await computer(t, {
      modes: { file: 0o666, folder: 0o777 },
      lists,
    });
    await source.users.add(SPEC);
    await share('/mnt/laptop/docs');
    const client = await guest();
    await files(['mkdir', '/usr/way', {}], ['symlink', '/mnt/laptop/docs', '/usr/way/docs']);
    for (const folder of ['/mnt/laptop/docs', '/mnt/laptop/docs/deep', '/usr/way/docs']) {
      assert.deepEqual(await look(through(client), folder), closed, folder);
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
  elsewhere: [{ ...HOSTFS, target: '/usr/srv/docs' }, false],
  'in a folder that is root’s alone': [{ ...HOSTFS, target: '/usr/srv/root/docs' }, true],
  'in a folder of the group users': [{ ...HOSTFS, target: '/usr/srv/users/docs' }, false],
  'in a folder of the guest': [{ ...HOSTFS, target: '/usr/srv/guest/docs' }, false],
  'a drive without a mask': [{ ...FSA, target: '/usr/srv/docs' }, false],
  'a drive with umask 007': [{ ...FSA, target: '/usr/srv/docs', options: { umask: '007' } }, true],
  'a drive with umask 002': [{ ...FSA, target: '/usr/srv/docs', options: { umask: '002' } }, false],
  'a drive with a mask for its folders only': [
    { ...FSA, target: '/usr/srv/docs', options: { dmask: '007' } },
    false,
  ],
  'a drive with both masks': [
    { ...FSA, target: '/usr/srv/docs', options: { dmask: '007', fmask: '117' } },
    true,
  ],
  'a drive of the group users': [
    { ...FSA, target: '/usr/srv/docs', options: { umask: '007', gid: String(USERS) } },
    false,
  ],
  memory: [{ type: 'tmpfs', source: 'none', target: '/usr/srv/docs' }, true],
  'an option this kernel doesn’t have': [
    { ...HOSTFS, target: '/usr/srv/docs', options: { noother: '' } },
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
      ['mkdir', `/usr/srv/${name}`, {}],
      ['mkdir', `/usr/srv/${name}/docs`, {}],
      ['chown', `/usr/srv/${name}`, owner, group],
      ['chmod', `/usr/srv/${name}`, mode]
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
  await files(['mkdir', '/srv', {}], ['mkdir', '/srv/docs', {}]);
  await kernel.mount({ ...HOSTFS, target: '/srv/docs' });
  await (await guest()).close();
  await kernel.umount('/srv/docs');
  await files(['chmod', '/mnt', 0o755]);
  await assert.rejects(guest(), {
    code: 'ENOTSUP',
    message: 'Every user can open /mnt. Run chgrp cone /mnt && chmod 750 /mnt first.',
  });
  await kernel.mount(CASES['under /mnt'][0]);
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

test('a folder can be mounted in /srv too, because guests can’t open it there', async (t) => {
  const { folders, source, files, refused, guest, look, user, through, share } = await computer(t);
  await source.users.add(SPEC);
  await files(['mkdir', '/srv/docs', { recursive: true }]);
  const client = await guest();
  const asked = { op: 'mount', pid: 7, ...HOSTFS, target: '/srv/docs' };
  assert.equal(await folders.options.processMounts(asked), true);
  assert.deepEqual(refused, []);
  await share('/srv/docs');
  assert.deepEqual(await look(through(client), '/srv/docs'), CLOSED);
  assert.equal((await look(user('cone'), '/srv/docs')).read, 'linked');
  await (await guest()).close();
});

test('a mount that is still on its way counts like one that is there', async (t) => {
  const { kernel, folders, source, guest } = await computer(t);
  const spec = { ...HOSTFS, target: '/usr/srv/docs' };
  assert.equal(await folders.options.processMounts({ op: 'mount', pid: 7, ...spec }), true);
  await source.users.add(SPEC);
  await assert.rejects(guest(), under('/usr/srv/docs'));
  await kernel.mount(spec);
  await eventually(() => assert.deepEqual(folders.mountedAt('laptop/docs'), '/usr/srv/docs'));
  await assert.rejects(guest(), under('/usr/srv/docs'));
  await kernel.umount('/usr/srv/docs');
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

  const elsewhere = { ...HOSTFS, target: '/usr/srv/docs', options: { noother: '' } };
  const open = await computer(t, { storage: remembered(...saved, elsewhere) });
  await open.source.users.add(SPEC);
  const restored = open.folders.restore();
  await assert.rejects(open.guest(), under('/usr/srv/docs'));
  await restored;
  await assert.rejects(open.guest(), under('/usr/srv/docs'));
  const [entry] = (await open.kernel.mounts()).filter(({ target }) => target === '/usr/srv/docs');
  assert.deepEqual(entry.options, { uid: String(open.ids.uid), gid: String(open.ids.gid) });
});

test('where the kernel has noother, SLICC sets it on every linked folder it mounts or brings back', async (t) => {
  const elsewhere = { ...HOSTFS, source: 'laptop/other', target: '/usr/srv/docs', options: {} };
  const { kernel, folders, source, said, guest } = await computer(t, {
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
  assert.deepEqual(await options(), { '/usr/srv/docs': '', '/mnt/laptop/docs': '' });
  await (await guest()).close();
  await kernel.umount('/usr/srv/docs');
  await kernel.mount({ ...elsewhere, options: { noother: '1', gid: String(USERS) } });
  await assert.rejects(guest(), {
    code: 'ENOTSUP',
    message: /only agents can open, or add -o noother\.$/,
  });
  await kernel.umount('/usr/srv/docs');
  await kernel.mount({ ...elsewhere, target: '/mnt/laptop/docs/deep', options: {} });
  await (await guest()).close();
  const asked = { op: 'mount', pid: 7, ...elsewhere, options: {} };
  assert.equal(await folders.options.processMounts(asked), false);
  assert.deepEqual(said, [
    'Every user could open the folder at /usr/srv/docs. Mount it under /mnt, which only agents can open, or add -o noother.',
  ]);
  assert.equal(await folders.options.processMounts({ ...asked, options: { noother: '' } }), true);
});

test('a linked folder outside /mnt is open to agents only once the kernel has noother', async (t) => {
  const { real, kernel, source, look, user, guest, through, share } = await computer(t, {
    modes: { file: 0o666, folder: 0o777 },
    noOther: true,
  });
  if (!real.supports('mount-noother')) return t.skip('this kernel has no noother');
  await source.users.add(SPEC);
  await share('/usr/srv/docs');
  assert.equal((await kernel.mounts()).at(-1).options.noother, '');
  assert.deepEqual(await look(through(await guest()), '/usr/srv/docs'), CLOSED);
  assert.deepEqual(await look(user('ada'), '/usr/srv/docs'), CLOSED);
  const { list: _list, ...cone } = await look(user('cone'), '/usr/srv/docs');
  assert.deepEqual(cone, { read: 'linked', cd: '0', write: 'written', change: 'written' });
});

test('SLICC decides by the folder a path leads to, for its own mounts, a program’s and those it brings back', async (t) => {
  const saved = { ...HOSTFS, target: '/mnt/laptop/docs' };
  const { folders, source, files, refused, guest } = await computer(t, {
    storage: remembered(saved),
  });
  await files(['rm', '/mnt/laptop'], ['symlink', '/usr/srv', '/mnt/laptop']);
  await source.users.add(SPEC);
  await assert.rejects(folders.mountLinked('laptop/docs'), {
    message: under('/usr/srv/docs').message,
  });
  for (const target of [saved.target, '/mnt/../usr/srv/docs', '/usr/srv/docs/', '/mnt/laptop/new'])
    assert.equal(
      await folders.options.processMounts({ op: 'mount', pid: 7, ...HOSTFS, target }),
      false,
      target
    );
  assert.equal(refused.length, 4);
  const restored = folders.restore();
  await assert.rejects(guest(), under('/usr/srv/docs'));
  await restored;
  await assert.rejects(guest(), under('/usr/srv/docs'));
});

test('SLICC says that only agents can open /mnt when it found or made it so at its start', async (t) => {
  const { kernel } = await computer(t);
  const asks = async (answer, users = kernel.users) => {
    const started = { ...kernel, users, run: async () => ({ status: 0, stderr: '', ...answer }) };
    const { supports } = kernelSource(started);
    assert.equal(supports('mounts-agents-only'), false);
    await layoutMnt(started).catch(() => {});
    assert.equal(supports('connect-readonly'), true);
    return supports('mounts-agents-only');
  };
  for (const [stdout, expected] of [
    ['directory|0|cone|750\n', true],
    ['directory|0|root|700\n', true],
    ['directory|0|root|755\n', false],
    ['directory|0|users|750\n', false],
    ['directory|65534|cone|750\n', false],
    ['symbolic link|0|root|777\n', false],
    ['', false],
  ])
    assert.equal(await asks({ stdout }), expected, stdout);
  assert.equal(await asks({ status: 1, stdout: '' }), false);
  const report = { mode: 'report', list: () => kernel.users.list() };
  assert.equal(await asks({ stdout: 'directory|0|cone|750\n' }, report), false);
});

test('a guest’s connection closes when the kernel says goodbye and when the agent leaves', async (t) => {
  const { kernel, source: real, guest } = await computer(t);
  await real.users.add(SPEC);
  await (await guest()).close();
  const opened = async () => {
    const { port1, port2 } = new MessageChannel();
    const connect = async (options) => (options.user === GUEST ? port2 : kernel.connect(options));
    const source = kernelSource({ ...kernel, connect }, undefined, attachKernel);
    const ends = { kernel: port1, agent: await source.connect(WORK) };
    const got = { kernel: [], agent: [] };
    const closed = [];
    for (const [name, port] of Object.entries(ends)) {
      port.addEventListener('message', ({ data }) => got[name].push(data));
      port.addEventListener('close', () => closed.push(name));
      port.start();
    }
    return { ends, got, closed };
  };
  const both = (closed) =>
    eventually(() => assert.deepEqual(closed.toSorted(), ['agent', 'kernel']));

  const ended = await opened();
  ended.ends.kernel.postMessage({ bye: 'the kernel stopped' });
  await both(ended.closed);
  assert.deepEqual(ended.got.agent, [{ bye: 'the kernel stopped' }]);

  const left = await opened();
  left.ends.agent.postMessage({ id: 1, op: 'ps' });
  left.ends.agent.postMessage({ id: 2, op: 'detach', kill: true });
  await eventually(() => assert.equal(left.got.kernel.length, 2));
  left.ends.kernel.postMessage({ id: 1, result: [] });
  await eventually(() => assert.equal(left.got.agent.length, 1));
  assert.deepEqual(left.closed, []);
  left.ends.kernel.postMessage({ id: 2, result: true });
  await both(left.closed);
  assert.deepEqual(left.got.agent.at(-1), { id: 2, result: true });
});
