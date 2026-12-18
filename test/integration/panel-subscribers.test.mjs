import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signIn } from '../../src/seed/adobe.js';
import { createFolders } from '../../src/seed/mounts.js';
import { createNotices, holdComposer, mirrorHold } from '../../src/seed/notices.js';
import { installPrompts } from '../../src/seed/storage.js';
import { createSupport } from '../../src/seed/support.js';
import { createSwitches } from '../../src/seed/switches.js';
import { broke, memory, quiet, warnings } from './panel-subscribers-fixture.mjs';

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
  const port = await folders.attach(kernel, { files: { on() {}, list: async () => [] } });
  const mounts = [];
  port.files.on('mounts', broke);
  port.files.on('mounts', (list) => mounts.push(list));
  await port.files.eject('/mnt/notes');
  assert.deepEqual(mounts, [[]]);
  assert.deepEqual(warnings(warned), ['folders: the panel broke']);
});
