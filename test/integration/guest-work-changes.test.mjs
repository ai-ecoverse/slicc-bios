import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide, plan } from './follow-guests-fixture.mjs';
import {
  answered,
  calls,
  guestSays,
  holds,
  invites,
  network,
  pair,
  policy,
  press,
  review,
  reviews,
  says,
  shot,
  works,
} from './guest-work-fixture.mjs';

const TABLES = 'The seating plan is ready: 5 tables with 8 seats each.';
const SONGS = 'The playlist is saved.';
const GAMES = 'The games are listed.';
const FLYER = 'The flyer is written.';
const waits = (file) => `echo started > ${file}; sleep 6; echo done >> ${file}`;

plan(
  'make a seating plan',
  'tables',
  [
    ['bash', { command: waits('tables-start'), intent: 'Counting the guests' }],
    ['write', { path: 'tables.md', content: '5 tables, 8 seats each\n' }],
    ['bash', { command: 'cat tables.md', intent: 'Checking the seating plan' }],
    ['read', { path: 'tables.md' }],
  ],
  TABLES
);
plan(
  'write a playlist',
  'songs',
  [
    ['bash', { command: waits('songs-start'), intent: 'Collecting songs' }],
    ['write', { path: 'songs.md', content: 'Here Comes the Sun\n' }],
  ],
  SONGS
);
plan('list some games', 'games', [['write', { path: 'games.md', content: 'Sack race\n' }]], GAMES);
plan('write the flyer', 'flyer', [['write', { path: 'flyer.md', content: 'Come!\n' }]], FLYER);
plan(
  'watch the weather',
  'weather',
  [
    [
      'bash',
      {
        command:
          'echo on > weather-start; (while :; do echo tick >> ticks; sleep 0.5; done) & sleep 600; echo late > late',
        intent: 'Waiting for the forecast',
      },
    ],
    ['write', { path: 'next.md', content: 'after\n' }],
  ],
  'Sunny.'
);

const agree = async (owner, count) => {
  const asked = [];
  let last = null;
  for (let at = 0; at < count; at += 1) {
    last = await review(owner, last);
    asked.push(last.tool);
    await decide(owner, last, 'once');
  }
  return asked;
};

const marked = async (owner, from) =>
  (await calls(owner)).slice(from).map(([name, unasked]) => [name, unasked]);

test('work without asking ends for a request once the owner joins it, from the next call when it is switched off, for everybody by the policy, and with the guest’s access', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const { guest, owner } = await pair(t);
  const both = { guest, owner };
  const { chosen } = await invites(both);
  t.diagnostic(`the invite says: ${chosen}`);
  await works(owner, 'free');

  await guestSays(both, 'Please make a seating plan for 40 people.');
  await holds(owner, 'tables-start');
  await says(owner, 'Use the long tables, please.');
  assert.deepEqual(await agree(owner, 3), ['write', 'bash', 'read']);
  await answered(owner, TABLES);
  assert.deepEqual(await marked(owner, 0), [
    ['bash', true],
    ['write', false],
    ['bash', false],
    ['read', false],
  ]);
  await works(owner, 'free');

  await guestSays(both, 'Please list some games for the children.');
  await answered(owner, GAMES);
  assert.deepEqual(await marked(owner, 4), [['write', true]]);

  await network(owner);
  await guestSays(both, 'Please write a playlist.');
  await holds(owner, 'songs-start');
  await press(owner, 'li[data-seat] [data-action="guest-work"]');
  await works(owner, 'asks');
  assert.deepEqual(await agree(owner, 1), ['write']);
  await answered(owner, SONGS);
  assert.deepEqual(await marked(owner, 5), [
    ['bash', true],
    ['write', false],
  ]);
  await press(owner, 'li[data-seat] [data-action="guest-work"]');
  await works(owner, 'free');

  assert.equal(await policy(owner, { freeWork: false }), false);
  const held = await works(owner, 'held');
  t.diagnostic(`the row with the policy off: ${JSON.stringify(held)}`);
  assert.deepEqual(held.shown, {
    state: 'held',
    on: true,
    disabled: false,
    text: 'Paused. You turned this off for all guests in your approval policy, so each step needs approval.',
    again: null,
  });
  await shot(owner, 'row-policy', { show: 'network', target: 'section[data-guests]' });
  const seen = (await reviews(owner)).length;
  await guestSays(both, 'Please write the flyer.');
  assert.deepEqual(await agree(owner, 1), ['write']);
  await answered(owner, FLYER);
  assert.equal((await reviews(owner)).length, seen + 1);
  await owner.evaluate(() => window.netPanel().querySelector('[data-action=invite-guest]').click());
  await owner.until(() => !!window.invite('#guest-work-text'));
  t.diagnostic(
    `the invite with the policy off: ${JSON.stringify(
      await owner.evaluate(() => ({
        on: window.invite('[data-action="guest-work"]').checked,
        disabled: window.invite('[data-action="guest-work"]').disabled,
        text: window.invite('#guest-work-text').textContent.trim(),
      }))
    )}`
  );
  await shot(owner, 'invite-policy', {
    before: () => window.invite('#guest-work-text').scrollIntoView({ block: 'end' }),
  });
  await owner.press('Escape');
  await owner.until(() => !window.deep('slicc-guest-invite'));
  assert.equal(await policy(owner, { freeWork: true }), true);
  await works(owner, 'free');

  await guestSays(both, 'Please watch the weather for us.');
  const home = await holds(owner, 'ticks');
  const user = home.split('/').at(-1);
  await owner.until(async (name) => (await window.programsOf(name)).length > 1, user);
  await network(owner);
  await press(owner, 'li[data-seat] [data-action="revoke-guest"]');
  await owner.until(
    () => !!window.deep('slicc-confirm')?.shadowRoot?.querySelector('[data-action]')
  );
  const from = Date.now();
  await owner.evaluate(() =>
    window.deep('slicc-confirm').shadowRoot.querySelector('[data-action]').click()
  );
  await owner.within(20000, async (name) => !(await window.programsOf(name)).length, user);
  t.diagnostic(`the programs ended ${Date.now() - from} ms after Revoke`);
  await owner.until(() => {
    const { agent } = window.chatModel();
    return !agent.busy(agent.active());
  });
  const files = () =>
    owner.evaluate(
      (at) =>
        window.kernel(async ({ fs }) => ({
          names: (await fs.readdir(at)).filter((name) => name !== 'tmp').sort(),
          ticks: (await fs.readText(`${at}/ticks`)).length,
        })),
      home
    );
  const one = await files();
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    assert.deepEqual(await owner.evaluate((name) => window.programsOf(name), user), []);
    assert.deepEqual(await files(), one);
  }
  assert.ok(!one.names.includes('late') && !one.names.includes('next.md'), one.names.join());
  assert.deepEqual(await marked(owner, 8), [['bash', true]]);
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
