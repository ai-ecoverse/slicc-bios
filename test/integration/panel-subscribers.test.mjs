import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signIn } from '../../src/seed/adobe.js';
import { Bridge } from '../../src/seed/bridge.js';
import { createBrowser, pageClient } from '../../src/seed/browser.js';
import { PROTECTED } from '../../src/seed/guard.js';
import { createLive } from '../../src/seed/live.js';
import { createFolders } from '../../src/seed/mounts.js';
import { createNotices, holdComposer, mirrorHold } from '../../src/seed/notices.js';
import { createPreviews, STOPPED, serveRequests } from '../../src/seed/serve.js';
import { snapshotStore } from '../../src/seed/snapshot.js';
import { installPrompts } from '../../src/seed/storage.js';
import { createSupport } from '../../src/seed/support.js';
import { createSwitches } from '../../src/seed/switches.js';
import { eventually } from './bios.mjs';
import { guardProtected, plainFrame, protectedOrigin, protocol } from './guard-state-fixture.mjs';

const broke = () => {
  throw new TypeError('the panel broke');
};
const warnings = (warned) => [...new Set(warned.mock.calls.map(({ arguments: [line] }) => line))];
const quiet = (t) => t.mock.method(console, 'warn', () => undefined);

function watched(promise) {
  const seen = { state: 'pending' };
  promise.then(
    (value) => Object.assign(seen, { state: 'resolved', value }),
    (error) => Object.assign(seen, { state: 'rejected', error: error?.message ?? error })
  );
  return seen;
}

const lone = () => ({ onmessage: null, postMessage() {} });

function memory(entries = {}) {
  const kept = new Map(Object.entries(entries));
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}

function manual() {
  const armed = [];
  return {
    setTimeout(fn) {
      armed.push(fn);
      return armed.length;
    },
    clearTimeout(handle) {
      armed[handle - 1] = null;
    },
  };
}

test('a notices subscriber that throws, registered before a healthy one, leaves show() saying the notice is shown, and the healthy one sees it come and go', (t) => {
  const warned = quiet(t);
  const notices = createNotices({ storage: memory() });
  const seen = [];
  notices.on('notices', broke);
  notices.on('notices', (list) => seen.push(list.map((notice) => notice.id)));
  assert.equal(notices.show({ id: 'storage', title: 'SLICC’s files may be cleared' }), true);
  notices.dismiss('storage');
  assert.deepEqual(seen, [['storage'], []]);
  assert.deepEqual(notices.list(), []);
  assert.deepEqual(warnings(warned), ['notices: the panel broke']);
});

test("a composer subscriber that throws in the owner's tab, registered before a healthy one, leaves the held line set and the healthy one hearing it", (t) => {
  const warned = quiet(t);
  const composer = holdComposer(null);
  const owner = [];
  composer.on(broke);
  composer.on((line) => owner.push(line));
  composer.hold('SLICC is starting its agent.');
  assert.equal(composer.held(), 'SLICC is starting its agent.');
  assert.deepEqual(owner, ['SLICC is starting its agent.']);
  assert.deepEqual(warnings(warned), ['composer: the panel broke']);
});

test("a composer subscriber that throws in a follower's mirror, registered before a healthy one, leaves the healthy one hearing the owner's held line", (t) => {
  const warned = quiet(t);
  const held = [];
  const mirror = mirrorHold(
    {
      on: (type, listener) => type === 'held' && held.push(listener),
      call: () => new Promise(() => {}),
    },
    { state: () => ({ skew: false }), on: () => () => {} }
  );
  const follower = [];
  mirror.on(broke);
  mirror.on((line) => follower.push(line));
  for (const listener of held) listener('SLICC is starting its agent.');
  assert.equal(mirror.held(), 'SLICC is starting its agent.');
  assert.deepEqual(follower, ['SLICC is starting its agent.']);
  assert.deepEqual(warnings(warned), ['composer: the panel broke']);
});

test('a switches subscriber that throws, registered before a healthy one, leaves a switch turned off, its capture stopped, and the healthy one hearing it', (t) => {
  const warned = quiet(t);
  const storage = memory();
  const switches = createSwitches({ storage, events: {} });
  const seen = [];
  let stopped = 0;
  switches.port.on('switches', broke);
  switches.port.on('switches', (list) => seen.push(list.map(({ key, on }) => [key, on])));
  const camera = switches.add({
    key: 'camera',
    label: 'Camera',
    off: () => {
      stopped += 1;
    },
  });
  switches.port.set('camera', false);
  assert.equal(camera.on(), false);
  assert.equal(stopped, 1);
  assert.deepEqual(JSON.parse(storage.getItem('slicc-os.switches')), { camera: false });
  assert.deepEqual(seen, [[['camera', true]], [['camera', false]]]);
  assert.deepEqual(warnings(warned), ['switches: the panel broke']);
});

function prompting(breaks) {
  const handlers = {};
  const prompts = installPrompts({
    addEventListener: (type, listener) => {
      handlers[type] = listener;
    },
  });
  const seen = [];
  prompts.on((what) => {
    if (what === breaks) broke();
  });
  prompts.on((what) => seen.push(what));
  return { handlers, prompts, seen };
}

test('an install prompt subscriber that throws when Chrome offers the install, registered before a healthy one, leaves the prompt offered and the healthy one hearing it', (t) => {
  const warned = quiet(t);
  const { handlers, prompts, seen } = prompting('prompt');
  handlers.beforeinstallprompt({ preventDefault() {} });
  assert.equal(prompts.offered(), true);
  assert.deepEqual(seen, ['prompt']);
  assert.deepEqual(warnings(warned), ['install: the panel broke']);
});

test('an install prompt subscriber that throws when seven is installed, registered before a healthy one, leaves the prompt gone and the healthy one hearing the install', (t) => {
  const warned = quiet(t);
  const { handlers, prompts, seen } = prompting('installed');
  handlers.beforeinstallprompt({ preventDefault() {} });
  handlers.appinstalled();
  assert.equal(prompts.offered(), false);
  assert.deepEqual(seen, ['prompt', 'installed']);
  assert.deepEqual(warnings(warned), ['install: the panel broke']);
});

test('support subscribers that throw, registered before healthy ones, leave sign-out resolving and the healthy ones hearing the signed-out status and the empty thread list', async (t) => {
  const warned = quiet(t);
  const support = createSupport({
    grant: async () => null,
    fetch: async () => {
      throw new Error('no support API here');
    },
    options: async () => ({}),
    schedule: () => 0,
    cancel() {},
    visible: () => true,
    watch() {},
  });
  const statuses = [];
  const threads = [];
  support.on('status', broke);
  support.on('status', (status) => statuses.push(status.state));
  support.on('threads', broke);
  support.on('threads', (list) => threads.push(list));
  await support.signOut();
  assert.deepEqual(statuses, ['signed-out']);
  assert.deepEqual(threads, [[]]);
  assert.deepEqual(warnings(warned), ['support: the panel broke']);
});

test('after a blocked sign-in window, Support is signed out and a second sign-in asks for a new window', async (t) => {
  let opens = 0;
  const unused = t.mock.fn(() =>
    assert.fail('a blocked window needs no options, channel or fetch')
  );
  const { grant } = signIn({
    origin: 'https://seven.sliccy.ai',
    base: async () => 'based',
    open: () => {
      opens += 1;
      return null;
    },
    listen: unused,
  });
  const support = createSupport({ grant, options: unused, fetch: unused, watch() {} });
  const states = [support.status().state];
  support.on('status', ({ state }) => {
    if (states.at(-1) !== state) states.push(state);
  });
  const blocked = {
    message:
      "The browser blocked the sign-in window. Try signing in again when SLICC's main tab is ready.",
  };
  const attempt = ['signing-in', 'signed-out'];

  await assert.rejects(support.signIn(), blocked);
  assert.equal(opens, 1);
  assert.deepEqual(states, ['signed-out', ...attempt]);
  assert.equal(support.status().state, 'signed-out');

  await assert.rejects(support.signIn(), blocked);
  assert.equal(opens, 2);
  assert.deepEqual(states, ['signed-out', ...attempt, ...attempt]);
  assert.equal(support.status().state, 'signed-out');
  assert.equal(unused.mock.callCount(), 0);
});

test('a folders subscriber that throws, registered before a healthy one, leaves an eject resolving and the healthy one hearing the new mounts', async (t) => {
  const warned = quiet(t);
  const table = [{ type: 'fsa', source: 'none', target: '/mnt/notes', options: {}, state: 'ok' }];
  const kernel = {
    connect: async () => ({}),
    mounts: async () => table.map((entry) => ({ ...entry })),
    async umount(target) {
      table.splice(
        table.findIndex((entry) => entry.target === target),
        1
      );
    },
  };
  const fs = {
    exists: async () => true,
    readdir: async () => [],
    stat: async () => null,
    watch: async () => {},
  };
  const folders = createFolders({
    storage: memory(),
    secret: false,
    persist: async () => false,
    mark() {},
    attach: async () => ({ fs }),
  });
  const interval = globalThis.setInterval;
  globalThis.setInterval = () => 0;
  let port;
  try {
    port = await folders.attach(kernel, { files: { on() {}, list: async () => [] } });
  } finally {
    globalThis.setInterval = interval;
  }
  const mounts = [];
  port.files.on('mounts', broke);
  port.files.on('mounts', (list) => mounts.push(list));
  await port.files.eject('/mnt/notes');
  assert.deepEqual(mounts, [[]]);
  assert.deepEqual(warnings(warned), ['folders: the panel broke']);
});

function cdpConnection() {
  const connection = {
    onmessage: null,
    sent: [],
    send(text) {
      const { id, method } = JSON.parse(text);
      connection.sent.push(method);
      queueMicrotask(() => connection.onmessage(JSON.stringify({ id, result: {} })));
    },
  };
  return connection;
}

test("a CDP event subscriber that throws, registered before a healthy one, leaves the healthy one hearing the browser's events", async (t) => {
  const warned = quiet(t);
  const connection = cdpConnection();
  const client = pageClient(async () => connection, manual());
  const heard = [];
  client.on(broke);
  client.on((message) => heard.push(message.method));
  await client.call('Page.enable');
  connection.onmessage(JSON.stringify({ method: 'Page.frameNavigated', params: {} }));
  assert.deepEqual(heard, ['Page.frameNavigated']);
  assert.deepEqual(warnings(warned), ['browser: the panel broke']);
});

test("a Browser panel subscriber that throws when seven closes a tab, registered before a healthy one, leaves the healthy one hearing the tab list and the panel's active tab", async (t) => {
  const warned = quiet(t);
  const connection = cdpConnection();
  const browser = createBrowser(
    {},
    {
      storage: memory({ 'slicc-os.browser.tabs': JSON.stringify({ 'tab-1': 'cone' }) }),
      own: 'https://protected.invalid',
      opener: async () => connection,
      clock: manual(),
    }
  );
  const seen = { tabs: [], active: [] };
  browser.port.on('tabs', broke);
  browser.port.on('tabs', (list) => seen.tabs.push(list));
  browser.port.on('active', (id) => seen.active.push(id));
  browser.port.close('tab-1');
  await eventually(() => assert.deepEqual(seen, { tabs: [[]], active: [null] }));
  assert.deepEqual(connection.sent, ['Target.closeTarget']);
  assert.deepEqual(warnings(warned), ['browser: the panel broke']);
});

test("a served preview's event subscriber that throws, registered before a healthy one, leaves the healthy one hearing a visitor connect and the agent's webhook still getting it", async (t) => {
  const warned = quiet(t);
  const delivered = [];
  const bridge = new Bridge({
    send: () => true,
    deliver: async (name) => {
      delivered.push(name);
      return { delivered: true };
    },
    timers: manual(),
    warn: () => {},
  });
  const preview = bridge.add({
    token: 'tok-1',
    url: 'https://preview.example/',
    webhook: 'serve-hook',
  });
  const heard = [];
  preview.on(broke);
  preview.on((record) => heard.push([record.event, record.connId]));
  bridge.control.connected({
    previewToken: 'tok-1',
    connId: 'conn-1',
    origin: 'https://visitor.example',
    userAgent: 'test',
  });
  await eventually(() =>
    assert.deepEqual(
      { heard, delivered },
      { heard: [['connected', 'conn-1']], delivered: ['serve-hook'] }
    )
  );
  assert.deepEqual(warnings(warned), ['serve: the panel broke']);
});

function previewsOf() {
  const stops = [];
  const dropped = [];
  const said = [];
  let minted = 0;
  const hub = {
    connect: async () => {},
    hostId: () => 'host-1',
    async mint() {
      minted += 1;
      return {
        status: 200,
        value: { previewToken: `tok-${minted}`, url: `https://preview.example/p/${minted}/` },
      };
    },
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
    warn: (line) => said.push(line),
    webhooks: {
      keep: async () => {},
      drop: async (name) => {
        dropped.push(name);
        throw new Error('the agent is gone');
      },
    },
  });
  return { previews, stops, dropped, said };
}

test("a served preview's end subscriber that throws, registered before a healthy one, leaves stop() returning true, the healthy one hearing why, and the preview revoked on the serve hub", async (t) => {
  const warned = quiet(t);
  const { previews, stops } = previewsOf();
  const preview = await previews.publish({ port: 8080 });
  const ended = [];
  preview.on(broke);
  preview.on((reason) => ended.push(reason));
  assert.equal(preview.stop(), true);
  assert.deepEqual(ended, [STOPPED]);
  await eventually(() => assert.deepEqual(stops, ['tok-1']));
  assert.deepEqual(previews.list(), []);
  assert.deepEqual(warnings(warned), ['serve: the panel broke']);
});

test('when previews are switched off, an end subscriber that throws on the first preview leaves every preview ended and revoked on the serve hub', async (t) => {
  const warned = quiet(t);
  const { previews, stops } = previewsOf();
  const first = await previews.publish({ port: 8080 });
  const second = await previews.publish({ port: 8081 });
  const ended = [];
  first.on(broke);
  second.on((reason) => ended.push(reason));
  previews.stopAll('public previews were switched off');
  assert.deepEqual(ended, ['public previews were switched off']);
  await eventually(() => assert.deepEqual(stops, ['tok-1', 'tok-2']));
  assert.deepEqual(previews.list(), []);
  assert.deepEqual(warnings(warned), ['serve: the panel broke']);
});

const unreadable = () => {
  throw {
    get message() {
      throw new Error('this message cannot be read');
    },
  };
};

test("a served preview's end subscriber that throws a value whose message can't be read, registered before a healthy one, leaves stop() returning true, the healthy one hearing why, and the preview revoked on the serve hub", async (t) => {
  const warned = quiet(t);
  const { previews, stops } = previewsOf();
  const preview = await previews.publish({ port: 8080 });
  const ended = [];
  preview.on(unreadable);
  preview.on((reason) => ended.push(reason));
  let stopped;
  try {
    stopped = preview.stop();
  } catch {
    stopped = 'stop() threw';
  }
  assert.equal(stopped, true);
  assert.deepEqual(ended, [STOPPED]);
  await eventually(() => assert.deepEqual(stops, ['tok-1']));
  assert.deepEqual(previews.list(), []);
  assert.deepEqual(warnings(warned), ['serve: a subscriber failed without a message']);
});

test("when the console throws while it logs a served preview's end subscriber failing, stop() still returns true, the healthy subscriber still hears why, and the preview is still revoked on the serve hub", async (t) => {
  const warned = t.mock.method(console, 'warn', () => {
    throw new Error('the console is gone');
  });
  const { previews, stops } = previewsOf();
  const preview = await previews.publish({ port: 8080 });
  const ended = [];
  preview.on(broke);
  preview.on((reason) => ended.push(reason));
  assert.equal(preview.stop(), true);
  assert.deepEqual(ended, [STOPPED]);
  await eventually(() => assert.deepEqual(stops, ['tok-1']));
  assert.deepEqual(warnings(warned), ['serve: the panel broke']);
});

test("a bridged preview whose CDP client throws when its visitor's tab goes still stops: stop() returns true, the preview is revoked on the serve hub, its webhook is dropped and its end subscriber hears why", async (t) => {
  const warned = quiet(t);
  const { previews, stops, dropped, said } = previewsOf();
  const preview = await previews.publish({ port: 8080, bridge: { maxTabs: 1, quiet: true } });
  previews.bridge.control.connected({
    previewToken: preview.previewToken,
    connId: 'conn-1',
    origin: 'https://visitor.example',
    userAgent: 'test',
  });
  const wire = previews.bridge.connection();
  wire.onmessage = (text) => {
    if (JSON.parse(text).method === 'Target.targetDestroyed')
      throw new TypeError('the CDP client broke');
  };
  wire.send(
    JSON.stringify({ id: 1, method: 'Target.setDiscoverTargets', params: { discover: true } })
  );
  const ended = [];
  preview.on((reason) => ended.push(reason));
  let stopped;
  try {
    stopped = preview.stop();
  } catch {
    stopped = 'stop() threw';
  }
  assert.equal(stopped, true);
  assert.deepEqual(ended, [STOPPED]);
  await eventually(() =>
    assert.deepEqual(
      { stops, dropped, said },
      {
        stops: ['tok-1'],
        dropped: [preview.webhook],
        said: [`serve: removing the webhook ${preview.webhook}: the agent is gone`],
      }
    )
  );
  assert.deepEqual(previews.list(), []);
  assert.deepEqual(warnings(warned), ['serve: the CDP client broke']);
});

test("a served preview stopped from its live chip, while a live subscriber throws when the chip goes, still ends the serving command's output and is revoked on the serve hub", async (t) => {
  const warned = quiet(t);
  const { previews, stops } = previewsOf();
  const live = createLive({ channel: lone(), tab: 'tab-1', events: {}, timers: manual() });
  let shown = false;
  live.port.on('items', (items) => {
    if (items.length) shown = true;
    else if (shown) broke();
  });
  const handlers = serveRequests({ previews: () => previews, on: () => true, live });
  const output = await handlers['serve.publish'](
    { options: { port: 8080 }, stamp: { uid: 0 } },
    { gesture: async () => {} }
  );
  const reader = output.getReader();
  const decoder = new TextDecoder();
  const first = await reader.read();
  assert.equal(JSON.parse(decoder.decode(first.value)).previewToken, 'tok-1');
  const [chip] = live.port.items();
  assert.equal(live.port.act(chip.id), true);
  const stopped = watched(reader.read());
  await eventually(() => assert.equal(stopped.state, 'resolved'));
  assert.deepEqual(JSON.parse(decoder.decode(stopped.value.value)), { stopped: STOPPED });
  const last = watched(reader.read());
  await eventually(() =>
    assert.deepEqual(last, { state: 'resolved', value: { done: true, value: undefined } })
  );
  await eventually(() => assert.deepEqual(stops, ['tok-1']));
  assert.deepEqual(warnings(warned), ['live: the panel broke']);
});

test("a Browser panel subscriber that throws when a program's first command after an attach marks the tab driven, an advisory update, leaves that command going out through the guarded connection, which still refuses a protected tab", async (t) => {
  const warned = quiet(t);
  const browser = createBrowser(
    {},
    {
      storage: memory(),
      own: protectedOrigin,
      opener: async () => cdpConnection(),
      clock: manual(),
    }
  );
  let heard = 0;
  browser.port.on('tabs', broke);
  browser.port.on('tabs', () => {
    heard += 1;
  });
  const w = protocol(t, (raw, own) => browser.observe(guardProtected(raw, own)));
  w.target('page');
  w.target('seven', 'page', {
    ...plainFrame('seven'),
    url: `${protectedOrigin}/os/`,
    securityOrigin: protectedOrigin,
  });
  const session = await w.attach('page');
  const enabled = await w.send('Page.enable', {}, session);
  assert.equal(enabled.error, undefined);
  assert.ok(
    w.sent.some((message) => message.method === 'Page.enable' && message.sessionId === session)
  );
  assert.ok(heard > 0);
  const refused = await w.send('Target.attachToTarget', { targetId: 'seven', flatten: true });
  assert.equal(refused.result, undefined);
  assert.equal(refused.error?.message, PROTECTED);
  assert.deepEqual(warnings(warned), ['browser: the panel broke']);
});
