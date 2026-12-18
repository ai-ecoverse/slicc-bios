import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLICK_LATE } from '../../src/seed/clicks.js';
import { DECIDING, SLOW_MS, UNANSWERED } from '../../src/seed/requests.js';
import { SWITCHES_KEY, switchedOff } from '../../src/seed/switches.js';
import { eventually } from './bios.mjs';
import {
  allowed,
  CHOOSE,
  CONE,
  GUEST,
  memory,
  OTHER_GUEST,
  off,
  SCOOP,
  STILL,
  seven,
  TAKE,
  TERMINAL,
  tabs,
  unanswered,
} from './capture-switch-click-fixture.mjs';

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
