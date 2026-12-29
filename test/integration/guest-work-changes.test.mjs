import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asGuest, plan } from './follow-guests-fixture.mjs';
import {
  agrees,
  answered,
  calls,
  guestSays,
  holds,
  invites,
  notes,
  pair,
  press,
  row,
  SWITCH,
  UNTIL_GO,
} from './guest-work-fixture.mjs';

const LIGHTS = 'Twelve lanterns are enough.';
const TABLES = 'The seating plan is ready.';
const SONGS = 'The playlist is saved.';

notes('how many lanterns', 'lights', LIGHTS);
plan(
  'make a seating plan',
  'tables',
  [
    ['bash', { command: `echo on > tables-start; ${UNTIL_GO}` }],
    ['write', { path: 'tables.md', content: '5 tables\n' }],
    ['bash', { command: 'cat tables.md' }],
    ['read', { path: 'tables.md' }],
  ],
  TABLES
);
plan(
  'write a playlist',
  'songs',
  [
    ['bash', { command: `echo on > songs-start; ${UNTIL_GO}` }],
    ['write', { path: 'songs.md', content: 'Here Comes the Sun\n' }],
  ],
  SONGS
);
plan(
  'watch the weather',
  'weather',
  [
    ['bash', { command: 'echo on > weather-start; sleep 900; echo late > late' }],
    ['write', { path: 'next.md', content: 'after\n' }],
  ],
  'Sunny.'
);

test('a guest invited with the switch off asks at each step until the owner switches it on; it asks again once the owner writes in the same request and from the next step after the switch goes off, and Revoke ends the running program', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const both = await pair(t);
  if (!both) return;
  const { guest, owner } = both;
  assert.equal((await invites(both, { work: false })).on, true);
  assert.equal((await row(owner, 'asks')).on, false);
  await guestSays(both, 'Please tell us how many lanterns we need.');
  await agrees(owner, ['write', 'bash']);
  await answered(owner, LIGHTS);
  assert.deepEqual(await calls(owner), ['write asked', 'bash asked']);
  await press(owner, SWITCH);
  await row(owner, 'free');

  await guestSays(both, 'Please make a seating plan.');
  const user = await holds(owner, 'tables-start');
  await owner.evaluate(() => {
    const { agent } = window.chatModel();
    return agent.send(agent.active(), 'Use the long tables, please.');
  });
  await asGuest(owner, user, 'touch go');
  await agrees(owner, ['write', 'bash', 'read']);
  await answered(owner, TABLES);
  assert.deepEqual(await calls(owner, 2), ['bash ran', 'write asked', 'bash asked', 'read asked']);

  await row(owner, 'free');
  await guestSays(both, 'Please write a playlist.');
  await holds(owner, 'songs-start');
  await press(owner, SWITCH);
  await row(owner, 'asks');
  await asGuest(owner, user, 'touch go');
  await agrees(owner, ['write']);
  await answered(owner, SONGS);
  assert.deepEqual(await calls(owner, 6), ['bash ran', 'write asked']);
  await press(owner, SWITCH);
  await row(owner, 'free');

  await guestSays(both, 'Please watch the weather for us.');
  await holds(owner, 'weather-start');
  await owner.until(async (name) => (await window.programsOf(name)).length > 0, user);
  await press(owner, 'li[data-seat] [data-action="revoke-guest"]');
  await owner.until(
    () => !!window.deep('slicc-confirm')?.shadowRoot?.querySelector('[data-action]')
  );
  await owner.evaluate(() =>
    window.deep('slicc-confirm').shadowRoot.querySelector('[data-action]').click()
  );
  await owner.within(20000, async (name) => !(await window.programsOf(name)).length, user);
  await owner.until(() => {
    const { agent } = window.chatModel();
    return !agent.busy(agent.active());
  });
  for (const file of ['late', 'next.md'])
    assert.equal(await owner.evaluate((path) => window.guestHome(path), file), false, file);
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
