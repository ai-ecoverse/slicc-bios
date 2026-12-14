import assert from 'node:assert/strict';
import { test } from 'node:test';
import { biosApprovalId, createApprovals, SUDO_RUN_PROTOCOL } from '../../src/seed/approvals.js';
import { createCdpIn, VERSION_ID } from '../../src/seed/cdp-in.js';
import { CLICK_DISMISSED, CLICK_LATE, createClicks } from '../../src/seed/clicks.js';
import { createForwarder } from '../../src/seed/forward.js';
import { createLive, tabList } from '../../src/seed/live.js';
import { createPolicySync } from '../../src/seed/policy.js';
import { captures, plugged } from '../../src/seed/requests.js';
import { secretApprovals, withSecrets } from '../../src/seed/secrets.js';
import { serialLive } from '../../src/seed/serial.js';
import { createPreviews, serveRequests } from '../../src/seed/serve.js';
import { snapshotStore } from '../../src/seed/snapshot.js';
import { deviceLive } from '../../src/seed/usb.js';
import { createVault, vaultButtons } from '../../src/seed/vault.js';
import { eventually } from './bios.mjs';

const UNSHOWN_RUN = "A panel failed to show this run, so seven didn't start it.";
const UNSHOWN = "seven couldn't show that this is live, so it didn't start";
const DRIVING_UNSHOWN = "EACCES: seven couldn't show that this browser is being driven";
const ORIGIN = 'https://vault.example.test';
const PLACEHOLDER = `fnox_proxy_${'c'.repeat(24)}`;
const broke = () => {
  throw new TypeError('the panel broke');
};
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
const warnings = (warned) => [...new Set(warned.mock.calls.map(({ arguments: [line] }) => line))];
const quiet = (t) => t.mock.method(console, 'warn', () => undefined);
const brokenConsole = (t) =>
  t.mock.method(console, 'warn', () => {
    throw new Error('the console is gone');
  });

function watched(promise) {
  const seen = { state: 'pending' };
  promise.then(
    (value) => Object.assign(seen, { state: 'resolved', value }),
    (error) => Object.assign(seen, { state: 'rejected', error: error?.message ?? error })
  );
  return seen;
}

function memory(entries = {}) {
  const kept = new Map(Object.entries(entries));
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}

function lone() {
  const posted = [];
  return {
    posted,
    onmessage: null,
    postMessage(data) {
      posted.push(structuredClone(data));
    },
  };
}

function tabs() {
  const open = new Set();
  return () => {
    const end = {
      posted: [],
      onmessage: null,
      postMessage(data) {
        end.posted.push(structuredClone(data));
        for (const other of open)
          if (other !== end) {
            const copy = structuredClone(data);
            setImmediate(() => other.onmessage?.({ data: copy }));
          }
      },
    };
    open.add(end);
    return end;
  };
}

function manual() {
  const armed = [];
  return {
    armed,
    setTimeout(fn) {
      armed.push(fn);
      return armed.length;
    },
    clearTimeout(handle) {
      if (handle) armed[handle - 1] = null;
    },
    pending: () => armed.filter(Boolean).length,
    fire() {
      for (const [index, fn] of armed.entries()) {
        armed[index] = null;
        fn?.();
      }
    },
  };
}

const ask = (id, fields = {}) => ({
  id,
  kind: 'sudo',
  path: '/usr/local/bin/job',
  argv: ['/usr/local/bin/job', '--long'],
  user: 'cone',
  uid: 1000,
  tag: JSON.stringify({ kind: 'agent', agentId: 'cone' }),
  target: 'root',
  cwd: '/',
  createdAt: Date.now(),
  expiresAt: Date.now() + 60_000,
  always: false,
  stdin: 'none',
  rootOnly: { '/': true },
  userWritable: [],
  ...fields,
});

function sudoKernel() {
  const calls = { sudoRun: [] };
  return {
    calls,
    protocol: SUDO_RUN_PROTOCOL,
    async sudoRun(replay, options) {
      calls.sudoRun.push({ replay, options });
      return { pid: 41, pgid: 41, ended: new Promise(() => {}) };
    },
    run: async () => ({ status: 0, stdout: '', stderr: '' }),
  };
}

function owner(kernel = null) {
  const channel = lone();
  const approvals = createApprovals({ channel, kernel: () => kernel, lick: async () => {} });
  approvals.own();
  return { approvals, channel };
}

const row = (records, id) => records.find((entry) => entry.approval.id === id);
const endedOn = (channel, id) =>
  channel.posted.filter((message) => message.ended?.id === id).map(({ ended }) => ended.reason);

test('an approvals subscriber that throws on a new sudo request, registered before a healthy one, shows the healthy one the request, and the request is withdrawn and refused, as it was refused when the error reached it', async (t) => {
  const warned = quiet(t);
  const { approvals, channel } = owner();
  const id = biosApprovalId('sudo-shown');
  const seen = [];
  const ended = [];
  approvals.port.on('approvals', broke);
  approvals.port.on('approvals', (list) => seen.push(list.map((item) => item.id)));
  approvals.port.on('ended', (event) => ended.push(event));
  const answer = watched(approvals.approve(ask('sudo-shown')));
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.deepEqual(seen, [[id], [], []]);
  assert.deepEqual(ended, [{ id, reason: 'withdrawn' }]);
  assert.equal(row(approvals.port.history(), id).state, 'withdrawn');
  assert.deepEqual(endedOn(channel, id), ['withdrawn']);
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test('a sudo request a subscriber approves while it is being shown, with a later subscriber failing to show it, is withdrawn and refused: the failed publication wins over the decision', async (t) => {
  const warned = quiet(t);
  const { approvals, channel } = owner();
  const id = biosApprovalId('sudo-raced');
  approvals.port.on('history', (records) => {
    if (row(records, id)?.state === 'pending') void approvals.port.decide(id, 'once');
  });
  approvals.port.on('approvals', (list) => {
    if (list.some((item) => item.id === id)) broke();
  });
  const answer = watched(approvals.approve(ask('sudo-raced')));
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.equal(row(approvals.port.history(), id).state, 'withdrawn');
  assert.deepEqual(endedOn(channel, id), ['withdrawn']);
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test('a sudo request a subscriber approves while it is being shown, with every subscriber showing it, is approved once it has been shown', async () => {
  const { approvals } = owner();
  const id = biosApprovalId('sudo-early');
  const states = [];
  approvals.port.on('history', (records) => {
    const state = row(records, id)?.state;
    states.push(state);
    if (state === 'pending') void approvals.port.decide(id, 'once');
  });
  const answer = watched(approvals.approve(ask('sudo-early')));
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'once' }));
  assert.deepEqual(states, ['pending', 'approved']);
});

test('a sudo request a subscriber approves while it is being shown, and whose program withdraws it in the same moment, is withdrawn and refused', async () => {
  const { approvals } = owner();
  const id = biosApprovalId('sudo-gone');
  const leaving = new AbortController();
  approvals.port.on('history', (records) => {
    if (row(records, id)?.state !== 'pending') return;
    void approvals.port.decide(id, 'once');
    leaving.abort('withdrawn');
  });
  const answer = watched(approvals.approve(ask('sudo-gone'), { signal: leaving.signal }));
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.equal(row(approvals.port.history(), id).state, 'withdrawn');
});

test("a history subscriber that throws on the owner's approval of a sudo request, registered before a healthy one, leaves decide() answering, and the request is withdrawn and refused rather than approved", async (t) => {
  const warned = quiet(t);
  const { approvals, channel } = owner();
  const id = biosApprovalId('sudo-approved');
  const states = [];
  const ended = [];
  approvals.port.on('history', (records) => {
    if (row(records, id)?.state === 'approved') broke();
  });
  approvals.port.on('history', (records) => states.push(row(records, id)?.state));
  approvals.port.on('ended', (event) => ended.push(event));
  const answer = watched(approvals.approve(ask('sudo-approved')));
  await approvals.port.decide(id, 'once');
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.deepEqual(states, ['pending', 'approved', 'withdrawn']);
  assert.deepEqual(ended, [{ id, reason: 'withdrawn' }]);
  assert.deepEqual(endedOn(channel, id), ['withdrawn']);
  assert.deepEqual(approvals.port.list(), []);
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test("a history subscriber that throws on the owner's denial of a sudo request, registered before a healthy one, leaves decide() answering and the request refused, and the healthy one sees the denial", async (t) => {
  const warned = quiet(t);
  const { approvals } = owner();
  const id = biosApprovalId('sudo-denied');
  const states = [];
  approvals.port.on('history', (records) => {
    if (row(records, id)?.state === 'rejected') broke();
  });
  approvals.port.on('history', (records) => states.push(row(records, id)?.state));
  const answer = watched(approvals.approve(ask('sudo-denied')));
  await approvals.port.decide(id, 'deny');
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.deepEqual(states, ['pending', 'rejected']);
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test("with every approvals subscriber healthy, the owner's approval of a sudo request grants it once", async () => {
  const { approvals } = owner();
  const id = biosApprovalId('sudo-healthy');
  const states = [];
  approvals.port.on('history', (records) => states.push(row(records, id)?.state));
  const answer = watched(approvals.approve(ask('sudo-healthy')));
  await approvals.port.decide(id, 'once');
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'once' }));
  assert.deepEqual(states, ['pending', 'approved']);
});

test('an ended subscriber that throws when a sudo request expires, registered before a healthy one, leaves the healthy one and the other tabs hearing that it expired', async (t) => {
  const warned = quiet(t);
  const { approvals, channel } = owner();
  const id = biosApprovalId('sudo-expired');
  const ended = [];
  approvals.port.on('ended', broke);
  approvals.port.on('ended', (event) => ended.push(event));
  const expiry = new AbortController();
  const answer = watched(approvals.approve(ask('sudo-expired'), { signal: expiry.signal }));
  expiry.abort('expired');
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.deepEqual(ended, [{ id, reason: 'expired' }]);
  assert.deepEqual(endedOn(channel, id), ['expired']);
  assert.equal(row(approvals.port.history(), id).state, 'unanswered');
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

async function timedOut(approvals, name) {
  const id = biosApprovalId(name);
  const expiry = new AbortController();
  const answer = watched(approvals.approve(ask(name), { signal: expiry.signal }));
  expiry.abort('expired');
  await eventually(() => assert.deepEqual(answer, { state: 'resolved', value: 'deny' }));
  assert.equal(row(approvals.port.history(), id).runnable, true);
  return id;
}

test("a history subscriber that throws when Run now starts a timed-out sudo request keeps the command from running: the run fails, saying why, and the kernel's sudoRun is never called", async (t) => {
  const warned = quiet(t);
  const kernel = sudoKernel();
  const { approvals } = owner(kernel);
  const id = await timedOut(approvals, 'sudo-run');
  const runs = [];
  approvals.port.on('history', (records) => {
    if (row(records, id)?.run?.state === 'starting') broke();
  });
  approvals.port.on('history', (records) => runs.push(row(records, id)?.run?.state));
  const ran = watched(approvals.port.run(id));
  await eventually(() => assert.deepEqual(ran, { state: 'rejected', error: UNSHOWN_RUN }));
  assert.deepEqual(kernel.calls.sudoRun, []);
  assert.deepEqual(runs, ['starting', 'failed']);
  assert.equal(row(approvals.port.history(), id).run.error, UNSHOWN_RUN);
  assert.deepEqual(warnings(warned), ['approvals: the panel broke']);
});

test('with every history subscriber healthy, Run now of a timed-out sudo request runs it in the kernel', async () => {
  const kernel = sudoKernel();
  const { approvals } = owner(kernel);
  const id = await timedOut(approvals, 'sudo-ran');
  await approvals.port.run(id);
  assert.equal(kernel.calls.sudoRun.length, 1);
  assert.equal(row(approvals.port.history(), id).run.state, 'running');
});

const click = {
  kind: 'camera',
  detail: { what: 'the camera', program: 'cone' },
  asker: 'cone',
  title: 'Camera',
  body: 'cone wants to use the camera',
  action: 'Use the camera',
  stamp: { uid: 1000, tag: 'cone' },
};

function clicking(channel = lone(), tab = 'tab-1') {
  const timers = manual();
  const clicks = createClicks({ channel, tab, events: {}, notice: () => () => {}, timers });
  const seen = [];
  const ended = [];
  return {
    clicks,
    timers,
    seen,
    ended,
    healthy() {
      clicks.port.on('approvals', (list) => seen.push(list.map((item) => item.id)));
      clicks.port.on('ended', (event) => ended.push(event));
    },
  };
}

test('a clicks subscriber that throws on a new click request, registered before a healthy one, shows the healthy one the request, and the click is withdrawn and refused, as it was refused when the error reached it, and never offered to the other tabs', async (t) => {
  const warned = quiet(t);
  const channel = lone();
  const { clicks, seen, ended, healthy } = clicking(channel);
  clicks.port.on('approvals', broke);
  healthy();
  const asked = watched(clicks.ask(click));
  await eventually(() => assert.deepEqual(asked, { state: 'rejected', error: CLICK_DISMISSED }));
  assert.deepEqual(seen, [['click:tab-1:1'], []]);
  assert.deepEqual(ended, [{ id: 'click:tab-1:1', reason: 'withdrawn' }]);
  assert.equal(
    channel.posted.some((message) => message.list?.length),
    false
  );
  assert.deepEqual(warnings(warned), ['clicks: the panel broke']);
});

test('a click a subscriber allows while it is being shown, with a later subscriber failing to show it, is withdrawn and refused: the failed publication wins over the decision', async (t) => {
  const warned = quiet(t);
  const { clicks, ended, healthy } = clicking();
  clicks.port.on('approvals', (list) => {
    if (list.length) void clicks.port.decide(list[0].id, 'once');
  });
  clicks.port.on('approvals', (list) => {
    if (list.length) broke();
  });
  healthy();
  const asked = watched(clicks.ask(click));
  await eventually(() => assert.deepEqual(asked, { state: 'rejected', error: CLICK_DISMISSED }));
  assert.deepEqual(ended, [{ id: 'click:tab-1:1', reason: 'withdrawn' }]);
  assert.deepEqual(warnings(warned), ['clicks: the panel broke']);
});

test('a click a subscriber allows while it is being shown, with every subscriber showing it, is allowed once it has been shown', async () => {
  const { clicks, seen, healthy } = clicking();
  clicks.port.on('approvals', (list) => {
    if (list.length) void clicks.port.decide(list[0].id, 'once');
  });
  healthy();
  const asked = watched(clicks.ask(click));
  await eventually(() => assert.deepEqual(asked, { state: 'resolved', value: undefined }));
  assert.deepEqual(seen, [['click:tab-1:1'], []]);
});

test('a click whose program aborts it while it is being shown is withdrawn with the abort, even when a subscriber allowed it first', async () => {
  const { clicks } = clicking();
  const leaving = new AbortController();
  clicks.port.on('approvals', (list) => {
    if (!list.length) return;
    void clicks.port.decide(list[0].id, 'once');
    leaving.abort(new Error('the program went away'));
  });
  const asked = watched(clicks.ask({ ...click, signal: leaving.signal }));
  await eventually(() =>
    assert.deepEqual(asked, { state: 'rejected', error: 'the program went away' })
  );
});

test('a click allowed while a subscriber fails to take its end is withdrawn and refused, and the tab that asked and the other tabs agree it was withdrawn', async (t) => {
  const warned = quiet(t);
  const open = tabs();
  const asking = clicking(open(), 'tab-1');
  const other = clicking(open(), 'tab-2');
  other.healthy();
  let shown = false;
  asking.clicks.port.on('approvals', (list) => {
    if (list.length) shown = true;
    else if (shown) broke();
  });
  asking.healthy();
  const asked = watched(asking.clicks.ask(click));
  await eventually(() => assert.deepEqual(other.seen.at(-1), ['click:tab-1:1']));
  await asking.clicks.port.decide('click:tab-1:1', 'once');
  await eventually(() => assert.deepEqual(asked, { state: 'rejected', error: CLICK_DISMISSED }));
  await eventually(() =>
    assert.deepEqual(other.ended, [{ id: 'click:tab-1:1', reason: 'withdrawn' }])
  );
  assert.deepEqual(asking.ended, [{ id: 'click:tab-1:1', reason: 'withdrawn' }]);
  assert.deepEqual(warnings(warned), ['clicks: the panel broke']);
});

test("with every clicks subscriber healthy, the owner's click allows the request, and the other tabs hear it was answered", async () => {
  const open = tabs();
  const asking = clicking(open(), 'tab-1');
  const other = clicking(open(), 'tab-2');
  other.healthy();
  asking.healthy();
  const asked = watched(asking.clicks.ask(click));
  await eventually(() => assert.deepEqual(other.seen.at(-1), ['click:tab-1:1']));
  await asking.clicks.port.decide('click:tab-1:1', 'once');
  await eventually(() => assert.deepEqual(asked, { state: 'resolved', value: undefined }));
  await eventually(() =>
    assert.deepEqual(other.ended, [{ id: 'click:tab-1:1', reason: 'answered' }])
  );
});

test('a clicks ended subscriber that throws when a click request expires, registered before a healthy one, leaves the request refused as late and the healthy one hearing it expired', async (t) => {
  const warned = quiet(t);
  const { clicks, timers, ended, healthy } = clicking();
  clicks.port.on('ended', broke);
  healthy();
  const asked = watched(clicks.ask(click));
  timers.fire();
  await eventually(() => assert.deepEqual(asked, { state: 'rejected', error: CLICK_LATE }));
  assert.deepEqual(ended, [{ id: 'click:tab-1:1', reason: 'expired' }]);
  assert.deepEqual(warnings(warned), ['clicks: the panel broke']);
});

test("a subscriber of a tab's shared list that throws, registered before a healthy one, leaves set() returning, the healthy one hearing the change and the other tabs told", (t) => {
  const warned = quiet(t);
  const channel = lone();
  const shared = tabList({ channel, tab: 'tab-1', events: {} });
  let heard = 0;
  shared.on(broke);
  shared.on(() => {
    heard += 1;
  });
  shared.set([{ id: 'live:tab-1:9' }]);
  assert.equal(heard, 1);
  assert.deepEqual(channel.posted.at(-1), { from: 'tab-1', list: [{ id: 'live:tab-1:9' }] });
  assert.deepEqual(warnings(warned), ['live: the panel broke']);
});

function living(channel = lone()) {
  const live = createLive({ channel, tab: 'tab-2', events: {}, timers: manual() });
  const items = [];
  return {
    live,
    channel,
    items,
    breaking() {
      live.port.on('items', (list) => {
        if (list.length) broke();
      });
    },
    healthy() {
      live.port.on('items', (list) => items.push(list.map((item) => item.id)));
    },
  };
}

const chip = (run = () => {}) => ({
  kind: 'camera',
  label: 'Camera',
  action: { label: 'Stop', run },
});

test('a live subscriber that throws when a live chip is shown makes add() refuse, and the chip is taken back from the healthy subscriber and never offered to the other tabs', (t) => {
  const warned = quiet(t);
  const { live, channel, items, breaking, healthy } = living();
  breaking();
  healthy();
  assert.throws(() => live.add(chip()), { name: 'NotAllowedError', message: UNSHOWN });
  assert.deepEqual(items, [['live:tab-2:1'], []]);
  assert.deepEqual(live.port.items(), []);
  assert.equal(
    channel.posted.some((message) => message.list?.length),
    false
  );
  assert.equal(live.port.act('live:tab-2:1'), undefined);
  assert.deepEqual(warnings(warned), ['live: the panel broke']);
});

test('a live subscriber that throws when a chip ends or goes, registered before a healthy one, leaves the healthy one hearing it and the other tabs told', (t) => {
  const warned = quiet(t);
  const { live, channel, items, healthy } = living();
  healthy();
  const remove = live.add(chip());
  live.port.on('items', broke);
  remove.end('Took a photo');
  remove();
  assert.deepEqual(items, [['live:tab-2:1'], ['live:tab-2:1'], []]);
  assert.deepEqual(channel.posted.at(-1), { from: 'tab-2', list: [] });
  assert.deepEqual(warnings(warned), ['live: the panel broke']);
});

function camera(live) {
  const state = { handled: 0 };
  const guard = captures({ live, agent: () => null, clicks: null });
  const handlers = plugged(
    {
      kinds: { 'capture.camera': {} },
      handle: async () => {
        state.handled += 1;
        return {};
      },
    },
    { 'capture.camera': async () => null },
    undefined,
    guard
  );
  state.asked = watched(
    handlers['capture.camera'](
      { kind: 'capture.camera', options: {}, stamp: { uid: 0 } },
      { gesture: async () => {} }
    )
  );
  return state;
}

test('with the live chip shown, a camera capture starts and its chip shows what it took', async () => {
  const { live } = living();
  const shot = camera(live);
  await eventually(() => assert.deepEqual(shot.asked, { state: 'resolved', value: {} }));
  assert.equal(shot.handled, 1);
  assert.deepEqual(
    live.port.items().map((item) => item.label),
    ['Took a photo']
  );
});

test('a camera capture whose live chip a subscriber fails to show never starts, is refused, and leaves no chip', async (t) => {
  quiet(t);
  const { live, breaking } = living();
  breaking();
  const shot = camera(live);
  await eventually(() => assert.deepEqual(shot.asked, { state: 'rejected', error: UNSHOWN }));
  assert.equal(shot.handled, 0);
  assert.deepEqual(live.port.items(), []);
});

function cdpStream() {
  const stream = {
    resets: [],
    versions: [],
    reads: 0,
    settled: new Promise(() => {}),
    reset(text) {
      stream.resets.push(text);
    },
    accepted(info) {
      stream.versions.push(info);
    },
    read() {
      stream.reads += 1;
      return new Promise(() => {});
    },
    write: async () => {},
    closeWrite() {},
  };
  return stream;
}

test('a browser drive from a linked device whose "Driving this browser" chip a subscriber fails to show is reset before it is accepted, and no command from the device is relayed', async (t) => {
  quiet(t);
  const { live, breaking } = living();
  breaking();
  const sent = [];
  const connection = {
    onmessage: null,
    onclose: null,
    send(text) {
      sent.push(JSON.parse(text));
      queueMicrotask(() =>
        connection.onmessage(JSON.stringify({ id: VERSION_ID, result: { product: 'Chrome' } }))
      );
    },
    close() {},
  };
  const cdpIn = createCdpIn({ hook: async () => connection, allowed: () => true, live });
  const stream = cdpStream();
  void cdpIn.accept({ kind: 'cli', id: 'laptop', peer: { name: 'laptop' } }).handle(stream);
  await eventually(() => assert.deepEqual(stream.resets, [DRIVING_UNSHOWN]));
  assert.deepEqual(stream.versions, []);
  assert.equal(stream.reads, 0);
  assert.deepEqual(
    sent.map((message) => message.method),
    ['Browser.getVersion']
  );
  assert.deepEqual(live.port.items(), []);
});

test('with the live chip shown, a browser drive from a linked device is accepted and relays the device', async () => {
  const { live } = living();
  const connection = {
    onmessage: null,
    onclose: null,
    send() {
      queueMicrotask(() =>
        connection.onmessage(JSON.stringify({ id: VERSION_ID, result: { product: 'Chrome' } }))
      );
    },
    close() {},
  };
  const cdpIn = createCdpIn({ hook: async () => connection, allowed: () => true, live });
  const stream = cdpStream();
  void cdpIn.accept({ kind: 'cli', id: 'laptop', peer: { name: 'laptop' } }).handle(stream);
  await eventually(() => assert.equal(stream.reads, 1));
  assert.deepEqual(stream.versions, [{ version: { product: 'Chrome' } }]);
  assert.deepEqual(stream.resets, []);
  assert.equal(live.port.items().length, 1);
});

function previewsOf() {
  const stops = [];
  const hub = {
    connect: async () => {},
    hostId: () => 'host-1',
    mint: async () => ({
      status: 200,
      value: { previewToken: 'tok-1', url: 'https://preview.example/p/1/' },
    }),
    async stop(token) {
      stops.push(token);
      return { ok: true, status: 200 };
    },
    list: async () => ({ ok: true, value: { previews: [] } }),
    send: () => true,
  };
  const previews = createPreviews({
    hub,
    dial: async () => {
      throw new Error('nothing dials here');
    },
    timers: manual(),
    store: snapshotStore({ storage: memory() }),
    warn: () => {},
  });
  return { previews, stops };
}

test('a public preview whose live chip a subscriber fails to show is stopped and revoked on the serve hub, and the publish is refused', async (t) => {
  quiet(t);
  const { previews, stops } = previewsOf();
  const { live, breaking } = living();
  breaking();
  const handlers = serveRequests({ previews: () => previews, on: () => true, live });
  const published = watched(
    handlers['serve.publish'](
      { options: { port: 8080 }, stamp: { uid: 0 } },
      { gesture: async () => {} }
    )
  );
  await eventually(() => assert.deepEqual(published, { state: 'rejected', error: UNSHOWN }));
  await eventually(() => assert.deepEqual(stops, ['tok-1']));
  assert.deepEqual(previews.list(), []);
  assert.deepEqual(live.port.items(), []);
});

function devices({ refusing = false } = {}) {
  const watchers = [];
  const closed = [];
  return {
    closed,
    watch(listener) {
      watchers.push(listener);
      return () => {};
    },
    close(handle) {
      closed.push(handle);
      if (refusing) throw new Error('the device would not close');
    },
    opened(handle) {
      for (const listener of watchers)
        listener({ type: 'open', handle, stamp: { uid: 0 }, since: 0, info: {} });
    },
  };
}

test('a USB device or serial port whose live chip a subscriber fails to show is closed, and leaves no chip', async (t) => {
  quiet(t);
  const { live, breaking } = living();
  breaking();
  const usb = devices({ refusing: true });
  const serial = devices();
  deviceLive(usb, live, { kind: 'usb', label: 'Using a USB device' });
  serialLive(serial, live);
  usb.opened('usb-1');
  serial.opened('tty-1');
  await eventually(() => assert.deepEqual([usb.closed, serial.closed], [['usb-1'], ['tty-1']]));
  assert.deepEqual(live.port.items(), []);
});

test('with the live chip shown, an open USB device stays open and is listed', async () => {
  const { live } = living();
  const usb = devices();
  deviceLive(usb, live, { kind: 'usb', label: 'Using a USB device' });
  usb.opened('usb-1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(usb.closed, []);
  assert.equal(live.port.items().length, 1);
});

const AUTO = {
  list: () => ({ list: { secrets: [], mcp: [], refused: [], audit: [], auditMore: false } }),
  placeholders: () => ({ placeholders: [], scrub: null }),
  audit: () => ({ audit: [], more: false }),
};

function vaultTab(t, answers = AUTO) {
  const loads = [];
  const sent = [];
  const ports = [];
  const frame = {
    dataset: {},
    style: {},
    hellos: 0,
    removed: false,
    port: null,
    setAttribute() {},
    remove() {
      frame.removed = true;
    },
    addEventListener(type, listener) {
      if (type === 'load') loads.push(listener);
    },
    contentWindow: {
      postMessage(message, _origin, [given] = []) {
        if (message.role !== 'page') return;
        frame.hellos += 1;
        frame.port = given;
        const hello = frame.hellos;
        ports.push(given);
        given.onmessage = ({ data }) => {
          sent.push({ hello, op: data.op, id: data.id });
          const answer = answers[data.op]?.(data);
          if (answer) given.postMessage({ v: 1, id: data.id, op: data.op, ...answer });
        };
      },
    },
  };
  const vault = createVault({
    origin: ORIGIN,
    document: {
      documentElement: { style: {} },
      body: { append() {} },
      createElement: () => frame,
    },
    storage: memory(),
    media: null,
    timers: manual(),
  });
  t.after(() => {
    try {
      vault.close();
    } finally {
      for (const port of ports) port.close();
    }
  });
  return {
    vault,
    frame,
    sent,
    ops: (op) => sent.filter((message) => message.op === op),
    load() {
      for (const listener of loads) listener();
    },
    post(message) {
      frame.port.postMessage(message);
    },
    welcome(status = { locked: false }) {
      frame.port.postMessage({ v: 1, op: 'welcome', status, placeholders: [] });
    },
  };
}

test('a vault status subscriber that throws on the welcome, registered before a healthy one, leaves the healthy one hearing the status, and a call made before the welcome is still sent once and answered', async (t) => {
  const warned = quiet(t);
  const tab = vaultTab(t);
  const statuses = [];
  tab.vault.port.on('status', (status) => {
    if (status) broke();
  });
  tab.vault.port.on('status', (status) => statuses.push(status));
  tab.load();
  const early = watched(tab.vault.call('list'));
  tab.welcome();
  await eventually(() => assert.equal(early.state, 'resolved'));
  assert.deepEqual(early.value.list.secrets, []);
  assert.deepEqual(statuses, [null, { locked: false }]);
  assert.equal(tab.vault.port.availability(), 'ready');
  assert.equal(tab.ops('list').length, 2);
  assert.deepEqual(warnings(warned), ['vault: the panel broke']);
});

test('a call a vault status subscriber makes while the welcome is dispatched is posted to the vault once', async (t) => {
  const tab = vaultTab(t);
  let audit = null;
  tab.vault.port.on('status', (status) => {
    if (status && !audit) audit = watched(tab.vault.port.audit());
  });
  tab.load();
  tab.welcome();
  await eventually(() => assert.equal(audit?.state, 'resolved'));
  assert.equal(tab.ops('audit').length, 1);
});

test('a reconnect a vault status subscriber starts while the welcome is dispatched posts no call on the new port before that port is welcomed, and each call once after', async (t) => {
  const tab = vaultTab(t);
  let reconnected = false;
  tab.vault.port.on('status', (status) => {
    if (!status || reconnected) return;
    reconnected = true;
    void tab.vault.reconnect();
  });
  tab.load();
  const asked = watched(tab.vault.port.enter({ name: 'GITHUB_TOKEN' }));
  tab.welcome();
  await eventually(() => assert.equal(tab.frame.hellos, 2));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(tab.ops('enter'), []);
  tab.welcome();
  await eventually(() => assert.equal(tab.ops('enter').length, 1));
  assert.equal(tab.ops('enter')[0].hello, 2);
  assert.equal(asked.state, 'pending');
});

test('a vault status subscriber that throws when the vault reconnects or closes, registered before a healthy one, leaves the reconnect saying hello again and the close removing the frame', async (t) => {
  const warned = quiet(t);
  const tab = vaultTab(t);
  const statuses = [];
  tab.load();
  tab.welcome();
  await eventually(() => assert.deepEqual(tab.vault.port.status(), { locked: false }));
  tab.vault.port.on('status', (status) => {
    if (status === null) broke();
  });
  tab.vault.port.on('status', (status) => statuses.push(status));
  await tab.vault.reconnect();
  assert.equal(tab.frame.hellos, 2);
  tab.vault.close();
  assert.equal(tab.frame.removed, true);
  assert.deepEqual(statuses, [null, null]);
  assert.deepEqual(warnings(warned), ['vault: the panel broke']);
});

const forwardable = { locked: false, capabilities: { forward: 1 } };
const credentialed = {
  v: 1,
  caller: { pid: 7, uid: 0, users: 'enforce', tag: 'cone' },
  method: 'GET',
  url: 'https://mcp.example.test/mcp',
  headers: [['Authorization', `Bearer ${PLACEHOLDER}`]],
};

function forwarding(vault, options = {}) {
  const entered = Promise.withResolvers();
  const forward = createForwarder({
    vault: {
      forwardEpoch: vault.forwardEpoch,
      forwardBlocked: vault.forwardBlocked,
      port: vault.port,
      forward: () => {
        entered.resolve();
        return new Promise(() => {});
      },
    },
    select: () => ({
      exit: 'page',
      rawTraits: { manualRedirects: true, encodedBodies: false },
      maxRequestBody: 1024,
      active: () => true,
      fetch: async () => assert.fail('a stopped forward reached the carrier'),
    }),
    ready: () => true,
    ...options,
  });
  const running = watched(forward(credentialed, { signal: new AbortController().signal }));
  return { running, entered: entered.promise };
}

test('a vault status subscriber that throws when the vault locks, registered before an in-flight credentialed forward, still stops that forward', async (t) => {
  const warned = quiet(t);
  const tab = vaultTab(t);
  tab.load();
  tab.welcome(forwardable);
  await eventually(() => assert.equal(tab.vault.forwardEpoch(), 1));
  tab.vault.port.on('status', (status) => {
    if (status?.locked) broke();
  });
  const { running, entered } = forwarding(tab.vault);
  await entered;
  tab.post({ v: 1, event: 'status', status: { ...forwardable, locked: true } });
  await eventually(() => assert.equal(running.state, 'rejected'));
  assert.deepEqual(warnings(warned), ['vault: the panel broke']);
});

function oauthTab(t) {
  let pair = { placeholders: [], scrub: null };
  const tab = vaultTab(t, {
    ...AUTO,
    placeholders: () => pair,
    status: () => ({
      status: { protocol: 1, version: '1.30.0', capabilities: { kernelOAuth: 1 }, locked: false },
    }),
    sealed: () => ({ reply: { v: 1, capabilities: { kernelOAuth: 1 } } }),
  });
  return {
    ...tab,
    async ready() {
      tab.load();
      tab.welcome();
      await eventually(() =>
        assert.deepEqual(
          tab.sent.map(({ op }) => op),
          ['list', 'placeholders']
        )
      );
      pair = { placeholders: [PLACEHOLDER], scrub: { needed: true, version: 1, ready: true } };
    },
    capabilities: () =>
      tab.vault.sealed({ op: 'capabilities', caller: { pid: 7, uid: 0, tag: 'cone' } }),
  };
}

test("a vault placeholders subscriber that throws during a kernel OAuth op's scrub barrier, registered before a healthy one, keeps the op refused as ENOTCONN and never sends it to the vault, and the healthy one still gets the placeholders", async (t) => {
  const warned = quiet(t);
  const tab = oauthTab(t);
  const listed = [];
  tab.vault.port.on('placeholders', (list) => {
    if (list.includes(PLACEHOLDER)) broke();
  });
  tab.vault.port.on('placeholders', (list) => listed.push(list));
  await tab.ready();
  assert.deepEqual(await tab.capabilities(), {
    v: 1,
    error: { code: 'ENOTCONN', message: 'Vault is unavailable' },
  });
  assert.deepEqual(
    tab.sent.map(({ op }) => op),
    ['list', 'placeholders', 'status', 'placeholders']
  );
  assert.deepEqual(listed.at(-1), [PLACEHOLDER]);
  assert.deepEqual(tab.vault.placeholders(), [PLACEHOLDER]);
  assert.deepEqual(warnings(warned), ['vault: the panel broke']);
});

test('with every vault placeholders subscriber healthy, a kernel OAuth op passes the scrub barrier and reaches the vault', async (t) => {
  const tab = oauthTab(t);
  const listed = [];
  tab.vault.port.on('placeholders', (list) => listed.push(list));
  await tab.ready();
  assert.deepEqual(await tab.capabilities(), { v: 1, capabilities: { kernelOAuth: 1 } });
  assert.deepEqual(
    tab.sent.map(({ op }) => op),
    ['list', 'placeholders', 'status', 'placeholders', 'sealed']
  );
  assert.deepEqual(listed.at(-1), [PLACEHOLDER]);
});

function messages(t) {
  const handlers = [];
  globalThis.addEventListener = (type, listener) => type === 'message' && handlers.push(listener);
  globalThis.removeEventListener = () => {};
  t.after(() => {
    delete globalThis.addEventListener;
    delete globalThis.removeEventListener;
  });
  const element = { dataset: {}, style: {}, addEventListener() {}, contentWindow: {} };
  const buttons = vaultButtons({
    document: { documentElement: { style: {} }, createElement: () => element },
    origin: ORIGIN,
    media: null,
  });
  return {
    frame: buttons.valueFrame('request-1'),
    deliver(data) {
      for (const handler of handlers)
        handler({ source: element.contentWindow, origin: ORIGIN, data });
    },
  };
}

test("a vault frame event subscriber that throws, registered before a healthy one, leaves the healthy one getting the frame's events", (t) => {
  const warned = quiet(t);
  const { frame, deliver } = messages(t);
  const heard = [];
  frame.listen(broke);
  frame.listen((event) => heard.push([event.event, event.width]));
  deliver({ type: 'slicc-vault', v: 1, event: 'size', width: 320, height: 48 });
  assert.deepEqual(heard, [['size', 320]]);
  assert.deepEqual(warnings(warned), ['vault: the panel broke']);
});

test("a secret ask's approvals and ended subscribers that throw, registered before healthy ones, leave the healthy ones hearing the ask come and go, and the vault's later status subscribers hearing the status", async (t) => {
  const warned = quiet(t);
  const tab = vaultTab(t);
  const asking = withSecrets({ list: () => [], on: () => () => {}, decide() {} }, tab.vault.port);
  const seen = [];
  const ended = [];
  const statuses = [];
  asking.port.on('approvals', (list) => {
    if (list.length) broke();
  });
  asking.port.on('approvals', (list) => seen.push(list.map((item) => item.id)));
  asking.port.on('ended', broke);
  asking.port.on('ended', (event) => ended.push(event));
  tab.vault.port.on('status', (status) => statuses.push(status?.waiting?.length ?? null));
  tab.load();
  const waiting = {
    kind: 'ask',
    id: 7,
    name: 'GITHUB_TOKEN',
    uid: 1000,
    requester: { kind: 'agent', name: 'cone' },
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  };
  tab.welcome({ locked: false, waiting: [waiting] });
  await eventually(() => assert.deepEqual(statuses, [null, 1]));
  tab.post({ v: 1, event: 'status', status: { locked: false, waiting: [] } });
  await eventually(() => assert.deepEqual(statuses, [null, 1, 0]));
  assert.deepEqual(seen, [[], ['7'], []]);
  assert.deepEqual(ended, [{ id: '7', reason: 'answered' }]);
  assert.deepEqual(warnings(warned), ['secrets: the panel broke']);
});

const secretAsk = (createdAt) => ({
  kind: 'ask',
  id: 7,
  name: 'INERT_NAME',
  uid: 1000,
  requester: { kind: 'agent', name: 'cone', where: 'cone' },
  createdAt,
  expiresAt: createdAt + 60_000,
});

const arriving = { ask: 'a secret ask', sudo: "bios's own sudo request" };
const named = { ask: 'the ask', sudo: 'the sudo request' };

for (const first of ['ask', 'sudo'])
  for (const gone of ['ask', 'sudo']) {
    const second = first === 'ask' ? 'sudo' : 'ask';
    const kept = gone === 'ask' ? 'sudo' : 'ask';
    test(`with ${arriving[first]} waiting and then ${arriving[second]}, the sudo request is listed first, and the program withdrawing ${named[gone]} ends only it, leaving ${named[kept]} listed and undecided`, async (t) => {
      const { approvals } = owner();
      const tab = vaultTab(t);
      const asking = withSecrets(approvals.port, tab.vault.port);
      const ended = [];
      asking.port.on('ended', (event) => ended.push(event));
      tab.load();
      tab.welcome({ locked: false, waiting: [] });
      const id = biosApprovalId('both');
      const leaving = new AbortController();
      const at = Date.now();
      let answer = null;
      const arrive = {
        sudo: (createdAt) => {
          answer = watched(
            approvals.approve(ask('both', { createdAt }), { signal: leaving.signal })
          );
        },
        ask: (createdAt) =>
          tab.post({
            v: 1,
            event: 'status',
            status: { locked: false, waiting: [secretAsk(createdAt)] },
          }),
      };
      const rows = { sudo: [id, 'sudo'], ask: ['7', 'secret'] };
      const listed = () => asking.port.list().map((item) => [item.id, item.kind]);
      arrive[first](at);
      await eventually(() => assert.deepEqual(listed(), [rows[first]]));
      arrive[second](at + 1000);
      await eventually(() => assert.deepEqual(listed(), [rows.sudo, rows.ask]));
      if (gone === 'sudo') leaving.abort();
      else {
        tab.post({ v: 1, event: 'cancelled', request: 7, state: 'withdrawn' });
        tab.post({ v: 1, event: 'status', status: { locked: false, waiting: [] } });
      }
      await eventually(() => assert.deepEqual(listed(), [rows[kept]]));
      const flushed = watched(tab.vault.call('list'));
      await eventually(() => assert.equal(flushed.state, 'resolved'));
      assert.deepEqual(tab.ops('cancel'), []);
      assert.deepEqual(ended, [{ id: rows[gone][0], reason: 'withdrawn' }]);
      assert.equal(
        row(approvals.port.history(), id).state,
        gone === 'sudo' ? 'withdrawn' : 'pending'
      );
      assert.deepEqual(
        answer,
        gone === 'sudo' ? { state: 'resolved', value: 'deny' } : { state: 'pending' }
      );
      assert.deepEqual(listed(), [rows[kept]]);
    });
  }

const EXTRA = '/etc/slicc/secrets-policy.toml';
const pausedFile = { path: EXTRA, sha256: null, accepted: true, absent: true, paused: true };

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
