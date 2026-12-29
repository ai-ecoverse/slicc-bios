import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createFolders } from '../../src/seed/mounts.js';
import { createNotices, reportLeft } from '../../src/seed/notices.js';
import { memoryStorage } from './crest-folders-fixture.mjs';

const AT = '/mnt/notes';
const rename = (from, to, left = [from, to], at = AT) => ({
  from: `${at}/${from}`,
  to: `${at}/${to}`,
  left: left.map((path) => `${at}/${path}`),
});
const TOPIC = rename('Topic', 'Subject');
const numbered = (count) => Array.from({ length: count }, (_, i) => rename(`old-${i}`, `new-${i}`));

async function session(t, { storage = memoryStorage(), left, others = [], file = false } = {}) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  const drive = (target, leftRenames) => ({
    type: 'fsa',
    source: 'none',
    target,
    state: 'ok',
    ...(leftRenames ? { leftRenames } : {}),
  });
  let table = [drive(AT, left), ...others.map(([at, renames]) => drive(at, renames))];
  let notify;
  const fs = {
    watch: async (_roots, _options, listener) => void (notify = listener),
    readdir: async () => [],
    stat: async () => ({ isDirectory: !file }),
  };
  const kernel = {
    connect: async () => ({}),
    mounts: async () => table,
    umount: async (path) => void (table = table.filter(({ target }) => target !== path)),
  };
  const notices = createNotices({ storage });
  let changes = 0;
  notices.on('notices', () => changes++);
  const folders = createFolders({
    storage: memoryStorage(),
    leftRenames: reportLeft(notices),
    mark() {},
    document: null,
    attach: async () => ({ fs }),
  });
  const { files } = await folders.attach(kernel, { files: { on() {}, list: async () => [] } });
  await folders.restore();
  return {
    storage,
    notices,
    files,
    kernel,
    changes: () => changes,
    said: () => notices.list().map(({ title, body }) => [title, body]),
    async reports(renames, event = { paths: [AT] }) {
      table = [drive(AT, renames), ...table.slice(1)];
      notify(event);
      t.mock.timers.tick(250);
      await setImmediate();
    },
  };
}

const BOTH = [
  'Two copies of a folder in /mnt/notes',
  'SLICC couldn’t finish renaming “Topic” to “Subject”, so it kept both. They can differ: compare them, then delete the one you don’t need.',
];

test('a rename the kernel leaves after the mount shows one warning when the kernel reports the folder changed, and none while there is nothing to tell', async (t) => {
  const page = await session(t);
  assert.deepEqual(page.said(), []);
  await page.reports([TOPIC]);
  assert.deepEqual(page.said(), [BOTH]);
  assert.equal(page.notices.list()[0].tone, 'warning');
  await page.reports([TOPIC]);
  assert.equal(page.changes(), 1, 'an unchanged rename is not told again');
  await page.reports(undefined);
  assert.deepEqual(page.said(), []);
});

test('a rename already left at the mount is told at once, and ejecting the folder takes the warning away', async (t) => {
  const page = await session(t, { left: [TOPIC] });
  assert.deepEqual(page.said(), [BOTH]);
  await page.files.eject(AT);
  assert.deepEqual(page.said(), []);
});

test('a kernel that can’t list its mounts leaves the warning and the Files listing as they were', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const page = await session(t, { left: [TOPIC] });
  page.kernel.mounts = async () => {
    throw new Error('the kernel is gone');
  };
  await page.reports([TOPIC]);
  assert.deepEqual(warned.mock.calls[0].arguments, ['left renames: the kernel is gone']);
  assert.deepEqual(page.said(), [BOTH]);
  assert.deepEqual(await page.files.list(), []);
});

test('a dismissed rename stays dismissed after a reload while the kernel lists it, and the same rename left again later is told', async (t) => {
  const first = await session(t, { left: [TOPIC, rename('a', 'b')] });
  first.notices.dismiss(first.notices.list()[0].id);
  await first.reports([TOPIC, rename('a', 'b')]);
  assert.equal(first.said().length, 1);
  await first.reports([TOPIC, rename('a', 'b'), TOPIC]);
  assert.deepEqual(first.said()[1], BOTH, 'the second time in one mount is a rename of its own');

  const { storage } = first;
  const second = await session(t, { storage, left: [TOPIC] });
  assert.deepEqual(second.said(), []);
  await session(t, { storage });
  const later = await session(t, { storage, left: [TOPIC] });
  assert.deepEqual(later.said(), [BOTH]);
});

test('more than three renames become one warning, and dismissing it dismisses those and no later one', async (t) => {
  const page = await session(t, { left: numbered(3) });
  assert.equal(page.said().length, 3);
  await page.reports(numbered(5));
  assert.deepEqual(page.said(), [
    [
      '5 renames in /mnt/notes didn’t finish',
      'SLICC kept what it found under the old and the new names: “old-0” and “new-0”, “old-1” and “new-1”, “old-2” and “new-2”, and 2 more. Compare each pair, then delete the copies you don’t need.',
    ],
  ]);
  page.notices.dismiss(page.notices.list()[0].id);
  await page.reports(numbered(5));
  assert.deepEqual(page.said(), []);
  await page.reports([...numbered(5), TOPIC]);
  assert.deepEqual(page.said(), [BOTH]);
  const { storage } = page;
  assert.deepEqual((await session(t, { storage, left: numbered(2) })).said(), []);
});

test('many renames in several folders are summed up with full paths', async (t) => {
  const other = '/mnt/work';
  const page = await session(t, {
    left: [TOPIC],
    others: [[other, ['a', 'b', 'c'].map((name) => rename(name, `${name}2`, undefined, other))]],
  });
  const [[title, body], ...rest] = page.said();
  assert.deepEqual(rest, []);
  assert.equal(title, '4 renames in mounted folders didn’t finish');
  assert.match(body, /“\/mnt\/notes\/Topic” and “\/mnt\/notes\/Subject”, “\/mnt\/work\/a”/);
});

test('a file is called a file, and names other than the old and the new one are given', async (t) => {
  const page = await session(t, {
    file: true,
    left: [TOPIC, rename('sub/A', 'sub/a', ['sub/.a.1f', 'sub/a']), rename('B', 'B', ['.b.2e'])],
  });
  assert.deepEqual(page.said(), [
    ['Two copies of a file in /mnt/notes', BOTH[1]],
    [
      'Two copies of a file in /mnt/notes',
      'SLICC couldn’t finish renaming “sub/A” to “sub/a”, so it kept “sub/.a.1f” and “sub/a”. They can differ: compare them, then delete the one you don’t need.',
    ],
    [
      'A rename in /mnt/notes didn’t finish',
      'SLICC couldn’t finish renaming “B”. The file is now at “.b.2e”.',
    ],
  ]);
});

test('very long names are cut in the middle, and characters that would break or turn the line around are replaced', async (t) => {
  const long = `start-${'x'.repeat(250)}-end`;
  const page = await session(t, { left: [rename(long, 'a\n\u202eb')] });
  const [[, body]] = page.said();
  assert.match(body, /“start-x{34}…x{15}-end” to “a\ufffd\ufffdb”/);
});
