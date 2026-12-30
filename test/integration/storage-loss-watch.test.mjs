import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forceCloseDatabase, IDBFactory } from 'fake-indexeddb';
import { watchStorage } from '../../src/seed/storage-loss.js';
import { eventually } from './bios.mjs';
import { bounded } from './full-storage-security-fixture.mjs';

const lost = () => new DOMException('Connection is lost', 'UnknownError');

function page({ win = { name: '' }, at = 0 } = {}) {
  const shown = [];
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    createElement: () =>
      Object.assign(new EventTarget(), {
        dataset: {},
        append(...parts) {
          this.parts = parts;
        },
      }),
    body: { prepend: (box) => shown.push(box) },
  });
  const idb = new IDBFactory();
  const connections = [];
  const seen = { reloads: 0, checks: 0, now: at, answer: async () => ({}) };
  const watching = watchStorage({
    root: {
      getDirectoryHandle: () => {
        seen.checks += 1;
        return seen.answer();
      },
    },
    reload: () => {
      seen.reloads += 1;
    },
    win,
    doc,
    idb: {
      open(name) {
        const opening = idb.open(name);
        opening.addEventListener('success', () => connections.push(opening.result));
        return opening;
      },
    },
    now: () => seen.now,
  });
  const connected = (count) =>
    eventually(() => assert.equal(connections.length, count, 'connections opened'));
  return Object.assign(seen, {
    ...watching,
    win,
    idb,
    shown,
    connected,
    connections,
    close: () => forceCloseDatabase(connections.at(-1)),
    show(state) {
      doc.visibilityState = state;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
    lose() {
      seen.answer = async () => {
        throw lost();
      };
    },
  });
}

const reloaded = (tab, count = 1) =>
  eventually(() => assert.equal(tab.reloads, count, 'reloads of the tab'));

test('a tab reloads by itself, once, when its connection closes and its storage is gone', async () => {
  const tab = page();
  await tab.connected(1);
  tab.lose();
  tab.close();
  tab.show('visible');
  await reloaded(tab);
  await eventually(() => assert.equal(tab.checks, 2));
  assert.equal(tab.reloads, 1);
  assert.equal(tab.shown.length, 0);
});

test('a tab that lost its storage while it was hidden reloads when it’s shown again', async () => {
  const tab = page();
  await tab.connected(1);
  tab.lose();
  tab.show('hidden');
  assert.equal(tab.checks, 0);
  tab.show('visible');
  await reloaded(tab);
});

for (const [why, answer] of [
  ['storage that works', async () => ({})],
  ['cleared site data', () => Promise.reject(new DOMException('gone', 'NotFoundError'))],
  ['another error', () => Promise.reject(new DOMException('busy', 'InvalidStateError'))],
]) {
  test(`a connection that closes with ${why} reloads nothing, and a later loss is still noticed`, async () => {
    const tab = page();
    await tab.connected(1);
    tab.answer = answer;
    tab.close();
    await tab.connected(2);
    assert.deepEqual([tab.checks, tab.reloads, tab.shown.length], [1, 0, 0]);
    tab.lose();
    tab.close();
    await reloaded(tab);
  });
}

test('storage that is slow to answer reloads nothing', async () => {
  const tab = page();
  await tab.connected(1);
  const slow = Promise.withResolvers();
  tab.answer = () => slow.promise;
  tab.close();
  await eventually(() => assert.equal(tab.checks, 1));
  assert.equal(tab.reloads, 0);
  slow.resolve({});
  await tab.connected(2);
  assert.equal(tab.reloads, 0);
});

test('the connection doesn’t keep anyone from deleting or upgrading the database', async () => {
  const tab = page();
  await tab.connected(1);
  const [{ name }] = tab.connections;
  const deleting = tab.idb.deleteDatabase(name);
  await bounded(
    new Promise((resolve) => deleting.addEventListener('success', resolve)),
    'the deletion of the database'
  );
  await tab.connected(2);
  assert.deepEqual([tab.checks, tab.reloads], [0, 0]);
});

test('a second loss within a minute offers Reload, and a later one reloads by itself', async (t) => {
  const win = { name: 'named by its opener' };
  const first = page({ win });
  await first.connected(1);
  first.lose();
  first.close();
  await reloaded(first);

  const second = page({ win, at: 1000 });
  assert.equal(win.name, 'named by its opener');
  await second.connected(1);
  second.lose();
  second.now += 59_000;
  second.close();
  await eventually(() => assert.equal(second.shown.length, 1));
  assert.equal(second.shown[0].dataset.refused, 'lost');
  second.show('visible');
  await eventually(() => assert.equal(second.checks, 2));
  assert.deepEqual([second.reloads, second.shown.length], [0, 1]);
  const went = [];
  globalThis.location = { hash: '#kept', replace: (url) => went.push(url) };
  t.after(() => delete globalThis.location);
  second.shown[0].parts.at(-1).dispatchEvent(new Event('click'));
  assert.equal(went.length, 1);
  assert.match(went[0], /#kept$/);
  assert.equal(await second.usable(), false);
  assert.equal(second.reloads, 1, 'another tab that starts still brings it back');

  const third = page({ win, at: 100_000 });
  await third.connected(1);
  third.lose();
  third.now += 60_000;
  third.close();
  await reloaded(third);
  assert.equal(third.shown.length, 0);
});

test('a tab that can’t open its connection checks its storage', async () => {
  const seen = [];
  const opening = new EventTarget();
  watchStorage({
    root: {
      getDirectoryHandle: async () => {
        throw lost();
      },
    },
    reload: () => seen.push('reload'),
    win: { name: '' },
    doc: new EventTarget(),
    idb: { open: () => opening },
  });
  opening.dispatchEvent(new Event('error'));
  await eventually(() => assert.deepEqual(seen, ['reload']));
});
