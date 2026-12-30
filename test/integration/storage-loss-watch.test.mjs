import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forceCloseDatabase, IDBFactory } from 'fake-indexeddb';
import { watchStorage } from '../../src/seed/storage-loss.js';
import { followKernel } from '../../src/seed/tabs.js';
import { eventually } from './bios.mjs';
import { bounded } from './full-storage-security-fixture.mjs';

const lost = () => new DOMException('Connection is lost', 'UnknownError');
const stale = () => new DOMException('The object is in an invalid state.', 'InvalidStateError');

const works = async () => ({ getDirectoryHandle: async () => ({}) });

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
        remove() {
          shown.splice(shown.indexOf(this), 1);
        },
      }),
    body: { prepend: (box) => shown.push(box) },
  });
  const idb = new IDBFactory();
  const connections = [];
  const seen = { went: [], checks: 0, looks: 0, now: at, answer: async () => ({}), fresh: works };
  win.location = { reload: () => seen.went.push('/os/') };
  win.navigator = {
    storage: {
      getDirectory: () => {
        seen.looks += 1;
        return seen.fresh();
      },
    },
  };
  const watching = watchStorage({
    root: {
      getDirectoryHandle: () => {
        seen.checks += 1;
        return seen.answer();
      },
    },
    install: () => seen.went.push('/'),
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
    pause: 1,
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
      const before = seen.looks;
      seen.answer = async () => {
        throw seen.looks > before ? stale() : lost();
      };
    },
  });
}

const reloaded = (tab, to = '/os/') =>
  eventually(() => assert.deepEqual(tab.went, [to], 'where the tab reloaded to'));

test('a tab reloads by itself, once, when its connection closes and its storage is gone', async () => {
  const tab = page();
  await tab.connected(1);
  tab.lose();
  tab.close();
  tab.show('visible');
  await reloaded(tab);
  await eventually(() => assert.equal(tab.checks, 2));
  assert.equal(tab.went.length, 1);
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
  ['another error', () => Promise.reject(new DOMException('busy', 'NoModificationAllowedError'))],
]) {
  test(`a connection that closes with ${why} reloads nothing, and a later loss is still noticed`, async () => {
    const tab = page();
    await tab.connected(1);
    tab.answer = answer;
    tab.close();
    await tab.connected(2);
    assert.deepEqual([tab.checks, tab.went.length, tab.shown.length], [1, 0, 0]);
    tab.lose();
    tab.close();
    await reloaded(tab);
  });
}

const away = () => Promise.reject(lost());

for (const [how, fresh] of [
  ['fails', away],
  ['hangs', () => new Promise(() => {})],
  ['opens but can’t be read', async () => ({ getDirectoryHandle: away })],
]) {
  test(`a tab that was cut off waits while new storage ${how}, then offers Reload, and reloads once it’s shown and storage answers`, async () => {
    const tab = page();
    await tab.connected(1);
    tab.lose();
    tab.fresh = fresh;
    tab.close();
    await eventually(() => assert.equal(tab.shown.length, 1));
    assert.deepEqual([tab.looks, tab.went.length], [40, 0]);
    assert.equal(tab.shown[0].dataset.refused, 'lost');
    assert.equal(tab.win.name, '', 'no reload is noted');
    assert.equal(await tab.usable(), false);
    await eventually(() => assert.equal(tab.looks, 80));
    await eventually(() => assert.equal(tab.shown.length, 1));
    tab.fresh = works;
    tab.show('visible');
    await reloaded(tab);
  });
}

for (const [when, notice] of [
  ['its connection closes', (tab) => tab.close()],
  ['it’s shown again', (tab) => tab.show('visible')],
]) {
  test(`a tab stops its kernel and reloads when ${when} and the page has asked for new storage since the loss`, async () => {
    const tab = page();
    await tab.connected(1);
    let stops = 0;
    tab.runs({
      terminate: () => {
        stops += 1;
      },
    });
    tab.lose();
    await tab.win.navigator.storage.getDirectory();
    await assert.rejects(tab.answer(), { name: 'InvalidStateError' });
    notice(tab);
    await reloaded(tab);
    assert.equal(stops, 1);
  });

  test(`a tab reloads when ${when} and the browser has emptied its storage, through the start page that installs SLICC again`, async () => {
    const tab = page();
    await tab.connected(1);
    const emptied = () => Promise.reject(new DOMException('gone', 'NotFoundError'));
    tab.answer = emptied;
    tab.fresh = async () => ({ getDirectoryHandle: emptied });
    notice(tab);
    await reloaded(tab, '/');
    assert.equal(tab.shown.length, 0);
  });
}

test('a tab that is shown while it waits for its storage gets the whole wait again', async () => {
  const tab = page();
  await tab.connected(1);
  tab.lose();
  tab.fresh = () => {
    if (tab.looks === 40) tab.show('visible');
    return tab.looks < 60 ? away() : works();
  };
  tab.close();
  await reloaded(tab);
  assert.deepEqual([tab.looks, tab.shown.length], [60, 0]);
});

test('a tab that was cut off reloads as soon as new storage answers, even if SLICC’s files were cleared', async () => {
  const tab = page();
  await tab.connected(1);
  tab.lose();
  const cleared = () => Promise.reject(new DOMException('gone', 'NotFoundError'));
  tab.fresh = () => (tab.looks < 3 ? away() : { getDirectoryHandle: cleared });
  tab.close();
  await reloaded(tab, '/');
  assert.deepEqual([tab.looks, tab.shown.length], [3, 0]);
});

for (const [when, notice] of [
  ['its connection closes', (tab) => tab.close()],
  ['it’s shown again', (tab) => tab.show('visible')],
  ['it would join a new switchboard or take over', (tab) => tab.usable()],
]) {
  test(`when ${when}, a tab stops its kernel only if its storage is lost, and before it looks at the new storage`, async () => {
    const tab = page();
    await tab.connected(1);
    const events = [];
    const kernel = { terminate: () => events.push('stopped') };
    assert.equal(tab.runs(kernel), kernel);
    await notice(tab);
    await eventually(() => assert.equal(tab.checks, 1));
    if (when.startsWith('its')) await tab.connected(2);
    assert.deepEqual(events, []);
    tab.lose();
    tab.fresh = () => {
      events.push('looked');
      return away();
    };
    await notice(tab);
    await eventually(() => assert.equal(tab.shown.length, 1));
    assert.deepEqual(events.slice(0, 2), ['stopped', 'looked']);
    assert.equal(events.filter((event) => event === 'stopped').length, 1);
    assert.equal(tab.runs(kernel), null, 'a kernel that starts after the loss');
    assert.equal(events.at(-1), 'stopped');
  });
}

test('a terminal stays open when its tab stops the kernel, so it’s there again after the reload', async () => {
  const tab = page();
  await tab.connected(1);
  const ended = Promise.withResolvers();
  let running = true;
  tab.runs({
    terminate() {
      running = false;
      ended.reject(Object.assign(new Error('gone'), { name: 'KernelGoneError' }));
    },
  });
  let asked = 0;
  const shown = [];
  const facade = followKernel({
    port: tab.unlessLost(async () => {
      asked += 1;
      if (!running) throw new Error('slicc-kernel terminated');
      return {};
    }),
    attach: async () => ({
      closed: new Promise(() => {}),
      openTerminal: async () => ({ exited: ended.promise, write() {}, resize() {}, close() {} }),
    }),
  });
  const terminal = await facade.openTerminal(['bash'], {
    cols: 80,
    rows: 24,
    onData: (bytes) => shown.push(new TextDecoder().decode(bytes)),
  });
  let exited = false;
  void terminal.exited.then(() => {
    exited = true;
  });
  tab.lose();
  tab.close();
  await reloaded(tab);
  await eventually(() => assert.equal(shown.length, 1, 'what the terminal says'));
  assert.doesNotMatch(shown[0], /terminated/);
  assert.deepEqual([exited, asked], [false, 1]);
});

test('a port that fails is an error while the storage works, and waits once it’s lost', async () => {
  const tab = page();
  await tab.connected(1);
  const failing = Promise.withResolvers();
  await assert.rejects(tab.unlessLost(() => Promise.reject(new Error('no port')))(), /no port/);
  let settled = false;
  void tab
    .unlessLost(() => failing.promise)()
    .finally(() => {
      settled = true;
    });
  tab.lose();
  tab.close();
  await reloaded(tab);
  failing.reject(new Error('slicc-kernel terminated'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
});

test('a kernel that fails to stop doesn’t keep the tab from reloading', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const tab = page();
  await tab.connected(1);
  tab.runs({
    terminate() {
      throw new Error('stuck');
    },
  });
  tab.lose();
  tab.close();
  await reloaded(tab);
});

test('storage that is slow to answer reloads nothing', async () => {
  const tab = page();
  await tab.connected(1);
  const slow = Promise.withResolvers();
  tab.answer = () => slow.promise;
  tab.close();
  await eventually(() => assert.equal(tab.checks, 1));
  assert.equal(tab.went.length, 0);
  slow.resolve({});
  await tab.connected(2);
  assert.equal(tab.went.length, 0);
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
  assert.deepEqual([tab.checks, tab.went.length], [0, 0]);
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
  assert.deepEqual([second.went.length, second.shown.length], [0, 1]);
  const went = [];
  globalThis.location = { hash: '#kept', replace: (url) => went.push(url) };
  t.after(() => delete globalThis.location);
  second.shown[0].parts.at(-1).dispatchEvent(new Event('click'));
  assert.equal(went.length, 1);
  assert.match(went[0], /#kept$/);
  assert.equal(await second.usable(), false);
  await reloaded(second);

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
    install: () => seen.push('install'),
    win: {
      name: '',
      location: { reload: () => seen.push('reload') },
      navigator: { storage: { getDirectory: works } },
    },
    doc: new EventTarget(),
    idb: { open: () => opening },
  });
  opening.dispatchEvent(new Event('error'));
  await eventually(() => assert.deepEqual(seen, ['reload']));
});
