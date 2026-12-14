import assert from 'node:assert/strict';
import { test } from 'node:test';
import { update } from '../../src/seed/update.js';
import { createUpdates } from '../../src/seed/updates.js';

const FROM = 'https://seven.invalid/packages/';
const SAVED = 'var/lib/slicc/pnpm-lock.yaml';
const FIRST = 'fixture-a 1.0.0 → 2.0.0';
const NEWER = 'fixture-b 1.0.0 → 2.0.0';
const A = { name: 'fixture-a', from: '1.0.0', to: '2.0.0' };
const B = { name: 'fixture-b', from: '1.0.0', to: '2.0.0' };
const FAILED = {
  state: 'failed',
  actions: ['retry'],
  error:
    "Couldn't check the BIOS packages for updates: seven.invalid answered 404. Retry, or check the network.",
  from: null,
  to: null,
};

const files = new Map();
const deployed = { lock: null, dependencies: {} };
const asked = [];
const ran = [];

function dir(path) {
  const at = (name) => (path ? `${path}/${name}` : name);
  return {
    getDirectoryHandle: async (name) => dir(at(name)),
    getFileHandle: async (name) => ({
      getFile: async () => {
        if (!files.has(at(name))) throw new DOMException(at(name), 'NotFoundError');
        return new File([files.get(at(name))], name);
      },
      createWritable: async () => {
        const chunks = [];
        return {
          write: async (data) => void chunks.push(data),
          close: async () => void files.set(at(name), chunks.join('')),
        };
      },
    }),
  };
}

const installed = (name, version) =>
  files.set(`node_modules/${name}/package.json`, JSON.stringify({ name, version }));

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { locks: navigator.locks, storage: { getDirectory: async () => dir('') } },
});
globalThis.fetch = async (input) => {
  const name = String(input).slice(FROM.length);
  asked.push(name);
  const body =
    name === 'pnpm-lock.yaml'
      ? deployed.lock
      : name === 'package.json'
        ? JSON.stringify({ dependencies: deployed.dependencies })
        : null;
  return new Response(body ?? 'not here', { status: body === null ? 404 : 200 });
};

const kernel = {
  run: async () => {
    ran.push('pnpm');
    for (const [name, version] of Object.entries(deployed.dependencies)) installed(name, version);
    return { status: 0, stderr: '' };
  },
};
const record = async () => void ran.push('installer');

function deploy(lock, dependencies) {
  deployed.lock = lock;
  deployed.dependencies = dependencies;
}

function profile() {
  files.clear();
  ran.length = 0;
  installed('fixture-a', '1.0.0');
  installed('fixture-b', '1.0.0');
  files.set(SAVED, 'lock 1\n');
  deploy('lock 2\n', { 'fixture-a': '2.0.0', 'fixture-b': '1.0.0' });
}

function check(updates) {
  asked.length = 0;
  return update(kernel, { from: FROM, report: updates.track('bios'), record });
}

async function unchanged(updates) {
  assert.equal(await check(updates), null);
  assert.deepEqual(asked, ['pnpm-lock.yaml']);
  updates.checked('bios');
}

async function fails(updates) {
  const lock = deployed.lock;
  deployed.lock = null;
  await check(updates).then(
    () => assert.fail('the check succeeded'),
    (error) => updates.fail('bios', error)
  );
  assert.deepEqual(asked, ['pnpm-lock.yaml']);
  deployed.lock = lock;
}

async function offers(updates, change, log) {
  assert.deepEqual(await check(updates), [change]);
  updates.checked('bios', { state: 'ready', progress: null, actions: ['reload'], log });
}

function row(updates) {
  const { state, actions, error, log, from, to } = updates.get('bios');
  return { state, actions, error, log, from, to };
}

const ready = (log) => ({
  state: 'ready',
  actions: ['reload'],
  error: null,
  log,
  from: null,
  to: null,
});
const failed = (log) => ({ ...FAILED, log: `${log ? `${log}\n` : ''}404 ${FROM}pnpm-lock.yaml` });

test('a BIOS packages Reload that an update offered stays through a check that changes nothing, and after a check that failed before installing, the next one that succeeds without installing offers it again without the error, as do the ones after it', async () => {
  profile();
  const updates = createUpdates({ ready: true });
  await offers(updates, A, FIRST);
  assert.deepEqual(row(updates), ready(FIRST));
  await unchanged(updates);
  assert.deepEqual(row(updates), ready(FIRST));

  await fails(updates);
  assert.deepEqual(row(updates), failed(FIRST));
  await unchanged(updates);
  assert.deepEqual(row(updates), ready(FIRST));
  await unchanged(updates);
  assert.deepEqual(row(updates), ready(FIRST));

  await fails(updates);
  assert.deepEqual(row(updates), failed(FIRST));
  await unchanged(updates);
  assert.deepEqual(row(updates), ready(FIRST));
  assert.deepEqual(ran, ['pnpm', 'installer']);
});

test("a later update's own result replaces the Reload of an earlier one, so a failed check and one that succeeds after it offer the later one's, or none when it changed no BIOS package", async () => {
  profile();
  const updates = createUpdates({ ready: true });
  await offers(updates, A, FIRST);
  deploy('lock 3\n', { 'fixture-a': '2.0.0', 'fixture-b': '2.0.0' });
  await offers(updates, B, NEWER);
  await fails(updates);
  await unchanged(updates);
  assert.deepEqual(row(updates), ready(NEWER));

  deploy('lock 4\n', { 'fixture-a': '2.0.0', 'fixture-b': '2.0.0' });
  assert.deepEqual(await check(updates), []);
  updates.checked('bios', { state: 'current', progress: null });
  await fails(updates);
  assert.deepEqual(row(updates), failed(NEWER));
  await unchanged(updates);
  assert.deepEqual(row(updates), { ...failed(NEWER), state: 'current', actions: [], error: null });
  assert.deepEqual(ran, ['pnpm', 'installer', 'pnpm', 'installer', 'pnpm', 'installer']);
});

test("a tab whose BIOS packages row offered no Reload offers none after a failed check and one that succeeds, while another tab's row still offers its own", async () => {
  profile();
  const owner = createUpdates({ ready: true });
  await offers(owner, A, FIRST);
  const other = createUpdates({ ready: true });
  await fails(other);
  assert.deepEqual(row(other), failed());
  await unchanged(other);
  assert.deepEqual(row(other), { ...failed(), state: 'current', actions: [], error: null });
  assert.deepEqual(row(owner), ready(FIRST));
  assert.deepEqual(ran, ['pnpm', 'installer']);
});
