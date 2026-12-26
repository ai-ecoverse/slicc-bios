import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { decide, plan } from './follow-guests-fixture.mjs';
import {
  AGAIN,
  another,
  answered,
  calls,
  guestSays,
  holds,
  invites,
  linked,
  network,
  noMarks,
  pair,
  press,
  row,
  says,
  shot,
  works,
} from './guest-work-fixture.mjs';

const ENDS = {
  reload: ['count the chairs', 'The chairs are counted.'],
  close: ['count the tables', 'The tables are counted.'],
  worker: ['compare the prices', 'The prices are compared.'],
  crash: ['sort the volunteers', 'The volunteers are sorted.'],
};
const AFTER = 'The rain plan is ready.';
const CRASHED =
  "SLICC stopped unexpectedly while one of this guest's programs was running, so each step needs approval again.";

for (const [name, [words, answer]] of Object.entries(ENDS))
  plan(
    words,
    name,
    [
      [
        'bash',
        {
          command: `echo on > ${name}-start; sleep 45; echo late > ${name}-late`,
          intent: 'Counting',
        },
      ],
      ['write', { path: `${name}.md`, content: `${answer}\n` }],
    ],
    answer
  );
plan(
  'make a rain plan',
  'rain',
  [
    ['write', { path: 'rain.md', content: 'We move into the school hall.\n' }],
    ['bash', { command: 'cat rain.md', intent: 'Checking the rain plan' }],
  ],
  AFTER
);

async function starts(owner, label) {
  await ready(owner);
  await agentUp(owner, { label });
  await owner.until(() => window.chatModel().network.status().links?.sync === 'ready');
  await network(owner);
  const seen = await row(owner);
  await linked(owner);
  return seen;
}

async function settles(t, owner, name) {
  const [, answer] = ENDS[name];
  const asked = [];
  let last = null;
  for (;;) {
    const next = await owner.within(
      180000,
      (words, before) => {
        const { agent, approvals } = window.chatModel();
        const item = approvals
          .list()
          .find(({ kind, id }) => kind === 'guest-tool' && id !== before);
        if (item) return item;
        const id = agent.active();
        const said = JSON.stringify(agent.messages(id)).includes(words);
        return !agent.busy(id) && said && 'done';
      },
      answer,
      last
    );
    if (next === 'done') break;
    asked.push(next.tool);
    last = next.id;
    await decide(owner, next, 'once');
  }
  t.diagnostic(
    `${name}: asked ${JSON.stringify(asked)}, calls ${JSON.stringify(await calls(owner))}`
  );
  return asked;
}

const ended = (owner) =>
  owner.evaluate(() => {
    const { agent, guests, notices, updates } = window.chatModel();
    return {
      busy: agent.busy(agent.active()),
      agent: updates.list().find(({ id }) => id === 'agent')?.state,
      notices: notices.list().map(({ title }) => title),
      work: guests.list()[0]?.work,
    };
  });

async function begins(both, name) {
  await guestSays(both, `Please ${ENDS[name][0]} for us.`);
  await holds(both.owner, `${name}-start`);
  await both.owner.until(() => window.toolCalls().at(-1)?.unasked === true);
}

async function agrees(t, owner, name) {
  await network(owner);
  const held = await works(owner, 'held');
  t.diagnostic(`${name}: the row on hold: ${JSON.stringify(held)}`);
  assert.deepEqual(held.shown, {
    state: 'held',
    on: true,
    disabled: false,
    text: `Paused. ${CRASHED}`,
    again: 'Go on without asking',
  });
  await shot(owner, `row-held-${name}`, { show: 'network', target: 'section[data-guests]' });
  await press(owner, AGAIN);
  assert.equal((await works(owner, 'free')).shown.text, null);
}

test('a guest’s work without asking goes on after a reload and after the tab was closed in the middle of a program; when the agent or the tab ended by itself it asks again until one click', {
  timeout: 60 * 60 * 1000,
}, async (t) => {
  const first = await pair(t);
  const { guest } = first;
  let { owner } = first;
  await says(owner, 'We are getting the street party ready.');
  await invites({ guest, owner });
  await works(owner, 'free');

  await begins({ guest, owner }, 'reload');
  await owner.reload();
  t.diagnostic(`reload: the row: ${JSON.stringify(await starts(owner, 'the agent reloaded'))}`);
  assert.deepEqual(await settles(t, owner, 'reload'), []);
  await works(owner, 'free');

  await begins({ guest, owner }, 'close');
  const second = await another(owner);
  await owner.close();
  owner = second;
  await owner.goto('/');
  t.diagnostic(`close: the row: ${JSON.stringify(await starts(owner, 'the agent in a new tab'))}`);
  assert.deepEqual(await settles(t, owner, 'close'), []);
  await works(owner, 'free');

  await begins({ guest, owner }, 'worker');
  await owner.evaluate(() => window.agentWorkers.at(-1).terminate());
  await owner.within(40000, (from) => Date.now() - from > 20000, Date.now());
  t.diagnostic(`worker: the page 20 s after the end: ${JSON.stringify(await ended(owner))}`);
  await shot(owner, 'worker-ended', { show: 'network', target: 'section[data-guests]' });
  await owner.reload();
  t.diagnostic(`worker: the row: ${JSON.stringify(await starts(owner, 'the agent again'))}`);
  assert.deepEqual(await settles(t, owner, 'worker'), ['write']);
  await agrees(t, owner, 'worker');
  const from = (await calls(owner)).length;
  await guestSays({ guest, owner }, 'Please make a rain plan.');
  await answered(owner, AFTER);
  assert.deepEqual((await calls(owner)).slice(from), [
    ['write', true, 'done'],
    ['bash', true, 'done'],
  ]);

  await begins({ guest, owner }, 'crash');
  await owner.send('Page.crash', {}, 5000).catch(() => undefined);
  owner = await another(owner);
  await owner.goto('/');
  t.diagnostic(`crash: the row: ${JSON.stringify(await starts(owner, 'the agent once more'))}`);
  assert.deepEqual(await settles(t, owner, 'crash'), ['write']);
  await agrees(t, owner, 'crash');
  await noMarks(guest);
  assert.deepEqual(guest.errors, []);
});
