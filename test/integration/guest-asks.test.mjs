import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  agrees,
  answered,
  calls,
  guestSays,
  invites,
  notes,
  pair,
  row,
} from './guest-work-fixture.mjs';

const CAKES = 'Four cakes are enough.';
const MUSIC = 'The band plays at five.';
const ASKS = /each step needs approval\.$/;

notes('how many cakes', 'cakes', CAKES);
notes('when the band plays', 'music', MUSIC);

async function eachStepAsks(both, text, answer) {
  const from = (await calls(both.owner)).length;
  await guestSays(both, text);
  await agrees(both.owner, ['write', 'bash']);
  await answered(both.guest, answer);
  assert.deepEqual(await calls(both.owner, from), ['write asked', 'bash asked']);
}

test('on a kernel that doesn’t check folders at connect, the invitation can’t switch work without asking on and says that each step needs approval, and each step of the new guest asks, also once the owner has chosen that they work without asking', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const both = await pair(t, { checked: false });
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
