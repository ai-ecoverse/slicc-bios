import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClicks, waitingLine } from '../../src/seed/clicks.js';
import { createLive } from '../../src/seed/live.js';
import { audioPrompts, capturePrompts, captures, plugged } from '../../src/seed/requests.js';
import { createSwitches, SWITCHES_KEY, switchedOff } from '../../src/seed/switches.js';
import { eventually } from './bios.mjs';

const CONE = { uid: 1000, tag: JSON.stringify({ kind: 'agent', agentId: 'cone' }) };
const SCOOP = { uid: 1001, tag: JSON.stringify({ kind: 'agent', agentId: 'cone/scoop' }) };
const TERMINAL = { uid: 0, tag: JSON.stringify({ kind: 'user', where: 'terminal:2' }) };
const STILL = { type: 'image/png' };
const TAKE = { type: 'video/webm' };
const CHOOSE = waitingLine('choose what to share');

function watched(promise) {
  const seen = { state: 'pending' };
  promise.then(
    (value) => Object.assign(seen, { state: 'resolved', value }),
    (error) =>
      Object.assign(seen, { state: 'rejected', name: error?.name, error: error?.message ?? error })
  );
  return seen;
}

const off = (what) => ({ state: 'rejected', name: 'NotAllowedError', error: switchedOff(what) });

function memory() {
  const kept = new Map();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
  };
}

function idle() {
  return { setTimeout: () => 0, clearTimeout: () => {} };
}

function lone() {
  return { onmessage: null, postMessage() {} };
}

function tabs() {
  const open = new Set();
  return () => {
    const end = {
      onmessage: null,
      postMessage(data) {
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

function seven({
  tab = 'tab-1',
  channel = lone(),
  storage = memory(),
  agent = async () => 'once',
  running = () => ({}),
} = {}) {
  const events = new EventTarget();
  const switches = createSwitches({ storage, events });
  const clicks = createClicks({ channel, tab, events: {}, notice: () => () => {}, timers: idle() });
  const live = createLive({ channel: lone(), tab, events: {}, timers: idle() });
  const seen = { shown: [], ended: [], chips: [], handled: [], gestures: 0 };
  clicks.port.on('approvals', (list) => seen.shown.push(list.map((item) => item.id)));
  clicks.port.on('ended', (event) => seen.ended.push(event));
  live.port.on('items', (list) =>
    seen.chips.push(list.map(({ id, endedAt }) => (endedAt ? `${id} ended` : id)))
  );
  const guard = captures({
    agent: () => ({ approveCapture: agent }),
    on: (what) => capturable[what].on(),
    clicks,
    live,
    active: () => false,
    permission: async () => 'prompt',
    label: async () => undefined,
    timers: idle(),
  });
  const capturable = Object.fromEntries(
    ['camera', 'microphone', 'screen'].map((key) => [
      key,
      switches.add({ key, label: key, off: () => guard.off(key) }),
    ])
  );
  const handlers = plugged(
    {
      kinds: { 'capture.screen': {}, 'capture.camera': {}, 'audio.record': {} },
      handle: (request) => {
        seen.handled.push(request.kind);
        return running(request);
      },
    },
    { ...capturePrompts, 'audio.record': audioPrompts['audio.record'] },
    undefined,
    guard
  );
  const request = (kind, options, stamp) => {
    const lines = [];
    const asked = watched(
      handlers[kind](
        {
          kind,
          options,
          stamp,
          signal: new AbortController().signal,
          progress: (line) => lines.push(line),
        },
        {
          gesture: async () => {
            seen.gestures += 1;
          },
        }
      )
    );
    return { asked, lines };
  };
  const ids = () => clicks.port.list().map((item) => item.id);
  return {
    switches: switches.port,
    clicks: clicks.port,
    live: live.port,
    events,
    seen,
    request,
    ids,
  };
}

const recording = (request) =>
  new Promise((_, reject) => {
    request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
  });

test('turning Screen off while its click item waits withdraws the item at once and refuses the request with the switch-off text, with no click; the old answer opens nothing, before or after Screen is back on, and a new request gets its own item', async () => {
  const page = seven();
  const shot = page.request('capture.screen', STILL, CONE);
  await eventually(() => assert.equal(page.ids().length, 1));
  const [id] = page.ids();
  page.switches.set('screen', false);
  await eventually(() => assert.deepEqual(shot.asked, off('screen')));
  assert.deepEqual(page.ids(), []);
  assert.deepEqual(page.seen.ended, [{ id, reason: 'withdrawn' }]);
  await page.clicks.decide(id, 'once');
  page.switches.set('screen', true);
  await page.clicks.decide(id, 'once');
  assert.deepEqual(page.ids(), []);
  assert.deepEqual(page.seen.handled, []);
  assert.deepEqual(page.seen.chips, []);
  assert.deepEqual(shot.lines, [CHOOSE]);

  const again = page.request('capture.screen', STILL, CONE);
  await eventually(() => assert.equal(page.ids().length, 1));
  const [next] = page.ids();
  assert.notEqual(next, id);
  await page.clicks.decide(id, 'once');
  assert.equal(again.asked.state, 'pending');
  assert.deepEqual(page.seen.handled, []);
  await page.clicks.decide(next, 'once');
  await eventually(() => assert.deepEqual(again.asked, { state: 'resolved', value: {} }));
  assert.deepEqual(page.seen.handled, ['capture.screen']);
  assert.deepEqual(shot.asked, off('screen'));
  assert.equal(page.seen.gestures, 0);
});

test('turning Screen off in another tab withdraws the click item in the tab that holds it, and every tab drops it as withdrawn', async () => {
  const open = tabs();
  const storage = memory();
  const holding = seven({ tab: 'tab-1', channel: open(), storage });
  const other = seven({ tab: 'tab-2', channel: open(), storage });
  const shot = holding.request('capture.screen', STILL, CONE);
  await eventually(() =>
    assert.deepEqual(
      other.clicks.list().map((item) => item.here),
      [false]
    )
  );
  const [id] = holding.ids();
  other.switches.set('screen', false);
  assert.equal(shot.asked.state, 'pending');
  holding.events.dispatchEvent(Object.assign(new Event('storage'), { key: SWITCHES_KEY }));
  await eventually(() => assert.deepEqual(shot.asked, off('screen')));
  await eventually(() => assert.deepEqual(other.seen.ended, [{ id, reason: 'withdrawn' }]));
  assert.deepEqual(other.ids(), []);
  await other.clicks.decide(id, 'deny');
  assert.deepEqual(holding.seen.handled, []);
  assert.deepEqual(holding.seen.ended, [{ id, reason: 'withdrawn' }]);
});

test('turning Screen off leaves a waiting click of another kind and another session alone, and Camera off leaves both', async () => {
  const page = seven();
  const shot = page.request('capture.screen', STILL, CONE);
  await eventually(() => assert.equal(page.ids().length, 1));
  const voice = page.request('audio.record', { seconds: 1 }, TERMINAL);
  await eventually(() => assert.equal(page.ids().length, 2));
  const [screen, microphone] = page.ids();
  page.switches.set('camera', false);
  assert.deepEqual(page.ids(), [screen, microphone]);
  page.switches.set('screen', false);
  await eventually(() => assert.deepEqual(shot.asked, off('screen')));
  assert.deepEqual(page.ids(), [microphone]);
  assert.equal(voice.asked.state, 'pending');
  assert.deepEqual(voice.lines, [waitingLine('allow the microphone')]);
  await page.clicks.decide(microphone, 'once');
  await eventually(() => assert.deepEqual(voice.asked, { state: 'resolved', value: {} }));
  assert.deepEqual(page.seen.handled, ['audio.record']);
  assert.deepEqual(page.seen.ended, [{ id: screen, reason: 'withdrawn' }]);
});

test('turning Microphone off withdraws a screen recording with the microphone that waits for its click, with the microphone text, and leaves a plain still of another session waiting', async () => {
  const page = seven();
  const take = page.request('capture.screen', { ...TAKE, microphone: true }, CONE);
  await eventually(() => assert.equal(page.ids().length, 1));
  const shot = page.request('capture.screen', STILL, SCOOP);
  await eventually(() => assert.equal(page.ids().length, 2));
  const [, still] = page.ids();
  page.switches.set('microphone', false);
  await eventually(() => assert.deepEqual(take.asked, off('microphone')));
  assert.deepEqual(page.ids(), [still]);
  assert.equal(shot.asked.state, 'pending');
  await page.clicks.decide(still, 'once');
  await eventually(() => assert.deepEqual(shot.asked, { state: 'resolved', value: {} }));
  assert.deepEqual(page.seen.handled, ['capture.screen']);
});

test('turning Screen off stops a live recording, whose chip goes at once without ending, and withdraws a waiting click of another session, which never runs or shows a chip', async () => {
  const page = seven({ running: recording });
  const take = page.request('capture.screen', TAKE, CONE);
  await eventually(() => assert.equal(page.ids().length, 1));
  await page.clicks.decide(page.ids()[0], 'once');
  await eventually(() => assert.equal(page.live.items().length, 1));
  const [{ id: chip }] = page.live.items();
  const shot = page.request('capture.screen', STILL, SCOOP);
  await eventually(() => assert.equal(page.ids().length, 1));
  const [waiting] = page.ids();
  page.switches.set('screen', false);
  await eventually(() => assert.deepEqual(take.asked, off('screen')));
  await eventually(() => assert.deepEqual(shot.asked, off('screen')));
  assert.deepEqual(page.live.items(), []);
  assert.deepEqual(page.seen.chips, [[chip], []]);
  assert.deepEqual(page.seen.handled, ['capture.screen']);
  assert.deepEqual(page.seen.ended.at(-1), { id: waiting, reason: 'withdrawn' });
  assert.deepEqual(page.ids(), []);
});

test('a Screen switch turned off while the agent decides refuses the request once the agent answers once, and shows no click item', async () => {
  let answer;
  const page = seven({
    agent: () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  const shot = page.request('capture.screen', STILL, CONE);
  await eventually(() => assert.equal(typeof answer, 'function'));
  page.switches.set('screen', false);
  answer('once');
  await eventually(() => assert.deepEqual(shot.asked, off('screen')));
  assert.deepEqual(page.seen.shown, []);
  assert.deepEqual(shot.lines, []);
  assert.deepEqual(page.seen.handled, []);
});
