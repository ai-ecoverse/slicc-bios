import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEVICE, eventually, LINKED, SEAT, shareNode } from './guest-share-node-fixture.mjs';

const MANY = '/home/cone/many';
const FILES = 250;
const THEIRS = { 'a.txt': 'as shared', 'docs/b.txt': 'as shared too' };
const fills = (from, count, letter) =>
  `text=$(printf '${letter}%.0s' {1..1000}); for ((i = ${from}; i < ${from + count}; i++)); do printf %s "$text" > $i.txt; done`;
const makes = (count) => `umask 077; mkdir -p ${MANY}; cd ${MANY}; ${fills(100, count, 'a')}`;

test('the folder a computer shares is offered as SLICC mounts it, not the folder of its device', async (t) => {
  const { port } = await shareNode(t, { files: THEIRS });
  assert.equal(port.shares(), true);
  const offered = await port.offered('cone');
  assert.deepEqual(
    [offered.includes(LINKED), offered.includes(DEVICE)],
    [true, false],
    offered.join(' ')
  );
});

test('an ejected folder can’t be looked at for an update, and the guest keeps every file', async (t) => {
  const { add, copy, eject, home, is, mount, port, tree } = await shareNode(t, { files: THEIRS });
  await add(LINKED);
  await is(LINKED, 'ready');
  await eject();
  const seen = await port.preview('cone', LINKED, copy(LINKED).id);
  assert.match(seen.refused ?? JSON.stringify(seen), /linked/);
  assert.equal(seen.handle, undefined);
  await mount();
  assert.deepEqual(await tree(`${home}/proj`), THEIRS);
});

test('a folder that is ejected between the preview and the update takes no file from the guest that the owner still has', async (t) => {
  const made = await shareNode(t, { files: THEIRS });
  const { add, copy, eject, home, is, link, mount, port, tree } = made;
  await add(LINKED);
  await is(LINKED, 'ready');
  link.folder.put('new.txt', 'newer');
  const { id } = copy(LINKED);
  const { handle } = await port.preview('cone', LINKED, id);
  await eject();
  await port.update(id, { preview: handle, secrets: [] }).catch(() => {});
  assert.deepEqual(await tree(`${home}/proj`), THEIRS);
  await mount();
  await is(LINKED, 'ready');
  const { 'new.txt': _new, ...kept } = await tree(`${home}/proj`);
  assert.deepEqual(kept, THEIRS);
});

test('a file the owner deleted and put back before the update stays with the guest', async (t) => {
  const files = { ...THEIRS, 'back.txt': 'deleted and put back', 'more.txt': 'more' };
  const { add, copy, home, is, link, port, tree } = await shareNode(t, { files });
  await add(LINKED);
  await is(LINKED, 'ready');
  await link.folder.transport(false).call('unlink', { path: 'back.txt' });
  link.reports();
  const { id } = copy(LINKED);
  const { handle, newer } = await port.preview('cone', LINKED, id);
  assert.deepEqual(newer, [{ path: 'back.txt', status: 'deleted' }]);
  link.folder.put('back.txt', files['back.txt']);
  link.reports();
  await port.update(id, { preview: handle, secrets: [] });
  await is(LINKED, 'ready');
  assert.deepEqual(await tree(`${home}/proj`), files);
});

test('a link that drops in the middle of an update takes no file from the guest that the owner still has, and the update ends once it is back', async (t) => {
  const made = await shareNode(t, { files: { ...THEIRS, 'dropped.txt': 'not for long' } });
  const { add, copy, home, is, link, port, told, tree } = made;
  await add(LINKED);
  await is(LINKED, 'ready');
  const newer = { 'a.txt': 'newer' };
  for (let i = 0; i < FILES; i += 1) newer[`more/${i}.txt`] = `file ${i}`;
  for (const [path, text] of Object.entries(newer)) link.folder.put(path, text);
  await link.folder.transport(false).call('unlink', { path: 'dropped.txt' });
  link.reports();
  const { id } = copy(LINKED);
  const { handle, newer: listed } = await port.preview('cone', LINKED, id);
  assert.ok(listed.some(({ path, status }) => path === 'dropped.txt' && status === 'deleted'));
  link.before = async () => {
    if ((copy(LINKED)?.progress?.done ?? 0) > 0) link.up = false;
  };
  await port.update(id, { preview: handle, secrets: [] });
  await eventually(() => !link.up, told(LINKED));
  await eventually(() => copy(LINKED).note, told(LINKED));
  const { done, total } = copy(LINKED).progress;
  assert.ok(done > 0 && done < total, `${done} of ${total}`);
  const halfway = await tree(`${home}/proj`);
  for (const path of Object.keys(THEIRS)) assert.ok(path in halfway, `${path} is gone`);
  link.before = async () => {};
  link.up = true;
  await is(LINKED, 'ready');
  assert.deepEqual(await tree(`${home}/proj`), { ...THEIRS, ...newer });
});

for (const [how, end] of [
  ['cancels', ({ copy, port }) => port.takeBack(copy(MANY).id)],
  ['revokes the guest', ({ owner }) => owner.control.guestRevoke(SEAT)],
])
  test(`an owner who ${how} in the middle of a copy leaves nothing of it with the guest`, async (t) => {
    const made = await shareNode(t);
    const { add, copy, home, kernel, run } = made;
    await run(makes(FILES), 'cone');
    const before = await run(`cd ${MANY}; sha256sum *`);
    const { users } = kernel;
    const list = users.list.bind(users);
    const { promise: held, resolve: release } = Promise.withResolvers();
    let reached = false;
    users.list = async () => {
      if ((copy(MANY)?.progress?.done ?? 0) > 0) {
        reached = true;
        await held;
      }
      return list();
    };
    await add(MANY);
    await eventually(() => reached, 'the copy never got halfway');
    const there = Number(await run(`ls ${home}/many | wc -l`));
    assert.ok(there > 0 && there < FILES, `${there} of ${FILES}`);
    const ended = end(made);
    release();
    await ended;
    await eventually(
      async () => !/many|slicc-copying/.test(await run(`ls -A ${home}`)) && !copy(MANY),
      made.told(MANY)
    );
    assert.equal(await run('ls -A /var/lib/slicc/agent/copies'), '');
    assert.equal(await run(`cd ${MANY}; sha256sum *`), before);
  });

test('a folder that doesn’t fit is refused before anything is copied', async (t) => {
  const estimate = async () => ({ quota: 400_000, usage: 0 });
  const { add, copy, home, run } = await shareNode(t, { storage: { estimate, least: 0 } });
  await run(makes(FILES), 'cone');
  await assert.rejects(
    add(MANY),
    /^Error: This needs 1 MB, and this guest's storage has room for 0 MB\. /
  );
  assert.doesNotMatch(await run(`ls -A ${home}`), /many|slicc-copying/);
  assert.equal(copy(MANY), undefined);
});

test('a copy that stopped because the guest’s storage is full can be taken back with what the guest changed', async (t) => {
  const estimate = async () => ({ quota: 0, usage: 0 });
  const made = await shareNode(t, { storage: { estimate, least: 120_000, warn() {} } });
  const { add, copy, home, is, kernel, port, run, user } = made;
  await run(makes(150), 'cone');
  const { users } = kernel;
  const quota = users.quota.bind(users);
  let limited = 0;
  users.quota = async (name) => {
    limited += 1;
    if (limited > 2) throw Object.assign(new Error('EBUSY: not counted'), { code: 'EBUSY' });
    return quota(name);
  };
  await add(MANY);
  await is(MANY, 'failed');
  assert.match(copy(MANY).note, /^This guest's storage is full, so copying stopped: /);
  await run(`cd ${home}/many; ${fills(100, 30, 'b')}`, user);
  await port.takeBack(copy(MANY).id);
  await eventually(() => copy(MANY)?.changes.length === 30, made.told(MANY));
  assert.doesNotMatch(await run(`ls -A ${home}`), /many|slicc-copying/);
});
