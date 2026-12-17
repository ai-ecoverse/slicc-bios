import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPolicySync } from '../../src/seed/policy.js';

test('a sync that every status contradicts retries on a backoff, which only a confirmation that lasts or a refresh resets, and close stops it', async () => {
  const CONFIG = '/etc/fnox/config.toml';
  const EXTRA = '/etc/slicc/secrets-policy.toml';
  const paused = { path: EXTRA, sha256: null, accepted: true, absent: true, paused: true };
  const statusListeners = new Set();
  const scheduled = [];
  const cleared = [];
  let contradict = false;
  let calls = 0;
  let clock = 0;
  let onFile;
  let policy;
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  policy = createPolicySync({
    kernel: {
      users: { mode: 'enforce' },
      attest: async (path) => (path === EXTRA ? { path, absent: true } : { path, sha256: 'a' }),
      watch: async (_, listener) => {
        onFile = listener;
        return () => {};
      },
    },
    vault: {
      forwardEpoch: () => 1,
      port: {
        on: (type, listener) => {
          if (type !== 'status') return () => {};
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
        status: () => null,
      },
      call: async () => {
        calls += 1;
        if (calls > 16) policy.close();
        if (contradict) for (const listener of [...statusListeners]) listener({ policy: [] });
        await tick();
        return { accepted: true, files: [{ path: CONFIG, accepted: true }, paused] };
      },
    },
    timers: {
      set: (work, ms) => {
        const timer = { work, ms };
        scheduled.push(timer);
        return timer;
      },
      clear: (timer) => cleared.push(timer),
      now: () => clock,
    },
  });
  const fire = async () => {
    const timer = scheduled.at(-1);
    timer.work();
    await tick();
    await policy.settled();
  };
  const status = (files) => {
    for (const listener of [...statusListeners]) listener({ policy: files });
  };
  await policy.start();
  await tick();
  await policy.settled();
  status([paused]);
  await tick();
  await policy.settled();
  assert.equal(policy.paused(), true);
  contradict = true;
  status([]);
  await tick();
  await policy.settled();
  const first = calls;
  await tick();
  assert.equal(calls, first, 'a contradicted sync uploaded again at once');
  assert.deepEqual(
    scheduled.map((timer) => timer.ms),
    [250]
  );
  assert.deepEqual(
    [policy.ready(), policy.why(), policy.paused()],
    [false, 'policy-syncing', false]
  );
  for (let i = 0; i < 8; i += 1) await fire();
  assert.equal(calls, first + 8);
  assert.deepEqual(
    scheduled.map((timer) => timer.ms),
    [250, 500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]
  );
  contradict = false;
  await fire();
  assert.equal(calls, first + 9);
  assert.equal(policy.paused(), true);
  status([]);
  assert.equal(policy.paused(), false);
  assert.equal(calls, first + 9, 'a status revocation uploaded again at once');
  assert.equal(scheduled.at(-1).ms, 30000, 'a confirmation revoked at once reset the backoff');
  await fire();
  assert.equal(calls, first + 10);
  assert.equal(policy.paused(), true);
  clock += 30000;
  status([]);
  assert.equal(scheduled.at(-1).ms, 250, 'a confirmation that lasted did not reset the backoff');
  contradict = true;
  await fire();
  assert.equal(scheduled.at(-1).ms, 500);
  onFile();
  await tick();
  await policy.settled();
  assert.equal(scheduled.at(-1).ms, 250, 'a file event did not reset the backoff');
  const before = calls;
  const last = scheduled.at(-1);
  policy.close();
  assert.ok(cleared.includes(last), 'close left the retry timer');
  last.work();
  await tick();
  assert.equal(calls, before, 'a retry uploaded after close');
});

test('two tabs that disagree about the missing file revoke each other on a backoff, not in a chain', async () => {
  const CONFIG = '/etc/fnox/config.toml';
  const EXTRA = '/etc/slicc/secrets-policy.toml';
  const listeners = new Set();
  const scheduled = [];
  let uploads = 0;
  const tabs = [];
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const tab = (missingPath) => {
    const own = new Set();
    const policy = createPolicySync({
      kernel: {
        users: { mode: 'enforce' },
        attest: async (path) =>
          path === missingPath ? { path, absent: true } : { path, sha256: 'a' },
        watch: async () => () => {},
      },
      vault: {
        forwardEpoch: () => 1,
        port: {
          on: (type, listener) => {
            if (type !== 'status') return () => {};
            own.add(listener);
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          status: () => null,
        },
        call: async (_, { files }) => {
          uploads += 1;
          if (uploads > 40) for (const other of tabs) other.close();
          const missing = files.filter((file) => file.absent === true).map((file) => file.path);
          const states = files.map((file) => ({
            path: file.path,
            sha256: file.sha256 ?? null,
            accepted: true,
            ...(missing.includes(file.path) ? { absent: true, paused: true } : {}),
          }));
          for (const listener of [...listeners]) listener({ policy: states });
          await tick();
          return { accepted: true, files: states };
        },
      },
      timers: {
        set: (work, ms) => {
          const timer = { work, ms, missingPath, fired: false };
          scheduled.push(timer);
          return timer;
        },
        clear: (timer) => {
          timer.fired = true;
        },
        now: () => 0,
      },
    });
    tabs.push(policy);
    return policy;
  };
  const a = tab(EXTRA);
  const b = tab(CONFIG);
  await a.start();
  await tick();
  await a.settled();
  await b.start();
  for (let i = 0; i < 6; i += 1) await tick();
  await Promise.all([a.settled(), b.settled()]);
  assert.ok(uploads <= 6, `the tabs uploaded ${uploads} times in a chain, with no timer`);
  const live = () => scheduled.filter((timer) => !timer.fired);
  assert.ok(live().length > 0, 'a revoked confirmation scheduled no retry');
  const before = uploads;
  for (let round = 0; round < 6; round += 1) {
    const [next] = live();
    if (!next) break;
    next.fired = true;
    next.work();
    for (let i = 0; i < 4; i += 1) await tick();
    await Promise.all([a.settled(), b.settled()]);
  }
  assert.ok(uploads - before <= 6, `${uploads - before} uploads from 6 fired timers`);
  for (const path of [EXTRA, CONFIG]) {
    const waits = scheduled.filter((timer) => timer.missingPath === path).map((timer) => timer.ms);
    for (let i = 1; i < waits.length; i += 1)
      assert.ok(waits[i] >= waits[i - 1], `${path} backed off ${waits.join(', ')}`);
  }
  assert.ok(
    scheduled.some((timer) => timer.ms > 250),
    `the backoff never grew: ${scheduled.map((timer) => timer.ms).join(', ')}`
  );
  a.close();
  b.close();
});
