import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSwitchboard, SWITCHBOARD_LOCK, TAB_LOCK } from '../../src/seed/switchboard.js';
import { joinSwitchboard } from '../../src/seed/tabs.js';
import {
  confirmedSudoGid,
  confirmingSudoGid,
  createVault,
  forgetSudoGid,
  SUDO_KEY,
} from '../../src/seed/vault.js';
import { eventually } from './bios.mjs';

const ORIGIN = 'https://vault.example.test';
const VERSIONS = { bios: '0123456789abcdef', agent: '7.40.0', run: 1 };
const REFUSALS = ['QuotaExceededError', 'SecurityError'];

function webLocks() {
  const queues = new Map();
  const next = (name) => {
    const queue = queues.get(name);
    queue.shift();
    queue[0]?.grant();
  };
  return {
    request(name, options, callback = options) {
      const queue = queues.get(name) ?? [];
      queues.set(name, queue);
      return new Promise((resolve, reject) => {
        const entry = {
          grant() {
            let released = false;
            entry.release = () => {
              if (released) return;
              released = true;
              next(name);
            };
            Promise.resolve()
              .then(() => callback({ name }))
              .then(resolve, reject)
              .finally(entry.release);
          },
        };
        queue.push(entry);
        if (queue.length === 1) entry.grant();
      });
    },
    release(name) {
      queues.get(name)?.[0]?.release();
    },
  };
}

function switchboard(t) {
  const locks = webLocks();
  void locks.request(SWITCHBOARD_LOCK, () => new Promise(() => {}));
  const board = createSwitchboard({ locks, every: () => 0 });
  const ports = [];
  const open = () => {
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    board.connect(port2);
    return port1;
  };
  t.after(() => {
    for (const port of ports) port.close();
  });
  return {
    join: (id) => joinSwitchboard({ open, locks, id, retry: 0 }),
    gone: (id) => locks.release(`${TAB_LOCK}${id}`),
  };
}

const owns = (tab, gid, run = 1) =>
  tab.own(async () => ({}), confirmingSudoGid({ ...VERSIONS, run }, gid));

const ownedBy = (board, tab) => eventually(() => assert.equal(board.owner()?.tab, tab));

function vaultTab(t, storage = memory()) {
  const loads = [];
  const pages = [];
  const frame = {
    dataset: {},
    style: {},
    setAttribute() {},
    remove() {},
    addEventListener(type, listener) {
      if (type === 'load') loads.push(listener);
    },
    contentWindow: {
      postMessage(message) {
        if (message.role === 'page') pages.push(message);
      },
    },
  };
  const document = {
    documentElement: { style: {} },
    body: { append() {} },
    createElement: () => frame,
  };
  const vault = createVault({
    origin: ORIGIN,
    document,
    storage,
    media: null,
    timers: { setTimeout: () => 0, clearTimeout() {} },
  });
  t.after(() => vault.close());
  return {
    vault,
    load() {
      for (const listener of loads) listener();
    },
    gids: () =>
      pages.map((message) => (Object.hasOwn(message, 'sudoGid') ? message.sudoGid : 'none')),
  };
}

function memory(entries = {}, { remove = null } = {}) {
  const kept = new Map(Object.entries(entries));
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem(key) {
      if (remove) throw remove();
      kept.delete(key);
    },
  };
}

async function following(t, { gid = 27, storage } = {}) {
  const board = switchboard(t);
  const owner = await board.join('owner');
  owns(owner, gid);
  const follower = await board.join('follower');
  await ownedBy(follower, 'owner');
  const tab = vaultTab(t, storage);
  await tab.vault.follow(follower);
  tab.load();
  return { board, owner, follower, tab };
}

test("a follower's page hello names the sudo gid only once the owner tab has confirmed it on the switchboard, and every later hello names it again", async (t) => {
  const board = switchboard(t);
  const owner = await board.join('owner');
  const follower = await board.join('follower');
  const tab = vaultTab(t);
  await tab.vault.follow(follower);
  tab.load();
  assert.deepEqual(tab.gids(), ['none']);
  owns(owner, 27);
  await eventually(() => assert.deepEqual(tab.gids(), ['none', 27]));
  await tab.vault.reconnect();
  assert.deepEqual(tab.gids(), ['none', 27, 27]);
});

test('a page hello sent before the tab follows the switchboard names no sudo gid, and following it says hello again with the gid its owner confirmed', async (t) => {
  const board = switchboard(t);
  const owner = await board.join('owner');
  owns(owner, 27);
  const follower = await board.join('follower');
  await ownedBy(follower, 'owner');
  const tab = vaultTab(t);
  tab.load();
  assert.deepEqual(tab.gids(), ['none']);
  await tab.vault.follow(follower);
  assert.deepEqual(tab.gids(), ['none', 27]);
});

for (const name of REFUSALS) {
  test(`a sudo gid an earlier owner left in localStorage, its removal refused with ${name}, is never named when the owner confirms none`, async (t) => {
    const stuck = memory(
      { [SUDO_KEY]: '27' },
      { remove: () => new DOMException(`localStorage refused (${name})`, name) }
    );
    assert.doesNotThrow(() => forgetSudoGid(stuck));
    assert.equal(stuck.getItem(SUDO_KEY), '27');
    const { tab } = await following(t, { gid: null, storage: stuck });
    await tab.vault.reconnect();
    assert.deepEqual(tab.gids(), ['none', 'none']);
  });
}

test('an owner frame whose sudoGid is no integer names no sudo group, nor does a frame of this tab or of no tab', async (t) => {
  const board = switchboard(t);
  const owner = await board.join('owner');
  owner.own(async () => ({}), { ...VERSIONS, sudoGid: '27' });
  const follower = await board.join('follower');
  await ownedBy(follower, 'owner');
  const tab = vaultTab(t);
  await tab.vault.follow(follower);
  tab.load();
  assert.equal(follower.owner()?.versions?.sudoGid, '27');
  assert.deepEqual(tab.gids(), ['none']);
  assert.equal(
    confirmedSudoGid({ tab: 'follower', versions: { sudoGid: 27 } }, 'follower'),
    undefined
  );
  assert.equal(confirmedSudoGid({ tab: null, versions: { sudoGid: 27 } }, 'follower'), undefined);
});

for (const next of [30, 27]) {
  test(`when the owner goes, a follower says hello again without its sudo gid, and names the next owner's gid (${next}) only once that owner confirms it`, async (t) => {
    const { board, tab, follower } = await following(t);
    assert.deepEqual(tab.gids(), [27]);
    board.gone('owner');
    await eventually(() => assert.deepEqual(tab.gids(), [27, 'none']));
    assert.equal(follower.owner()?.tab, null);
    const second = await board.join('second');
    await ownedBy(second, null);
    assert.deepEqual(tab.gids(), [27, 'none']);
    owns(second, next);
    await eventually(() => assert.deepEqual(tab.gids(), [27, 'none', next]));
  });
}

for (const [live, sent] of [
  [31, 31],
  [undefined, 'none'],
]) {
  test(`the tab that takes over names no sudo gid from the start of own(), before the switchboard says the owner went, then ${sent === 'none' ? 'none, its kernel having no sudo group' : `its kernel's ${live}`}, whatever the switchboard says`, async (t) => {
    const { board, tab, follower } = await following(t);
    await tab.vault.sudoGid(undefined);
    assert.equal(follower.owner()?.tab, 'owner');
    assert.deepEqual(tab.gids(), [27, 'none']);
    board.gone('owner');
    await ownedBy(follower, null);
    await tab.vault.sudoGid(live);
    owns(follower, live);
    await ownedBy(follower, 'follower');
    await tab.vault.reconnect();
    const expected = sent === 'none' ? [27, 'none', 'none'] : [27, 'none', 31, 31];
    assert.deepEqual(tab.gids(), expected);
  });
}

test('a new owner frame from the same owner tab, as when it announces its agent, says no hello again', async (t) => {
  const { owner, tab, follower } = await following(t);
  owns(owner, 27, 2);
  await eventually(() => assert.equal(follower.owner()?.versions?.run, 2));
  assert.deepEqual(tab.gids(), [27]);
});

test("the owner's versions carry the gid its kernel reported, the rest unchanged, and none once its kernel has no sudo group", () => {
  const confirmed = confirmingSudoGid(VERSIONS, 27);
  assert.deepEqual(confirmed, { ...VERSIONS, sudoGid: 27 });
  assert.deepEqual(confirmingSudoGid(confirmed, 30), { ...VERSIONS, sudoGid: 30 });
  assert.deepEqual(confirmingSudoGid(confirmed, undefined), VERSIONS);
  assert.deepEqual(VERSIONS, { bios: '0123456789abcdef', agent: '7.40.0', run: 1 });
});

test('a closed vault no longer follows the switchboard', async (t) => {
  const { board, tab, follower } = await following(t);
  tab.vault.close();
  board.gone('owner');
  await ownedBy(follower, null);
  assert.deepEqual(tab.gids(), [27]);
});
