import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEAST_STORED, MOST_STORED } from '../../src/seed/guests.js';
import {
  GUEST,
  guestKernel,
  KEY,
  OTHER,
  SEATS,
  SPEC,
  WORK,
} from './security-guest-user-fixture.mjs';

const KB = 1024;
const MB = 1024 * KB;
const OTHER_KEY = OTHER.slice('guest-'.length);

const quarter = (bytes, used) => Math.floor((bytes + used) / 4);

const free = (bytes, usage = 5000) => ({
  estimate: async () => ({ quota: usage + bytes, usage }),
  least: 0,
});

async function guests(t, storage, options) {
  const warned = [];
  const made = await guestKernel(t, {
    ...options,
    storage: { ...storage, warn: (line) => warned.push(line) },
  });
  for (const key of [KEY, OTHER_KEY]) await made.seat({}, `${SEATS}/${key}.json`);
  const work = (user) => made.client({ ...WORK, user, agentId: `guest:${user.slice(6)}` });
  return { ...made, warned, work };
}

test('a guest’s write over the storage limit fails with EDQUOT and leaves the file as it was; each guest has a limit, and nobody else', async (t) => {
  const { kernel, source, client, rootClient, warned, work } = await guests(t, free(40 * KB));
  for (const name of [GUEST, OTHER]) await source.users.add({ ...SPEC, name });
  const { used } = await kernel.users.quota(GUEST);
  const guest = await work(GUEST);
  const file = `/home/${GUEST}/a.txt`;
  await guest.fs.writeFile(file, 'kept');
  await assert.rejects(guest.fs.writeFile(file, 'x'.repeat(11 * KB)), { code: 'EDQUOT' });
  assert.equal(await guest.fs.readText(file), 'kept');
  await guest.fs.writeFile(file, 'x'.repeat(9 * KB));

  const other = await work(OTHER);
  await other.fs.writeFile(`/home/${OTHER}/b.txt`, 'y'.repeat(9 * KB));
  await assert.rejects(other.fs.writeFile(`/home/${OTHER}/c.txt`, 'y'.repeat(2 * KB)), {
    code: 'EDQUOT',
  });

  const cone = await client({ user: 'cone', agentId: 'cone:cone' });
  await cone.fs.writeFile('/home/cone/big.txt', 'z'.repeat(50 * KB));
  await rootClient.fs.writeFile('/root/big.txt', 'z'.repeat(50 * KB));
  const people = await kernel.users.list();
  assert.ok(people.some(({ name }) => name === 'dream-notes'));
  for (const { name, uid } of people) {
    if (uid < 1000 || uid === 65534) continue;
    const limit = (await kernel.users.quota(name))?.limit;
    assert.equal(limit, [GUEST, OTHER].includes(name) ? quarter(40 * KB, used) : undefined, name);
  }
  assert.deepEqual(warned, []);
});

test('the limit is 2 GiB, or a quarter of the free space if that’s less, but at least 100 MiB, and follows it with the next connection', async (t) => {
  let answer = async () => ({ quota: 100 * MOST_STORED, usage: 0 });
  const { kernel, source, warned, work } = await guests(t, { estimate: () => answer() });
  const limit = async () => (await kernel.users.quota(GUEST)).limit;
  await source.users.add(SPEC);
  assert.equal(await limit(), 2 * 1024 ** 3);
  assert.equal(LEAST_STORED, 100 * MB);
  const { used } = await kernel.users.quota(GUEST);
  const cases = {
    'little free space': [
      async () => ({ quota: 1000 * MB, usage: 200 * MB }),
      quarter(800 * MB, used),
    ],
    'an odd number of bytes': [
      async () => ({ quota: 1000 * MB + 3, usage: 0 }),
      quarter(1000 * MB + 3, used),
    ],
    'no free space': [async () => ({ quota: 10, usage: 20 }), LEAST_STORED],
    'a nearly full device': [async () => ({ quota: 399 * MB, usage: 0 }), LEAST_STORED],
    'more space again': [async () => ({ quota: 1200 * MB, usage: 0 }), quarter(1200 * MB, used)],
    'an empty estimate': [async () => ({}), MOST_STORED],
    'an estimate that fails': [() => Promise.reject(new Error('no estimate')), MOST_STORED],
  };
  for (const [what, [next, wanted]] of Object.entries(cases)) {
    const before = await limit();
    answer = next;
    assert.equal(await limit(), before, `${what}, before a connection`);
    await work(GUEST);
    assert.equal(await limit(), wanted, what);
  }
  assert.deepEqual(warned, []);
});

test('without an estimate from the browser, the limit is 2 GiB', async (t) => {
  const { kernel, source } = await guests(t);
  await source.users.add(SPEC);
  assert.equal((await kernel.users.quota(GUEST)).limit, MOST_STORED);
});

test('a guest who already uses more keeps all files, can overwrite and delete them, and stores nothing more', async (t) => {
  const { kernel, source, rootClient, files, work } = await guests(t, free(4 * KB));
  await kernel.users.add(SPEC);
  const { uid } = (await source.users.list()).find(({ name }) => name === GUEST);
  const [old, next] = [`/home/${GUEST}/old.txt`, `/home/${GUEST}/next.txt`];
  await rootClient.fs.writeFile(old, 'a'.repeat(6 * KB));
  await files(['chown', old, uid, uid]);
  const guest = await work(GUEST);
  const { limit, used } = await kernel.users.quota(GUEST);
  assert.equal(limit, used);
  assert.ok(used >= 6 * KB, `the guest uses ${used} bytes`);
  await assert.rejects(guest.fs.writeFile(next, 'b'), { code: 'EDQUOT' });
  await guest.fs.writeFile(old, 'c'.repeat(6 * KB));
  assert.equal(await guest.fs.readText(old), 'c'.repeat(6 * KB));
  await guest.fs.rm(old);
  await work(GUEST);
  assert.deepEqual(await kernel.users.quota(GUEST), {
    limit: quarter(4 * KB, used - 6 * KB),
    used: used - 6 * KB,
  });
});

test('a guest works without a limit when the kernel has none or can’t set it, and the console says so', async (t) => {
  const none = await guests(t, free(4 * KB), { without: ['user-quota'] });
  await none.source.users.add(SPEC);
  const guest = await none.work(GUEST);
  await guest.fs.writeFile(`/home/${GUEST}/a.txt`, 'a'.repeat(6 * KB));
  assert.equal(await none.kernel.users.quota(GUEST), undefined);
  assert.deepEqual(
    [none.source.supports('user-quota'), none.source.users.quota],
    [false, undefined]
  );
  assert.deepEqual(none.warned, ['guests have no storage limit: this kernel has no user-quota']);

  const busy = await guests(t, free(4 * KB));
  busy.kernel.users.setQuota = async () => {
    throw Object.assign(new Error('EBUSY: not counted in time'), { code: 'EBUSY' });
  };
  await busy.source.users.add(SPEC);
  assert.deepEqual(busy.warned, [
    `the storage limit of ${GUEST} was not set: EBUSY: not counted in time`,
  ]);
  const works = await busy.work(GUEST);
  await works.fs.writeFile(`/home/${GUEST}/a.txt`, 'a'.repeat(6 * KB));
});

test('a guest whose seat ends while SLICC sets the limit doesn’t connect', async (t) => {
  let asked = async () => {};
  const { source, seat, work } = await guests(t, {
    estimate: async () => {
      await asked();
      return {};
    },
  });
  await source.users.add(SPEC);
  await work(GUEST);
  asked = () => seat({ expiresAt: Date.now() - 1000 });
  await assert.rejects(work(GUEST), { code: 'ESTALE' });
});

test('folders copied for a guest count together; an update needs room for the new file beside the old one, and what doesn’t fit leaves the copies as they were', async (t) => {
  const { source, work } = await guests(t, free(40 * KB));
  await source.users.add(SPEC);
  const { fs } = await work(GUEST);
  const home = `/home/${GUEST}`;
  const used = async () => (await source.users.quota(GUEST)).used;
  const before = await used();
  for (const folder of ['one', 'two']) {
    await fs.mkdir(`${home}/${folder}`);
    for (const name of ['a.txt', 'b.txt'])
      await fs.writeFile(`${home}/${folder}/${name}`, folder[0].repeat(2 * KB));
  }
  assert.equal(await used(), before + 8 * KB);
  const update = async (path, text) => {
    await fs.writeFile(`${path}.new`, text);
    await fs.rename(`${path}.new`, path);
  };
  await update(`${home}/one/a.txt`, 'n'.repeat(1.5 * KB));
  assert.equal(await fs.readText(`${home}/one/a.txt`), 'n'.repeat(1.5 * KB));
  assert.equal(await used(), before + 7.5 * KB);
  await assert.rejects(update(`${home}/two/a.txt`, 'n'.repeat(3 * KB)), { code: 'EDQUOT' });
  await fs.rm(`${home}/two/a.txt.new`, { force: true });
  assert.equal(await fs.readText(`${home}/two/a.txt`), 't'.repeat(2 * KB));
  assert.equal(await used(), before + 7.5 * KB);
  await fs.rm(`${home}/one`);
  await update(`${home}/two/a.txt`, 'n'.repeat(3 * KB));
  assert.equal(await used(), before + 5 * KB);
});

test('the agent reads a guest’s limit and use, nobody else’s, and sets none', async (t) => {
  const { kernel, source } = await guests(t, free(40 * KB));
  await source.users.add(SPEC);
  assert.equal(source.supports('user-quota'), true);
  assert.deepEqual(await source.users.quota(GUEST), await kernel.users.quota(GUEST));
  assert.deepEqual(Object.keys(await source.users.quota(GUEST)).sort(), ['limit', 'used']);
  await kernel.users.setQuota(GUEST, null);
  assert.equal(await source.users.quota(GUEST), null);
  await assert.rejects(source.users.quota(OTHER.replace('9', '8')), { code: 'ENOENT' });
  for (const name of ['cone', 'scoop-a', 'root', 'ada', 'dream-notes', `${GUEST}0`, undefined])
    await assert.rejects(source.users.quota(name), { code: 'EPERM' }, String(name));
  assert.equal(source.users.setQuota, undefined);
});

test('what a guest stores doesn’t lower the guest’s own limit', async (t) => {
  let mine = async () => 0;
  const { kernel, source, work } = await guests(t, {
    estimate: async () => ({ quota: 40 * KB, usage: await mine() }),
    least: 0,
  });
  await source.users.add(SPEC);
  mine = async () => (await kernel.users.quota(GUEST)).used;
  const guest = await work(GUEST);
  assert.equal((await kernel.users.quota(GUEST)).limit, 10 * KB);
  await guest.fs.writeFile(`/home/${GUEST}/a.txt`, 'a'.repeat(8 * KB));
  await work(GUEST);
  assert.equal((await kernel.users.quota(GUEST)).limit, 10 * KB);
});

test('a kernel that takes long to set one guest’s limit keeps no guest from working; the next connection sets it', async (t) => {
  const { kernel, source, warned, work } = await guests(t, { ...free(40 * KB), patience: 1500 });
  const { setQuota } = kernel.users;
  const { promise: held, resolve: go } = Promise.withResolvers();
  const asked = [];
  kernel.users.setQuota = async (name, bytes) => {
    asked.push(name);
    if (name === GUEST) await held;
    return setQuota.call(kernel.users, name, bytes);
  };
  await source.users.add(SPEC);
  const guest = await work(GUEST);
  await guest.fs.writeFile(`/home/${GUEST}/a.txt`, 'a'.repeat(20 * KB));
  const line = `the storage limit of ${GUEST} was not set: the kernel took over 1500 ms`;
  assert.deepEqual([asked, warned], [[GUEST], [line, line]]);
  await source.users.add({ ...SPEC, name: OTHER });
  await (await work(OTHER)).fs.writeFile(`/home/${OTHER}/b.txt`, 'b');
  go();
  await work(GUEST);
  const { limit, used } = await kernel.users.quota(GUEST);
  assert.equal(limit, used);
  assert.deepEqual(warned, [line, line]);
});
