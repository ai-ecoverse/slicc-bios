import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClicks } from '../../src/seed/clicks.js';
import { BUSY, gestures } from '../../src/seed/requests.js';
import { DISMISSED_ASK, REST_MS, resting } from '../../src/seed/secrets.js';
import { agentTag } from '../../src/seed/tags.js';
import { click, lone, manual } from './access-subscribers-fixture.mjs';

const AGENT = agentTag('cone:cone');
const command = (mark, fields = {}) => ({
  uid: 1000,
  user: 'cone',
  users: 'enforce',
  tag: AGENT,
  tags: [AGENT, mark],
  ...fields,
});
const FIRST = command('slicc-clean:7f0c');
const NEXT = command('slicc-clean:b21e');
const GUEST = command('slicc-taint:guest-1');
const OTHER = command('slicc-clean:7f0c', { uid: 1001 });
const outcome = (asked) =>
  asked.then(
    () => 'allowed',
    ({ message }) => message
  );

function page() {
  let now = 0;
  const shown = [];
  const ask = gestures({
    ask: ({ title }) => {
      const answer = Promise.withResolvers();
      shown.push({ title, answer: answer.resolve });
      return { result: answer.promise, close: () => answer.resolve(false) };
    },
    active: () => false,
    timers: manual(),
    now: () => now,
  });
  const { signal } = new AbortController();
  return {
    shown,
    after: (ms) => {
      now = ms;
    },
    open: (stamp) =>
      outcome(ask(stamp, { title: 'Open it?', dismissed: 'dismissed', late: 'late' }, signal)),
  };
}

test('an agent’s next command is still at rest after you dismiss its prompt, though every command has a mark of its own; a guest’s run and another agent aren’t', async () => {
  const { after, open, shown } = page();
  const first = open(FIRST);
  assert.equal(await open(NEXT), BUSY);
  shown[0].answer(false);
  assert.equal(await first, 'dismissed');
  after(REST_MS - 1);
  assert.equal(await open(NEXT), 'dismissed');
  assert.equal(shown.length, 1);
  for (const [i, stamp] of [GUEST, OTHER].entries()) {
    const asked = open(stamp);
    shown[i + 1].answer(true);
    assert.equal(await asked, 'allowed');
  }
  after(REST_MS);
  const again = open(NEXT);
  shown[3].answer(true);
  assert.equal(await again, 'allowed');
});

test('an agent’s next command can’t ask for a second click while the first waits', async (t) => {
  const clicks = createClicks({
    channel: lone(),
    tab: 'tab-1',
    events: {},
    notice: () => () => {},
    timers: manual(),
  });
  const ended = new AbortController();
  t.after(() => ended.abort(new Error('the test ended')));
  const first = outcome(clicks.ask({ ...click, stamp: FIRST, signal: ended.signal }));
  assert.equal(await outcome(clicks.ask({ ...click, stamp: NEXT })), BUSY);
  assert.equal(clicks.port.list().length, 1);
  ended.abort(new Error('withdrawn'));
  assert.notEqual(await first, 'allowed');
});

test('a dismissed secret request rests for the agent’s next command too', () => {
  let now = 0;
  const rest = resting({ now: () => now });
  rest.dismissed(FIRST);
  assert.deepEqual([rest.busy(NEXT), rest.busy(GUEST), rest.busy(OTHER)], [true, false, false]);
  now = REST_MS;
  assert.equal(rest.busy(NEXT), false);
  assert.match(DISMISSED_ASK, /dismissed/);
});
