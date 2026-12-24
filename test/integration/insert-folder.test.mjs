import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { createFolders, KEY } from '../../src/seed/mounts.js';
import { memoryStorage } from './crest-folders-fixture.mjs';
import { closeChannels, folderAt, namesIn, pageKernels } from './page-kernel-fixture.mjs';

const page = pageKernels();
after(closeChannels);
const AT = '/mnt/notes';
const OPTIONS = { uid: '1000', gid: '1000', umask: '007' };

async function session(t, storage, { secret = false, stored = null } = {}) {
  const { createKernel, attachKernel } = await page;
  const picks = [];
  let folder = null;
  const folders = createFolders({
    storage,
    secret,
    scope: new EventTarget(),
    owner: () => ({ uid: 1000, gid: 1000 }),
    persist: async () => true,
    check: async () => false,
    mark() {},
    attach: attachKernel,
    timers: { setTimeout: () => 0, clearTimeout() {} },
    document: null,
    protects: () => false,
    pick: async () => {
      picks.push(folder.name);
      return folder;
    },
  });
  const { onMountPending } = folders.options;
  const kernel = await createKernel({
    users: 'off',
    ca: false,
    ...folders.options,
    onMountPending: (drive) =>
      onMountPending(
        stored ? { ...drive, insert: () => kernel.insert(drive.target, stored) } : drive
      ),
  });
  t.after(() => kernel.terminate());
  const { fs } = await attachKernel(await kernel.connect());
  await fs.mkdir(AT, { recursive: true });
  const { files } = await folders.attach(kernel, {
    files: { on() {}, list: async () => [], changes: () => [] },
  });
  await folders.restore();
  return {
    kernel,
    fs,
    files,
    picks,
    async drive() {
      const { source, state, options } = (await kernel.mounts()).find((m) => m.target === AT);
      return { source, state, options };
    },
    insert(next) {
      folder = next;
      return files.mountFolder(AT);
    },
  };
}

async function lostFolder(t, name, granting = false) {
  const { root } = await page;
  const storage = memoryStorage();
  const first = await folderAt(root, `picked/${name}/first/notes`);
  const other = await folderAt(root, `picked/${name}/other/notes`);
  const before = await session(t, storage, { secret: true });
  await before.kernel.mount({ type: 'fsa', source: 'none', target: AT, options: OPTIONS });
  const { source } = await before.drive();
  assert.equal(await before.insert(first), AT);
  assert.equal((await before.drive()).source, source, 'a drive new in this session keeps its id');
  await before.fs.writeFile(`${AT}/first.txt`, 'first');
  assert.deepEqual(
    storage.json(KEY).map((entry) => entry.source),
    [source]
  );
  await before.kernel.terminate();
  const back = await session(t, storage, { stored: granting ? first : null });
  assert.deepEqual(await back.drive(), { source, state: 'nomedium', options: OPTIONS });
  assert.deepEqual(back.files.needsFolder(), [AT]);
  return { storage, first, other, source, back };
}

test('a remembered drive that comes back without its folder gets a new source before another folder goes in, and that folder then comes back under it unasked', async (t) => {
  const { storage, first, other, source, back } = await lostFolder(t, 'another');
  assert.equal(await back.insert(other), AT);
  const filled = await back.drive();
  assert.match(filled.source, /^fsa:.+/);
  assert.notEqual(filled.source, source);
  assert.deepEqual(filled, { source: filled.source, state: 'ok', options: OPTIONS });
  assert.deepEqual(back.picks, ['notes']);
  assert.deepEqual(back.files.needsFolder(), []);
  await back.fs.writeFile(`${AT}/other.txt`, 'other');
  assert.deepEqual(await namesIn(first), ['first.txt']);
  assert.deepEqual(await namesIn(other), ['other.txt']);
  assert.deepEqual(
    storage.json(KEY).map((entry) => [entry.target, entry.source]),
    [[AT, filled.source]]
  );
  await back.kernel.terminate();

  const later = await session(t, storage);
  assert.deepEqual(await later.drive(), filled);
  assert.deepEqual(later.files.needsFolder(), []);
  assert.deepEqual(later.picks, []);
  assert.deepEqual(await later.files.read(`${AT}/other.txt`), 'other');
});

test('the same folder inserted again into such a drive works, under a new source', async (t) => {
  const { first, source, back } = await lostFolder(t, 'same');
  assert.equal(await back.insert(first), AT);
  const { source: now, state } = await back.drive();
  assert.equal(state, 'ok');
  assert.notEqual(now, source);
  assert.equal(await back.files.read(`${AT}/first.txt`), 'first');
});

test('a drive in use refuses the folder with a reason and stays as it was, and takes the folder once it is free', async (t) => {
  const { other, source, back } = await lostFolder(t, 'busy');
  const { umount } = back.kernel;
  back.kernel.umount = async (target) => {
    throw Object.assign(new Error(`EBUSY: ${target} has open files`), { code: 'EBUSY' });
  };
  await assert.rejects(back.insert(other), {
    message: `A program is using ${AT}. Close it, then insert the folder again.`,
  });
  assert.deepEqual(await back.drive(), { source, state: 'nomedium', options: OPTIONS });
  assert.deepEqual(back.files.needsFolder(), [AT]);
  assert.deepEqual(await namesIn(other), []);
  back.kernel.umount = umount;
  assert.equal(await back.insert(other), AT);
  assert.notEqual((await back.drive()).source, source);
});

test('granting access again to a folder SLICC still has opens no picker and keeps the source', async (t) => {
  const { source, back } = await lostFolder(t, 'granted', true);
  assert.equal(await back.files.mountFolder(AT), AT);
  assert.deepEqual(back.picks, []);
  assert.deepEqual(await back.drive(), { source, state: 'ok', options: OPTIONS });
  assert.equal(await back.files.read(`${AT}/first.txt`), 'first');
});

test('a folder that can’t go into the new drive leaves it empty and asking, and the next one goes in', async (t) => {
  const { other, back } = await lostFolder(t, 'failed');
  await assert.rejects(back.insert(await folderAt(memoryRoot(), 'elsewhere')), {
    message: /cannot hand a folder to a worker/,
  });
  assert.equal((await back.drive()).state, 'nomedium');
  assert.deepEqual(back.files.needsFolder(), [AT]);
  assert.equal(await back.insert(other), AT);
  assert.equal((await back.drive()).state, 'ok');
});
