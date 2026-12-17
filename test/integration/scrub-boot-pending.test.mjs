import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  installAgent,
  project,
  STARTS_FROM,
  startChat,
  UNCHECKED,
  whileStarting,
} from '../../src/seed/agent.js';
import { edit, PENDING, UNREAD, unfinished, userRows } from '../../src/seed/layer.js';
import { adopt } from '../../src/seed/user.js';
import {
  agents,
  completed,
  deployment,
  faults,
  INSTALLING,
  kernel,
  lockAt,
  manifestAt,
  NO_LAYER,
  OFFLINE,
  opfs,
  RECEIPT,
  RESOLVED,
  USER,
  WORKSPACE,
  WORKSPACE_FILE,
} from './scrub-boot-fixture.mjs';

const PAD = 'opt/agent/node_modules/left-pad/package.json';

const padAt = (spec) => ({ 'left-pad': { spec, field: 'dependencies' } });

const withPad = (version, spec) => ({
  ...JSON.parse(manifestAt(version)),
  dependencies: { ...JSON.parse(manifestAt(version)).dependencies, 'left-pad': spec },
});

function pendingPad() {
  const files = completed(STARTS_FROM, { add: padAt('1.1.0'), pin: {} });
  files[INSTALLING] = `${JSON.stringify({ layer: { add: padAt('1.3.0'), pin: {} } })}\n`;
  files['opt/agent/package.json'] = manifestAt('8.4.2');
  files[PAD] = JSON.stringify({ name: 'left-pad', version: '1.1.0' });
  opfs(files, true);
  return files;
}

const retry = (version = STARTS_FROM) =>
  installAgent(kernel().started, { read: deployment(version), report: () => undefined });

test('an interrupted receipt write is recovered from the deployment, not from the half-committed base: 8.4.7, then an 8.4.8 update cut off before its receipt, then the deployment back at 8.4.7, and Retry installs the 8.4.7 manifest with the 8.4.7 lock', async (t) => {
  t.after(() => faults.clear());
  const files = completed('8.4.7');
  opfs(files, true);
  faults.set(RECEIPT, { write: 'AbortError' });
  await assert.rejects(retry('8.4.8'), { name: 'AbortError' });
  faults.clear();
  assert.deepEqual(
    [
      files['var/lib/slicc/agent/package.json'],
      files[RECEIPT],
      files['opt/agent/package.json'],
      JSON.parse(files[INSTALLING]),
    ],
    [manifestAt('8.4.8'), lockAt('8.4.7'), manifestAt('8.4.8'), NO_LAYER]
  );
  assert.equal(await retry('8.4.7'), true);
  assert.deepEqual(
    [
      files['opt/agent/package.json'],
      files[RESOLVED],
      files['var/lib/slicc/agent/package.json'],
      files['var/lib/slicc/agent/applied.json'],
      files[RECEIPT],
      files[INSTALLING],
    ],
    [
      manifestAt('8.4.7'),
      lockAt('8.4.7'),
      manifestAt('8.4.7'),
      manifestAt('8.4.7'),
      lockAt('8.4.7'),
      undefined,
    ]
  );
  assert.deepEqual(JSON.parse(files[USER]), { add: {}, pin: {} });
});

test("a pending install whose saved layer and user.json both can't be read isn't repaired with an empty layer: the check fails with Retry and leaves the marker, and once user.json reads again Retry installs its layer", async (t) => {
  t.after(() => faults.clear());
  const files = completed(STARTS_FROM, { add: padAt('1.1.0'), pin: {} });
  files[INSTALLING] = `${JSON.stringify(NO_LAYER)}\n`;
  files[RESOLVED] = lockAt('8.4.8');
  opfs(files, true);
  const ran = kernel();
  const check = () =>
    installAgent(ran.started, { read: deployment(STARTS_FROM), report: () => undefined });
  faults.set(INSTALLING, { read: 'NotReadableError' });
  for (const [at, name] of [
    ['read', 'NotReadableError'],
    ['read', 'InvalidStateError'],
    ['lookup', 'NotReadableError'],
  ]) {
    faults.set(USER, { [at]: name });
    await assert.rejects(check(), (error) => {
      assert.equal(error.plain, UNREAD(project), `${name} on ${at}`);
      return true;
    });
  }
  faults.delete(USER);
  const user = files[USER];
  files[USER] = '{ "add": ';
  await assert.rejects(check(), { message: UNREAD(project) });
  files[USER] = user;
  assert.deepEqual([ran.ran, files[INSTALLING]], [[], `${JSON.stringify(NO_LAYER)}\n`]);
  assert.deepEqual(JSON.parse(files[USER]), { add: padAt('1.1.0'), pin: {} });
  assert.equal(await check(), true);
  assert.deepEqual(
    [
      JSON.parse(files['opt/agent/package.json']),
      files[RESOLVED],
      files[INSTALLING],
      JSON.parse(files[USER]),
    ],
    [
      withPad(STARTS_FROM, '1.1.0'),
      lockAt(STARTS_FROM),
      undefined,
      { add: padAt('1.1.0'), pin: {} },
    ]
  );
});

test("a pending install trusts only a layer with a layer's shape, add and pin both present: a marker whose layer isn't one, {\"unrelated\":42} or {} included, falls back to user.json, and a user.json that is empty or isn't a layer leaves the install pending, where only a missing user.json is an empty layer", async (t) => {
  t.after(() => faults.clear());
  const files = completed(STARTS_FROM, { add: padAt('1.1.0'), pin: {} });
  opfs(files, true);
  const ran = kernel();
  const check = () =>
    installAgent(ran.started, { read: deployment(STARTS_FROM), report: () => undefined });
  const user = files[USER];
  const unrelated = [true, { unrelated: 42 }, {}, { add: {} }, { pin: {} }];
  for (const layer of [
    ...unrelated,
    [],
    'layer',
    { add: [] },
    { add: { 'left-pad': '1.3.0' } },
    { pin: { 'left-pad': { spec: 1 } } },
    { add: { 'left-pad': { spec: '1.3.0', field: 'peerDependencies' } } },
  ]) {
    files[INSTALLING] = `${JSON.stringify({ layer })}\n`;
    for (const shape of [
      '[]',
      '',
      'null',
      '"layer"',
      '{}',
      '{"unrelated":42}',
      '{"add":{}}',
      '{"add":{"left-pad":"1.3.0"}}',
      '{"add":{"left-pad":null},"pin":{}}',
    ]) {
      files[USER] = shape;
      await assert.rejects(check(), (error) => {
        assert.equal(error.plain, UNREAD(project), `${JSON.stringify(layer)} with ${shape}`);
        return true;
      });
    }
  }
  assert.deepEqual(ran.ran, []);
  for (const layer of unrelated) {
    files[INSTALLING] = `${JSON.stringify({ layer })}\n`;
    files[USER] = user;
    files['opt/agent/package.json'] = manifestAt('8.4.2');
    assert.equal(await check(), true, JSON.stringify(layer));
    assert.deepEqual(
      [JSON.parse(files['opt/agent/package.json']), files[INSTALLING], JSON.parse(files[USER])],
      [withPad(STARTS_FROM, '1.1.0'), undefined, { add: padAt('1.1.0'), pin: {} }],
      `the marker's ${JSON.stringify(layer)} was taken over user.json`
    );
  }
  files[INSTALLING] = `${JSON.stringify(NO_LAYER)}\n`;
  faults.set(INSTALLING, { read: 'NotReadableError' });
  files[USER] = '[]';
  await assert.rejects(check(), { message: UNREAD(project) });
  assert.equal(files[USER], '[]');
  assert.deepEqual(JSON.parse(files[INSTALLING]), NO_LAYER);
});

test("a user.json with an entry that isn't one never stops the rows or the recovery: userRows lists only the usable entries, the check fails naming the file and the way out, and once the user moves the file aside Retry installs without it", async () => {
  const damaged = `${JSON.stringify({
    add: { 'left-pad': null, 'is-odd': 'x', 'is-even': { spec: '1.0.0', field: 'dependencies' } },
    pin: { 'left-pad': { spec: 7 } },
  })}\n`;
  const files = completed(STARTS_FROM);
  files[USER] = damaged;
  opfs(files, true);
  const root = await navigator.storage.getDirectory();
  const shown = async () =>
    (await userRows(root, project)).map(({ id, state, actions }) => [id, state, actions]);
  assert.deepEqual(await shown(), [['user:agent:is-even', 'installed', ['remove']]]);
  files[USER] = '{"add":{"left-pad":null},"pin":{}}';
  assert.deepEqual(await shown(), []);
  for (const value of ['{"add":"x","pin":null}', '{"add":[null],"pin":5}', '[]', '7', '"x"', '{']) {
    files[USER] = value;
    assert.deepEqual(await shown(), [], value);
  }
  files[USER] = '{"add":{"left-pad":null},"pin":{}}';
  files[INSTALLING] = `${JSON.stringify({ layer: { unrelated: 42 } })}\n`;
  assert.deepEqual(await shown(), []);
  const ran = kernel();
  const check = () =>
    installAgent(ran.started, { read: deployment(STARTS_FROM), report: () => undefined });
  await assert.rejects(check(), (error) => {
    assert.equal(
      error.plain,
      "SLICC can't read /var/lib/slicc/agent/user.json, the list of packages you added to /opt/agent, so it left the install in /opt/agent pending. Fix or move that file in the terminal, then press Retry."
    );
    return true;
  });
  assert.deepEqual([ran.ran, files[USER]], [[], '{"add":{"left-pad":null},"pin":{}}']);
  files[`${USER}.moved`] = files[USER];
  delete files[USER];
  assert.equal(await check(), true);
  assert.deepEqual(
    [
      files['opt/agent/package.json'],
      files[INSTALLING],
      JSON.parse(files[USER]),
      files[`${USER}.moved`],
    ],
    [manifestAt(STARTS_FROM), undefined, { add: {}, pin: {} }, '{"add":{"left-pad":null},"pin":{}}']
  );
});

test("a pending repair doesn't replace the deployed workspace with an empty one when it can't read it: the read error fails the check with Retry before it changes any file, so the marker and /opt/agent's workspace stay, and Retry then writes the deployed workspace", async () => {
  const files = completed(STARTS_FROM);
  files[INSTALLING] = `${JSON.stringify(NO_LAYER)}\n`;
  files[WORKSPACE_FILE] = 'minimumReleaseAge: 60\n';
  files['opt/agent/package.json'] = manifestAt('8.4.8');
  opfs(files, true);
  const before = { ...files };
  const ran = kernel();
  const offline = Object.assign(new Error(`${OFFLINE} pnpm-workspace.yaml`), { transient: true });
  const read = (name) =>
    name === 'pnpm-workspace.yaml' ? Promise.reject(offline) : deployment(STARTS_FROM)(name);
  await assert.rejects(
    installAgent(ran.started, { read, report: () => undefined }),
    (error) => error === offline
  );
  assert.deepEqual(files, before, 'a repair that could not read the workspace changed a file');
  assert.deepEqual(ran.ran, []);
  assert.equal(
    await installAgent(ran.started, { read: deployment(STARTS_FROM), report: () => undefined }),
    true
  );
  assert.deepEqual(
    [
      files[WORKSPACE_FILE],
      files[INSTALLING],
      ran.ran.map(({ argv }) => argv.split(' ').slice(0, 3).join(' '))[0],
    ],
    [WORKSPACE, undefined, 'pnpm install --frozen-lockfile']
  );
});

test('while an install is pending, Remove and Unpin are refused with Retry first, and the rows offer only Retry, so a Remove can neither be undone by the saved layer nor report success; after Retry, Remove sticks', async () => {
  const files = pendingPad();
  const root = await navigator.storage.getDirectory();
  const before = { ...files };
  await assert.rejects(edit(root, project, 'left-pad'), (error) => {
    assert.deepEqual([error.plain, error.pending], [PENDING('opt/agent'), true]);
    return true;
  });
  await edit(root, project, null);
  assert.deepEqual(files, before, 'a refused Remove, or the Retry row, changed a file');
  assert.deepEqual(
    (await userRows(root, project)).map(({ id, state, error, actions }) => ({
      id,
      state,
      error,
      actions,
    })),
    [
      {
        id: 'user:agent:left-pad',
        state: 'failed',
        error: PENDING('opt/agent'),
        actions: ['retry'],
      },
    ]
  );
  assert.equal(await retry(), true);
  assert.deepEqual(
    [JSON.parse(files['opt/agent/package.json']), JSON.parse(files[USER]), files[INSTALLING]],
    [withPad(STARTS_FROM, '1.3.0'), { add: padAt('1.3.0'), pin: {} }, undefined]
  );
  assert.deepEqual(
    (await userRows(root, project)).map(({ state, actions }) => [state, actions]),
    [['installed', ['remove']]]
  );
  await edit(root, project, 'left-pad');
  assert.equal(await retry(), true);
  assert.deepEqual(
    [files['opt/agent/package.json'], JSON.parse(files[USER])],
    [manifestAt(STARTS_FROM), { add: {}, pin: {} }]
  );
});

test("while an install is pending, the /opt/user move waits: it copies nothing and changes no layer, and after Retry it moves the spec Retry installed, 1.3.0, not user.json's older 1.1.0", async () => {
  const files = pendingPad();
  const root = await navigator.storage.getDirectory();
  const before = { ...files };
  assert.deepEqual(await adopt(root, project, { move: true, strict: true }), {
    moved: [],
    pins: [],
    adds: [],
  });
  assert.deepEqual(files, before, 'the move changed a file while the install was pending');
  assert.equal(await retry(), true);
  assert.deepEqual(await adopt(root, project, { move: true, strict: false }), {
    moved: ['left-pad'],
    pins: [],
    adds: [],
  });
  assert.deepEqual(JSON.parse(files['opt/user/package.json']).dependencies, {
    'left-pad': '1.3.0',
  });
  assert.deepEqual(JSON.parse(files[USER]), { add: {}, pin: {}, pending: true });
});

test("a marker seven can't read is pending, not absent: only NotFoundError means there is none, so an earlier check's rollback doesn't start, and Retry takes the layer from user.json, not from the interrupted manifest", async (t) => {
  t.after(() => faults.clear());
  const files = completed('8.4.2');
  opfs(files, true);
  const { load, starts } = agents();
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  const root = () => navigator.storage.getDirectory();
  assert.equal(
    await installAgent(kernel().started, { read: deployment('8.4.2'), report: () => undefined }),
    false
  );
  await chatWith();
  assert.equal(starts.length, 1, "the rollback the check left didn't start");
  assert.equal(await unfinished(await root(), project), false);
  files[INSTALLING] = `${JSON.stringify(NO_LAYER)}\n`;
  files['opt/agent/package.json'] = manifestAt('8.4.1');
  for (const [path, at, name] of [
    [INSTALLING, 'read', 'NotReadableError'],
    [INSTALLING, 'lookup', 'NotReadableError'],
    [INSTALLING, 'lookup', 'InvalidStateError'],
    ['var/lib/slicc/agent', 'lookup', 'NotReadableError'],
  ]) {
    faults.set(path, { [at]: name });
    assert.equal(await unfinished(await root(), project), true, `${name} on ${at} of ${path}`);
    await assert.rejects(chatWith(), (error) => {
      assert.equal(error.plain, UNCHECKED('8.4.2'), `${name} on ${at} of ${path}`);
      return true;
    });
    faults.clear();
  }
  faults.set(INSTALLING, { read: 'NotReadableError' });
  const ran = kernel();
  assert.equal(
    await installAgent(ran.started, { read: deployment('8.4.2'), report: () => undefined }),
    true
  );
  faults.clear();
  assert.deepEqual(
    ran.ran
      .filter(({ argv }) => argv.startsWith('pnpm install'))
      .map(({ argv }) => argv.split(' ').slice(0, 3).join(' ')),
    ['pnpm install --frozen-lockfile']
  );
  assert.deepEqual(
    [files['opt/agent/package.json'], files[INSTALLING], JSON.parse(files[USER])],
    [manifestAt('8.4.2'), undefined, { add: {}, pin: {} }]
  );
  assert.equal(await unfinished(await root(), project), false);
  await chatWith();
  assert.equal(starts.length, 2, "the rollback the repair left didn't start");
});
