import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLICK_LATE, createClicks, waitingLine } from '../../src/seed/clicks.js';
import { createLive } from '../../src/seed/live.js';
import {
  audioPrompts,
  capturePrompts,
  captures,
  DECIDING,
  plugged,
  SLOW_MS,
  UNANSWERED,
} from '../../src/seed/requests.js';
import { createSwitches, SWITCHES_KEY, switchedOff } from '../../src/seed/switches.js';
import { eventually } from './bios.mjs';

const CONE = { uid: 1000, tag: JSON.stringify({ kind: 'agent', agentId: 'cone' }) };
const SCOOP = { uid: 1001, tag: JSON.stringify({ kind: 'agent', agentId: 'cone/scoop' }) };
const TERMINAL = { uid: 0, tag: JSON.stringify({ kind: 'user', where: 'terminal:2' }) };
const GUEST = { ...CONE, tags: ['slicc-taint:guest-seat-1'] };
const OTHER_GUEST = { ...CONE, tags: ['slicc-taint:guest-seat-2'] };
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

function manual() {
  const due = new Map();
  let next = 0;
  return {
    setTimeout(run, ms) {
      next += 1;
      due.set(next, { run, ms });
      return next;
    },
    clearTimeout: (id) => due.delete(id),
    fire(ms) {
      for (const [id, entry] of [...due])
        if (entry.ms === ms) {
          due.delete(id);
          entry.run();
        }
    },
  };
}

function deciding({ honours = false } = {}) {
  const asked = [];
  const agent = (request, { signal }) =>
    new Promise((resolve) => {
      const name = `${request.kind}${request.options?.microphone ? ' with microphone' : ''}`;
      asked.push({ name, signal, resolve });
      if (honours) signal.addEventListener('abort', () => resolve('deny'), { once: true });
    });
  const signals = () =>
    Object.fromEntries(
      asked.map(({ name, signal }) => [name, signal.aborted ? signal.reason.message : 'waiting'])
    );
  const of = (name) => asked.find((entry) => entry.name === name);
  return { asked, agent, signals, of };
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
  timers = idle(),
  clicking = idle(),
  label = async () => undefined,
  permission = async () => 'prompt',
} = {}) {
  const events = new EventTarget();
  const switches = createSwitches({ storage, events });
  const clicks = createClicks({
    channel,
    tab,
    events: {},
    notice: () => () => {},
    timers: clicking,
  });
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
    permission,
    label,
    timers,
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
    const program = new AbortController();
    const asked = watched(
      handlers[kind](
        {
          kind,
          options,
          stamp,
          signal: program.signal,
          progress: (line) => lines.push(line),
        },
        {
          gesture: async () => {
            seen.gestures += 1;
          },
        }
      )
    );
    return { asked, lines, abort: (reason) => program.abort(reason) };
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

const unanswered = { state: 'rejected', name: 'NotAllowedError', error: UNANSWERED };
const allowed = { state: 'resolved', value: {} };

test("turning Screen off while the agent decides a guest's screen still refuses the request at once with the switch-off text and aborts the signal seven handed the agent with it; the agent's late once shows no click item, runs nothing and opens no prompt of seven's own, and the next request asks the agent again", async () => {
  const agent = deciding();
  const page = seven({ agent: agent.agent });
  const shot = page.request('capture.screen', STILL, GUEST);
  await eventually(() => assert.equal(agent.asked.length, 1));
  assert.deepEqual(agent.signals(), { 'capture.screen': 'waiting' });
  assert.equal(shot.asked.state, 'pending');
  page.switches.set('screen', false);
  await eventually(() => assert.deepEqual(shot.asked, off('screen')));
  assert.deepEqual(agent.signals(), { 'capture.screen': switchedOff('screen') });
  assert.equal(agent.asked[0].signal.reason.name, 'NotAllowedError');
  agent.asked[0].resolve('once');
  page.switches.set('screen', true);

  const again = page.request('capture.screen', STILL, GUEST);
  await eventually(() => assert.equal(agent.asked.length, 2));
  assert.deepEqual(page.seen.shown, []);
  assert.deepEqual(page.seen.handled, []);
  agent.asked[1].resolve('once');
  await eventually(() => assert.equal(page.ids().length, 1));
  const [next] = page.ids();
  await page.clicks.decide(next, 'once');
  await eventually(() => assert.deepEqual(again.asked, allowed));
  assert.deepEqual(page.seen.handled, ['capture.screen']);
  assert.deepEqual([...new Set(page.seen.shown.flat())], [next]);
  assert.deepEqual(shot.asked, off('screen'));
  assert.deepEqual(shot.lines, []);
  assert.equal(page.seen.gestures, 0);
  assert.equal(agent.asked[1].signal.aborted, false);
});

test("each switch retires only the agent's waits whose request it covers, with its own switch-off text, also when the agent answers deny to the abort: Camera off a camera still, Microphone off a screen recording with the microphone and a microphone recording, and another guest's screen still keeps waiting and goes on to its click item once the agent answers once", async () => {
  const agent = deciding({ honours: true });
  const page = seven({ agent: agent.agent });
  const take = page.request('capture.screen', { ...TAKE, microphone: true }, GUEST);
  const voice = page.request('audio.record', { seconds: 1 }, TERMINAL);
  const photo = page.request('capture.camera', STILL, SCOOP);
  const shot = page.request('capture.screen', STILL, OTHER_GUEST);
  await eventually(() => assert.equal(agent.asked.length, 4));
  page.switches.set('camera', false);
  await eventually(() => assert.deepEqual(photo.asked, off('camera')));
  assert.deepEqual(agent.signals(), {
    'capture.screen with microphone': 'waiting',
    'audio.record': 'waiting',
    'capture.camera': switchedOff('camera'),
    'capture.screen': 'waiting',
  });
  assert.equal(take.asked.state, 'pending');
  assert.equal(voice.asked.state, 'pending');
  page.switches.set('microphone', false);
  await eventually(() => assert.deepEqual(take.asked, off('microphone')));
  await eventually(() => assert.deepEqual(voice.asked, off('microphone')));
  assert.deepEqual(agent.signals(), {
    'capture.screen with microphone': switchedOff('microphone'),
    'audio.record': switchedOff('microphone'),
    'capture.camera': switchedOff('camera'),
    'capture.screen': 'waiting',
  });
  assert.equal(shot.asked.state, 'pending');
  assert.deepEqual(page.seen.shown, []);
  agent.of('capture.screen').resolve('once');
  await eventually(() => assert.equal(page.ids().length, 1));
  await page.clicks.decide(page.ids()[0], 'once');
  await eventually(() => assert.deepEqual(shot.asked, allowed));
  assert.deepEqual(page.seen.handled, ['capture.screen']);
  assert.equal(page.seen.gestures, 0);
});

test('turning Screen off leaves the agent deciding a microphone recording and a camera recording with the microphone, whose once still goes on to their click items', async () => {
  const agent = deciding();
  const page = seven({ agent: agent.agent });
  const shot = page.request('capture.screen', STILL, GUEST);
  const voice = page.request('audio.record', { seconds: 1 }, TERMINAL);
  const take = page.request('capture.camera', { ...TAKE, microphone: true }, SCOOP);
  await eventually(() => assert.equal(agent.asked.length, 3));
  page.switches.set('screen', false);
  await eventually(() => assert.deepEqual(shot.asked, off('screen')));
  const after = {
    'capture.screen': switchedOff('screen'),
    'audio.record': 'waiting',
    'capture.camera with microphone': 'waiting',
  };
  assert.deepEqual(agent.signals(), after);
  agent.of('audio.record').resolve('once');
  agent.of('capture.camera with microphone').resolve('once');
  await eventually(() => assert.equal(page.ids().length, 2));
  for (const id of page.ids()) await page.clicks.decide(id, 'once');
  await eventually(() => assert.deepEqual(voice.asked, allowed));
  await eventually(() => assert.deepEqual(take.asked, allowed));
  assert.deepEqual(page.seen.handled.toSorted(), ['audio.record', 'capture.camera']);
  assert.deepEqual(agent.signals(), after);
});

test("turning Screen off in another tab retires the agent's wait in the tab that asked", async () => {
  const open = tabs();
  const storage = memory();
  const agent = deciding();
  const holding = seven({ tab: 'tab-1', channel: open(), storage, agent: agent.agent });
  const other = seven({ tab: 'tab-2', channel: open(), storage });
  const shot = holding.request('capture.screen', STILL, GUEST);
  await eventually(() => assert.equal(agent.asked.length, 1));
  other.switches.set('screen', false);
  assert.equal(shot.asked.state, 'pending');
  assert.deepEqual(agent.signals(), { 'capture.screen': 'waiting' });
  holding.events.dispatchEvent(Object.assign(new Event('storage'), { key: SWITCHES_KEY }));
  await eventually(() => assert.deepEqual(shot.asked, off('screen')));
  assert.deepEqual(agent.signals(), { 'capture.screen': switchedOff('screen') });
  assert.deepEqual(holding.seen.shown.flat(), []);
  assert.deepEqual(other.seen.shown.flat(), []);
});

test("a Camera switch turned off while seven reads the camera's name refuses the request with the switch-off text before the agent is asked", async () => {
  let named;
  const agent = deciding();
  const page = seven({
    agent: agent.agent,
    label: () =>
      new Promise((resolve) => {
        named = resolve;
      }),
  });
  const photo = page.request('capture.camera', { ...STILL, device: 'front-1' }, GUEST);
  await eventually(() => assert.equal(typeof named, 'function'));
  page.switches.set('camera', false);
  named('Front camera');
  await eventually(() => assert.deepEqual(photo.asked, off('camera')));
  assert.deepEqual(agent.asked, []);
  assert.deepEqual(page.seen.shown, []);
  assert.deepEqual(page.seen.handled, []);
  assert.equal(page.seen.gestures, 0);
});

test("a Camera switch turned off after the agent's once, while seven reads the camera permission, refuses the request with no click item and leaves the signal of the agent's finished decision alone", async () => {
  let state;
  const signals = [];
  const page = seven({
    agent: async (request, { signal }) => {
      signals.push(signal);
      return 'once';
    },
    permission: () =>
      new Promise((resolve) => {
        state = resolve;
      }),
  });
  const photo = page.request('capture.camera', STILL, GUEST);
  await eventually(() => assert.equal(typeof state, 'function'));
  page.switches.set('camera', false);
  state('prompt');
  await eventually(() => assert.deepEqual(photo.asked, off('camera')));
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  assert.deepEqual(page.seen.shown, []);
  assert.deepEqual(page.seen.handled, []);
});

test('a program that gives up while the agent decides keeps its own reason, which the signal seven handed the agent carries, and a switch turned off afterwards changes neither', async () => {
  const agent = deciding();
  const page = seven({ agent: agent.agent });
  const shot = page.request('capture.screen', STILL, GUEST);
  await eventually(() => assert.equal(agent.asked.length, 1));
  shot.abort(new DOMException('the program closed its request', 'AbortError'));
  const gone = { state: 'rejected', name: 'AbortError', error: 'the program closed its request' };
  await eventually(() => assert.deepEqual(shot.asked, gone));
  assert.deepEqual(agent.signals(), { 'capture.screen': 'the program closed its request' });
  page.switches.set('screen', false);
  assert.deepEqual(agent.signals(), { 'capture.screen': 'the program closed its request' });
  agent.asked[0].resolve('once');
  assert.deepEqual(shot.asked, gone);
  assert.deepEqual(page.seen.shown, []);
  assert.deepEqual(page.seen.handled, []);
});

test("an agent that never answers is still refused after 6 min with the agent couldn't answer, after one waiting line, and a switch turned off afterwards changes neither the text nor the signal's reason", async () => {
  const clock = manual();
  const agent = deciding();
  const page = seven({ agent: agent.agent, timers: clock });
  const shot = page.request('capture.screen', STILL, GUEST);
  await eventually(() => assert.equal(agent.asked.length, 1));
  clock.fire(SLOW_MS);
  assert.deepEqual(shot.lines, [DECIDING]);
  clock.fire(5 * 60 * 1000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shot.asked.state, 'pending');
  clock.fire(6 * 60 * 1000);
  await eventually(() => assert.deepEqual(shot.asked, unanswered));
  assert.deepEqual(agent.signals(), { 'capture.screen': UNANSWERED });
  page.switches.set('screen', false);
  assert.deepEqual(agent.signals(), { 'capture.screen': UNANSWERED });
  agent.asked[0].resolve('once');
  assert.deepEqual(shot.asked, unanswered);
  assert.deepEqual(shot.lines, [DECIDING]);
  assert.deepEqual(page.seen.shown, []);
  assert.deepEqual(page.seen.handled, []);
});

test("an agent that can't take the request (EAGAIN) still leaves it to seven's own prompt, and one whose call fails still refuses with the agent couldn't answer", async () => {
  const page = seven({
    agent: async (request) => {
      if (request.kind === 'audio.record')
        throw Object.assign(new Error('the agent is restarting'), { code: 'EAGAIN' });
      throw new Error('the agent failed');
    },
  });
  const voice = page.request('audio.record', { seconds: 1 }, TERMINAL);
  const shot = page.request('capture.screen', STILL, GUEST);
  await eventually(() => assert.deepEqual(voice.asked, allowed));
  await eventually(() => assert.deepEqual(shot.asked, unanswered));
  assert.equal(page.seen.gestures, 1);
  assert.deepEqual(page.seen.handled, ['audio.record']);
  assert.deepEqual(page.seen.shown, []);
});

test('a click nobody answers is refused after 5 min with nobody clicked within 5 min, its item ends as expired, and the capture never runs', async () => {
  const clock = manual();
  const page = seven({ clicking: clock });
  const shot = page.request('capture.screen', STILL, CONE);
  await eventually(() => assert.equal(page.ids().length, 1));
  const [item] = page.clicks.list();
  assert.equal(item.expiresAt - item.createdAt, 5 * 60 * 1000);
  assert.equal(shot.asked.state, 'pending');
  clock.fire(5 * 60 * 1000);
  await eventually(() =>
    assert.deepEqual(shot.asked, { state: 'rejected', name: 'NotAllowedError', error: CLICK_LATE })
  );
  assert.equal(CLICK_LATE, 'nobody clicked within 5 min');
  assert.deepEqual(page.ids(), []);
  assert.deepEqual(page.seen.ended, [{ id: item.id, reason: 'expired' }]);
  assert.deepEqual(shot.lines, [CHOOSE]);
  assert.deepEqual(page.seen.handled, []);
  assert.deepEqual(page.seen.chips, []);
  assert.equal(page.seen.gestures, 0);
});
