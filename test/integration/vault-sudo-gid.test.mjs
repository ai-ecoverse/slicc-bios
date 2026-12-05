import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSwitchboard, SWITCHBOARD_LOCK, TAB_LOCK } from '../../src/seed/switchboard.js';
import { joinSwitchboard } from '../../src/seed/tabs.js';
import { createVault, forgetSudoGid, nameSudoGid, SUDO_KEY } from '../../src/seed/vault.js';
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

const claims = (tab, gid) => tab.own(async () => ({}), { ...VERSIONS, sudoGid: gid });

const ownedBy = (board, tab) => eventually(() => assert.equal(board.owner()?.tab, tab));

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

const refusal = (name) => () => new DOMException(`localStorage refused (${name})`, name);

const AUTO = {
  list: { list: { secrets: [], mcp: [], refused: [], audit: [], auditMore: false } },
  placeholders: { placeholders: [], scrub: null },
};

function vaultTab(t, storage = memory()) {
  const loads = [];
  const pages = [];
  const requests = [];
  let port = null;
  const frame = {
    dataset: {},
    style: {},
    setAttribute() {},
    remove() {},
    addEventListener(type, listener) {
      if (type === 'load') loads.push(listener);
    },
    contentWindow: {
      postMessage(message, _origin, [given]) {
        if (message.role !== 'page') return;
        pages.push(message);
        port = given;
        given.onmessage = ({ data }) => {
          if (Object.hasOwn(AUTO, data.op))
            given.postMessage({ v: 1, id: data.id, op: data.op, ...AUTO[data.op] });
          else requests.push(data);
        };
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
    requests,
    load() {
      for (const listener of loads) listener();
    },
    welcome() {
      port.postMessage({ v: 1, op: 'welcome', status: { locked: false }, placeholders: [] });
    },
    answer(op, fields) {
      const asked = requests.find((request) => request.op === op);
      port.postMessage({ v: 1, id: asked.id, op, ...fields });
    },
    gids: () =>
      pages.map((message) => (Object.hasOwn(message, 'sudoGid') ? message.sudoGid : 'none')),
  };
}

async function following(t, storage) {
  const board = switchboard(t);
  const owner = await board.join('owner');
  claims(owner, 27);
  const follower = await board.join('follower');
  await ownedBy(follower, 'owner');
  const tab = vaultTab(t, storage);
  tab.load();
  return { board, owner, follower, tab };
}

function heldKernel() {
  const groups = Promise.withResolvers();
  return {
    groups,
    kernel: { users: { mode: 'enforce' }, groups: { list: () => groups.promise } },
  };
}

for (const name of REFUSALS) {
  test(`a follower's page hello never names a sudo gid: not a stale one in localStorage whose removal is refused with ${name}, not one an owner frame on the switchboard claims, and owner frames say no hello again`, async (t) => {
    const stuck = memory({ [SUDO_KEY]: '27' }, { remove: refusal(name) });
    assert.doesNotThrow(() => forgetSudoGid(stuck));
    assert.equal(stuck.getItem(SUDO_KEY), '27');
    const { board, follower, tab } = await following(t, stuck);
    assert.equal(follower.owner().versions.sudoGid, 27);
    assert.deepEqual(tab.gids(), ['none']);
    board.gone('owner');
    await ownedBy(follower, null);
    const second = await board.join('second');
    claims(second, 30);
    await ownedBy(follower, 'second');
    assert.deepEqual(tab.gids(), ['none']);
    tab.load();
    await tab.vault.reconnect();
    assert.deepEqual(tab.gids(), ['none', 'none', 'none']);
  });
}

for (const [groups, sent] of [
  [[{ name: 'sudo', gid: 31 }], 31],
  [[{ name: 'users', gid: 100 }], 'none'],
  [null, 'none'],
]) {
  const answer =
    groups === null
      ? 'its kernel failing to list its groups'
      : sent === 'none'
        ? 'none, its kernel having no sudo group'
        : `its kernel's ${sent}`;
  test(`a tab that takes over while its board still shows the old owner claiming 27 names no sudo gid in a page hello before its kernel answers, then ${answer}, and removes the stale key`, async (t) => {
    const storage = memory({ [SUDO_KEY]: '27' });
    const { follower, tab } = await following(t, storage);
    const { groups: held, kernel } = heldKernel();
    const naming = nameSudoGid(tab.vault, kernel, storage);
    tab.load();
    await tab.vault.reconnect();
    assert.deepEqual(follower.owner(), { tab: 'owner', versions: { ...VERSIONS, sudoGid: 27 } });
    assert.equal(storage.getItem(SUDO_KEY), '27');
    assert.deepEqual(tab.gids(), ['none', 'none', 'none']);
    if (groups === null) held.reject(new Error('the kernel has no groups yet'));
    else held.resolve(groups);
    await naming;
    await tab.vault.reconnect();
    const expected = sent === 'none' ? ['none'] : [31, 31];
    assert.deepEqual(tab.gids(), ['none', 'none', 'none', ...expected]);
    assert.equal(storage.getItem(SUDO_KEY), null);
  });
}

test("the owner names its kernel's gid in every later hello, naming it again says no hello, and a kernel without a sudo group names none", async (t) => {
  const tab = vaultTab(t);
  tab.load();
  await tab.vault.sudoGid(27);
  await tab.vault.sudoGid(27);
  await tab.vault.reconnect();
  await tab.vault.sudoGid('27');
  await tab.vault.reconnect();
  assert.deepEqual(tab.gids(), ['none', 27, 27, 'none', 'none']);
});

test("a follower's enter and put, already sent to the vault, are answered across owner frames that claim a sudo gid, on the same page port", async (t) => {
  const { board, follower, tab } = await following(t);
  tab.welcome();
  await eventually(() => assert.equal(tab.vault.port.availability(), 'ready'));
  const entered = tab.vault.port.enter({ name: 'DOCK_TOKEN' });
  const put = tab.vault.port.put('HARBOR_API_KEY', 'harbor-value-12345678');
  await eventually(() =>
    assert.deepEqual(
      tab.requests.map((request) => request.op),
      ['enter', 'put']
    )
  );
  board.gone('owner');
  await ownedBy(follower, null);
  const second = await board.join('second');
  claims(second, 30);
  await ownedBy(follower, 'second');
  tab.answer('enter', { request: 'req-dock' });
  tab.answer('put', {
    name: 'HARBOR_API_KEY',
    placeholder: 'fnox_proxy_000000000000000000000001',
    state: 'ready',
  });
  assert.deepEqual(await entered, { request: 'req-dock' });
  assert.deepEqual(await put, {
    name: 'HARBOR_API_KEY',
    placeholder: 'fnox_proxy_000000000000000000000001',
    state: 'ready',
  });
  assert.deepEqual(tab.gids(), ['none']);
  assert.equal(tab.vault.port.availability(), 'ready');
  assert.deepEqual(
    tab.requests.map((request) => request.op),
    ['enter', 'put']
  );
});
