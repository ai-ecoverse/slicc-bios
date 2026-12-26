import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeAnswered, decide, plan } from './follow-guests-fixture.mjs';
import {
  AGAIN,
  answered,
  calls,
  guestSays,
  holds,
  invites,
  network,
  pair,
  press,
  review,
  shot,
  works,
} from './guest-work-fixture.mjs';
import { kernelHooks } from './guest-work-kernel.mjs';

const NOTES = {
  tents: ['how many tents we need', 'Three tents are enough.'],
  chairs: ['who brings the chairs', 'The sports club brings the chairs.'],
  music: ['which songs to play', 'We start with quiet songs.'],
  lamps: ['where the lamps go', 'The lamps go along the hedge.'],
  signs: ['what the signs say', 'The signs show the way to the food.'],
  cups: ['how many cups we need', 'Sixty cups are enough.'],
  games: ['which games to play', 'We play tug of war.'],
};

for (const [name, [words, answer]] of Object.entries(NOTES))
  plan(words, name, [['write', { path: `${name}.md`, content: `${answer}\n` }]], answer);
plan(
  'draw the map',
  'map',
  [
    ['bash', { command: 'echo on > map-start; sleep 30', intent: 'Drawing the map' }],
    ['write', { path: 'map.md', content: 'Food in the middle.\n' }],
  ],
  'The map is drawn.'
);
plan(
  'sort the shopping list',
  'sorted',
  [
    ['write', { path: 'list.md', content: 'Plates\nBread rolls\nLemonade\n' }],
    ['bash', { command: 'sort list.md > sorted.md', intent: 'Sorting the list' }],
  ],
  'The list is sorted.'
);

const rooted = async (owner, script) => {
  const { status, stderr } = await owner.evaluate(
    (text) => window.kernel((client) => client.run(['bash', '-c', text], { cwd: '/' })),
    script
  );
  assert.equal(status, 0, stderr);
};

const asks = async (both, name) => {
  const { owner } = both;
  const [words, answer] = NOTES[name];
  await guestSays(both, `Please write down ${words}.`);
  const item = await review(owner);
  assert.equal(item.tool, 'write');
  const { shown } = await works(owner, 'held');
  assert.match(shown.text, /^Paused\. \S/);
  await closeAnswered(owner);
  await decide(owner, item, 'once');
  await answered(owner, answer);
  await shot(owner, `row-${name}`, { show: 'network', target: 'section[data-guests]' });
  return shown;
};

const free = async (both, name) => {
  const from = (await calls(both.owner)).length;
  const [words, answer] = NOTES[name];
  await guestSays(both, `Please write down ${words}.`);
  await answered(both.owner, answer);
  assert.deepEqual((await calls(both.owner)).slice(from), [['write', true, 'done']]);
  await works(both.owner, 'free');
};

test('the row of a guest on hold says why, and the work goes on by itself', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const both = await pair(t, { hooks: kernelHooks });
  const { owner } = both;
  await invites(both);

  await free(both, 'cups');
  await rooted(owner, 'chmod 1777 /dev/shm');
  assert.equal((await asks(both, 'tents')).again, null);
  await rooted(owner, 'chmod 1707 /dev/shm');
  await free(both, 'signs');

  await owner.evaluate(() => {
    window.kernelState.mounts = [
      {
        type: 'hostfs',
        source: 'laptop/Photos',
        target: '/usr/share/skills/photos',
        options: { uid: '0', gid: '0' },
        state: 'ok',
      },
    ];
  });
  assert.equal((await asks(both, 'chairs')).again, null);
  await owner.evaluate(() => {
    window.kernelState.mounts = [];
  });
  await free(both, 'lamps');
});

test('the row says that SLICC got no answer or ended the programs, and one click lets the work go on', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const both = await pair(t, { hooks: kernelHooks });
  const { owner } = both;
  await invites(both);

  await free(both, 'cups');
  await owner.evaluate(() => {
    window.kernelState.busy = true;
  });
  assert.equal((await asks(both, 'music')).again, null);
  await owner.evaluate(() => {
    window.kernelState.busy = false;
  });
  await free(both, 'games');

  await guestSays(both, 'Please draw the map.');
  const home = await holds(owner, 'map-start');
  await owner.evaluate(
    (name) =>
      window.kernel(async ({ fs }) => {
        const passwd = await fs.readText('/etc/passwd');
        const uid = Number(new RegExp(`^${name}:[^:]*:(\\d+):`, 'm').exec(passwd)[1]);
        for (let at = 0; at < 70; at += 1) window.kernelState.programs.set(900000 + at, uid);
      }),
    home.split('/').at(-1)
  );
  const { shown } = await works(owner, 'held');
  t.diagnostic(`right after the programs ended: button ${shown.again !== null}`);
  await shot(owner, 'row-programs', { show: 'network', target: 'section[data-guests]' });
  await answered(owner, 'The map is drawn.');
  await owner.within(60000, (found) => !!window.netPanel().querySelector(found), AGAIN);
  await press(owner, AGAIN);
  await works(owner, 'free');
  await free(both, 'lamps');
});

test('where commands still ask, the invite and the guest’s row say so', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const both = await pair(t, {
    hooks: kernelHooks,
    before: () => {
      window.onlineGuests = true;
    },
  });
  const { owner } = both;
  const { offered } = await invites(both, {
    shots: () =>
      shot(owner, 'invite-note', {
        before: () => window.invite('#guest-work-text').scrollIntoView({ block: 'end' }),
      }),
  });
  assert.deepEqual([offered.checked, offered.disabled], [true, false]);
  assert.ok((await works(owner, 'free')).shown.text);
  await shot(owner, 'row-note', { show: 'network', target: 'section[data-guests]' });
  await guestSays(both, 'Please sort the shopping list.');
  const item = await review(owner);
  assert.equal(item.tool, 'bash');
  await closeAnswered(owner);
  await shot(owner, 'asks-for-command', { show: 'chat' });
  await decide(owner, item, 'once');
  await answered(owner, 'The list is sorted.');
  assert.deepEqual(await calls(owner), [
    ['write', true, 'done'],
    ['bash', false, 'done'],
  ]);
  await network(owner);
});
