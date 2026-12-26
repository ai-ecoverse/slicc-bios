import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { MOST_PROGRAMS } from '../../src/seed/guests.js';
import { kernelSource } from '../../src/seed/users.js';
import { eventually } from './bios.mjs';
import {
  GUEST,
  guestKernel,
  KEY,
  OTHER,
  SEATS,
  SPEC,
  WORK,
} from './security-guest-user-fixture.mjs';

const OTHER_KEY = OTHER.slice('guest-'.length);

function counted(kernel) {
  const asked = [];
  const { setNproc } = kernel.users;
  kernel.users.setNproc = async (name, programs) => {
    asked.push([name, programs]);
    return setNproc.call(kernel.users, name, programs);
  };
  return asked;
}

async function guests(t, storage, options) {
  const warned = [];
  const made = await guestKernel(t, {
    ...options,
    storage: { ...storage, warn: (line) => warned.push(line) },
  });
  for (const key of [KEY, OTHER_KEY]) await made.seat({}, `${SEATS}/${key}.json`);
  const work = (user = GUEST) =>
    made.client({ ...WORK, user, agentId: `guest:${user.slice('guest-'.length)}` });
  const limit = async (user = GUEST) => (await made.kernel.users.nproc(user))?.limit;
  return { ...made, warned, work, limit };
}

test('a guest gets a limit of 32 programs when added; a connection sets it only if it’s missing or another, and nobody else has one', async (t) => {
  const { kernel, source, warned, work, limit } = await guests(t);
  const asked = counted(kernel);
  await source.users.add(SPEC);
  assert.equal(MOST_PROGRAMS, 32);
  assert.equal(await limit(), 32);
  await work();
  assert.deepEqual(asked, [[GUEST, 32]]);
  for (const other of [null, 64]) {
    await kernel.users.setNproc(GUEST, other);
    asked.length = 0;
    await work();
    await work();
    assert.deepEqual([asked, await limit()], [[[GUEST, 32]], 32], String(other));
  }
  for (const { name, uid } of await kernel.users.list())
    if (uid >= 1000 && uid !== 65534 && name !== GUEST)
      assert.equal(await limit(name), undefined, name);
  assert.equal(source.users.setNproc, undefined);
  assert.deepEqual(warned, []);
});

test('when SLICC starts again, a guest’s limit is still there and isn’t set again', async (t) => {
  const { kernel, requests, source, work, limit } = await guests(t);
  const asked = counted(kernel);
  await source.users.add(SPEC);
  await work();
  const next = kernelSource(kernel, requests, attachKernel, { warn: assert.fail });
  assert.equal(await limit(), MOST_PROGRAMS);
  await next.users.add(SPEC);
  await attachKernel(await next.connect(WORK));
  assert.deepEqual([asked, await limit()], [[[GUEST, MOST_PROGRAMS]], MOST_PROGRAMS]);
});

test('a start past a guest’s limit fails with EAGAIN while another guest’s and the owner’s programs start, and works again once a program has ended', async (t) => {
  const { kernel, source, rootClient, run, warned, work } = await guests(t, { programs: 2 });
  for (const name of [GUEST, OTHER]) await source.users.add({ ...SPEC, name });
  const guest = await work();
  const own = { env: { SHOWN: 'ran' } };
  const stays = await Promise.all([1, 2].map(() => guest.spawn(['stay'], { cwd: '/' })));
  assert.equal((await kernel.users.nproc(GUEST)).used, 2);
  await assert.rejects(run(guest, ['variable', 'SHOWN'], own), { code: 'EAGAIN' });
  for (const client of [await work(OTHER), rootClient])
    assert.equal((await run(client, ['variable', 'SHOWN'], own)).stdout, 'ran');
  await guest.kill(stays[0].pid, 'SIGKILL');
  await stays[0].ended;
  await eventually(async () => assert.equal((await kernel.users.nproc(GUEST)).used, 1));
  assert.equal((await run(guest, ['variable', 'SHOWN'], own)).stdout, 'ran');
  assert.deepEqual(warned, []);
});

test('a guest works as before with a kernel that doesn’t limit programs', async (t) => {
  const { kernel, source, run, warned, work } = await guests(t, {}, { without: ['user-nproc'] });
  const asked = counted(kernel);
  await source.users.add(SPEC);
  const { stdout } = await run(await work(), ['variable', 'SHOWN'], { env: { SHOWN: 'ran' } });
  assert.deepEqual([stdout, asked, warned], ['ran', [], []]);
});

test('if the limit can’t be set because another tab doesn’t count programs, the console says so, the guest works, and the next connection tries again', async (t) => {
  const { kernel, source, run, warned, work, limit } = await guests(t);
  const { setNproc } = kernel.users;
  kernel.users.setNproc = async () => {
    throw Object.assign(new Error('EBUSY: a tab does not count programs'), { code: 'EBUSY' });
  };
  await source.users.add(SPEC);
  const { stdout } = await run(await work(), ['variable', 'SHOWN'], { env: { SHOWN: 'ran' } });
  const line = `the program limit of ${GUEST} was not set: EBUSY: a tab does not count programs`;
  assert.deepEqual([stdout, warned, await limit()], ['ran', [line, line], undefined]);
  kernel.users.setNproc = setNproc;
  await work();
  assert.deepEqual([warned.length, await limit()], [2, MOST_PROGRAMS]);
});

test('a kernel that takes long to set a guest’s limit keeps no guest from working, and the limit is there for the next connection', async (t) => {
  const { kernel, source, run, warned, work, limit } = await guests(t, { patience: 500 });
  const { setNproc } = kernel.users;
  const { promise: held, resolve: go } = Promise.withResolvers();
  kernel.users.setNproc = async (name, programs) => {
    await held;
    return setNproc.call(kernel.users, name, programs);
  };
  await source.users.add(SPEC);
  const { stdout } = await run(await work(), ['variable', 'SHOWN'], { env: { SHOWN: 'ran' } });
  const line = `the program limit of ${GUEST} was not set: the kernel took over 500 ms`;
  assert.deepEqual([stdout, warned], ['ran', [line, line]]);
  go();
  await work();
  assert.deepEqual([warned.length, await limit()], [2, MOST_PROGRAMS]);
});
