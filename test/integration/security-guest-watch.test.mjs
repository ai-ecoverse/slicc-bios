import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { GUESTS_GID } from '../../src/seed/guest-folders.js';
import { READS_HOMES } from '../../src/seed/guest-homes.js';
import { kernelSource } from '../../src/seed/users.js';
import { eventually } from './bios.mjs';
import { bounded } from './full-storage-security-fixture.mjs';
import {
  GUEST,
  guestKernel,
  NO_LISTS,
  OTHER,
  SEAT,
  SEATS,
  SPEC,
  WORK,
} from './security-guest-user-fixture.mjs';

const HOME = `/home/${GUEST}`;
const OTHER_WORK = { ...WORK, user: OTHER, agentId: `guest:${OTHER.slice('guest-'.length)}` };
const CLOSED = [0, GUESTS_GID, '705'];

function watching() {
  const seen = { change: (change) => change, clients: [], refuse: null, ps: null, looks: 0 };
  return {
    seen,
    async attach(port) {
      const client = await attachKernel(port);
      const watch = async (paths, options, changed) => {
        if (seen.refuse) throw new Error(seen.refuse);
        seen.clients.push(client);
        return client.fs.watch(paths, options, (change) => changed(seen.change(change)));
      };
      const ps = async () => {
        if (seen.ps) throw new Error(seen.ps);
        return client.ps();
      };
      const readdir = (path) => {
        if (path === '/') seen.looks += 1;
        return client.fs.readdir(path);
      };
      return { ...client, ps, fs: { ...client.fs, watch, readdir } };
    },
  };
}

async function started(t, { agent } = {}) {
  const made = await guestKernel(t, { without: NO_LISTS });
  const { kernel, requests, rootClient, seat } = made;
  for (const { user } of [WORK, OTHER_WORK]) {
    await seat({}, `${SEATS}/${user.slice('guest-'.length)}.json`);
    if (!agent) await kernel.users.add({ ...SPEC, name: user });
  }
  const { seen, attach } = watching();
  const warned = [];
  const source = kernelSource(kernel, requests, attach, {
    agent,
    warn: (line) => warned.push(line),
  });
  if (agent) for (const name of [GUEST, OTHER]) await source.users.add({ ...SPEC, name });
  const client = async (options = WORK) => attachKernel(await source.connect(options));
  const stat = async (path) => {
    const { uid, gid, mode } = await rootClient.fs.lstat(path);
    return [uid, gid, (mode & 0o7777).toString(8)];
  };
  let loops = 0;
  const keeps = async (guest, path, first = 'ENOENT', home = HOME) => {
    const said = [];
    let text = '';
    loops += 1;
    const stop = `${home}/stop-${loops}`;
    const program = await guest.spawn(['keeps', path, stop], {
      cwd: '/',
      onStdout(bytes) {
        text += new TextDecoder().decode(bytes);
        const lines = text.split('\n');
        text = lines.pop();
        said.push(...lines.map((line) => JSON.parse(line)));
      },
    });
    await eventually(() => assert.equal(said[0]?.said, first));
    return {
      said,
      program,
      last: (wanted) => eventually(() => assert.equal(said.at(-1).said, wanted)),
      async stop() {
        await rootClient.fs.writeFile(stop, '');
        assert.equal((await program.ended).status, 0);
        return said.map((line) => line.said);
      },
    };
  };
  return { ...made, seen, warned, source, client, stat, keeps };
}

const folder = (path, mode = 0o755) => [
  ['mkdir', path, { recursive: true }],
  ['chmod', path, mode],
  ['writeFile', `${path}/x`, 'text', { mode: 0o644 }],
];

const gone = (client) => bounded(client.closed, 'the end of the connection', 20_000);

const once = (outcomes) => {
  const from = outcomes.indexOf('EACCES');
  assert.notEqual(from, -1, outcomes.join());
  assert.deepEqual(outcomes.slice(from), ['EACCES'], outcomes.join());
};

test('a folder that root makes in / while a guest’s program runs is closed to it a moment later, and stays closed', async (t) => {
  const { files, client, keeps, stat, warned } = await started(t);
  const guest = await client();
  const made = {
    '/late': [folder('/late')],
    '/moved': [folder('/usr/moved'), [['rename', '/usr/moved', '/moved']]],
    '/open': [folder('/open', 0o777)],
  };
  for (const [path, steps] of Object.entries(made)) {
    const loop = await keeps(guest, `${path}/x`);
    for (const calls of steps) await files(...calls);
    const at = Date.now();
    await eventually(async () => assert.equal((await stat(path))[1], GUESTS_GID));
    await loop.last('EACCES');
    await files(...folder('/another'), ['writeFile', `${path}/y`, 'text']);
    await eventually(async () => assert.deepEqual(await stat('/another'), CLOSED));
    const outcomes = await loop.stop();
    once(outcomes);
    const ended = loop.said.find(({ said }) => said === 'EACCES');
    const read = loop.said.find(({ said }) => said === 'read');
    const tries = read ? ended.tries - read.tries : 0;
    t.diagnostic(`${path}: ${tries} reads until it was closed, ${ended.at - at} ms after root`);
  }
  assert.deepEqual(await stat('/late'), CLOSED);
  assert.deepEqual(warned, []);
});

test('a new folder in /opt, /var, /var/lib or /var/guests is closed to a guest’s program that runs, and so is a file in /var/guests', async (t) => {
  const { files, client, keeps, stat, warned } = await started(t);
  const guest = await client();
  await files(['mkdir', '/var/guests', {}]);
  const paths = ['/opt/late', '/var/tmp', '/var/lib/late', '/var/guests/late'];
  const loops = [];
  for (const path of paths) loops.push(await keeps(guest, `${path}/x`));
  const note = await keeps(guest, '/var/guests/note');
  await files(...paths.flatMap((path) => folder(path)));
  await files(['writeFile', '/var/guests/note', 'text', { mode: 0o644 }]);
  for (const loop of [...loops, note]) await loop.last('EACCES');
  for (const path of paths) assert.deepEqual(await stat(path), CLOSED, path);
  assert.deepEqual(await stat('/var/guests/note'), [0, GUESTS_GID, '604']);
  for (const loop of [...loops, note]) once(await loop.stop());
  assert.deepEqual(warned, []);
});

test('a guest that keeps changing its own folder doesn’t make SLICC look at every folder again, and new ones are still closed', async (t) => {
  const made = await started(t, { agent: READS_HOMES });
  const { files, client, seen, source, stat, warned } = made;
  const home = `/var/guests/${OTHER}`;
  let changes = 0;
  seen.change = (change) => {
    if (change.paths?.join() === home) changes += 1;
    return change;
  };
  const busy = await client(OTHER_WORK);
  await source.guests.closed(OTHER);
  await busy.spawn(['chmods', home], { cwd: '/' });
  await eventually(() => assert.ok(changes > 10, `${changes} changes`));
  const [looks, from] = [seen.looks, changes];
  await eventually(() => assert.ok(changes > from + 300, `${changes - from} changes`));
  assert.equal(seen.looks, looks);
  await files(...folder('/late'));
  await eventually(async () => assert.deepEqual(await stat('/late'), CLOSED));
  await client();
  assert.deepEqual(warned, []);
});

test('/srv and /run are there and closed from the start, so nothing that comes into them is ever open to a guest’s program', async (t) => {
  const { files, client, keeps, stat } = await started(t);
  const guest = await client();
  for (const path of ['/srv', '/run']) assert.deepEqual(await stat(path), CLOSED, path);
  const loops = [
    await keeps(guest, '/srv/archive/x', 'EACCES'),
    await keeps(guest, '/run/service/x', 'EACCES'),
  ];
  await files(...folder('/srv/archive', 0o777), ['chmod', '/srv/archive/x', 0o666]);
  await files(...folder('/run/service', 0o777));
  await files(...folder('/late'));
  await eventually(async () => assert.deepEqual(await stat('/late'), CLOSED));
  for (const loop of loops) assert.deepEqual(await loop.stop(), ['EACCES']);

  const loop = await keeps(guest, '/srv/archive/x', 'EACCES');
  await files(['chown', '/srv', 0, 0], ['chmod', '/srv', 0o755]);
  await eventually(async () => assert.deepEqual(await stat('/srv'), CLOSED));
  await files(...folder('/later'));
  await eventually(async () => assert.deepEqual(await stat('/later'), CLOSED));
  assert.equal((await loop.stop()).at(-1), 'EACCES');
});

test('a file that root or an agent puts in / is closed to guests too, and only to them', async (t) => {
  const { kernel, files, client, keeps, stat } = await started(t);
  const { uid, gid } = (await kernel.users.list()).find(({ name }) => name === 'cone');
  const guest = await client();
  const loop = await keeps(guest, '/note');
  await files(
    ['writeFile', '/by-cone', 'text', { mode: 0o644 }],
    ['chown', '/by-cone', uid, gid],
    ['writeFile', '/private', 'text', { mode: 0o600 }],
    ['writeFile', '/note', 'text', { mode: 0o644 }]
  );
  await loop.last('EACCES');
  once(await loop.stop());
  assert.deepEqual(await stat('/note'), [0, GUESTS_GID, '604']);
  await eventually(async () => assert.deepEqual(await stat('/by-cone'), [uid, GUESTS_GID, '604']));
  assert.deepEqual(await stat('/private'), [0, 0, '600']);
  for (const name of ['cone', 'scoop-a', 'ada']) {
    const client = await attachKernel(await kernel.connect({ user: name }));
    assert.equal(await client.fs.readText('/note'), 'text', name);
    await client.close();
  }
});

test('SLICC closes what comes after the guest’s connection and seat have ended, while a program of the guest still runs', async (t) => {
  const { files, client, source, seat, stat, kernel, rootClient } = await started(t);
  const guest = await client();
  assert.equal((await guest.run(['leave'], { cwd: '/' })).status, 0);
  await eventually(async () => assert.equal(await rootClient.fs.exists(`${HOME}/waiting`), true));
  await guest.close();
  await files(...folder('/late'));
  await eventually(async () => assert.deepEqual(await stat('/late'), CLOSED));
  await seat({ expiresAt: 0 });
  await files(...folder('/later'));
  await eventually(async () => assert.deepEqual(await stat('/later'), CLOSED));
  await assert.rejects(source.connect(WORK), { code: 'ESTALE' });
  await rootClient.fs.rm(SEAT);
  await files(...folder('/latest'));
  await eventually(async () => assert.deepEqual(await stat('/latest'), CLOSED));
  await assert.rejects(source.connect(WORK), { code: 'ESTALE' });
  const root = await attachKernel(await kernel.connect());
  const { uid } = (await kernel.users.list()).find(({ name }) => name === GUEST);
  assert.equal((await root.ps()).filter((row) => row.uid === uid).length, 1);
});

test('when a new folder can’t be closed, only the programs of the guests who could open it end, and SLICC says what to do', async (t) => {
  const { kernel, files, client, keeps, stat, source, warned, rootClient } = await started(t);
  await kernel.groups.add('friends', { gid: 700 });
  await kernel.groups.addMember('friends', GUEST);
  const guest = await client();
  const other = await client(OTHER_WORK);
  const mine = await keeps(guest, '/team/x');
  const theirs = await keeps(other, '/team/x', 'ENOENT', `/home/${OTHER}`);
  await files(['mkdir', '/usr/team', {}], ['writeFile', '/usr/team/x', 'text']);
  await files(['chown', '/usr/team', 0, 700], ['chmod', '/usr/team', 0o750]);
  await files(['rename', '/usr/team', '/team']);
  const why = 'Guests could open /team. Run chmod g-rwx on it first.';
  await mine.program.ended.catch(() => undefined);
  await gone(guest);
  await assert.rejects(source.connect(WORK), { code: 'ENOTSUP', message: why });
  assert.deepEqual(warned, [`guests: SLICC ended the programs of ${GUEST}. ${why}`]);
  assert.deepEqual(await stat('/team'), [0, 700, '750']);
  const { uid } = (await kernel.users.list()).find(({ name }) => name === GUEST);
  assert.deepEqual(
    (await rootClient.ps()).filter((row) => row.uid === uid),
    []
  );
  await theirs.last('EACCES');
  assert.ok(!(await theirs.stop()).includes('read'));
  await other.close();
  assert.equal((await kernel.run(['chmod', 'g-rwx', '/team'], { cwd: '/' })).status, 0);
  await (await client()).close();
});

test('a guest who is just connecting is refused when a folder that can’t be closed appears', async (t) => {
  const { kernel, files, source, warned } = await started(t);
  await kernel.groups.add('friends', { gid: 700 });
  await kernel.groups.addMember('friends', GUEST);
  const { connect } = kernel;
  const asked = Promise.withResolvers();
  const held = Promise.withResolvers();
  kernel.connect = async (options) => {
    if (options?.user === GUEST && options.requests) {
      asked.resolve();
      await held.promise;
    }
    return connect.call(kernel, options);
  };
  const connecting = assert.rejects(source.connect(WORK), {
    code: 'ENOTSUP',
    message: 'A folder changed while this guest connected. Try again.',
  });
  await bounded(asked.promise, 'the guest’s own connection', 20_000);
  const stay = await attachKernel(await connect.call(kernel, { user: GUEST, sudo: false }));
  await stay.spawn(['stay'], { cwd: '/' });
  await files(['mkdir', '/team', {}], ['chown', '/team', 0, 700], ['chmod', '/team', 0o750]);
  const why = 'Guests could open /team. Run chmod g-rwx on it first.';
  await eventually(() =>
    assert.deepEqual(warned, [`guests: SLICC ended the programs of ${GUEST}. ${why}`])
  );
  held.resolve();
  await connecting;
  await assert.rejects(source.connect(WORK), { code: 'ENOTSUP', message: why });
});

test('what root does with a new folder right after making it, or later, has the effect it always had, and no program of a guest ends', async (t) => {
  const { kernel, files, client, rootClient, stat, warned } = await started(t);
  const people = new Map((await kernel.users.list()).map((user) => [user.name, user]));
  const { uid, gid } = people.get('cone');
  const guest = await client();
  const stay = await guest.spawn(['stay'], { cwd: '/' });
  const read = async (user, path) => {
    const client = await attachKernel(await kernel.connect({ user }));
    const said = await client.fs.readText(`${path}/x`).catch(({ code }) => code);
    await client.close();
    return said;
  };
  const cases = {
    'given to a cone': [[['chown', '/new', uid, gid]], [uid, GUESTS_GID, '705'], 'text'],
    'made private': [[['chmod', '/new', 0o700]], null, 'EACCES'],
    'given to a group': [
      [
        ['chown', '/new', 0, gid],
        ['chmod', '/new', 0o770],
      ],
      [0, gid, '770'],
      'text',
    ],
  };
  for (const [what, [calls, wanted, scoop]] of Object.entries(cases))
    for (const later of [false, true]) {
      await files(...folder('/new'), ...(later ? [] : calls));
      if (later) {
        await eventually(async () => assert.deepEqual(await stat('/new'), CLOSED));
        await files(...calls);
      }
      await files(...folder('/mark'));
      await eventually(async () => assert.deepEqual(await stat('/mark'), CLOSED));
      const now = await stat('/new');
      if (wanted) assert.deepEqual(now, wanted, `${what}, later: ${later}`);
      else assert.equal(now[2], '700', `${what}, later: ${later}`);
      assert.equal(await read('scoop-a', '/new'), scoop, `${what}, later: ${later}`);
      for (const path of ['/new', '/mark']) await rootClient.fs.rm(path);
    }
  assert.deepEqual(
    (await guest.ps()).map(({ pid }) => pid),
    [stay.pid]
  );
  assert.deepEqual(warned, []);

  await files(...folder('/new'));
  await eventually(async () => assert.deepEqual(await stat('/new'), CLOSED));
  await kernel.groups.add('friends', { gid: 700 });
  await files(['chown', '/new', 0, 700]);
  await gone(guest);
  await assert.rejects(client(), {
    code: 'ENOTSUP',
    message: 'Guests could open /new. Run chmod g=o,o= on it first.',
  });
});

test('a guest’s programs go on after SLICC closed a folder, and one that the guest stopped stays stopped', async (t) => {
  const { kernel, files, client, keeps, source, stat } = await started(t);
  const guest = await client();
  assert.doesNotMatch((await source.guests.closed(GUEST)).why ?? '', /open/);
  const [going, stopped] = [await keeps(guest, '/late/x'), await keeps(guest, '/late/x')];
  await guest.kill(stopped.program.pid, 'SIGSTOP');
  const root = await attachKernel(await kernel.connect());
  const states = async () => {
    const rows = new Map((await root.ps()).map(({ pid, state }) => [pid, state === 'T']));
    return [going, stopped].map(({ program }) => rows.get(program.pid));
  };
  await eventually(async () => assert.deepEqual(await states(), [false, true]));
  await files(...folder('/late'));
  await going.last('EACCES');
  assert.deepEqual(await stat('/late'), CLOSED);
  assert.deepEqual(await states(), [false, true]);
  await guest.kill(stopped.program.pid, 'SIGCONT');
  once(await stopped.last('EACCES').then(() => stopped.stop()));
  once(await going.stop());
});

test('while SLICC can’t end a guest’s programs, the guest doesn’t connect, and does once they have ended', async (t) => {
  const { client, keeps, seen, source } = await started(t);
  const guest = await client();
  const { program } = await keeps(guest, '/late/x');
  seen.ps = 'no answer';
  await seen.clients[0].close();
  await gone(guest);
  const why = `SLICC couldn't end the programs of ${GUEST} (no answer). Reload SLICC to end them.`;
  await assert.rejects(source.connect(WORK), { code: 'ENOTSUP', message: why });
  seen.ps = null;
  await (await client()).close();
  assert.equal((await program.ended.catch(() => null))?.status ?? 137, 137);
});

test('SLICC looks again when the kernel says it lost changes', async (t) => {
  const { files, client, stat, seen } = await started(t);
  await client();
  seen.change = () => ({ overflow: true });
  await files(...folder('/late'));
  await eventually(async () => assert.deepEqual(await stat('/late'), CLOSED));
});

test('when SLICC stops seeing new folders, the guests’ programs end, and nobody connects until it sees them again', async (t) => {
  const { files, client, keeps, stat, seen, source, warned } = await started(t);
  const guest = await client();
  const { program } = await keeps(guest, '/late/x');
  seen.refuse = 'no answer';
  await seen.clients[0].close();
  await program.ended.catch(() => undefined);
  await gone(guest);
  const why = "SLICC can't watch for new folders (no answer). Reload SLICC.";
  await assert.rejects(source.connect(WORK), { code: 'ENOTSUP', message: why });
  assert.deepEqual(await source.guests.closed(GUEST), { closed: false, why });
  seen.refuse = null;
  await (await client()).close();
  assert.deepEqual(warned, [
    `guests: SLICC ended the programs of ${GUEST}. It stopped seeing new folders.`,
  ]);
  await files(...folder('/late'));
  await eventually(async () => assert.deepEqual(await stat('/late'), CLOSED));
});
