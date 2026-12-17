import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BACKOFF, createLeaders, LEADERS_KEY, readLeaders } from '../../src/seed/leaders.js';
import { createFolders, KEY, remember } from '../../src/seed/mounts.js';
import { TRAY_HUB_KEY } from '../../src/seed/tray.js';
import { protectInstalls } from '../../src/seed/update.js';
import { dropProtectedMounts } from '../../src/seed/users.js';
import {
  bounded,
  clock,
  DISCONNECT_UNSAVED,
  FORGET_UNSAVED,
  FORGOTTEN,
  GONE,
  JOIN,
  KEPT,
  leaderRecord,
  ORIGIN,
  quota,
  REFUSALS,
  refusal,
  rethrown,
  storage,
} from './full-storage-security-fixture.mjs';

const folder = (target) => ({ type: 'hostfs', source: `laptop${target}`, target, options: {} });

async function attached(kept, secret = false) {
  const table = [];
  const mounted = [];
  const kernel = {
    connect: async () => ({}),
    mounts: async () => table.map((entry) => ({ ...entry })),
    async mount(entry) {
      mounted.push(entry.target);
      table.push({ ...entry, state: 'ok' });
    },
  };
  const fs = {
    exists: async () => true,
    readdir: async () => [],
    stat: async () => null,
    watch: async () => {},
  };
  const folders = createFolders({
    storage: kept,
    timers: clock(),
    secret,
    persist: async () => false,
    mark() {},
    attach: async () => ({ fs }),
  });
  const port = await folders.attach(kernel, { files: { on() {}, list: async () => [] } });
  const events = [];
  port.files.on('mounts', (list) => events.push(list));
  return { folders, mounted, events };
}

const enforcing = (t) => {
  protectInstalls(true, true);
  t.after(() => protectInstalls(false));
};

const unlinkedError = () =>
  Object.assign(new Error('EACCES: unlinked'), { code: 'EACCES', unlinked: true });

const offline = () => Object.assign(new Error('ENOTCONN: offline'), { code: 'ENOTCONN' });

function leaders(kept, post, timers = clock()) {
  const posts = [];
  const forgets = [];
  const forgot = Promise.withResolvers();
  const following = createLeaders({
    storage: kept,
    post: (url, body) => {
      posts.push(url);
      return post(url, body);
    },
    name: 'seven on test',
    timers,
    now: timers.now,
    cert: async () => ({}),
    forget: async (hub) => {
      forgets.push(hub);
      forgot.resolve(hub);
    },
    newId: () => 'node-1',
  });
  return { following, posts, forgets, forgot: forgot.promise, timers };
}

const states = (following) => following.status().map(({ id, state }) => [id, state]);

for (const name of REFUSALS) {
  test(`a mounts list localStorage refuses with ${name} is removed, so no remembered folder is mounted again on the next boot`, () => {
    const kept = storage({ [KEY]: [folder('/mnt/old')] }, { set: [KEY], error: refusal(name) });
    assert.doesNotThrow(() => remember(kept, false, [], [folder('/mnt/new')]));
    assert.equal(kept.getItem(KEY), null);
    const stuck = storage(
      { [KEY]: [folder('/mnt/old')] },
      { set: [KEY], remove: [KEY], error: refusal(name) }
    );
    assert.doesNotThrow(() => remember(stuck, false, [], [folder('/mnt/new')]));
  });

  test(`under enforce, a mounts list whose rewrite without the protected folders is refused with ${name} is removed, and the notice still names them`, () => {
    const kept = storage(
      { [KEY]: [folder('/os/x'), folder('/mnt/a')] },
      { set: [KEY], error: refusal(name) }
    );
    const shown = [];
    const dropped = dropProtectedMounts({
      storage: kept,
      key: KEY,
      paths: ['/os'],
      notices: { show: (notice) => shown.push(notice.id) },
    });
    assert.deepEqual(
      dropped.map(({ target }) => target),
      ['/os/x']
    );
    assert.equal(kept.getItem(KEY), null);
    assert.deepEqual(shown, ['mounts-protected:/os/x']);
  });
}

for (const [what, error] of rethrown()) {
  test(`a mounts list write that throws ${what} is rethrown unchanged`, () => {
    const kept = storage({}, { set: [KEY], error: () => error });
    assert.throws(
      () => remember(kept, false, [], [folder('/mnt/new')]),
      (thrown) => thrown === error
    );
  });

  test(`a refused mounts list write whose removal throws ${what} rethrows that error unchanged`, () => {
    let calls = 0;
    const kept = storage(
      { [KEY]: [] },
      { set: [KEY], remove: [KEY], error: () => (calls++ === 0 ? quota() : error) }
    );
    assert.throws(
      () => remember(kept, false, [], [folder('/mnt/new')]),
      (thrown) => thrown === error
    );
  });

  test(`under enforce, a protected-folder rewrite that throws ${what} is rethrown unchanged`, () => {
    const kept = storage({ [KEY]: [folder('/os/x')] }, { set: [KEY], error: () => error });
    assert.throws(
      () =>
        dropProtectedMounts({ storage: kept, key: KEY, paths: ['/os'], notices: { show() {} } }),
      (thrown) => thrown === error
    );
  });
}

for (const name of REFUSALS) {
  test(`under enforce, with a mounts list localStorage refuses to change (${name}), a boot's restore mounts no protected folder from it, finishes, and still says what is mounted`, async (t) => {
    enforcing(t);
    const kept = storage(
      { [KEY]: [folder('/os/x'), folder('/opt/agent'), folder('/mnt/a')] },
      { set: [KEY], remove: [KEY], error: refusal(name) }
    );
    const { folders, mounted, events } = await attached(kept);
    await bounded(folders.restore(), 'the restore');
    assert.deepEqual(mounted, ['/mnt/a']);
    assert.deepEqual(events, [['/mnt/a']]);
  });

  test(`with users not enforced, a mounts list localStorage refuses to change (${name}) is restored in full, and the restore finishes`, async () => {
    const kept = storage(
      { [KEY]: [folder('/os/x'), folder('/mnt/a')] },
      { set: [KEY], remove: [KEY], error: refusal(name) }
    );
    const { folders, mounted, events } = await attached(kept);
    await bounded(folders.restore(), 'the restore');
    assert.deepEqual(mounted, ['/os/x', '/mnt/a']);
    assert.deepEqual(events, [['/os/x', '/mnt/a']]);
  });
}

test('under enforce, a restore skips malformed remembered folders one at a time and still mounts the rest', async (t) => {
  enforcing(t);
  const kept = storage({
    [KEY]: [{ type: 'hostfs', source: 'laptop/x' }, null, 'junk', 7, folder('/mnt/a')],
  });
  const { folders, mounted, events } = await attached(kept);
  await bounded(folders.restore(), 'the restore');
  assert.deepEqual(mounted, ['/mnt/a']);
  assert.deepEqual(events, [['/mnt/a']]);
});

test('in a profile that keeps no folder handles, a restore skips the remembered fsa folders and mounts the rest', async () => {
  const kept = storage({
    [KEY]: [{ type: 'fsa', source: 'none', target: '/mnt/picked', options: {} }, folder('/mnt/a')],
  });
  const { folders, mounted } = await attached(kept, true);
  await bounded(folders.restore(), 'the restore');
  assert.deepEqual(mounted, ['/mnt/a']);
});

for (const name of REFUSALS) {
  test(`a leader that unlinked this seven is dropped and not dialled again though its unlink mark is refused with ${name}, and a later open in the tab relinks with a fresh certificate`, async () => {
    const kept = storage({ [TRAY_HUB_KEY]: ORIGIN }, { set: [LEADERS_KEY], error: refusal(name) });
    const { following, posts, forgets, timers } = leaders(kept, async () => {
      throw unlinkedError();
    });
    await assert.rejects(bounded(following.open(JOIN, {}), 'the unlink'), {
      code: 'EACCES',
      message: 'that SLICC unlinked this one; run slicc again to link as a new device',
    });
    await timers.advance(BACKOFF.at(-1) * 2);
    assert.deepEqual(posts, [JOIN]);
    assert.deepEqual(following.status(), []);
    assert.deepEqual(readLeaders(kept), {});
    assert.deepEqual(forgets, []);
    await assert.rejects(bounded(following.open(JOIN, {}), 'the second open'), { code: 'EACCES' });
    assert.deepEqual(forgets, [ORIGIN]);
  });

  test(`a disconnect localStorage refuses with ${name} stops the leader's backoff in the tab and is reported as not saved`, async () => {
    const kept = storage(
      { [TRAY_HUB_KEY]: ORIGIN, [LEADERS_KEY]: leaderRecord },
      { set: [LEADERS_KEY], error: refusal(name) }
    );
    const { following, posts, timers } = leaders(kept, async () => {
      throw offline();
    });
    following.start();
    await bounded(timers.armed(BACKOFF[0]), 'the first backoff');
    await timers.advance(BACKOFF[0]);
    await bounded(timers.armed(BACKOFF[1]), 'the second backoff');
    assert.equal(posts.length, 2);
    await assert.rejects(following.disconnect(KEPT), { message: DISCONNECT_UNSAVED });
    await timers.advance(BACKOFF.at(-1) * 3);
    assert.equal(posts.length, 2);
    assert.deepEqual(states(following), [[KEPT, 'disconnected']]);
  });

  test(`a forget localStorage refuses with ${name} is reported as not saved, and a later open in the tab relinks with a fresh certificate`, async () => {
    const kept = storage(
      { [TRAY_HUB_KEY]: ORIGIN, [LEADERS_KEY]: leaderRecord },
      { set: [LEADERS_KEY], error: refusal(name) }
    );
    const { following, forgets, forgot } = leaders(kept, () => new Promise(() => {}));
    following.start();
    await assert.rejects(following.forget(KEPT), { message: FORGET_UNSAVED });
    assert.deepEqual(following.status(), []);
    void following.open(JOIN, {});
    assert.equal(await bounded(forgot, 'the relink that drops the old certificate'), ORIGIN);
    assert.deepEqual(forgets, [ORIGIN]);
  });
}

test('a disconnect and a forget localStorage keeps are saved: after a reload the disconnected leader is listed but not dialled, and the forgotten one is not followed', async () => {
  const kept = storage({
    [TRAY_HUB_KEY]: ORIGIN,
    [LEADERS_KEY]: {
      ...leaderRecord,
      [FORGOTTEN]: { hub: ORIGIN, url: GONE, name: 'SLICC on PC', at: 2 },
    },
  });
  const first = leaders(kept, () => new Promise(() => {}));
  first.following.start();
  await first.following.disconnect(KEPT);
  await first.following.forget(FORGOTTEN);
  const reloaded = leaders(kept, () => new Promise(() => {}));
  reloaded.following.start();
  await reloaded.timers.advance(BACKOFF.at(-1));
  assert.deepEqual(states(reloaded.following), [[KEPT, 'disconnected']]);
  assert.deepEqual(reloaded.posts, []);
});

for (const [what, error] of rethrown()) {
  test(`a leaders write that throws ${what} is rethrown unchanged`, async () => {
    const kept = storage(
      { [TRAY_HUB_KEY]: ORIGIN, [LEADERS_KEY]: leaderRecord },
      { set: [LEADERS_KEY], error: () => error }
    );
    const { following } = leaders(kept, () => new Promise(() => {}));
    following.start();
    await assert.rejects(following.disconnect(KEPT), (thrown) => thrown === error);
  });
}
