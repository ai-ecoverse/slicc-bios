import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTailscale } from '../../src/seed/tailscale.js';

const SETTING = 'tailscale';
const STATE = 'tailscale-state';
const SAVED_SETTING = Object.freeze({
  enabled: true,
  hostname: 'retry-fixture',
  exitNode: 'nonsecret-exit-sentinel',
});
const SAVED_STATE = Object.freeze({
  'nonsecret-key-sentinel': 'nonsecret-value-sentinel',
  'nonsecret-other-key-sentinel': 'nonsecret-other-value-sentinel',
});

function memoryStore(seed) {
  const records = new Map(
    Object.entries(seed).map(([key, value]) => [key, structuredClone(value)])
  );
  const writes = [];
  const store = async (mode, act) =>
    act({
      get: (key) => structuredClone(records.get(key)),
      put: (value, key) => {
        writes.push({ mode, op: 'put', key });
        records.set(key, structuredClone(value));
        return key;
      },
      delete: (key) => {
        writes.push({ mode, op: 'delete', key });
        records.delete(key);
      },
    });
  return { store, writes, record: (key) => structuredClone(records.get(key)) };
}

function recordingWorkers() {
  const spawned = [];
  const spawn = () => {
    const worker = {
      posted: [],
      terminated: false,
      postMessage(message) {
        this.posted.push(structuredClone(message));
      },
      addEventListener() {},
      terminate() {
        this.terminated = true;
      },
    };
    spawned.push(worker);
    return worker;
  };
  return { spawned, spawn };
}

function fakeDocument(t) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    value: { documentElement: { dataset: {} } },
    configurable: true,
    writable: true,
  });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'document', before);
    else delete globalThis.document;
  });
}

test('a Tailscale Retry whose package check fails starts no worker and leaves the saved setting and node state as they were, and the Retry that gets past the check hands the saved node state to the new worker unchanged', async (t) => {
  fakeDocument(t);
  const saved = memoryStore({ [SETTING]: SAVED_SETTING, [STATE]: SAVED_STATE });
  const workers = recordingWorkers();
  const checks = { asked: 0, failing: 2 };
  const install = async () => {
    checks.asked += 1;
    if (checks.asked <= checks.failing) throw new Error('the fixture package check failed');
  };
  const client = {
    fs: {
      readFile: async () => new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
      readText: async () => '',
    },
    run: async () => ({ status: 0, stdout: 'fixture\n' }),
  };
  const tailscale = createTailscale(saved.record(SETTING), {
    store: saved.store,
    worker: workers.spawn,
    attach: async () => client,
  });
  const touched = () => saved.writes.filter(({ key }) => key === SETTING || key === STATE);
  const failed = {
    state: 'failed',
    detail: "Tailscale didn't start: the fixture package check failed.",
  };

  await tailscale.start({
    kernel: { connect: async () => ({}) },
    ready: Promise.resolve(),
    traits: {},
    install,
  });
  assert.deepEqual(
    tailscale.panel.status(),
    failed,
    'the first start should fail its package check'
  );
  await tailscale.panel.check();
  assert.equal(checks.asked, 2, 'the Retry should run the package check again');
  assert.deepEqual(tailscale.panel.status(), failed, 'the Retry should fail its package check');
  assert.equal(workers.spawned.length, 0, 'a failed package check started a worker');
  assert.deepEqual(touched(), [], 'a failed package check wrote or erased a saved record');
  assert.deepEqual(saved.record(SETTING), SAVED_SETTING, 'the saved setting changed');
  assert.deepEqual(saved.record(STATE), SAVED_STATE, 'the saved node state changed');

  await tailscale.panel.check();
  assert.equal(checks.asked, 3, 'the second Retry should run the package check again');
  assert.equal(workers.spawned.length, 1, 'the Retry past the check should start one worker');
  const starts = workers.spawned[0].posted.filter((message) => 'start' in message);
  assert.equal(starts.length, 1, 'the new worker should get one start message');
  assert.deepEqual(
    starts[0].start.state,
    SAVED_STATE,
    "the worker didn't get the saved node state"
  );
  assert.deepEqual(saved.record(SETTING), SAVED_SETTING, 'the saved setting changed');
  assert.deepEqual(saved.record(STATE), SAVED_STATE, 'the saved node state changed');
});
