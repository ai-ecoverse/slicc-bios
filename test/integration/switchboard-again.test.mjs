import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createSwitchboard, SWITCHBOARD_LOCK } from '../../src/seed/switchboard.js';
import { joinSwitchboard } from '../../src/seed/tabs.js';
import { eventually } from './bios.mjs';
import { bounded } from './full-storage-security-fixture.mjs';

const VERSIONS = { bios: '0123456789abcdef', agent: '10.18.0', run: 1 };

const kept = [];
after(() => {
  for (const port of kept) port.close();
});

function channel() {
  const { port1, port2 } = new MessageChannel();
  kept.push(port1, port2);
  return [port1, port2];
}

const apart = (scope) => ({
  request: (name, ...rest) => navigator.locks.request(`${scope} ${name}`, ...rest),
});

function muted(port) {
  const heard = new EventTarget();
  port.addEventListener('message', ({ data, ports }) =>
    heard.dispatchEvent(Object.assign(new Event('message'), { data, ports }))
  );
  return Object.assign(heard, { start: () => port.start(), postMessage() {}, close() {} });
}

function setting(name) {
  const locks = apart(name);
  const board = createSwitchboard({ locks, every: () => 0 });
  void locks.request(SWITCHBOARD_LOCK, () => new Promise(() => {}));
  const opened = [];
  const join = (id, connect = (port) => board.connect(port), again = 20) =>
    bounded(
      joinSwitchboard({
        locks,
        id,
        again,
        retry: 20,
        open: () => {
          const [near, far] = channel();
          opened.push(far);
          connect(far, opened.length);
          return near;
        },
      }),
      `${id} to join`
    );
  return { board, join, opened };
}

async function works({ board, join }, tab) {
  assert.deepEqual(
    board.state().tabs.map(({ id }) => id),
    [tab.id],
    'the switchboard counts the tab once'
  );
  const other = await join('other', undefined, 60000);
  other.own(async () => ({ kernel: channel()[0] }), VERSIONS);
  await eventually(() => assert.equal(tab.owner().tab, 'other'));
  assert.ok((await bounded(tab.ports(['kernel']), 'a port for the tab')).kernel);
}

for (const [name, first] of [
  ['its first port is dead', () => {}],
  ['the answer on its first port is lost', (port, board) => board.connect(muted(port))],
]) {
  test(`a tab asks the switchboard again and joins it when ${name}`, async () => {
    const given = setting(name);
    const tab = await given.join('tab', (port, count) =>
      count === 1 ? first(port, given.board) : given.board.connect(port)
    );
    assert.ok(given.opened.length >= 2, `ports opened: ${given.opened.length}`);
    await works(given, tab);
  });
}

test('a tab that asked a slow switchboard several times joins it once, and stops asking', async () => {
  const given = setting('slow');
  const waiting = [];
  const joining = given.join('tab', (port) => waiting.push(port));
  await eventually(() => assert.ok(waiting.length >= 3, `ports opened: ${waiting.length}`));
  for (const port of waiting) given.board.connect(port);
  const tab = await joining;
  const count = given.opened.length;
  await works(given, tab);
  assert.equal(given.opened.length, count + 1, 'only the other tab opened a port since');
});

test('a tab that asked the slow switchboard of an older SLICC several times stays on the port that was welcomed', async () => {
  const given = setting('older');
  const waiting = [];
  const joining = given.join('tab', (port) => waiting.push(port));
  await eventually(() => assert.ok(waiting.length >= 3, `ports opened: ${waiting.length}`));
  const [welcomed, ...refused] = waiting;
  for (const port of refused) port.postMessage({ v: 1, refused: 'tab' });
  await new Promise((resolve) => setImmediate(resolve));
  given.board.connect(welcomed);
  await works(given, await joining);
});

test('a second tab with the id of a tab that has joined is still refused', async () => {
  const given = setting('taken');
  const tab = await given.join('tab');
  await eventually(() => assert.equal(given.board.state().tabs.length, 1));
  tab.show(false);
  await eventually(() => assert.equal(given.board.state().tabs[0].visible, false));
  const [near, far] = channel();
  given.board.connect(far);
  const answer = new Promise((resolve) =>
    near.addEventListener('message', ({ data }) => resolve(data), { once: true })
  );
  near.start();
  near.postMessage({ v: 1, hello: { tab: 'tab', visible: true, versions: null } });
  assert.deepEqual(await bounded(answer, 'an answer'), { v: 1, refused: 'tab' });
  await works(given, tab);
});

test('a tab that the switchboard refuses for its version fails at once, and stops asking', async () => {
  const given = setting('version');
  await assert.rejects(
    given.join('tab', (port) => port.postMessage({ v: 1, refused: 'version', want: 2 })),
    /the switchboard refused this tab: version/
  );
  assert.equal(given.opened.length, 1);
});

test('a tab that has joined asks again when the switchboard it moves to doesn’t answer at first', async () => {
  const locks = apart('moves');
  const held = Promise.withResolvers();
  void locks.request(SWITCHBOARD_LOCK, () => held.promise);
  const boards = [0, 1].map(() => createSwitchboard({ locks, every: () => 0 }));
  let opened = 0;
  const tab = await bounded(
    joinSwitchboard({
      locks,
      id: 'tab',
      again: 20,
      open: () => {
        const [near, far] = channel();
        opened += 1;
        if (opened !== 2) boards[opened === 1 ? 0 : 1].connect(far);
        return near;
      },
    }),
    'the tab to join'
  );
  tab.own(async () => ({ kernel: null }), VERSIONS);
  await eventually(() => assert.equal(tab.owner().tab, 'tab'));
  void locks.request(SWITCHBOARD_LOCK, () => new Promise(() => {}));
  held.resolve();
  await eventually(() => assert.equal(boards[1].state().owner, 'tab'));
  assert.equal(boards[1].state().tabs.length, 1);
});
