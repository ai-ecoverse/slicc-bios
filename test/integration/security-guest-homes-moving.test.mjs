import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { READS_HOMES, untilMoved } from '../../src/seed/guest-homes.js';
import { GUESTS_MOVE_MS, GUESTS_MOVE_SHOWN } from '../../src/seed/limits.js';
import { holdComposer, LAUNCHING, MOVING } from '../../src/seed/notices.js';
import { eventually } from './bios.mjs';
import {
  BEFORE,
  exists,
  MARK,
  NOW,
  OLDER,
  refuses,
  started,
} from './security-guest-homes-fixture.mjs';
import { GUEST, OTHER, SEATS, SPEC, WORK } from './security-guest-user-fixture.mjs';

const renaming = (rename) => async (port) => {
  const client = await attachKernel(port);
  return { ...client, fs: { ...client.fs, rename: (...paths) => rename(client.fs, ...paths) } };
};

test('a move that was interrupted is finished at the next start, whether the folder or the record was missing', async (t) => {
  const { kernel, files, restart, account, rootClient, client } = await started(t);
  const old = await client(WORK);
  await old.fs.writeFile(`${BEFORE}/a.txt`, 'kept');
  await old.close();
  const { users } = kernel;
  const stops = {
    'before the record': [
      () => {
        throw new Error('stopped');
      },
      BEFORE,
      `guests: stopped`,
    ],
    'after the record': [
      async (...args) => {
        await users.setHome(...args);
        throw new Error('stopped');
      },
      NOW,
      `guests: stopped`,
    ],
  };
  for (const [when, [setHome, home, warning]] of Object.entries(stops)) {
    const stopped = await restart(READS_HOMES, { users: { ...users, setHome } });
    assert.deepEqual(stopped.warned, [warning], when);
    assert.deepEqual([await exists(rootClient, BEFORE), (await account()).home], [false, home]);
    await refuses(stopped.client(), 'stopped');
    const { warned, client } = await restart();
    assert.deepEqual(warned, [], when);
    assert.equal((await account()).home, NOW);
    assert.equal(await (await client()).fs.readText(`${NOW}/a.txt`), 'kept');
    assert.equal(await exists(rootClient, MARK), false);
    await files(['rename', NOW, BEFORE]);
    await users.setHome(GUEST, BEFORE);
  }
  await users.setHome(GUEST, NOW);
  assert.deepEqual((await restart()).warned, []);
  assert.equal(await rootClient.fs.readText(`${NOW}/a.txt`), 'kept');
});

test('a folder that can’t be moved stays where it is, and the next start tries again', async (t) => {
  const { kernel, restart, rootClient, account } = await started(t);
  await kernel
    .mount({ type: 'tmpfs', source: 'none', target: `${BEFORE}/memory` })
    .catch(async () => {
      await rootClient.fs.mkdir(`${BEFORE}/memory`);
      await kernel.mount({ type: 'tmpfs', source: 'none', target: `${BEFORE}/memory` });
    });
  const busy = await restart();
  await refuses(
    busy.client(),
    /^SLICC couldn't move the folder of guest-0123456789 \(.*EBUSY.*\)\. If the browser's storage is full, /
  );
  await kernel.umount(`${BEFORE}/memory`);
  await kernel.mount({ type: 'tmpfs', source: 'none', target: '/var/guests' });
  const mounted = await restart();
  assert.ok(
    mounted.warned.includes(
      "guests: SLICC can't keep guests' folders in /var/guests while it is mounted. Unmount it, then reload SLICC."
    ),
    mounted.warned.join('\n')
  );
  await refuses(mounted.client());
  await kernel.umount('/var/guests');
  for (const target of [BEFORE, '/home']) {
    await kernel.mount({ type: 'tmpfs', source: 'none', target });
    const why = `SLICC can't move ${BEFORE} while ${target} is mounted. Unmount it, then reload SLICC.`;
    const covered = await restart();
    assert.ok(covered.warned.includes(`guests: ${why}`), covered.warned.join('\n'));
    await refuses(covered.client());
    await kernel.umount(target);
  }
  assert.equal((await account()).home, BEFORE);
  const { client, warned } = await restart();
  assert.deepEqual(warned, []);
  await (await client()).close();
  assert.equal((await account()).home, NOW);
});

const LEAVE = `If the browser's storage is full, make room, then reload SLICC. Don't change ${BEFORE} or ${NOW} until then.`;
const UNFINISHED = `SLICC hasn't finished moving the folder of ${GUEST}. ${LEAVE}`;

test('when the storage is full, the old folder stays complete and the guest is refused until there is room', async (t) => {
  const { client, restart, rootClient, account } = await started(t);
  const old = await client(WORK);
  await old.fs.writeFile(`${BEFORE}/a.txt`, 'kept');
  await old.close();
  const attach = renaming(async () => {
    throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
  });
  const full = await restart(READS_HOMES, { attach });
  const why = `SLICC couldn't move the folder of ${GUEST} (ENOSPC: no space left). ${LEAVE}`;
  assert.deepEqual(full.warned, [`guests: ${why}`]);
  await refuses(full.client(), why);
  assert.equal(await rootClient.fs.readText(`${BEFORE}/a.txt`), 'kept');
  assert.deepEqual([await exists(rootClient, NOW), (await account()).home], [false, BEFORE]);
  const { client: next, warned } = await restart();
  assert.deepEqual(warned, []);
  assert.equal(await (await next()).fs.readText(`${NOW}/a.txt`), 'kept');
  assert.equal(await exists(rootClient, MARK), false);
});

test('while a move is half done, SLICC says to leave both folders alone, and never to remove one', async (t) => {
  const { client, files, restart, rootClient, account, stat } = await started(t);
  const old = await client(WORK);
  for (const name of ['a.txt', 'b.txt']) await old.fs.writeFile(`${BEFORE}/${name}`, name);
  await old.close();
  const { uid } = await account();
  const attach = renaming(async (fs) => {
    await fs.mkdir(NOW);
    await fs.rename(`${BEFORE}/a.txt`, `${NOW}/a.txt`);
    await files(['chown', NOW, uid, uid]);
    throw new Error('stopped');
  });
  const why = `SLICC couldn't move the folder of ${GUEST} (stopped). ${LEAVE}`;
  await refuses((await restart(READS_HOMES, { attach })).client(), why);
  const half = await restart();
  assert.deepEqual(half.warned, [`guests: ${UNFINISHED}`]);
  await refuses(half.client(), UNFINISHED);
  assert.deepEqual(await half.source.guests.closed(GUEST), { closed: false, why: UNFINISHED });
  assert.equal(await rootClient.fs.readText(`${NOW}/a.txt`), 'a.txt');
  assert.equal(await rootClient.fs.readText(`${BEFORE}/b.txt`), 'b.txt');

  await rootClient.fs.rename(`${NOW}/a.txt`, `${BEFORE}/a.txt`);
  await rootClient.fs.rm(NOW);
  const { client: next, warned } = await restart();
  assert.deepEqual(warned, []);
  const guest = await next();
  for (const name of ['a.txt', 'b.txt'])
    assert.equal(await guest.fs.readText(`${NOW}/${name}`), name);
  assert.deepEqual(await stat(NOW), [uid, uid, '700']);
  assert.equal(await exists(rootClient, MARK), false);
});

test('when full storage stops a move after the last file, SLICC never says to remove the folder that has them all, and no guest can look into it', async (t) => {
  const { kernel, client, files, restart, rootClient, account, seat } = await started(t);
  const old = await client(WORK);
  await old.fs.writeFile(`${BEFORE}/a.txt`, 'kept');
  await old.close();
  await kernel.users.add({ ...SPEC, name: OTHER });
  const key = OTHER.slice('guest-'.length);
  await seat({}, `${SEATS}/${key}.json`);
  const other = { ...WORK, user: OTHER, agentId: `guest:${key}` };
  const { uid } = await account();
  const attach = renaming(async (fs, from, to) => {
    if (from !== BEFORE) return fs.rename(from, to);
    await fs.rename(from, to);
    await files(['chown', to, 0, 0], ['chmod', to, 0o755], ['mkdir', from, { mode: 0o700 }]);
    await files(['chown', from, uid, uid]);
    throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
  });
  const full = await restart(READS_HOMES, { attach });
  const why = `SLICC couldn't move the folder of ${GUEST} (ENOSPC: no space left). ${LEAVE}`;
  assert.deepEqual(full.warned, [`guests: ${why}`]);
  for (const options of [WORK, other]) await refuses(full.client(options), why);

  await rootClient.fs.rm(BEFORE);
  for (const agent of [READS_HOMES, OLDER]) {
    const again = await restart(agent);
    assert.deepEqual(again.warned, [`guests: ${UNFINISHED}`], agent);
    for (const options of [WORK, other]) await refuses(again.client(options), UNFINISHED);
    for (const name of [GUEST, OTHER, 'guest-00000000aa'])
      await refuses(again.source.users.add({ ...SPEC, name }), UNFINISHED);
    assert.deepEqual(await again.source.guests.closed(OTHER), { closed: false, why: UNFINISHED });
    assert.equal(await exists(rootClient, BEFORE), false);
  }

  await files(['chown', NOW, uid, uid], ['chmod', NOW, 0o700]);
  const older = await restart(OLDER);
  const update = `This agent doesn't find the folder of ${GUEST} in /var/guests. Update the agent.`;
  assert.deepEqual(older.warned, [`guests: ${update}`]);
  await refuses(older.client(), update);
  await refuses(older.source.users.add(SPEC), update);
  assert.equal(await exists(rootClient, BEFORE), false);

  const { client: next, warned } = await restart();
  assert.deepEqual(warned, []);
  assert.equal(await (await next()).fs.readText(`${NOW}/a.txt`), 'kept');
  await (await next(other)).close();
  assert.equal(await exists(rootClient, MARK), false);
});

test('while SLICC can’t close /var/guests to others, no folder moves and no guest connects', async (t) => {
  const { kernel, files, restart, account, stat } = await started(t);
  const run = async (argv, options) =>
    argv[0] === 'chgrp'
      ? { status: 1, stdout: '', stderr: 'chgrp: no answer\n' }
      : kernel.run(argv, options);
  const said = (failed) =>
    `SLICC couldn't close /var/guests to others${failed}. Run chgrp slicc-guests and then chmod 00710 on it, and reload SLICC.`;
  const why = said(' (chgrp: no answer)');
  const { client, warned } = await restart(READS_HOMES, { run });
  assert.ok(warned.includes(`guests: ${why}`), warned.join('\n'));
  await refuses(client(), why);
  assert.equal((await account()).home, BEFORE);
  assert.deepEqual(await stat('/var/guests'), [0, 0, '755']);
  await files(['chown', '/var/guests', 0, 12], ['chmod', '/var/guests', 0o2750]);
  const custom = await restart();
  assert.deepEqual(custom.warned, [`guests: ${said('')}`]);
  await refuses(custom.client(), said(''));
  assert.deepEqual(await stat('/var/guests'), [0, 12, '2750']);
  for (const argv of [
    ['chgrp', 'slicc-guests'],
    ['chmod', '00710'],
  ])
    assert.equal((await kernel.run([...argv, '/var/guests'], { cwd: '/' })).status, 0);
  const next = await restart();
  assert.deepEqual(next.warned, []);
  await (await next.client()).close();
});

test('when SLICC can’t check the folders at a start, no guest connects', async (t) => {
  const { restart } = await started(t);
  const attach = async (port) => {
    const client = await attachKernel(port);
    const mkdir = async () => {
      throw new Error('no answer');
    };
    return { ...client, fs: { ...client.fs, mkdir } };
  };
  const why = "SLICC couldn't check the guests' folders (no answer). Reload SLICC to try again.";
  const { client, warned } = await restart(READS_HOMES, { attach });
  assert.deepEqual(warned, [
    "guests: SLICC couldn't make /run, /srv and /etc/mtab: no answer",
    `guests: ${why}`,
  ]);
  await refuses(client(), why);
});

test('while folders are moving, every guest is refused, and works once they are there', async (t) => {
  const { restart } = await started(t);
  const asked = Promise.withResolvers();
  const free = Promise.withResolvers();
  const attach = renaming(async (fs, ...paths) => {
    asked.resolve();
    await free.promise;
    return fs.rename(...paths);
  });
  const { client, source, moved } = await restart(READS_HOMES, { attach, wait: false });
  await asked.promise;
  const why = "SLICC is still moving the guests' folders. Try again in a moment.";
  await refuses(client(), why);
  for (const name of [GUEST, OTHER]) await refuses(source.users.add({ ...SPEC, name }), why);
  assert.deepEqual(await source.guests.closed(GUEST), { closed: false, why });
  free.resolve();
  await moved;
  await (await client()).close();
  assert.equal((await source.users.add({ ...SPEC, name: OTHER })).home, `/var/guests/${OTHER}`);
  assert.deepEqual(await source.guests.closed(GUEST), { closed: true, why: null });
});

test('the agent waits for the folders for a limited time, and its panel says so when that takes long', async () => {
  assert.deepEqual([GUESTS_MOVE_SHOWN, GUESTS_MOVE_MS], [10_000, 120_000]);
  const told = [];
  const composer = holdComposer(LAUNCHING);
  composer.on((line) => told.push(line));
  const wait = (moved, times) => untilMoved(moved, composer, { line: MOVING, ...times });
  await wait(Promise.resolve(), { shown: 10_000, most: 20_000 });
  assert.deepEqual(told, []);
  await wait(new Promise(() => {}), { shown: 1, most: 100 });
  assert.deepEqual(told.splice(0), [MOVING, LAUNCHING]);
  const { promise, resolve } = Promise.withResolvers();
  const waiting = wait(promise, { shown: 1, most: 20_000 });
  await eventually(() => assert.equal(composer.held(), MOVING));
  composer.hold(null);
  resolve();
  await waiting;
  assert.deepEqual([told, composer.held()], [[MOVING, null], null]);
});
