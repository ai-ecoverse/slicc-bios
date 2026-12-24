import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel, createNodeKernel, memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { closeSharedMemory, GUESTS, GUESTS_GID } from '../../src/seed/guests.js';
import {
  addPrograms,
  GUEST,
  groupsOf,
  guestKernel,
  OTHER,
  SPEC,
  WORK,
} from './security-guest-user-fixture.mjs';

const SHM = '/dev/shm';
const OPEN = 0o1777;
const CLOSED = 0o1707;
const DENIED = { write: 'EACCES', read: 'EACCES', list: 'EACCES', reopen: 'EPERM', tmp: 'ok' };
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

test('a guest’s programs can’t write, read or list /dev/shm or open it again, and keep /tmp; root, agents and the owner’s own users use both', async (t) => {
  const { kernel, source, client, rootClient, run, seat } = await guestKernel(t);
  await seat();
  await source.users.add(SPEC);
  await rootClient.fs.writeFile(`${SHM}/shared`, 'shared');
  await kernel.chmod(`${SHM}/shared`, 0o666);
  assert.deepEqual(await modeOf(rootClient), [CLOSED, GUESTS_GID]);
  assert.deepEqual(await tries(run, await client(WORK)), DENIED);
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
    await closeSharedMemory(kernel);
    assert.deepEqual(await modeOf(client), [CLOSED, GUESTS_GID], when);
    for (const user of [GUEST, OTHER])
      assert.deepEqual(await tries(run, client, { user }), DENIED, when);
    const { reopen: _, ...ada } = await tries(run, client, { user: 'ada' });
    assert.deepEqual(ada, ALLOWED, when);
    await kernel.terminate();
  }
});

test('the agent can’t take a guest out of the group, and a guest who left it is back in before connecting', async (t) => {
  const { kernel, source, client, run, seat } = await guestKernel(t);
  await seat();
  await source.users.add(SPEC);
  for (const change of ['addMember', 'removeMember'])
    await assert.rejects(source.groups[change](GUESTS, GUEST), { code: 'EPERM' }, change);
  await kernel.groups.removeMember(GUESTS, GUEST);
  assert.deepEqual(await tries(run, await client(WORK)), DENIED);
  assert.deepEqual(await groupsOf(kernel, GUEST), [GUESTS, 'users']);
});

test('when SLICC can’t make the group, /dev/shm stays as it was, a guest still works, and the console says so', async (t) => {
  const warned = [];
  const { source, client, rootClient, run, seat } = await guestKernel(t, {
    storage: { warn: (line) => warned.push(line) },
    prepare: (kernel) => kernel.groups.add('friends', { gid: GUESTS_GID }),
  });
  await seat();
  await source.users.add(SPEC);
  const { reopen: _, ...got } = await tries(run, await client(WORK));
  assert.deepEqual(got, ALLOWED);
  assert.deepEqual(await modeOf(rootClient), [OPEN, 0]);
  const [first, ...rest] = warned;
  assert.match(first, /^\/dev\/shm stays open to guests: .*group id 899 is group friends$/);
  assert.equal(rest.length, 2);
  for (const line of rest)
    assert.match(
      line,
      /^guest-0123456789 is not in the group slicc-guests: .*no group slicc-guests$/
    );
});

test('a chgrp that fails is on the console, and without enforced kernel users nothing changes', async (t) => {
  for (const [users, lines] of [
    ['enforce', 1],
    ['report', 0],
    ['off', 0],
  ]) {
    const kernel = await createNodeKernel({ users });
    t.after(() => kernel.terminate());
    const warned = [];
    await closeSharedMemory(kernel, (line) => warned.push(line));
    assert.equal(warned.length, lines, `${users}: ${warned}`);
    for (const line of warned) assert.match(line, /^\/dev\/shm stays open to guests: .*chgrp/);
    const client = await attachKernel(await kernel.connect());
    assert.equal((await modeOf(client))[0], OPEN, users);
  }
});
