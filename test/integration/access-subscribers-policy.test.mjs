import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPolicySync } from '../../src/seed/policy.js';
import { secretApprovals } from '../../src/seed/secrets.js';
import {
  broke,
  EXTRA,
  forwardable,
  forwarding,
  messages,
  pausedFile,
  quiet,
  vaultTab,
  warnings,
} from './access-subscribers-fixture.mjs';
import { eventually } from './bios.mjs';

const unreadable = () => {
  throw {
    get message() {
      throw new Error('this message cannot be read');
    },
  };
};

const survived = (run) => {
  try {
    run();
    return true;
  } catch {
    return false;
  }
};

const brokenConsole = (t) =>
  t.mock.method(console, 'warn', () => {
    throw new Error('the console is gone');
  });

function policyOf({ pausing = false } = {}) {
  const uploads = [];
  const offs = [];
  const watching = { refresh: null, stopped: 0 };
  const ons = {};
  const timers = {
    armed: [],
    set(work, ms) {
      const handle = { work, ms };
      timers.armed.push(handle);
      return handle;
    },
    clear(handle) {
      timers.armed = timers.armed.filter((entry) => entry !== handle);
    },
    now: () => 0,
  };
  const policy = createPolicySync({
    kernel: {
      users: { mode: 'enforce' },
      attest: async (path) =>
        pausing && path === EXTRA ? { path, absent: true } : { path, sha256: 'a' },
      watch: async (_paths, refresh) => {
        watching.refresh = refresh;
        return () => {
          watching.stopped += 1;
        };
      },
    },
    vault: {
      forwardEpoch: () => 1,
      port: {
        on: (type, listener) => {
          ons[type] = listener;
          return () => offs.push(type);
        },
        status: () => null,
      },
      call: async (op) => {
        uploads.push(op);
        return { accepted: true, files: pausing ? [pausedFile] : [] };
      },
    },
    timers,
  });
  return { policy, uploads, offs, watching, ons, timers };
}

test("a policy change listener that throws when the policy is held, registered before a healthy one, leaves the healthy one told and the policy held: nothing is uploaded, it isn't ready, and it says it's unavailable until a listener lets a refresh through", async (t) => {
  const warned = quiet(t);
  const { policy, uploads, watching } = policyOf();
  let breaking = true;
  let told = 0;
  policy.onChange(() => {
    if (breaking) broke();
  });
  policy.onChange(() => {
    told += 1;
  });
  await policy.start();
  await policy.settled();
  assert.equal(told, 1);
  assert.deepEqual(uploads, []);
  assert.equal(policy.ready(), false);
  assert.equal(policy.why(), 'policy-unavailable');
  breaking = false;
  await watching.refresh();
  await policy.settled();
  assert.equal(told, 2);
  assert.deepEqual(uploads, ['policy']);
  assert.equal(policy.ready(), true);
  assert.deepEqual(warnings(warned), ['policy: the panel broke']);
  policy.close();
});

test('a policy change listener that throws when a vault status contradicts a confirmed pause, registered before a healthy one, keeps the policy held: the healthy one is told, no retry is scheduled, and the policy says it is unavailable', async (t) => {
  const warned = quiet(t);
  const { policy, uploads, ons, timers } = policyOf({ pausing: true });
  t.after(() => policy.close());
  let breaking = false;
  let told = 0;
  policy.onChange(() => {
    if (breaking) broke();
  });
  policy.onChange(() => {
    told += 1;
  });
  await policy.start();
  await policy.settled();
  ons.status({ policy: [pausedFile] });
  await policy.settled();
  assert.equal(policy.paused(), true);
  const uploaded = uploads.length;
  breaking = true;
  const before = told;
  try {
    ons.status({ policy: [] });
  } catch {}
  assert.equal(told, before + 1);
  assert.equal(policy.paused(), false);
  assert.deepEqual(timers.armed, []);
  assert.equal(policy.why(), 'policy-unavailable');
  await policy.settled();
  assert.equal(uploads.length, uploaded);
  assert.deepEqual(warnings(warned), ['policy: the panel broke']);
});

test('with every policy change listener healthy, a vault status that contradicts a confirmed pause holds the policy and schedules its retry', async () => {
  const { policy, ons, timers } = policyOf({ pausing: true });
  await policy.start();
  await policy.settled();
  ons.status({ policy: [pausedFile] });
  await policy.settled();
  assert.equal(policy.paused(), true);
  ons.status({ policy: [] });
  assert.equal(policy.paused(), false);
  assert.equal(timers.armed.length, 1);
  assert.equal(policy.why(), 'policy-syncing');
  policy.close();
});

test('a policy change listener that throws when the policy sync closes still stops the watch and leaves the vault, and the policy says it is unavailable', async (t) => {
  const warned = quiet(t);
  const { policy, offs, watching } = policyOf();
  await policy.start();
  await policy.settled();
  let told = 0;
  policy.onChange(broke);
  policy.onChange(() => {
    told += 1;
  });
  policy.close();
  assert.equal(told, 1);
  assert.equal(watching.stopped, 1);
  assert.deepEqual(offs, ['status', 'availability']);
  assert.equal(policy.ready(), false);
  assert.equal(policy.why(), 'policy-unavailable');
  assert.deepEqual(warnings(warned), ['policy: the panel broke']);
});

test('a policy change listener that throws when the policy is held, registered before an in-flight credentialed forward, still stops that forward', async (t) => {
  const warned = quiet(t);
  const tab = vaultTab(t);
  tab.load();
  tab.welcome(forwardable);
  await eventually(() => assert.equal(tab.vault.forwardEpoch(), 1));
  const { policy, watching } = policyOf();
  t.after(() => policy.close());
  await policy.start();
  await policy.settled();
  let breaking = false;
  policy.onChange(() => {
    if (breaking) broke();
  });
  const { running, entered } = forwarding(tab.vault, {
    policyEpoch: policy.epoch,
    onPolicyChange: policy.onChange,
  });
  await entered;
  breaking = true;
  void watching.refresh();
  await eventually(() => assert.equal(running.state, 'rejected'));
  assert.deepEqual(warnings(warned).slice(0, 1), ['policy: the panel broke']);
});

test('the vault, secret asks and the policy sync log a subscriber that throws a value whose message cannot be read, while the console throws too, as failing without a message, and the healthy subscribers after it still hear the update', async (t) => {
  const warned = brokenConsole(t);
  const { frame, deliver } = messages(t);
  const heard = [];
  frame.listen(unreadable);
  frame.listen((event) => heard.push(event.event));
  assert.equal(
    survived(() => deliver({ type: 'slicc-vault', v: 1, event: 'ready' })),
    true
  );
  const status = [];
  const asks = secretApprovals({
    status: () => null,
    on: (type, listener) => status.push([type, listener]),
  });
  const listed = [];
  asks.on('approvals', unreadable);
  asks.on('approvals', (list) => listed.push(list.length));
  for (const [type, listener] of status)
    if (type === 'status')
      assert.equal(
        survived(() => listener({ waiting: [] })),
        true
      );
  const { policy } = policyOf();
  let told = 0;
  policy.onChange(unreadable);
  policy.onChange(() => {
    told += 1;
  });
  assert.equal(
    survived(() => policy.close()),
    true
  );
  assert.deepEqual(heard, ['ready']);
  assert.deepEqual(listed, [0]);
  assert.equal(told, 1);
  assert.deepEqual(warnings(warned), [
    'vault: a subscriber failed without a message',
    'secrets: a subscriber failed without a message',
    'policy: a subscriber failed without a message',
  ]);
});
