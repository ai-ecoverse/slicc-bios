import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeFrame } from '../../node_modules/@ai-ecoverse/slicc-agent/dist/link.js';
import * as agent from '../../node_modules/@ai-ecoverse/slicc-agent/dist/page.js';
import { helloOf } from '../../node_modules/@ai-ecoverse/slicc-agent/dist/services.js';
import { SEAT } from '../../node_modules/@ai-ecoverse/slicc-agent/dist/wire.js';
import { followGuest } from '../../src/seed/agent.js';
import { memory } from './access-subscribers-fixture.mjs';
import { eventually } from './bios.mjs';

const url = 'https://hub.example/join/g1';
const kept = { hub: 'https://hub.example', url };
const element = () => ({ dataset: {}, append() {}, replaceChildren() {} });
Object.assign(globalThis, {
  location: new URL('https://lease-pilot.sliccy.ai/os/join.html'),
  addEventListener() {},
  document: { body: element(), createElement: element },
});
const {
  CONNECTING,
  joinSeat,
  LATE_MS,
  LOST,
  PAUSES,
  REFUSED,
  SEAT_KEY,
  seatPage,
  TRYING,
  WAITING,
} = await import('../../src/seed/join.js');

function clock() {
  const armed = new Map();
  let made = 0;
  return {
    armed,
    setTimeout(run, ms) {
      made += 1;
      armed.set(made, { run, ms });
      return made;
    },
    clearTimeout: (id) => armed.delete(id),
    delays: () => [...armed.values()].map(({ ms }) => ms),
    pass(ms) {
      const [id, { run }] = [...armed].find(([, timer]) => timer.ms === ms);
      armed.delete(id);
      run();
    },
  };
}

const HELLO = encodeFrame({ hello: { ...helloOf(), server: 'owner' } });

function answers(frames, end = null) {
  const left = [...frames];
  return {
    async read() {
      if (left.length) return left.shift();
      if (end) throw end;
      return null;
    },
    async write() {},
    async closeWrite() {},
  };
}

const cut = () =>
  Object.assign(new Error('ECONNRESET: the connection failed'), { code: 'ECONNRESET' });
const during = () => answers([HELLO], cut());
const before = () => answers([], cut());
const refusing = () => answers([encodeFrame({ close: true, reason: SEAT })]);
const held = () => Promise.reject(Object.assign(new Error('EHELD'), { code: 'EHELD' }));

function guest({ open = during, connect, up = true, ...options } = {}) {
  const timers = clock();
  const storage = memory({ [SEAT_KEY]: url });
  const seen = { said: [], opened: 0, left: 0, woken: 0, shown: [] };
  const changed = new Set();
  let session = up ? {} : null;
  const following = () => ({
    status: () => ({ link: session ? 'connected' : 'reconnecting' }),
    session: () => session,
    open: async () => {
      seen.opened += 1;
      return open();
    },
    on: (listener) => changed.add(listener),
    start() {},
    wake() {
      seen.woken += 1;
    },
    async leave() {
      seen.left += 1;
    },
  });
  let again;
  const joined = joinSeat({
    kept,
    storage,
    timers,
    following,
    show: (model) => seen.shown.push(model),
    say: (text, offered = false) => seen.said.push([text, offered]),
    onAgain: (run) => {
      again = run;
    },
    connect: connect ?? ((opening) => followGuest(opening, { load: async () => agent })),
    create: async (made) => made,
    ...options,
  });
  const says = (text, offered = false) =>
    eventually(() => assert.deepEqual(seen.said.at(-1), [text, offered]));
  return {
    ...joined,
    again,
    says,
    seen,
    timers,
    link: () => storage.getItem(SEAT_KEY),
    linked(now) {
      session = now ? {} : null;
      for (const listener of changed) listener();
    },
  };
}

for (const [when, open] of [
  ['before the owner answers', before],
  ['after the owner’s hello', during],
])
  test(`a connection cut ${when} keeps the guest’s link: the page says it tries again, with longer pauses, ends with Try again, which starts over`, async () => {
    const { again, link, says, seen, timers } = guest({ open });
    assert.deepEqual(seen.said[0], [CONNECTING, false]);
    for (const pause of PAUSES) {
      await eventually(() => assert.deepEqual(timers.delays(), [pause]));
      assert.deepEqual(seen.said.at(-1), [TRYING, true]);
      timers.pass(pause);
    }
    await says(LOST, true);
    assert.deepEqual(timers.delays(), []);
    assert.equal(seen.opened, PAUSES.length + 1);
    assert.equal(link(), url);
    assert.equal(seen.left, 0);

    again();
    assert.deepEqual(seen.said.at(-1), [CONNECTING, false]);
    await eventually(() => assert.deepEqual(timers.delays(), [PAUSES[0]]));
    assert.equal(seen.opened, PAUSES.length + 2);
    assert.equal(seen.woken, 1);
  });

test('a link the owner refuses is forgotten and offers no Try again', async () => {
  const { link, says, seen, timers } = guest({ open: refusing });
  await says(REFUSED);
  assert.equal(link(), null);
  assert.deepEqual([seen.left, seen.opened, timers.delays()], [1, 1, []]);
});

test('a guest who waits for the owner is asked for every 2 s without an end', async () => {
  const { says, seen, timers } = guest({ open: held });
  for (let i = 1; i <= PAUSES.length + 2; i += 1) {
    await eventually(() => assert.deepEqual([seen.opened, timers.delays()], [i, [2000]]));
    await says(WAITING);
    timers.pass(2000);
  }
});

test('while the owner’s SLICC is away the page says so after 30 s, and joins by itself when it is back, also after it had stopped trying', async () => {
  const ended = Promise.withResolvers();
  const connection = { closed: ended.promise, close: async () => {} };
  let works = false;
  const connect = async () => {
    if (!works) throw Object.assign(new Error('away'), { code: 'EHOSTUNREACH' });
    return connection;
  };
  const { again, link, linked, says, seen, timers } = guest({ connect, up: false });
  assert.deepEqual(seen.said.at(-1), [CONNECTING, false]);
  timers.pass(LATE_MS);
  assert.deepEqual(seen.said.at(-1), [TRYING, true]);
  linked(true);
  for (const pause of PAUSES.slice(1)) {
    await eventually(() => assert.deepEqual(timers.delays(), [pause]));
    linked(true);
    timers.pass(pause);
  }
  await says(LOST, true);
  linked(true);
  assert.deepEqual(seen.said.at(-1), [LOST, true]);
  linked(false);
  assert.deepEqual(seen.said.at(-1), [TRYING, true]);
  works = true;
  linked(true);
  await eventually(() => assert.equal(seen.shown.at(-1), connection));
  assert.deepEqual(timers.delays(), []);
  again();
  assert.equal(seen.woken, 0);
  ended.resolve();
  await says(CONNECTING);
  assert.deepEqual(timers.delays(), [2000]);
  assert.equal(link(), url);
});

test('Try again asks the tray hub at once instead of waiting out the pause it gave', async () => {
  let asked = 0;
  const { again, follow, timers } = guest({
    following: undefined,
    post: async () => {
      asked += 1;
      return { value: { result: { action: 'wait', retryAfterMs: 20_000 } } };
    },
  });
  await eventually(() => assert.deepEqual(timers.delays().sort(), [20_000, LATE_MS]));
  assert.equal(asked, 1);
  again();
  await eventually(() => assert.equal(asked, 2));
  await follow.leave();
});

test('the page shows Try again only with a line that offers it', () => {
  const part = () => ({
    hidden: false,
    style: {},
    setAttribute() {},
    addEventListener(_, run) {
      this.run = run;
    },
  });
  const parts = Object.fromEntries(
    ['.swc-theme', 'sp-theme', 'slicc-chat', '[data-seat-state]', '[data-seat-again]'].map(
      (name) => [name, part()]
    )
  );
  const { onAgain, say, show } = seatPage(
    { querySelector: (name) => parts[name], documentElement: part() },
    null
  );
  const button = parts['[data-seat-again]'];
  let pressed = 0;
  onAgain(() => {
    pressed += 1;
  });
  button.run();
  assert.equal(pressed, 1);
  say(TRYING, true);
  assert.deepEqual([button.hidden, parts['[data-seat-state]'].textContent], [false, TRYING]);
  say(CONNECTING);
  assert.equal(button.hidden, true);
  say(LOST, true);
  show({});
  assert.deepEqual([button.hidden, parts['slicc-chat'].hidden], [true, false]);
});
