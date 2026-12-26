import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel, createNodeKernel, memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { closeAtStart, GUESTS, GUESTS_GID } from '../../src/seed/guest-folders.js';
import {
  addPrograms,
  GUEST,
  groupsOf,
  guestKernel,
  NO_LISTS,
  OTHER,
  SPEC,
  WORK,
} from './security-guest-user-fixture.mjs';

const SHM = '/dev/shm';
const OPEN = 0o1777;
const CLOSED = 0o1707;
const DENIED = { write: 'EACCES', read: 'EACCES', list: 'EACCES', reopen: 'EPERM', tmp: 'EACCES' };
const GONE = Object.fromEntries(Object.keys(DENIED).map((name) => [name, 'ENOENT']));
const KERNELS = {
  'a kernel that limits a connection to folders': [[], GONE],
  'an earlier kernel': [NO_LISTS, DENIED],
};
const ALLOWED = { write: 'ok', read: 'ok', list: 'ok', tmp: 'ok' };

const modeOf = async (client) => {
  const { mode, gid } = await client.fs.stat(SHM);
  return [mode & 0o7777, gid];
};

async function tries(run, client, options) {
  const { status, stdout, stderr } = await run(client, ['memory'], options);
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
}

for (const [name, [without, denied]] of Object.entries(KERNELS))
  test(`a guest’s programs can’t write, read or list /dev/shm or open it again, and can’t write to /tmp; root, agents and the owner’s own users use both, with ${name}`, async (t) => {
    const { kernel, source, client, rootClient, run, seat } = await guestKernel(t, { without });
    await seat();
    await source.users.add(SPEC);
    await rootClient.fs.writeFile(`${SHM}/shared`, 'shared');
    await kernel.chmod(`${SHM}/shared`, 0o666);
    assert.deepEqual(await modeOf(rootClient), [CLOSED, GUESTS_GID]);
    assert.deepEqual(await tries(run, await client(WORK)), denied);
    assert.deepEqual(await modeOf(rootClient), [CLOSED, GUESTS_GID]);
    for (const user of ['cone', 'scoop-a', 'ada', 'nobody']) {
      const { reopen, ...got } = await tries(run, rootClient, { user });
      assert.deepEqual(got, ALLOWED, user);
      assert.equal(reopen, 'EPERM', user);
    }
    assert.deepEqual(await tries(run, rootClient), { ...ALLOWED, reopen: 'ok' });
  });

test('every start closes /dev/shm again, for guests from before the group too', async (t) => {
  const root = memoryRoot();
  const start = async () => {
    const kernel = await createNodeKernel({ root, users: 'enforce' });
    t.after(() => kernel.terminate());
    await addPrograms(kernel);
    return { kernel, client: await attachKernel(await kernel.connect()) };
  };
  const run = (client, argv, options) => client.run(argv, { cwd: '/', ...options });
  const first = await start();
  for (const name of [GUEST, OTHER, 'ada']) await first.kernel.users.add({ name });
  assert.equal((await tries(run, first.client, { user: GUEST })).write, 'ok');
  for (const when of ['the first start with the group', 'the next start']) {
    const { kernel, client } = await start();
    assert.equal((await modeOf(client))[0], OPEN, when);
    await closeAtStart(kernel, attachKernel);
    assert.deepEqual(await modeOf(client), [CLOSED, GUESTS_GID], when);
    for (const user of [GUEST, OTHER])
      assert.deepEqual(await tries(run, client, { user }), DENIED, when);
    const { reopen: _, ...ada } = await tries(run, client, { user: 'ada' });
    assert.deepEqual(ada, ALLOWED, when);
    await kernel.terminate();
  }
});

test('the agent can’t take a guest out of the group, and a guest who left it is back in before connecting', async (t) => {
  const { kernel, source, client, run, seat } = await guestKernel(t, { without: NO_LISTS });
  await seat();
  await source.users.add(SPEC);
  for (const change of ['addMember', 'removeMember'])
    await assert.rejects(source.groups[change](GUESTS, GUEST), { code: 'EPERM' }, change);
  await kernel.groups.removeMember(GUESTS, GUEST);
  assert.deepEqual(await tries(run, await client(WORK)), DENIED);
  assert.deepEqual(await groupsOf(kernel, GUEST), [GUESTS, 'users']);
});

test('while SLICC can’t keep the group for guests alone, it closes nothing, connects no guest and says why', async (t) => {
  const ada = 'ada is in the group slicc-guests, which is only for guests';
  for (const [reason, prepare] of [
    [/group id 899 is group friends$/, ({ groups }) => groups.add('friends', { gid: GUESTS_GID })],
    [
      new RegExp(`${ada}$`),
      async ({ groups }) => {
        await groups.add(GUESTS, { gid: GUESTS_GID });
        await groups.addMember(GUESTS, 'ada');
      },
    ],
  ]) {
    const warned = [];
    const storage = { warn: (line) => warned.push(line) };
    const { kernel, source, client, rootClient, seat } = await guestKernel(t, {
      without: NO_LISTS,
      storage,
      prepare,
    });
    await seat();
    await kernel.users.add(SPEC);
    await assert.rejects(client(WORK), (error) => {
      assert.equal(error.code, 'ENOTSUP');
      assert.match(error.message, /^SLICC can't keep guests to their own folder: /);
      assert.match(error.message, reason);
      return true;
    });
    assert.equal((await modeOf(rootClient))[0], OPEN);
    assert.equal(warned.length, 1, warned.join('\n'));
    assert.match(warned[0], reason);
    await source.users.add(SPEC);
  }
});

test('a chgrp that fails at the start is on the console, and without enforced kernel users nothing changes', async (t) => {
  for (const [users, lines] of [
    ['enforce', 1],
    ['report', 0],
    ['off', 0],
  ]) {
    const kernel = await createNodeKernel({ users });
    t.after(() => kernel.terminate());
    const warned = [];
    await closeAtStart(kernel, attachKernel, { warn: (line) => warned.push(line) });
    assert.equal(warned.length, lines, `${users}: ${warned}`);
    for (const line of warned)
      assert.match(line, /^guests: Guests could open \/dev\/shm, because .*chgrp/);
    const client = await attachKernel(await kernel.connect());
    assert.equal((await modeOf(client))[0], OPEN, users);
  }
});
