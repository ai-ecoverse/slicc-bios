import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually, LINKED, shareNode } from './guest-share-node-fixture.mjs';

const FILES = { 'a.txt': 'alpha', 'b.txt': 'bravo', 'c.txt': 'charlie', 'd.txt': 'delta' };
const EMPTY = { 'empty.txt': '' };
const OTHER = 'ref-node/other';
const UNKNOWN =
  "A folder was linked here since, and SLICC can't tell whether it's the same one. Take the copy back, then share the folder again.";

async function shared(t, files = FILES, top) {
  const made = await shareNode(t, { files, top });
  await made.add(LINKED);
  await made.is(LINKED, 'ready');
  const { id } = made.copy(LINKED);
  const relinks = async (next, source) => {
    await made.eject();
    if (next) made.link.swap(next);
    await made.mount(source);
  };
  const restarts = async (next) => {
    made.link.drop();
    await eventually(
      async () => (await made.kernel.mounts()).some(({ state }) => state === 'nomedium'),
      'the kernel never noticed that the link dropped'
    );
    if (next) made.link.swap(next);
    made.link.up = true;
    await eventually(
      async () => (await made.kernel.mounts()).every(({ state }) => state === 'ok'),
      'the folder never came back'
    );
  };
  const updates = async () => {
    const seen = await made.port.preview('cone', LINKED, id);
    if (!seen.handle) return seen;
    await made.port.update(id, { preview: seen.handle, secrets: [] });
    await made.is(LINKED, 'ready');
    return seen;
  };
  return { ...made, id, relinks, restarts, updates, theirs: () => made.tree(`${made.home}/proj`) };
}

const refusals = {
  'half of the files have the same content': { ...FILES, 'c.txt': 'other', 'd.txt': 'other' },
  'half have, and an empty file is the same too': {
    ...FILES,
    ...EMPTY,
    'c.txt': 'other',
    'd.txt': 'other',
  },
  'the owner changed most files of the same folder': {
    'a.txt': 'alpha',
    'b.txt': 'newer b',
    'c.txt': 'newer c',
    'd.txt': 'newer d',
  },
};
for (const [what, next] of Object.entries(refusals))
  test(`a folder linked from another place isn’t taken for the shared one when ${what}, and the guest keeps every file`, async (t) => {
    const files = next['empty.txt'] === undefined ? FILES : { ...FILES, ...EMPTY };
    const { relinks, theirs, updates } = await shared(t, files);
    await relinks(next, OTHER);
    assert.equal((await updates()).refused, UNKNOWN);
    assert.deepEqual(await theirs(), files);
  });

test('a folder linked from another place is the shared one when more than half of the files have the same content', async (t) => {
  const next = { ...FILES, 'd.txt': 'newer' };
  const { relinks, theirs, updates } = await shared(t);
  await relinks(next, OTHER);
  assert.deepEqual((await updates()).newer, [{ path: 'd.txt', status: 'modified' }]);
  assert.deepEqual(await theirs(), next);
});

for (const [how, again] of [
  ['ejected and linked again', ({ relinks }, next) => relinks(next)],
  ['linked again after its link dropped', ({ restarts }, next) => restarts(next)],
]) {
  test(`another folder with the same name, ${how}, isn’t taken for the shared one: nothing of the guest’s goes, and no change of the guest’s goes there`, async (t) => {
    const other = { 'a.txt': 'alpha', 'b.txt': '2', 'c.txt': '3', 'd.txt': '4' };
    const made = await shared(t);
    const { copy, home, id, link, port, run, theirs, updates, user } = made;
    await run(`printf guest > ${home}/proj/a.txt`, user);
    await port.discard(id, []);
    await eventually(
      () => copy(LINKED).changes[0]?.handle,
      () => `the guest’s changes are ${JSON.stringify(copy(LINKED).changes)}`
    );
    const { handle } = await port.look(id, 'a.txt');
    await again(made, other);
    assert.equal((await updates()).refused, UNKNOWN);
    assert.deepEqual(await theirs(), { ...FILES, 'a.txt': 'guest' });
    const { failed } = await port.accept(id, [{ path: 'a.txt', handle }]);
    assert.deepEqual(failed, [{ path: 'a.txt', why: UNKNOWN }]);
    assert.equal(link.folder.text('a.txt'), 'alpha');
  });

  test(`another folder with the same name, ${how}, counts as the shared one when more than half of the files have the same content`, async (t) => {
    const next = { ...FILES, 'd.txt': 'newer' };
    const made = await shared(t);
    await again(made, next);
    assert.deepEqual((await made.updates()).newer, [{ path: 'd.txt', status: 'modified' }]);
    assert.deepEqual(await made.theirs(), next);
  });

  test(`the shared folder, ${how}, is still the same one after the owner changed most of its files`, async (t) => {
    const next = { ...FILES, 'b.txt': 'newer b', 'c.txt': 'newer c', 'd.txt': 'newer d' };
    const made = await shared(t);
    for (const [path, text] of Object.entries(next)) made.link.folder.put(path, text);
    await again(made);
    assert.equal((await made.updates()).newer.length, 3);
    assert.deepEqual(await made.theirs(), next);
  });
}

const deletesMost = async (link) => {
  const host = link.folder.transport(false);
  for (const path of ['b.txt', 'c.txt', 'd.txt']) await host.call('unlink', { path });
  link.reports();
};

test('after the owner deleted most files of the shared folder, an update deletes them for the guest too and keeps the one the guest changed', async (t) => {
  const { home, link, run, theirs, updates, user } = await shared(t);
  await run(`printf guest > ${home}/proj/b.txt`, user);
  await deletesMost(link);
  assert.deepEqual(
    (await updates()).newer,
    ['b.txt', 'c.txt', 'd.txt'].map((path) => ({ path, status: 'deleted' }))
  );
  assert.deepEqual(await theirs(), { 'a.txt': 'alpha', 'b.txt': 'guest' });
});

test('a whole drive that lacks most of the files is refused, and the guest keeps every file', async (t) => {
  const { link, theirs, updates } = await shared(t, FILES, 2);
  await deletesMost(link);
  assert.match((await updates()).refused, /^Only 1 of 4 files of this copy are in the folder now/);
  assert.deepEqual(await theirs(), FILES);
});

test('after the owner moved most files into a subfolder, an update moves them for the guest too and keeps what the guest changed', async (t) => {
  const { copy, home, link, run, theirs, updates, user } = await shared(t);
  await run(`cd ${home}/proj && printf guest > a.txt && printf new > new.txt`, user);
  const host = link.folder.transport(false);
  await host.call('mkdir', { path: 'sub' });
  for (const name of ['a.txt', 'b.txt', 'c.txt'])
    await host.call('rename', { from: name, to: `sub/${name}` });
  link.reports();
  assert.equal((await updates()).newer.length, 6);
  assert.deepEqual(await theirs(), {
    'a.txt': 'guest',
    'd.txt': 'delta',
    'new.txt': 'new',
    'sub/a.txt': 'alpha',
    'sub/b.txt': 'bravo',
    'sub/c.txt': 'charlie',
  });
  await eventually(
    () => copy(LINKED).changes.some(({ path, blocked }) => path === 'a.txt' && blocked),
    () => `the guest’s changes are ${JSON.stringify(copy(LINKED).changes)}`
  );
});

test('while the folder is ejected, a guest’s change can be opened but not accepted', async (t) => {
  const { copy, eject, home, id, link, port, run, user } = await shared(t);
  await run(`printf guest > ${home}/proj/a.txt`, user);
  await port.discard(id, []);
  await eventually(
    () => copy(LINKED).changes[0]?.handle,
    () => `the guest’s changes are ${JSON.stringify(copy(LINKED).changes)}`
  );
  const { handle, before, after } = await port.look(id, 'a.txt');
  assert.deepEqual([before, after], ['alpha', 'guest']);
  await eject();
  const away = await port.look(id, 'a.txt');
  assert.deepEqual([away.after, away.handle], ['guest', undefined]);
  const { failed } = await port.accept(id, [{ path: 'a.txt', handle }]);
  assert.deepEqual(failed, [
    { path: 'a.txt', why: "This folder isn't linked right now. Link it again to go on." },
  ]);
  assert.equal(link.folder.text('a.txt'), 'alpha');
});
