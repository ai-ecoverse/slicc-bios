import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { agentUp } from './bios.mjs';
import { owners } from './follow-guests-fixture.mjs';
import {
  agrees,
  answered,
  calls,
  checksFolders,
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

const BEFORE = '10.16.21';
const older = Object.fromEntries(
  ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'].map((file) => [
    `/packages/agent/${file}`,
    readFileSync(new URL(`fixtures/agent-${BEFORE}/${file}`, import.meta.url), 'utf8'),
  ])
);
const CAKES = 'Four cakes are enough.';
const MUSIC = 'The band plays at five.';

notes('how many cakes', 'cakes', CAKES);
notes('when the band plays', 'music', MUSIC);

async function updates({ guest, owner }) {
  for (const path of Object.keys(older)) owners.overrides.delete(path);
  await owner.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await owner.within(10 * 60 * 1000, () => {
    const item = window
      .chatModel()
      .updates.list()
      .find(({ id }) => id === 'agent');
    return item?.state === 'ready' && item.actions.includes('restart-agent');
  });
  await rejoins(guest, async () => {
    await owner.evaluate(() => {
      void window.chatModel().updates.act('agent', 'restart-agent');
    });
    await owner.within(5 * 60 * 1000, () => !!window.chatModel().guests?.work);
    await agentUp(owner, { label: 'the updated agent' });
  });
  await linked(owner);
}

test('a guest invited before the update still asks at each step after it, until the owner switches work without asking on where the kernel checks folders', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const both = await pair(t, { files: older, checked: null });
  const { guest, owner } = both;
  assert.equal(await invites(both), null);
  await updates(both);
  const checked = await checksFolders(owner);
  const { on, disabled } = await row(owner, 'asks');
  assert.deepEqual([on, disabled], [false, !checked]);
  await guestSays(both, 'Please tell us how many cakes we need.');
  await agrees(owner, ['write', 'bash']);
  await answered(owner, CAKES);
  assert.deepEqual(await calls(owner), ['write asked', 'bash asked']);

  if (checked) {
    await press(owner, SWITCH);
    await row(owner, 'free');
    await guestSays(both, 'Please write down when the band plays.');
    await answered(owner, MUSIC);
    assert.deepEqual(await calls(owner, 2), ['write ran', 'bash ran']);
  }
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
