import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createFolders } from '../../src/seed/mounts.js';

const local = { type: 'fsa', target: '/mnt/local', source: 'none', state: 'ok' };
const linked = { type: 'hostfs', target: '/mnt/remote', source: 'node/share', state: 'ok' };

async function mounted(t, table = [local], paths = new Map([['leaf', 1]])) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  const page = new EventTarget();
  const reads = [];
  let notify;
  const fs = {
    async watch(roots, options, listener) {
      notify = listener;
    },
    async readdir(path) {
      reads.push(path);
      return [...paths.keys()];
    },
    async stat(path) {
      const size = paths.get(path.split('/').at(-1));
      return { isDirectory: false, size, mtime: new Date(size) };
    },
  };
  const kernel = {
    connect: async () => ({}),
    mounts: async () => table,
    async umount(path) {
      table = table.filter((mount) => mount.target !== path);
    },
  };
  const folders = createFolders({
    storage: { getItem: () => null, setItem() {} },
    mark() {},
    document: page,
    attach: async () => ({ fs }),
  });
  const { files } = await folders.attach(kernel, { files: { on() {}, list: async () => [] } });
  await folders.restore();
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  return { files, fs, paths, reads, notify, page, advance };
}

test('Files backs off at the listing limit, skips later roots and still detects external edits', async (t) => {
  const tree = new Map(Array.from({ length: 5000 }, (_, i) => [`leaf-${i}`, 1]));
  const { files, paths, reads, advance } = await mounted(t, [local, linked], tree);
  const removed = [];
  files.on('file', (path) => removed.push(path));
  assert.equal((await files.list()).length, 5000);
  for (let second = 10; second <= 600; second += 10) await advance(10000);
  assert.deepEqual(reads, Array(8).fill(local.target));
  paths.set('leaf-0', 2);
  await advance(30000);
  assert.equal((await files.list())[0].size, 2);
  paths.delete('leaf-0');
  await advance(10000);
  assert.deepEqual(removed, ['/mnt/local/leaf-0']);
  assert.ok((await files.list()).some((entry) => entry.path === '/mnt/remote/leaf-1'));
});

test('a slow folder walk has a quiet interval after it finishes even if several polls fell due', async (t) => {
  const { fs, reads, advance } = await mounted(t);
  const gate = Promise.withResolvers();
  const stat = fs.stat;
  fs.stat = async (path) => {
    await gate.promise;
    return stat(path);
  };
  await advance(10000);
  assert.equal(reads.length, 2);
  await advance(30000);
  gate.resolve();
  await advance(0);
  assert.equal(reads.length, 2);
  await advance(20000);
  assert.equal(reads.length, 3);
});

test('Files batches host watch bursts and follows a change during a scan without waiting for a poll', async (t) => {
  const { fs, files, paths, notify, reads, advance } = await mounted(t, [linked]);
  await advance(10000);
  notify({ paths: ['/mnt/remote-other/leaf'] });
  await advance(1000);
  assert.equal(reads.length, 2);
  const readdir = fs.readdir;
  fs.readdir = async (path) => {
    const listed = await readdir(path);
    fs.readdir = readdir;
    paths.set('late', 3);
    notify({ overflow: true });
    return listed;
  };
  notify({ paths: [linked.target] });
  await advance(100);
  assert.equal(reads.length, 2);
  notify({ paths: ['/mnt/remote/leaf'] });
  await advance(150);
  assert.equal(reads.length, 3);
  await advance(250);
  assert.equal(reads.length, 4);
  assert.deepEqual(
    (await files.list()).map((e) => e.path),
    ['/mnt/remote/late', '/mnt/remote/leaf']
  );
});

test('saving during a poll waits for a fresh listing and absorbs the watch echo', async (t) => {
  const { fs, files, paths, notify, reads, advance } = await mounted(t);
  const gate = Promise.withResolvers();
  const stat = fs.stat;
  fs.stat = async (path) => {
    const snapshot = await stat(path);
    await gate.promise;
    return snapshot;
  };
  fs.writeFile = async (path, text) => {
    paths.set('leaf', text.length);
    notify({ paths: [path] });
  };
  await advance(10000);
  const saved = files.write('/mnt/local/leaf', 'edited');
  await advance(0);
  gate.resolve();
  await saved;
  assert.equal((await files.list())[0].size, 6);
  await advance(1000);
  assert.equal(reads.length, 3);
  await files.eject(local.target);
  await advance(120000);
  assert.deepEqual(await files.list(), []);
  assert.equal(reads.length, 3);
});

test('returning to the tab catches up on external edits without scanning on rapid switches', async (t) => {
  const { files, paths, reads, page, advance } = await mounted(t);
  await advance(10000);
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  paths.set('leaf', 5);
  await advance(11000);
  assert.equal(reads.length, 2);
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  await advance(0);
  assert.equal((await files.list())[0].size, 5);
  page.dispatchEvent(new Event('visibilitychange'));
  await advance(0);
  assert.equal(reads.length, 3);
});
