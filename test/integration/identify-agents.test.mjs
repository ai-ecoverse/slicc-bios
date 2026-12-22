import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNodeKernel, memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { createApprovals, routeSudo } from '../../src/seed/approvals.js';
import { browserHook } from '../../src/seed/cdp.js';
import { clipboardHook } from '../../src/seed/clipboard.js';
import { createExitRouter } from '../../src/seed/exits.js';
import { permitted } from '../../src/seed/facade.js';
import { createForwarder } from '../../src/seed/forward.js';
import { pageRequests } from '../../src/seed/requests.js';
import { createRuntimes, FOLDER, facades } from '../../src/seed/runtimes.js';
import { serialPorts } from '../../src/seed/serial.js';
import { deviceGroups, UNIDENTIFIED } from '../../src/seed/users.js';
import { sealingVault } from './ntfy-sealed-fixture.mjs';

const SUDO = 27;
const agent = (agentId) => JSON.stringify({ kind: 'agent', agentId });
const person = (where) => JSON.stringify({ kind: 'user', where });
const PLACEHOLDER = `fnox_proxy_${'d'.repeat(24)}`;
const URL_ASKED = 'https://api.example.test/';

const stamp = (user, ...tags) => ({
  user,
  uid: user === 'root' ? 0 : 1000,
  pid: 7,
  ppid: 1,
  gid: 1000,
  groups: [SUDO],
  users: 'enforce',
  ...(tags.length ? { tag: tags[0], tags } : {}),
});

const REFUSED = {
  'a caller without a user': stamp(undefined, agent('root')),
  'a cone with contradictory tags': { ...stamp('cone', agent('cone:cone')), tags: ['other'] },
  'a user tag without a terminal or device': stamp('cone', person('elsewhere')),
  'a cone with no tag': stamp('cone'),
  'a numbered cone with no tag': stamp('cone-2'),
  'a scoop with no tag': stamp('scoop-a'),
  'a cone with only an added tag': stamp('cone', 'slicc-cgi:site'),
  'a cone with a tag that isn’t JSON': stamp('cone', '{"kind":"agent"'),
  'a cone with a tag that names nobody': stamp(
    'cone',
    '{"kind":"agent"}',
    'null',
    '{"kind":"user"}'
  ),
  'a cone with another cone’s tag': stamp('cone', agent('cone:cone-2')),
  'a scoop with its cone’s tag': stamp('scoop-a', agent('cone:cone')),
};

const TAKEN = {
  'a cone on a linked device': stamp('cone', person('follower:phone')),
  'a cone with a secondary label': stamp('cone', 'job', agent('cone:cone')),
  'a cone with its tag': stamp('cone', agent('cone:cone')),
  'a cone with its tag and more': stamp('cone', agent('cone:cone'), 'slicc-cgi:site'),
  'a scoop with its tag': stamp('scoop-a', agent('scoop:a')),
  'a cone the agent’s own connection runs': stamp('cone', agent('root')),
  'a cone a person runs in a terminal': stamp('cone', person('terminal:1')),
  'root with no tag': stamp('root'),
  'another user with no tag': stamp('nobody'),
};

const answer = (url) => ({
  status: 200,
  statusText: 'OK',
  url,
  headers: [],
  body: (async function* () {})(),
  cancel: async () => {},
});

async function runtimeHook() {
  const root = memoryRoot();
  let dir = root;
  for (const part of `${FOLDER}/node_modules/@test/fake`.split('/'))
    dir = await dir.getDirectoryHandle(part, { create: true });
  const file = await (await dir.getFileHandle('package.json', { create: true })).createWritable();
  const runtime = { page: './page.mjs', facade: { name: 'linux', port: 7401 } };
  await file.write(JSON.stringify({ name: '@test/fake', version: '1.0.0', slicc: { runtime } }));
  await file.close();
  let served;
  const runtimes = createRuntimes({
    root,
    client: async () => ({
      serveFacade: async (_name, hook) => {
        served = hook;
        return { close() {} };
      },
    }),
    origin: 'https://seven.example.test',
    declared: facades([]),
    load: async () => ({ activate: (host) => host.serveFacade('linux', () => 'served') }),
  });
  await runtimes.refresh();
  assert.equal(typeof served, 'function');
  return served;
}

async function hooks(t) {
  const sealing = sealingVault(t);
  await sealing.welcome();
  sealing.records.set('TOKEN', {
    name: 'TOKEN',
    value: 'synthetic-value',
    uids: [0, 1000],
    placeholder: PLACEHOLDER,
    replaced: [],
  });
  sealing.rules.push({
    secret: 'TOKEN',
    domain: 'api.example.test',
    header: 'authorization',
    methods: ['GET'],
  });
  const reached = [];
  const fetch = async ({ url }) => {
    reached.push(url);
    return answer(url);
  };
  const { signal } = new AbortController();
  const sudo = routeSudo({
    agent: () => ({ approve: async () => 'once' }),
    judges: () => true,
    fallback: () => 'once',
  });
  const transport = createExitRouter().transport({ traits: { redirectPolicy: true }, fetch });
  const forward = createForwarder({
    vault: sealing.vault,
    ready: () => true,
    select: () => ({
      exit: 'page',
      rawTraits: { manualRedirects: true, encodedBodies: false },
      maxRequestBody: 1024,
      active: () => true,
      fetch,
    }),
  });
  const browser = browserHook();
  const runtime = await runtimeHook();
  const get = { method: 'GET', url: URL_ASKED, headers: [] };
  const headers = [['authorization', `Bearer ${PLACEHOLDER}`]];
  return {
    reached,
    http: (caller) => transport.fetch({ ...get, signal }, caller?.pid, caller),
    calls: {
      sudo: (caller) => sudo({ ...caller, argv: ['true'] }, { signal }),
      credential: (caller) => forward({ v: 1, ...get, headers, caller }, { signal }),
      vault: (caller) => sealing.vault.sealed({ v: 1, op: 'list', caller }, { signal }),
      oauth: (caller) => sealing.vault.sealed({ v: 1, op: 'capabilities', caller }, { signal }),
      link: async (caller) => permitted(caller, SUDO),
      browser: (caller) => browser({ stamp: caller }),
      runtime: async (caller) => runtime(caller, { name: 'linux' }),
    },
  };
}

const outcome = (call) =>
  call.then(
    (value) => value?.message ?? value?.error?.message ?? value?.error?.code ?? String(value),
    (error) => error.message
  );

test('SLICC refuses to act for an agent process whose connection can’t be identified', async (t) => {
  const { reached, calls, http } = await hooks(t);
  for (const [who, caller] of Object.entries(REFUSED))
    for (const [what, call] of Object.entries(calls)) {
      const said = await outcome(call(caller));
      const expected = what === 'oauth' ? 'OAuth request refused' : UNIDENTIFIED;
      assert.ok(said.includes(expected), `${what} for ${who}: ${said}`);
    }
  assert.deepEqual(reached, []);
  for (const caller of [undefined, ...Object.values(REFUSED)])
    assert.equal((await http(caller)).status, 200);
});

test('agents with their own tag, a person’s terminal, the agent’s own connection and other users are served as before', async (t) => {
  const { reached, calls } = await hooks(t);
  for (const [who, caller] of Object.entries(TAKEN)) {
    reached.length = 0;
    for (const [what, call] of Object.entries(calls)) {
      const said = await outcome(call(caller));
      assert.ok(!said.includes(UNIDENTIFIED), `${what} for ${who}: ${said}`);
      assert.notEqual(said, 'OAuth request refused', `${what} for ${who}`);
    }
    assert.deepEqual(reached, [URL_ASKED], who);
    assert.equal(await calls.sudo(caller), 'once', who);
    assert.equal(await calls.link(caller), null, who);
    assert.equal(await calls.runtime(caller), 'served', who);
  }
});

test('sudo refuses an unidentified caller without opening a fallback dialog', async () => {
  const approvals = createApprovals({ channel: { postMessage() {} } });
  approvals.own();
  const req = { ...stamp('cone'), argv: ['true'], target: 'root' };
  const result = await approvals.approve(req, { signal: AbortSignal.abort() });
  assert.deepEqual(result, { answer: 'deny', message: `sudo: ${UNIDENTIFIED}` });
  assert.deepEqual([approvals.port.list(), approvals.port.history()], [[], []]);
});

test('CDP refuses a missing kernel stamp; a linked device can still connect', async () => {
  const hook = browserHook(
    undefined,
    () => ({ links: new Map() }),
    [],
    undefined,
    () => ({
      connection: () => ({ send() {}, close() {} }),
    })
  );
  await assert.rejects(hook({}), { name: 'NotAllowedError', message: UNIDENTIFIED });
  (await hook({ caller: { kind: 'device', id: 'phone' }, here: true })).close();
});

test('the clipboard, device opens and page requests identify the user by uid', async (t) => {
  const kernel = await createNodeKernel({ users: 'enforce' });
  t.after(() => kernel.terminate());
  await deviceGroups(kernel);
  const { uid } = await kernel.users.add({ name: 'cone' });
  let calls = 0;
  const reached = () => ++calls;
  const clipboard = clipboardHook(() => ({ readText: reached, writeText: reached }));
  const watch = { watch() {} };
  const serial = serialPorts({
    create: () => ({
      ports: watch,
      kinds: {},
      devices: { usb: watch, hid: watch, midi: watch, ble: watch, open: reached },
    }),
    switches: { add: () => ({}) },
  });
  const requests = pageRequests({ handlers: { 'clipboard.write': reached } });
  for (const run of [
    (stamp) => clipboard.read(stamp),
    (stamp) => clipboard.write('test', stamp),
    (stamp) => serial.devices.open({ stamp }),
    (stamp) => requests.handle({ stamp, kind: 'clipboard.write' }),
  ]) {
    const before = calls;
    for (const stamp of [{ uid }, { uid: uid + 100, tag: agent('root') }, undefined])
      await assert.rejects(run(stamp), { name: 'NotAllowedError', message: UNIDENTIFIED });
    assert.equal(calls, before);
    await run({ uid, tag: agent('cone:cone') });
    assert.equal(calls, before + 1);
  }
});
