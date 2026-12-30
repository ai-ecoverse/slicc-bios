import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { GUESTS_GID } from '../../src/seed/guest-folders.js';
import { READS_HOMES } from '../../src/seed/guest-homes.js';
import { withSecondKernel } from '../../src/seed/second-kernel.js';
import { homeSkips, kernelSource } from '../../src/seed/users.js';
import { BEFORE, exists, NOW, OLDER, refuses, started } from './security-guest-homes-fixture.mjs';
import {
  CHECKED,
  GUEST,
  guestKernel,
  NO_LISTS,
  OTHER,
  READING,
  RENAMES,
  SEATS,
  SPEC,
  WORK,
} from './security-guest-user-fixture.mjs';

const CLOSED = { closed: true, why: null };
const NOT_MOVED = {
  closed: false,
  why: "SLICC hasn't moved the guests' folders out of /home yet. Update SLICC, then reload it.",
};

test('at a start, a guest’s folder moves from /home to /var/guests with everything in it, and guests have no rights to /home', async (t) => {
  const { kernel, client, files, restart, rootClient, account, stat, run, source } =
    await started(t);
  const old = await client(WORK);
  await old.fs.mkdir(`${BEFORE}/project`);
  await old.fs.writeFile(`${BEFORE}/project/a.txt`, 'kept');
  await old.close();
  assert.deepEqual(await stat('/home'), [0, GUESTS_GID, '715']);
  assert.deepEqual(await source.guests.closed(GUEST), NOT_MOVED);
  const { uid, gid } = await account();
  const { used } = await kernel.users.quota(GUEST);

  const next = await restart();
  assert.deepEqual(next.warned, []);
  assert.equal((await account()).home, NOW);
  assert.equal(await exists(rootClient, BEFORE), false);
  assert.deepEqual(await stat(NOW), [uid, gid, '700']);
  assert.deepEqual(await stat('/var/guests'), [0, GUESTS_GID, '710']);
  assert.deepEqual(await stat('/home'), [0, GUESTS_GID, '705']);
  assert.deepEqual(await kernel.users.quota(GUEST).then((quota) => quota.used), used);
  assert.deepEqual(await next.source.users.add(SPEC), await account());
  const guest = await next.client();
  assert.equal(await guest.fs.readText(`${NOW}/project/a.txt`), 'kept');
  assert.equal((await run(guest, ['variable', 'HOME'])).stdout, NOW);
  assert.equal((await run(guest, ['variable', 'TMPDIR'])).stdout, `${NOW}/tmp`);
  const rights = JSON.parse((await run(guest, ['rights', '/home', '/var/guests'])).stdout);
  assert.deepEqual(rights, {
    '/home': 'ENOENT ENOENT ENOENT',
    '/var/guests': 'EACCES ENOENT ENOENT',
  });
  assert.deepEqual(await next.source.guests.closed(GUEST), CLOSED);

  const again = await restart();
  assert.deepEqual(again.warned, []);
  assert.deepEqual(await stat('/home'), [0, GUESTS_GID, '705']);
  assert.equal(await (await again.client()).fs.readText(`${NOW}/project/a.txt`), 'kept');
  await files(['rename', NOW, BEFORE]);
  await refuses(
    again.client(),
    `The folder of ${GUEST} isn't in /var/guests yet. Reload SLICC to move it.`
  );
});

test('cones, scoops and the owner’s own users can’t get into /var/guests, whatever a folder there allows; the guest, root and the agent’s reads for a guest can', async (t) => {
  const { kernel, files, restart, rootClient, run, stat } = await started(t);
  const { client } = await restart();
  const half = '/var/guests/half-done';
  await files(['mkdir', half, {}], ['chmod', half, 0o755], ['writeFile', `${half}/note`, 'text']);
  await files(['chmod', '/var/guests', 0o755], ['chown', '/var/guests', 0, 0]);
  const guest = await client();
  assert.deepEqual(await stat('/var/guests'), [0, GUESTS_GID, '710']);
  await guest.fs.writeFile(`${NOW}/a.txt`, 'mine');
  const closed = 'EACCES EACCES EACCES';
  for (const user of ['cone', 'scoop-a', 'ada', 'nobody']) {
    const { stdout } = await kernel.run(['rights', '/var/guests', half, NOW], { cwd: '/', user });
    const rights = { '/var/guests': closed, [half]: closed, [NOW]: closed };
    assert.deepEqual(JSON.parse(stdout), rights, user);
  }
  assert.deepEqual(JSON.parse((await run(guest, ['rights', NOW])).stdout), {
    [NOW]: 'ok ENOENT ok',
  });
  assert.equal(await rootClient.fs.readText(`${NOW}/a.txt`), 'mine');
  const cone = await client({ user: 'cone', agentId: 'cone:cone' });
  await cone.fs.writeFile('/home/cone/mine.md', 'the cone’s');
  const reads = await client(READING);
  assert.equal(await reads.fs.readText('/home/cone/mine.md'), 'the cone’s');
});

test('a new guest’s folder is in /var/guests, and SLICC takes no folder that is there already', async (t) => {
  const { kernel, files, restart, account, stat, seat, rootClient } = await started(t);
  const { source, client } = await restart();
  const spec = { ...SPEC, name: OTHER };
  const now = `/var/guests/${OTHER}`;
  for (const path of [now, `/home/${OTHER}`]) {
    await files(['mkdir', path, {}]);
    await refuses(
      source.users.add(spec),
      `${path} is there already, but ${OTHER} is new. Move it away first.`
    );
    assert.equal(await account(OTHER), undefined);
    assert.deepEqual(await stat(path), [0, 0, '755']);
    await rootClient.fs.rm(path);
  }
  const { home, uid, gid } = await source.users.add(spec);
  assert.equal(home, now);
  assert.deepEqual(await stat(now), [uid, gid, '700']);
  const key = OTHER.slice('guest-'.length);
  await seat({}, `${SEATS}/${key}.json`);
  const guest = await client({ ...WORK, user: OTHER, agentId: `guest:${key}` });
  await guest.fs.writeFile(`${now}/a.txt`, 'x');
  assert.deepEqual(await source.guests.closed(OTHER), CLOSED);
  const passwd = Buffer.from(await kernel.readFile('/etc/passwd')).toString();
  assert.deepEqual(
    homeSkips(passwd).filter((path) => path.includes(OTHER)),
    [`${now}/.local/share/pnpm`, `${now}/.cache`]
  );
});

test('when it isn’t clear which folder is the guest’s, SLICC changes nothing, refuses the guest and says what to do', async (t) => {
  const { kernel, files, restart, account, rootClient, stat } = await started(t);
  const { uid } = await account();
  const both = `The files of ${GUEST} are in ${BEFORE} and in ${NOW}. Look into both, keep the folder with the newer files, remove the other one and reload SLICC.`;
  const gone = `The folder of ${GUEST} is gone. Put it back as ${NOW} and reload SLICC, or invite the guest again.`;
  const no = (path) => `${path} isn't a folder. Move it away, then reload SLICC.`;
  const other = (path) =>
    `${path} doesn't belong to ${GUEST}. If the files in it are the guest's, run chown -R ${GUEST}:${GUEST} on it; otherwise move it away. Then reload SLICC.`;
  const odd = `${GUEST} has its home in /srv/shared, where SLICC keeps no guest's folder.`;
  const own = (path) => [
    ['mkdir', path, { recursive: true }],
    ['chown', path, uid, uid],
    ['chmod', path, 0o700],
  ];
  const cases = {
    'both folders': [BEFORE, both, own(BEFORE), own(NOW)],
    'both folders, and the record names the new one': [NOW, both, own(BEFORE), own(NOW)],
    'neither folder': [BEFORE, gone],
    'a link': [BEFORE, no(BEFORE), [['symlink', '/srv/shared', BEFORE]]],
    'a file': [NOW, no(NOW), [['writeFile', NOW, 'text']]],
    'a folder of somebody else': [BEFORE, other(NOW), [['mkdir', NOW, { recursive: true }]]],
    'a folder of somebody else in /home': [BEFORE, other(BEFORE), [['mkdir', BEFORE, {}]]],
    'another folder in the record': ['/srv/shared', odd, own(BEFORE)],
  };
  await files(['mkdir', '/srv/shared', { recursive: true }], ['mkdir', '/var/guests', {}]);
  for (const [what, [home, message, ...calls]] of Object.entries(cases)) {
    for (const path of [BEFORE, NOW])
      if (await stat(path).catch(() => null)) await rootClient.fs.rm(path);
    if (calls.length) await files(...calls.flat());
    await kernel.users.setHome(GUEST, home);
    const seen = async () => {
      const found = [];
      for (const path of [BEFORE, NOW, '/srv/shared'])
        found.push(await stat(path).catch(({ code }) => code));
      return [found, (await account()).home];
    };
    const before = await seen();
    const { client, source, warned } = await restart();
    assert.deepEqual(warned, message === gone ? [] : [`guests: ${message}`], what);
    await refuses(client(), message);
    await refuses(source.users.add(SPEC), message);
    assert.deepEqual(await source.guests.closed(GUEST), { closed: false, why: message }, what);
    assert.deepEqual(await seen(), before, what);
  }
  await rootClient.fs.rm(BEFORE);
  await files(...own(BEFORE), ['writeFile', `${BEFORE}/a.txt`, 'kept']);
  await files(['chown', BEFORE, 0, 0], ['chown', `${BEFORE}/a.txt`, 0, 0]);
  await kernel.users.setHome(GUEST, BEFORE);
  assert.deepEqual((await restart()).warned, [`guests: ${other(BEFORE)}`]);
  const advice = ['chown', '-R', `${GUEST}:${GUEST}`, BEFORE];
  assert.equal((await kernel.run(advice, { cwd: '/' })).status, 0);
  const helped = await restart();
  assert.deepEqual(helped.warned, []);
  assert.equal(await (await helped.client()).fs.readText(`${NOW}/a.txt`), 'kept');

  await rootClient.fs.rm(NOW);
  await files(...own(BEFORE));
  await kernel.users.setHome(GUEST, BEFORE);
  const ada = await account('ada');
  await files(['chown', '/var/guests', ada.uid, ada.gid], ['chmod', '/var/guests', 0o711]);
  const { client } = await restart();
  await refuses(client(), /^SLICC keeps guests' folders in \/var\/guests, but \/var\/guests isn't/);
  assert.equal(await exists(rootClient, BEFORE), true);
});

test('nothing moves without a kernel and an agent that know where a guest’s folder is', async (t) => {
  for (const [what, options, agent] of [
    ['a kernel that gives no homes', { without: ['users-home'] }, READS_HOMES],
    ['a kernel that changes no homes', { without: ['users-set-home'] }, READS_HOMES],
    ['an older agent', {}, OLDER],
    ['no agent yet', {}, null],
  ]) {
    const { account, restart, stat } = await started(t, options);
    const { client, source, warned } = await restart(agent);
    await (await client()).close();
    assert.deepEqual([warned, (await account()).home], [[], BEFORE], what);
    assert.deepEqual(await stat('/home'), [0, GUESTS_GID, '715'], what);
    assert.equal((await source.users.add({ ...SPEC, name: OTHER })).home, `/home/${OTHER}`, what);
    assert.deepEqual(await source.guests.closed(GUEST), NOT_MOVED, what);
  }
});

test('when the first start has no agent and no guest, /home is closed to guests from then on, unless the agent that comes keeps them there', async (t) => {
  for (const [agent, home, mode] of [
    [READS_HOMES, NOW, '705'],
    [OLDER, BEFORE, '715'],
  ]) {
    const { kernel, requests, seat, rootClient } = await guestKernel(t, {
      prepare: (kernel) => kernel.users.remove(GUEST),
      storage: { warn: assert.fail },
    });
    const stat = async (path) => {
      const { uid, gid, mode } = await rootClient.fs.lstat(path);
      return [uid, gid, (mode & 0o7777).toString(8)];
    };
    assert.deepEqual(await stat('/home'), [0, GUESTS_GID, '705'], agent);
    const source = kernelSource(kernel, requests, attachKernel, { agent, warn: assert.fail });
    await seat();
    assert.equal((await source.users.add(SPEC)).home, home, agent);
    const guest = await attachKernel(await source.connect(WORK));
    await guest.fs.writeFile(`${home}/a.txt`, 'mine');
    assert.deepEqual(await stat('/home'), [0, GUESTS_GID, mode], agent);
    if (agent === OLDER) continue;
    await rootClient.fs.writeFile('/home/note', 'text', { mode: 0o644 });
    await assert.rejects(guest.fs.readText('/home/note'), { code: 'ENOENT' });
    assert.deepEqual(await source.guests.closed(GUEST), CLOSED);
  }
});

test('an agent that is older than the last one doesn’t get a guest whose folder it can’t find, and new guests work', async (t) => {
  const { restart, stat, seat } = await started(t);
  await restart();
  const { client, source, warned } = await restart(OLDER);
  assert.deepEqual(warned, []);
  const why = `This agent doesn't find the folder of ${GUEST} in /var/guests. Update the agent.`;
  await refuses(client(), why);
  await refuses(source.users.add(SPEC), why);
  const key = OTHER.slice('guest-'.length);
  await seat({}, `${SEATS}/${key}.json`);
  await source.users.add({ ...SPEC, name: OTHER });
  const guest = await client({ ...WORK, user: OTHER, agentId: `guest:${key}` });
  await guest.fs.writeFile(`/home/${OTHER}/a.txt`, 'x');
  assert.deepEqual(await stat('/home'), [0, GUESTS_GID, '715']);
});

test('an agent that is updated while SLICC runs keeps the folders where they are until the next start', async (t) => {
  const { kernel, requests, seat, account, stat } = await started(t);
  const source = kernelSource(kernel, requests, attachKernel, { agent: READS_HOMES });
  await (await attachKernel(await source.connect(WORK))).close();
  assert.equal((await source.users.add({ ...SPEC, name: OTHER })).home, `/var/guests/${OTHER}`);
  const key = OTHER.slice('guest-'.length);
  await seat({}, `${SEATS}/${key}.json`);
  await source.connect({ ...WORK, user: OTHER, agentId: `guest:${key}` });
  assert.equal((await account()).home, BEFORE);
  assert.deepEqual(await stat('/home'), [0, GUESTS_GID, '715']);
  assert.deepEqual(await source.guests.closed(GUEST), NOT_MOVED);
  assert.deepEqual(await source.guests.closed(OTHER), CLOSED);
});

test('SLICC offers work without asking only on a kernel that has connect-folders-checked and connect-folders-renames and enforces users, whatever its mounts say', async (t) => {
  for (const [options, offered] of [
    [{ without: [CHECKED], adds: [RENAMES] }, false],
    [{ without: [RENAMES], adds: [CHECKED] }, false],
    [{ adds: [CHECKED, RENAMES] }, true],
  ]) {
    const { restart, kernel } = await started(t, options);
    const { source } = await restart();
    assert.equal(source.supports('guests-closed'), offered);
    assert.deepEqual(await source.guests.closed(GUEST), CLOSED);
    for (const field of ['followsLinks', 'checksByName']) {
      const mounts = async () => [{ target: '/usr/share/skills/docs', [field]: true }];
      const marked = kernelSource({ ...kernel, mounts }, undefined, attachKernel);
      assert.equal(marked.supports('guests-closed'), offered, field);
    }
    const users = { ...kernel.users, mode: 'permissive' };
    const lax = kernelSource({ ...kernel, users }, undefined, attachKernel);
    assert.equal(lax.supports('guests-closed'), false);
  }
});

test('while another SLICC page in this browser starts a kernel to set itself up, a guest’s steps need approval; not before, and not once it’s done or has failed', async (t) => {
  const { restart } = await started(t);
  const { source } = await restart();
  const closed = () => source.guests.closed(GUEST);
  const setsUp = {
    closed: false,
    why: "Another SLICC page in this browser is setting itself up, so each step needs approval until it's done.",
  };
  assert.deepEqual(await closed(), CLOSED);
  for (const error of [null, new Error('the install failed')]) {
    const seen = [];
    const setUp = withSecondKernel(
      async (start) => {
        seen.push(await closed());
        await start();
        seen.push(await closed());
        if (error) throw error;
      },
      async () => seen.push(await closed())
    );
    if (error) await assert.rejects(setUp, error);
    else await setUp;
    assert.deepEqual([...seen, await closed()], [CLOSED, setsUp, setsUp, CLOSED]);
  }
});

test('SLICC checks whether everything is closed to a guest, closes what is new on a kernel without lists, and answers for guests only', async (t) => {
  const { files, restart, stat, kernel } = await started(t, { without: NO_LISTS });
  const { source } = await restart();
  assert.equal(source.supports('user-quota'), true);
  assert.deepEqual(await source.guests.closed(GUEST), CLOSED);
  await files(['mkdir', '/new', {}], ['chmod', '/new', 0o755]);
  assert.deepEqual(await source.guests.closed(GUEST), CLOSED);
  assert.deepEqual(await stat('/new'), [0, GUESTS_GID, '705']);
  await files(['chmod', '/new', 0o777], ['chown', '/new', 0, 100]);
  assert.deepEqual(await source.guests.closed(GUEST), {
    closed: false,
    why: 'Guests could open /new. Run chmod g-rwx on it first.',
  });
  await files(['chmod', '/new', 0o700]);
  assert.deepEqual(await source.guests.closed(GUEST), CLOSED);
  for (const name of ['cone', 'root', 'guest-1', undefined])
    await assert.rejects(source.guests.closed(name), { code: 'EPERM' }, String(name));
  assert.deepEqual(await source.guests.closed(OTHER), {
    closed: false,
    why: `SLICC couldn't check the folders: no user ${OTHER}.`,
  });
  const slow = { ...kernel, users: { ...kernel.users, list: () => new Promise(() => {}) } };
  const waiting = kernelSource(slow, undefined, attachKernel, { agent: READS_HOMES, patience: 50 });
  assert.deepEqual(await waiting.guests.closed(GUEST), {
    closed: false,
    why: "SLICC couldn't check the folders: looking at the folders took over 50 ms.",
  });
});
