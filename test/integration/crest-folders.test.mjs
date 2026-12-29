import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serveHostfsPort } from '@ai-ecoverse/slicc-kernel/node';
import { CREST_KEY, KEY } from '../../src/seed/mounts.js';
import { memoryStorage, next, seven } from './crest-folders-fixture.mjs';
import { fakeCrest, memoryFolder } from './fake-crest.mjs';

const kept = (storage) =>
  (storage.json(KEY) ?? []).map(({ type, source, target }) => ({ type, source, target }));
const table = async (kernel) =>
  (await kernel.mounts())
    .filter((entry) => entry.type === 'hostfs')
    .map(({ type, source, target, state }) => ({ type, source, target, state }));

test('in Sliccy Browser, Mount a folder picks in the click, mounts it as hostfs at /mnt/<name> and reads and writes it through the kernel', async (t) => {
  const docs = memoryFolder({ 'hello.txt': 'from Files 42\n', 'notes/a.md': '# a\n' });
  const crest = fakeCrest({ Docs: docs });
  const scope = new EventTarget();
  scope.crestFolders = crest.bridge;
  const storage = memoryStorage();
  const { kernel, client, files, picked } = await seven(t, {
    storage,
    scope,
    points: ['/mnt/Docs', '/mnt/Docs-2'],
  });

  crest.choose('Docs');
  const mounting = files.mountFolder();
  assert.deepEqual(crest.calls('pick'), [[]], 'pick() runs inside the click, before any await');
  assert.equal(await mounting, '/mnt/Docs');
  assert.deepEqual(picked, [], 'no showDirectoryPicker() in Sliccy Browser');
  assert.deepEqual(crest.calls('connect'), [['crest:docs-1', { readonly: false }]]);
  assert.deepEqual(await table(kernel), [
    { type: 'hostfs', source: 'crest:docs-1', target: '/mnt/Docs', state: 'ok' },
  ]);
  assert.deepEqual(files.mounts(), ['/mnt/Docs']);
  assert.deepEqual(files.mountInfo(), [{ target: '/mnt/Docs', source: 'Docs', type: 'hostfs' }]);

  assert.equal(await files.read('/mnt/Docs/hello.txt'), 'from Files 42\n');
  assert.equal(await client.fs.readText('/mnt/Docs/notes/a.md'), '# a\n');
  await files.write('/mnt/Docs/made.txt', 'made 5\n');
  assert.equal(docs.text('made.txt'), 'made 5\n');
  assert.ok(
    (await files.list()).some((entry) => entry.path === '/mnt/Docs/notes/a.md'),
    'the tree lists the folder'
  );
  assert.deepEqual(kept(storage), [
    { type: 'hostfs', source: 'crest:docs-1', target: '/mnt/Docs' },
  ]);
  assert.deepEqual(storage.json(CREST_KEY), { 'crest:docs-1': 'Docs' });

  crest.choose('Docs');
  assert.equal(await files.mountFolder(), '/mnt/Docs-2', 'a second Docs gets the fsa naming');
  assert.deepEqual(files.mounts(), ['/mnt/Docs', '/mnt/Docs-2']);

  assert.equal(await files.mountFolder(), null, 'a cancelled pick mounts nothing');
  assert.deepEqual(files.mounts(), ['/mnt/Docs', '/mnt/Docs-2']);
  assert.deepEqual(crest.calls('forget'), []);

  await files.eject('/mnt/Docs');
  assert.deepEqual(crest.calls('forget'), [['crest:docs-1']]);
  assert.deepEqual(files.mounts(), ['/mnt/Docs-2']);
  assert.deepEqual(kept(storage), [
    { type: 'hostfs', source: 'crest:docs-2', target: '/mnt/Docs-2' },
  ]);
  assert.deepEqual(storage.json(CREST_KEY), { 'crest:docs-2': 'Docs' });
  assert.equal(docs.text('made.txt'), 'made 5\n', 'ejecting leaves the folder on disk alone');
});

test('after a reload, Sliccy Browser folders come back from the remembered table without a pick, read-only ones stay read-only, and one Sliccy Browser forgot is dropped', async (t) => {
  const docs = memoryFolder({ 'hello.txt': 'kept 7\n' });
  const photos = memoryFolder({ 'cat.txt': 'meow 3\n' });
  const crest = fakeCrest({ Docs: docs, Photos: photos });
  crest.granted.set('crest:docs', 'Docs');
  crest.granted.set('crest:photos', 'Photos');
  const scope = new EventTarget();
  scope.crestFolders = crest.bridge;
  const storage = memoryStorage({
    [KEY]: JSON.stringify([
      { type: 'hostfs', source: 'crest:docs', target: '/mnt/Docs', options: {} },
      { type: 'hostfs', source: 'crest:photos', target: '/mnt/Photos', options: { ro: '' } },
      { type: 'hostfs', source: 'crest:gone', target: '/mnt/Gone', options: {} },
      { type: 'tmpfs', source: 'none', target: '/mnt/scratch', options: {} },
    ]),
    [CREST_KEY]: JSON.stringify({
      'crest:docs': 'Docs',
      'crest:photos': 'Photos',
      'crest:gone': 'Gone',
    }),
  });
  const { kernel, files, folders, picked } = await seven(t, {
    storage,
    scope,
    points: ['/mnt/Docs', '/mnt/Photos', '/mnt/Gone', '/mnt/scratch'],
  });
  await folders.restore();

  assert.deepEqual(crest.calls('pick'), []);
  assert.deepEqual(picked, []);
  assert.deepEqual(crest.calls('connect'), [
    ['crest:docs', { readonly: false }],
    ['crest:photos', { readonly: true }],
    ['crest:gone', { readonly: false }],
  ]);
  assert.deepEqual(await table(kernel), [
    { type: 'hostfs', source: 'crest:docs', target: '/mnt/Docs', state: 'ok' },
    { type: 'hostfs', source: 'crest:photos', target: '/mnt/Photos', state: 'ok' },
  ]);
  assert.deepEqual(files.mountInfo(), [
    { target: '/mnt/Docs', source: 'Docs', type: 'hostfs' },
    { target: '/mnt/Photos', source: 'Photos', type: 'hostfs' },
  ]);
  assert.ok(
    (await kernel.mounts()).some(
      ({ type, target }) => type === 'tmpfs' && target === '/mnt/scratch'
    ),
    'other remembered mounts come back as before'
  );
  assert.equal(await files.read('/mnt/Docs/hello.txt'), 'kept 7\n');
  assert.equal(await files.read('/mnt/Photos/cat.txt'), 'meow 3\n');
  await assert.rejects(files.write('/mnt/Photos/dog.txt', 'woof\n'), /EROFS|read-only/);
  assert.equal(photos.has('dog.txt'), false);
  assert.deepEqual(
    kept(storage).map(({ source }) => source),
    ['none', 'crest:docs', 'crest:photos']
  );
  assert.deepEqual(storage.json(CREST_KEY), { 'crest:docs': 'Docs', 'crest:photos': 'Photos' });
  assert.deepEqual(crest.calls('forget'), []);
});

test('when Sliccy Browser forgets a mounted folder, the next reconnect finds ENOENT and the mount goes away', async (t) => {
  const docs = memoryFolder({ 'hello.txt': 'soon gone\n' });
  const crest = fakeCrest({ Docs: docs });
  const scope = new EventTarget();
  scope.crestFolders = crest.bridge;
  const storage = memoryStorage();
  const { kernel, files } = await seven(t, { storage, scope, points: ['/mnt/Docs'] });
  crest.choose('Docs');
  assert.equal(await files.mountFolder(), '/mnt/Docs');
  const ejected = next(files, 'mounts', (mounts) => mounts.length === 0);
  crest.granted.delete('crest:docs-1');
  docs.transports.at(-1).hangUp();
  assert.deepEqual(await ejected, []);
  assert.deepEqual(await table(kernel), []);
  assert.deepEqual(kept(storage), []);
  assert.deepEqual(storage.json(CREST_KEY), {});
  assert.equal(docs.text('hello.txt'), 'soon gone\n');
});

test('crestFolders arriving late, with its crestfolders event, brings remembered folders back and takes over Mount a folder', async (t) => {
  const docs = memoryFolder({ 'hello.txt': 'late 9\n' });
  const crest = fakeCrest({ Docs: docs });
  crest.granted.set('crest:docs', 'Docs');
  const scope = new EventTarget();
  const storage = memoryStorage({
    [KEY]: JSON.stringify([{ type: 'hostfs', source: 'crest:docs', target: '/mnt/Docs' }]),
    [CREST_KEY]: JSON.stringify({ 'crest:docs': 'Docs' }),
  });
  const { kernel, files, folders, picked } = await seven(t, {
    storage,
    scope,
    points: ['/mnt/Docs', '/mnt/Docs-2'],
  });
  await folders.restore();
  assert.deepEqual(files.mounts(), []);
  assert.deepEqual(crest.log, []);
  await assert.rejects(folders.options.hostfs('crest:docs', { readonly: false }), {
    code: 'ENOTCONN',
  });
  assert.deepEqual(
    kept(storage).map(({ source }) => source),
    ['crest:docs'],
    'still remembered'
  );

  assert.equal(await files.mountFolder(), null);
  assert.deepEqual(
    picked,
    ['showDirectoryPicker'],
    'without Sliccy Browser, the picker path is unchanged'
  );

  const back = next(files, 'mounts', (mounts) => mounts.includes('/mnt/Docs'));
  scope.crestFolders = crest.bridge;
  scope.dispatchEvent(new Event('crestfolders'));
  assert.deepEqual(await back, ['/mnt/Docs']);
  assert.deepEqual(crest.calls('pick'), []);
  assert.equal(await files.read('/mnt/Docs/hello.txt'), 'late 9\n');

  crest.choose('Docs');
  assert.equal(await files.mountFolder(), '/mnt/Docs-2');
  assert.deepEqual(picked, ['showDirectoryPicker']);
  assert.deepEqual(
    (await table(kernel)).map(({ source }) => source),
    ['crest:docs', 'crest:docs-1']
  );
});

test('the hostfs hook sends crest: sources to Sliccy Browser and linked ones to the linked CLI, and no program can mount a Sliccy Browser folder', async (t) => {
  const docs = memoryFolder({ 'hello.txt': 'crest side\n' });
  const proj = memoryFolder({ 'main.go': 'package main\n' });
  const crest = fakeCrest({ Docs: docs });
  const scope = new EventTarget();
  scope.crestFolders = crest.bridge;
  const asked = [];
  const linked = {
    claims: (source) => source === 'node/proj' || source === 'crest:docs-1',
    async fsGrant(source, options) {
      asked.push([source, options]);
      const transport = proj.transport(options.readonly);
      const { port1, port2 } = new MessageChannel();
      serveHostfsPort(port1, transport);
      return { port: port2, capabilities: transport.capabilities };
    },
  };
  const storage = memoryStorage();
  const { files, folders } = await seven(t, {
    storage,
    scope,
    linked,
    points: ['/mnt/Docs', '/mnt/node', '/mnt/node/proj'],
  });
  crest.choose('Docs');
  assert.equal(await files.mountFolder(), '/mnt/Docs');
  assert.equal(await folders.mountLinked('node/proj'), '/mnt/node/proj');
  assert.deepEqual(asked, [['node/proj', { readonly: false }]]);
  assert.equal(await files.read('/mnt/node/proj/main.go'), 'package main\n');
  assert.equal(await files.read('/mnt/Docs/hello.txt'), 'crest side\n');
  assert.deepEqual(files.mountInfo(), [
    { target: '/mnt/Docs', source: 'Docs', type: 'hostfs' },
    { target: '/mnt/node/proj', source: 'node/proj', type: 'hostfs' },
  ]);
  assert.equal(
    await folders.options.processMounts({
      op: 'mount',
      type: 'hostfs',
      source: 'crest:docs-1',
      target: '/mnt/x',
    }),
    false
  );
  await assert.rejects(folders.options.hostfs('crest:nope', { readonly: false }), {
    code: 'ENOENT',
  });
  await assert.rejects(folders.options.hostfs('elsewhere', { readonly: false }), /no host folder/);
});

test('a pick Sliccy Browser then refuses, or one that isn’t a crest: source, mounts nothing, says why and leaves no grant behind', async (t) => {
  const refusing = {
    transport() {
      throw Object.assign(new Error('EACCES: this page may not use Locked'), { code: 'EACCES' });
    },
  };
  const crest = fakeCrest({ Locked: refusing });
  const scope = new EventTarget();
  scope.crestFolders = crest.bridge;
  const storage = memoryStorage();
  const { kernel, files } = await seven(t, { storage, scope, points: ['/mnt/Locked'] });
  crest.choose('Locked');
  await assert.rejects(files.mountFolder(), { code: 'EACCES' });
  assert.deepEqual(await table(kernel), []);
  assert.deepEqual(files.mounts(), []);
  assert.deepEqual(crest.calls('forget'), [['crest:locked-1']]);
  assert.deepEqual(kept(storage), []);
  assert.deepEqual(storage.json(CREST_KEY), {});

  scope.crestFolders = {
    ...crest.bridge,
    pick: async () => ({ source: 'file:///Users', name: 'x' }),
  };
  await assert.rejects(
    files.mountFolder(),
    /Sliccy Browser gave a folder this page can’t mount: file:\/\/\/Users/
  );
  assert.deepEqual(await table(kernel), []);
});
