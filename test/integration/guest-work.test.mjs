import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  asked,
  CALENDAR,
  closeAnswered,
  decide,
  guestSaid,
  plan,
  transcript,
  waitsFor,
} from './follow-guests-fixture.mjs';
import {
  answered,
  calls,
  guestSays,
  guestShot,
  invites,
  network,
  noMarks,
  opened,
  pair,
  press,
  review,
  reviews,
  row,
  says,
  shot,
  unasked,
  works,
} from './guest-work-fixture.mjs';

const GROUP = '14 June it is. About 40 neighbours are coming.';
const LIST = [
  'Item,Amount,Cents',
  'Bread rolls,80,35',
  'Sausages,60,90',
  'Potato salad,8,650',
  'Lemonade,24,120',
  'Strawberry cake,4,1400',
  'Paper plates,2,450',
  '',
].join('\n');
const TOTAL = [
  'total=0',
  'while IFS=, read -r item amount cents; do',
  '  [ "$item" = Item ] || total=$((total + amount * cents))',
  'done < shopping-list.csv',
  "printf 'Together: %d.%02d euros\\n' $((total / 100)) $((total % 100))",
].join('\n');
const DRINKS = [
  "const list = await tools.read({ path: 'shopping-list.csv' });",
  "const line = list.split('\\n').find((one) => one.startsWith('Lemonade'));",
  "return line ? `Drinks are on the list: ${line.split(',')[1]} bottles.` : 'No drinks yet.';",
].join('\n');

const DONE = 'The shopping list for 40 people is ready: 6 items, 235 euros together.';
const FITS = 'Yes. The budget is 300 euros, so 65 euros are left.';
const STARTS = 'The party starts at 15:00.';
const PICTURE = 'I can’t take a picture of the screen now.';
const LIMITS = 'Those commands aren’t there for a guest.';

plan('Plan our street party', 'party', [], `${GROUP} I’ll keep the date and the number in mind.`);
plan(
  'make a shopping list for 40 people',
  'list',
  [
    ['write', { path: 'shopping-list.csv', content: LIST }],
    [
      'edit',
      {
        path: 'shopping-list.csv',
        edits: [{ oldText: 'Lemonade,24,120', newText: 'Lemonade,30,120' }],
      },
    ],
    ['bash', { command: TOTAL, intent: 'Adding up the prices' }],
    ['codemode', { code: DRINKS, intent: 'Checking that drinks are on the list' }],
    ['read', { path: 'shopping-list.csv' }],
  ],
  `${DONE} You find it as shopping-list.csv in your folder.`
);
plan('fit our budget', 'budget', [['read', { path: '/home/cone/budget.md' }]], FITS);
plan(
  'When does the party start',
  'start',
  [
    [
      'codemode',
      {
        code: 'return await tools.mcp__calendar__events({});',
        intent: 'Looking in the calendar',
      },
    ],
  ],
  STARTS
);
plan(
  'send me a picture',
  'picture',
  [
    [
      'bash',
      {
        command: 'screencapture list.png; echo "status $?"',
        intent: 'Taking a picture of the list',
      },
    ],
  ],
  PICTURE
);
plan(
  'Which commands do you have',
  'commands',
  [
    [
      'bash',
      {
        command:
          'for name in agent memory models lease; do command -v $name || echo "no $name"; done; sudo -n true || echo "no sudo"',
        intent: 'Looking which commands there are',
      },
    ],
  ],
  LIMITS
);

const files = async (owner) => {
  await owner.evaluate(async (url) => {
    const client = await window.sliccKernelClient();
    const script = [
      'umask 077',
      'mkdir -p /etc/slicc/agent',
      'printf %s "$1" > /etc/slicc/agent/mcp.json',
      'printf "%s\\n" "Budget for the street party: 300 euros" > /home/cone/budget.md',
      'chown cone:cone /home/cone/budget.md',
    ].join('\n');
    try {
      const config = JSON.stringify({ mcpServers: { calendar: { url } } });
      const { status, stderr } = await client.run(['bash', '-c', script, 'files', config], {
        cwd: '/',
      });
      if (status) throw new Error(stderr);
    } finally {
      await client.close();
    }
  }, `${CALENDAR}mcp`);
};

test('a guest invited to work in their own folder without asking does so with each tool, the owner reads it at each call, and the owner’s files, MCP servers and captures still ask', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const { guest, owner } = await pair(t, { prepare: files });
  const both = { guest, owner };
  await says(owner, 'Plan our street party for 14 June, please. About 40 neighbours are coming.');
  await answered(owner, GROUP);
  const { offered } = await invites(both, {
    shots: async () => {
      await shot(owner, 'invite', {});
      await shot(owner, 'invite-end', {
        before: () => {
          const text = window.invite('#guest-work-text');
          text.scrollIntoView({ block: 'end' });
        },
      });
    },
  });
  t.diagnostic(`the invite: ${JSON.stringify(offered)}`);
  assert.deepEqual([offered.checked, offered.disabled], [true, false]);
  assert.deepEqual((await works(owner, 'free')).shown, {
    state: 'free',
    on: true,
    disabled: false,
    text: null,
    again: null,
  });
  await shot(owner, 'row-on', { show: 'network', target: 'section[data-guests]' });

  await guestSays(both, 'Hi! Please make a shopping list for 40 people and add up what it costs.');
  await answered(owner, DONE);
  assert.deepEqual(await reviews(owner), []);
  assert.deepEqual(
    await calls(owner),
    ['write', 'edit', 'bash', 'codemode', 'read'].map((name) => [name, true, 'done'])
  );
  await closeAnswered(owner);
  await shot(owner, 'chat-closed', { show: 'chat' });
  await opened(owner);
  const seen = await unasked(owner);
  t.diagnostic(`the owner reads: ${JSON.stringify(seen)}`);
  assert.deepEqual(
    seen.steps.map(([, text]) => text),
    Array.from({ length: 5 }, () => 'Ran without asking')
  );
  await shot(owner, 'chat-open', { show: 'chat' });
  await answered(guest, DONE);
  await noMarks(guest);
  await guestShot(guest, 'guest-chat');

  await guestSays(both, 'Great! Does that fit our budget?');
  const budget = await review(owner);
  assert.deepEqual([budget.tool, JSON.parse(budget.args).path], ['read', '/home/cone/budget.md']);
  await shot(owner, 'asks-for-file', { show: 'chat' });
  await decide(owner, budget, 'once');
  await answered(owner, FITS);

  await guestSays(both, 'When does the party start?');
  const events = await review(owner, budget);
  assert.equal(events.tool, 'mcp__calendar__events');
  await decide(owner, events, 'once');
  await answered(owner, STARTS);

  await guestSays(both, 'Can you send me a picture of the list?');
  const capture = await waitsFor(owner, 'capture');
  t.diagnostic(`the capture: ${JSON.stringify(capture)}`);
  await decide(owner, capture, 'deny');
  await answered(owner, PICTURE);

  const before = await reviews(owner);
  assert.deepEqual(before.map(([kind, tool]) => tool ?? kind).sort(), [
    'capture',
    'mcp__calendar__events',
    'read',
  ]);
  await guestSays(both, 'Which commands do you have?');
  await answered(owner, LIMITS);
  assert.deepEqual(await reviews(owner), before);
  const results = await owner.evaluate(() =>
    window.toolCalls().map(({ name, output, unasked }) => [name, unasked === true, output])
  );
  assert.match(results.at(-1)[2], /^no agent\nno memory\nno models\nno lease\n[\s\S]*no sudo\n$/);
  assert.deepEqual(
    (await calls(owner)).map(([name, unasked]) => [name, unasked]),
    [
      ...['write', 'edit', 'bash', 'codemode', 'read'].map((name) => [name, true]),
      ['read', false],
      ['codemode', true],
      ['bash', true],
      ['bash', true],
    ]
  );
  await noMarks(guest);
  assert.ok(!asked.some((body) => /without asking/i.test(body)), 'the model reads the mark');
  assert.ok(!(await guestSaid(guest)).includes('unasked'));
  assert.ok((await transcript(owner)).includes('"unasked":true'));

  await network(owner);
  await press(owner, 'li[data-seat] [data-action="guest-work"]');
  assert.deepEqual((await works(owner, 'asks')).shown, {
    state: 'asks',
    on: false,
    disabled: false,
    text: null,
    again: null,
  });
  await shot(owner, 'row-off', { show: 'network', target: 'section[data-guests]' });
  t.diagnostic(`the row: ${JSON.stringify(await row(owner))}`);
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
