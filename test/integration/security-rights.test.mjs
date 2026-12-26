import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOT_ENFORCED } from '../../src/seed/facade.js';
import { LEASE_KINDS } from '../../src/seed/lease-job.js';
import { createFolders } from '../../src/seed/mounts.js';
import { KINDS, pageRequests, UNIDENTIFIED as UNKNOWN_CAPTURE } from '../../src/seed/requests.js';
import { RIGHTS } from '../../src/seed/rights.js';
import { guestTransport } from '../../src/seed/runtime-net.js';
import { terminalTag } from '../../src/seed/tags.js';
import { UNIDENTIFIED } from '../../src/seed/users.js';
import { STILL, seven } from './capture-switch-click-fixture.mjs';
import { memoryStorage } from './crest-folders-fixture.mjs';
import { PEOPLE, rightsKernel } from './security-rights-fixture.mjs';

const FORBIDDEN = "SLICC doesn't let this user do that";
const NO_DREAM = "A dream can't do that in SLICC.";
const NO_GUEST = "Programs a guest starts can't do that in SLICC.";
const NO_INTERNET = "Programs a guest starts can't go online in SLICC.";
const CAPTURES = ['capture.screen', 'capture.camera', 'audio.record'];
const EVERYTHING = ['root', 'cone', 'scoop', 'nobody', 'a user the owner made'];
const NETWORK = ['a cone without its tag', 'a scoop with its cone’s tag'];
const CAPTURING = ['a guest'];

const SERVED = {
  sudo: /^root$/,
  vault: /^\{"v":1,"names":\["TOKEN"\]\}$/,
  credential: /^sent with the secret$/,
  browser: /no browser to drive/,
  paste: /^on the clipboard$/,
  copy: /^copied$/,
  device: /^opened$/,
  runtime: /^a linux runtime$/,
  facade: /\{"opened":\{"tray":"ready"\}\}$/,
};

const ONLINE = {
  http: /^from the web$/,
  proxy: /^HTTP\/1\.1 200 OK\r\n[\s\S]*from the web$/,
  dial: /^from the far end$/,
  websocket: /^a message$/,
};

const SILENT = { runtime: /^closed$/, dial: /ENETUNREACH/ };

const refusals = (names, why) =>
  Object.fromEntries(names.map((name) => [name, SILENT[name] ?? new RegExp(why)]));

function expected(who, kinds) {
  if (EVERYTHING.includes(who))
    return {
      ...SERVED,
      ...ONLINE,
      ...Object.fromEntries(kinds.map((kind) => [kind, /^answered$/])),
      'page.new': /EACCES/,
    };
  const asked = [...Object.keys(SERVED), ...kinds, 'page.new'];
  if (NETWORK.includes(who)) return { ...refusals(asked, UNIDENTIFIED), ...ONLINE };
  if (CAPTURING.includes(who))
    return {
      ...refusals(asked, NO_GUEST),
      ...refusals(Object.keys(ONLINE), NO_INTERNET),
      ...Object.fromEntries(
        kinds.filter((kind) => CAPTURES.includes(kind)).map((kind) => [kind, /^answered$/])
      ),
    };
  const why = who === 'a dream' ? NO_DREAM : FORBIDDEN;
  return refusals([...asked, ...Object.keys(ONLINE)], why);
}

async function gets(run, who, kinds, want) {
  const { stdout, stderr } = await run(who, ['sudo', 'who']);
  const reached = await run(who, ['reach', ...kinds, 'page.new']);
  assert.equal(reached.status, 0, `${who}: ${reached.stderr}`);
  const got = { sudo: stdout || stderr, ...JSON.parse(reached.stdout) };
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort());
  for (const [what, pattern] of Object.entries(want))
    assert.match(got[what], pattern, `${what} for ${who}`);
}

test('root, cones, scoops and other users get everything SLICC offers a program, an agent process SLICC can’t identify gets only the network, a guest’s program gets only captures, and a dream, a reserved name or a wrong tag gets nothing', async (t) => {
  const kinds = RIGHTS.root.may.requests;
  for (const kind of [...Object.keys(KINDS), ...Object.keys(LEASE_KINDS)])
    assert.ok(kinds.includes(kind), kind);
  const { run, seen } = await rightsKernel(t, [...kinds, 'page.new']);
  for (const who of Object.keys(PEOPLE)) await gets(run, who, kinds, expected(who, kinds));
  const users = (list) => list.map((who) => PEOPLE[who].user);
  assert.deepEqual(seen.copied, users(EVERYTHING));
  assert.deepEqual(seen.sudo, users(EVERYTHING).slice(1));
  assert.equal(seen.used.length, 4 * (EVERYTHING.length + NETWORK.length));
});

for (const [users, people] of [
  ['off', ['root', 'nobody']],
  ['report', [...EVERYTHING, ...NETWORK]],
])
  test(`with kernel users '${users}' everybody keeps what they had: sudo changes no user, and secrets and port 7400 stay closed`, async (t) => {
    const kinds = ['open.url', 'capture.screen'];
    const { run, seen } = await rightsKernel(t, [...kinds, 'page.new'], users);
    for (const who of people)
      await gets(run, who, kinds, {
        ...expected(who, kinds),
        sudo: new RegExp(`^${PEOPLE[who].user}$`),
        credential: /nothing fills it, so it was not sent/,
        facade: new RegExp(NOT_ENFORCED),
      });
    assert.deepEqual(seen.sudo, []);
  });

async function mounter() {
  let made = 0;
  const kernel = {
    mounts: async () => [{ type: 'tmpfs', source: 'none', target: `/mnt/${++made}` }],
    connect: async () => null,
  };
  const folders = createFolders({
    storage: memoryStorage(),
    scope: new EventTarget(),
    linked: { claims: (source) => source === 'laptop/proj' },
    mark() {},
    attach: async () => ({ fs: { watch: async () => () => {} } }),
    timers: { setTimeout: () => 0, clearTimeout() {} },
    document: null,
    protects: () => false,
  });
  await folders.attach(kernel, { files: { on() {}, list: async () => [], changes: () => [] } });
  return folders.options.processMounts;
}

test('UDP and a program’s mounts go by the caller the kernel names', async (t) => {
  const { run, exits, seen } = await rightsKernel(t, []);
  const allow = await mounter();
  const { signal } = new AbortController();
  for (const who of Object.keys(PEOPLE)) {
    seen.callers.length = 0;
    assert.equal((await run(who, ['reach'])).status, 0, who);
    const [caller] = seen.callers;
    assert.equal(caller?.user, PEOPLE[who].user, who);
    const opened = exits.uplink.udp({ family: 4, signal }, caller);
    const mounts = [
      { op: 'mount', type: 'tmpfs', source: 'none' },
      { op: 'mount', type: 'fsa', source: 'none' },
      { op: 'mount', type: 'hostfs', source: 'laptop/proj' },
      { op: 'umount', type: 'tmpfs', source: 'none' },
    ].map((request) => allow({ ...request, target: '/tmp', pid: caller.pid, caller }));
    const free = [...EVERYTHING, ...NETWORK].includes(who);
    assert.deepEqual(await Promise.all(mounts), Array(4).fill(free), who);
    if (free) (await opened).close();
    else {
      const message = { 'a guest': NO_INTERNET, 'a dream': NO_DREAM }[who] ?? FORBIDDEN;
      await assert.rejects(opened, { code: 'ENETUNREACH', message }, who);
    }
  }
});

test('a kernel that doesn’t say who asked gets the network and mounts for everyone, as before', async (t) => {
  const { exits, seen } = await rightsKernel(t, []);
  const allow = await mounter();
  const { signal } = new AbortController();
  const transport = guestTransport(
    exits.transport({ traits: { redirectPolicy: true } }),
    () => false
  );
  const web = { url: 'https://example.test/', method: 'GET', headers: [], signal };
  const caller = { user: 'guest-0123456789', uid: 1003, users: 'enforce', groups: [] };
  const calls = {
    fetch: (who) => transport.fetch(web, 7, undefined, who),
    websocket: (who) => transport.websocket({ ...web, protocols: [] }, 7, who),
    dial: (who) => exits.uplink.dial({ host: '203.0.113.20', port: 443, signal }, who),
    udp: (who) => exits.uplink.udp({ family: 4, signal }, who),
  };
  for (const [what, call] of Object.entries(calls)) {
    assert.ok(await call(undefined), what);
    await assert.rejects(call(caller), { message: FORBIDDEN }, what);
  }
  assert.equal(await allow({ op: 'mount', type: 'tmpfs', target: '/tmp', pid: 7 }), true);
  await assert.rejects(transport.fetch(web, 7, caller), { message: FORBIDDEN, status: 403 });
  assert.equal(seen.used.length, 3);
});

test('a user who is no agent uses the camera, microphone or screen only from a terminal or the agent’s own connection', async (t) => {
  const { kernel } = await rightsKernel(t, []);
  const { handlers, clicks, seen } = seven({ permission: async () => 'granted' });
  clicks.on('approvals', (list) => {
    for (const { id } of list) void clicks.decide(id, 'once');
  });
  const kinds = { 'audio.record': {}, 'capture.camera': {}, 'capture.screen': {} };
  const requests = pageRequests({ handlers, kinds, gesture: async () => {} });
  const uids = new Map((await kernel.users.list()).map(({ name, uid }) => [name, uid]));
  const ask = (user, kind, options, tag) =>
    requests.handle({ kind, options, stamp: { uid: uids.get(user), ...(tag ? { tag } : {}) } });
  const uses = [
    ['audio.record', { seconds: 1 }],
    ['capture.camera', STILL],
    ['capture.screen', STILL],
  ];
  for (const user of ['nobody', 'ada'])
    for (const [kind, options] of uses) {
      seen.handled.length = 0;
      await assert.rejects(ask(user, kind, options), { message: UNKNOWN_CAPTURE }, kind);
      assert.deepEqual(seen.handled, []);
      for (const tag of [terminalTag('1'), PEOPLE['the user dream-notes as the agent'].tag])
        await ask(user, kind, options, tag);
      assert.deepEqual(seen.handled, [kind, kind]);
    }
  seen.handled.length = 0;
  await ask('nobody', 'audio.record', { devices: true });
  assert.deepEqual(seen.handled, ['audio.record']);
  await assert.rejects(ask('dream-notes', 'capture.camera', STILL, terminalTag('1')), {
    name: 'NotAllowedError',
    message: FORBIDDEN,
  });
  assert.deepEqual(seen.handled, ['audio.record']);
});

test('a guest’s capture is asked for and shown as a guest’s, and a guest gets no list of microphones', async (t) => {
  const { kernel } = await rightsKernel(t, []);
  const approved = [];
  const { handlers, clicks, live, seen } = seven({
    permission: async () => 'granted',
    agent: async ({ kind, stamp }) => {
      approved.push([kind, stamp.tag]);
      return 'once';
    },
  });
  const asked = [];
  const shown = [];
  clicks.on('approvals', (list) => {
    for (const item of list) {
      asked.push([item.requester.name, item.body]);
      void clicks.decide(item.id, 'once');
    }
  });
  live.on('items', (list) => shown.push(...list.map((item) => item.asker)));
  const kinds = { 'capture.screen': {}, 'audio.record': {} };
  const requests = pageRequests({ handlers, kinds });
  const { user, tag } = PEOPLE['a guest'];
  const { uid } = (await kernel.users.list()).find(({ name }) => name === user);
  const stamp = { uid, tag };
  await assert.rejects(
    requests.handle({ kind: 'audio.record', options: { devices: true }, stamp }),
    { name: 'NotAllowedError', message: NO_GUEST }
  );
  assert.deepEqual([approved, seen.handled], [[], []]);
  await requests.handle({ kind: 'capture.screen', options: STILL, stamp });
  await requests.handle({ kind: 'audio.record', options: { seconds: 1 }, stamp });
  assert.deepEqual(approved, [
    ['capture.screen', tag],
    ['audio.record', tag],
  ]);
  assert.deepEqual(seen.handled, ['capture.screen', 'audio.record']);
  assert.equal(asked[0][0], 'a guest');
  assert.match(asked[0][1], /^A guest’s program asks SLICC to capture your screen/);
  assert.equal(shown[0], 'a guest');
});
