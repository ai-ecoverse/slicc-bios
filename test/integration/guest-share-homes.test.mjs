import assert from 'node:assert/strict';
import { test } from 'node:test';
import { READS_HOMES } from '../../src/seed/guest-homes.js';
import { eventually, LINKED, shareNode } from './guest-share-node-fixture.mjs';

const FILES = { 'a.txt': 'alpha', 'docs/b.txt': 'bravo' };

test('the agent gives a guest a copy in /var/guests, sees what the guest changed there, and takes it over and back', async (t) => {
  const { add, copy, home, is, kernel, link, port, run, tree, user } = await shareNode(t, {
    files: FILES,
    homes: '/var/guests',
    storage: { agent: READS_HOMES },
  });
  await add(LINKED);
  await is(LINKED, 'ready');
  const account = (await kernel.users.list()).find(({ name }) => name === user);
  assert.equal(account.home, home);
  assert.equal(
    await run(`stat -c '%U:%G %a' /var/guests ${home}`),
    `root:slicc-guests 710\n${user}:${user} 700\n`
  );
  assert.deepEqual(await tree(`${home}/proj`, user), FILES);
  await run(`printf guest > ${home}/proj/a.txt && printf new > ${home}/proj/new.txt`, user);
  const { id } = copy(LINKED);
  await port.discard(id, []);
  await eventually(
    () => copy(LINKED).changes.length === 2,
    () => `the guest’s changes are ${JSON.stringify(copy(LINKED).changes)}`
  );
  const changes = copy(LINKED).changes.map(({ path, handle }) => ({ path, handle }));
  assert.deepEqual((await port.accept(id, changes)).failed ?? [], []);
  assert.equal(link.folder.text('a.txt'), 'guest');
  assert.equal(link.folder.text('new.txt'), 'new');
  await assert.rejects(run(`cat ${home}/proj/a.txt`, 'cone'), /Permission denied/);
  await port.takeBack(id);
  await eventually(
    async () => !(await run(`ls -A ${home}`)).includes('proj'),
    'the copy never went away'
  );
});
