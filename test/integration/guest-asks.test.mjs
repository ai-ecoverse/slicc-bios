import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import {
  agrees,
  answered,
  calls,
  guestSays,
  invites,
  linked,
  notes,
  pair,
  press,
  rejoins,
  row,
  SWITCH,
} from './guest-work-fixture.mjs';

const CAKES = 'Four cakes are enough.';
const MUSIC = 'The band plays at five.';
const ASKS = /each step needs approval\.$/;

notes('how many cakes', 'cakes', CAKES);
notes('when the band plays', 'music', MUSIC);

function renames() {
  window.sliccCutoverKernel = (create) => async (options) => {
    const kernel = await create(options);
    const known = kernel.supports.bind(kernel);
    kernel.supports = (name) =>
      name === 'connect-folders-renames'
        ? localStorage.getItem('test-without-renames') === null
        : known(name);
    return kernel;
  };
  window.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
}

async function eachStepAsks(both, text, answer) {
  const from = (await calls(both.owner)).length;
  await guestSays(both, text);
  await agrees(both.owner, ['write', 'bash']);
  await answered(both.guest, answer);
  assert.deepEqual(await calls(both.owner, from), ['write asked', 'bash asked']);
}

test('where SLICC doesn’t offer work without asking, the invitation can’t switch work without asking on and says that each step needs approval, and each step of the new guest asks, also once the owner has chosen that they work without asking', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const both = await pair(t, { offered: false });
  if (!both) return;
  const { guest, owner } = both;
  const offered = await invites(both);
  assert.deepEqual([offered?.on, offered?.disabled], [false, true]);
  assert.match(offered.text, ASKS);
  await eachStepAsks(both, 'Please tell us how many cakes we need.', CAKES);
  const { on, disabled, text } = await row(owner, 'asks');
  assert.deepEqual([on, disabled], [false, true]);
  assert.match(text, ASKS);

  await owner.evaluate(() => {
    const { guests } = window.chatModel();
    return guests.setWork(guests.list()[0].id, 'free');
  });
  const chosen = await row(owner, 'held');
  assert.equal(chosen.on, true);
  assert.match(chosen.text, ASKS);
  await eachStepAsks(both, 'Please write down when the band plays.', MUSIC);
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});

test('a guest who works without asking asks at each step on a kernel without connect-folders-renames; their switch is paused and says why, and once it’s off it can’t be turned on', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const both = await pair(t, { hooks: renames });
  if (!both) return;
  const { guest, owner } = both;
  assert.equal((await invites(both)).on, true);
  await row(owner, 'free');
  await guestSays(both, 'Please tell us how many cakes we need.');
  await answered(owner, CAKES);
  assert.deepEqual(await calls(owner), ['write ran', 'bash ran']);

  await rejoins(guest, async () => {
    await owner.evaluate(() => localStorage.setItem('test-without-renames', 'yes'));
    await owner.reload();
    await ready(owner);
    await agentUp(owner, { label: 'the agent after the reload' });
    await owner.until(() => window.chatModel().network.status().links?.sync === 'ready');
  });
  await linked(owner);
  const { on, again, text } = await row(owner, 'held');
  assert.deepEqual([on, again], [true, false]);
  assert.match(text, ASKS);
  await eachStepAsks(both, 'Please write down when the band plays.', MUSIC);
  await press(owner, SWITCH);
  const off = await row(owner, 'asks');
  assert.deepEqual([off.on, off.disabled], [false, true]);
  assert.match(off.text, ASKS);
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
