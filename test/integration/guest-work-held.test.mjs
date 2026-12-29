import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { asGuest, decide, plan, waitsFor } from './follow-guests-fixture.mjs';
import {
  AGAIN,
  agrees,
  another,
  answered,
  calls,
  guestSays,
  holds,
  invites,
  linked,
  notes,
  onlyOwnerReads,
  pair,
  press,
  rejoins,
  row,
  UNTIL_GO,
} from './guest-work-fixture.mjs';

const CHAIRS = 'The chairs are counted.';
const RAIN = 'The rain plan is ready.';
const GRILL = 'The sports club brings the grill.';
const MUSIC = 'We start with quiet songs.';

plan(
  'count the chairs',
  'chairs',
  [
    ['bash', { command: 'echo on > chairs-start; sleep 900' }],
    ['write', { path: 'chairs.md', content: `${CHAIRS}\n` }],
  ],
  CHAIRS
);
notes('make a rain plan', 'rain', RAIN);
for (const [words, id, answer] of [
  ['who brings the grill', 'grill', GRILL],
  ['which songs to play', 'music', MUSIC],
])
  plan(
    words,
    id,
    [
      ['bash', { command: `echo on > ${id}-start; ${UNTIL_GO}` }],
      ['write', { path: `${id}.md`, content: `${answer}\n` }],
      ['bash', { command: `cat ${id}.md` }],
    ],
    answer
  );

function mounts() {
  window.mounts = { more: [], late: null };
  window.sliccCutoverKernel = (create) => async (options) => {
    const kernel = await create(options);
    const known = kernel.mounts.bind(kernel);
    kernel.mounts = async () => {
      await window.mounts.late?.promise;
      return [...(await known()), ...window.mounts.more];
    };
    return kernel;
  };
  window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
}

const opens = () => {
  const options = { uid: '0', gid: '0' };
  window.mounts.more = [
    {
      type: 'hostfs',
      source: 'laptop/Photos',
      target: '/usr/share/skills/photos',
      options,
      state: 'ok',
    },
  ];
};
const stalls = () => {
  window.mounts.late = Promise.withResolvers();
};
const recovers = () => {
  window.mounts.late?.resolve();
  window.mounts = { more: [], late: null };
};

test('after the tab crashed while a guest’s program was running, their work is on hold and asks at each step, and one click brings it back', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const both = await pair(t);
  if (!both) return;
  const { guest, owner: crashed } = both;
  await invites({ guest, owner: crashed });
  await row(crashed, 'free');
  await guestSays({ guest, owner: crashed }, 'Please count the chairs.');
  await holds(crashed, 'chairs-start');
  await crashed.until(() => window.toolCalls().at(-1)?.unasked === true);
  const owner = await another(crashed);
  await rejoins(guest, async () => {
    await crashed.send('Page.crash', {}, 5000).catch(() => undefined);
    await owner.goto('/');
    await ready(owner);
    await agentUp(owner, { label: 'the agent after the crash' });
    await owner.until(() => window.chatModel().network.status().links?.sync === 'ready');
  });
  await linked(owner);
  await agrees(owner, ['write']);
  await answered(owner, CHAIRS);
  const { on, text, again } = await row(owner, 'held');
  assert.deepEqual([on, again], [true, true]);
  assert.match(text, /^Paused\. SLICC stopped unexpectedly /);
  await onlyOwnerReads(guest, text.replace('Paused. ', ''));

  await press(owner, AGAIN);
  assert.equal((await row(owner, 'free')).text, null);
  const from = (await calls(owner)).length;
  await guestSays({ guest, owner }, 'Please make a rain plan.');
  await answered(owner, RAIN);
  assert.deepEqual(await calls(owner, from), ['write ran', 'bash ran']);
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});

test('a step waits for the owner when, during a guest’s request, SLICC finds a folder open to the guest or can’t check their folders in time; only the owner reads why, and the next step runs once SLICC can say yes again', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const both = await pair(t, { hooks: mounts });
  if (!both) return;
  const { guest, owner } = both;
  await invites(both);
  await row(owner, 'free');
  for (const [breaks, why, words, id, answer] of [
    [
      opens,
      /^Paused\. Every user could open the folder at /,
      'who brings the grill',
      'grill',
      GRILL,
    ],
    [stalls, /^Paused\. SLICC couldn't /, 'which songs to play', 'music', MUSIC],
  ]) {
    const from = (await calls(owner)).length;
    await guestSays(both, `Please write down ${words}.`);
    const user = await holds(owner, `${id}-start`);
    await owner.evaluate(breaks);
    await asGuest(owner, user, 'touch go');
    const step = await waitsFor(owner, 'guest-tool');
    const { text, again } = await row(owner, 'held');
    assert.match(text, why);
    assert.equal(again, false);
    await owner.evaluate(recovers);
    await decide(owner, step, 'once');
    await answered(owner, answer);
    assert.deepEqual(await calls(owner, from), ['bash ran', 'write asked', 'bash ran']);
    assert.equal((await row(owner, 'free')).text, null);
    await answered(guest, answer);
    await onlyOwnerReads(guest, text.replace('Paused. ', ''));
  }
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
