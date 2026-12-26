import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { agentUp } from './bios.mjs';
import { decide, owners, plan } from './follow-guests-fixture.mjs';
import {
  answered,
  calls,
  guestSays,
  invites,
  linked,
  network,
  noMarks,
  pair,
  press,
  review,
  row,
  shot,
  works,
} from './guest-work-fixture.mjs';

const BEFORE = {
  version: '10.16.18',
  integrity:
    'sha512-Ow+5YztU6qiNpdLhV/1oB5aGE2EzqurPpGnQX+WSGRl2Fp06UIg2l76kddP/+min2syYGFnxms04uAwVo3aJEw==',
};
const AT = '/packages/agent';
const NAME = '@ai-ecoverse/slicc-agent';
const read = (file) =>
  readFile(new URL(`../../src/packages/agent/${file}`, import.meta.url), 'utf8');
const [manifest, lock] = await Promise.all(['package.json', 'pnpm-lock.yaml'].map(read));
const VERSION = JSON.parse(manifest).dependencies[NAME];
const INTEGRITY = lock.split(`'${NAME}@${VERSION}':`)[1].match(/integrity: ([^}]+)\}/)[1];
const older = {
  [`${AT}/package.json`]: manifest.replace(VERSION, BEFORE.version),
  [`${AT}/pnpm-lock.yaml`]: lock
    .replaceAll(VERSION, BEFORE.version)
    .replace(INTEGRITY, BEFORE.integrity),
};

const DRINKS = 'The drinks are ordered by table.';
const CAKES = 'Four cakes are enough.';
const MUSIC = 'The band plays at 17:00.';
const LIGHTS = 'Twelve lanterns are enough.';
const steps = (name, text) => [
  ['write', { path: `${name}.md`, content: `${text}\n` }],
  ['bash', { command: `cat ${name}.md`, intent: 'Checking the note' }],
];

plan('order the drinks', 'drinks', steps('drinks', DRINKS), DRINKS);
plan('how many cakes', 'cakes', steps('cakes', CAKES), CAKES);
plan('when the band plays', 'music', steps('music', MUSIC), MUSIC);
plan('how many lanterns', 'lights', steps('lights', LIGHTS), LIGHTS);

const installed = (page) =>
  page.evaluate(
    (path) => window.kernel(async ({ fs }) => JSON.parse(await fs.readText(path)).version),
    `/opt/agent/node_modules/${NAME}/package.json`
  );

async function agrees(owner, words) {
  const asked = [];
  let last = null;
  for (const _ of [1, 2]) {
    last = await review(owner, last);
    asked.push(last.tool);
    await decide(owner, last, 'once');
  }
  await answered(owner, words);
  return asked;
}

const updated = async (t, owner) => {
  for (const path of Object.keys(older)) owners.overrides.delete(path);
  await owner.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await owner.within(10 * 60 * 1000, () => {
    const item = window
      .chatModel()
      .updates.list()
      .find(({ id }) => id === 'agent');
    return item?.state === 'ready' && item.actions.includes('restart-agent');
  });
  await owner.evaluate(() => {
    void window.chatModel().updates.act('agent', 'restart-agent');
  });
  await owner.within(5 * 60 * 1000, () => window.agentWorkers.length > 1);
  await agentUp(owner, { label: 'the updated agent' });
  await owner.until(() => !!window.chatModel().guests?.work);
  t.diagnostic(`the agent is ${await installed(owner)} now`);
};

test('a guest invited before the update still has each call asked about after it, until the owner switches work without asking on', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const { guest, owner } = await pair(t, { files: older });
  const both = { guest, owner };
  assert.equal(await installed(owner), BEFORE.version);
  const { offered } = await invites(both);
  assert.equal(offered.checked, null);
  await guestSays(both, 'Please order the drinks.');
  assert.deepEqual(await agrees(owner, DRINKS), ['write', 'bash']);
  assert.equal((await row(owner)).shown, null);

  await updated(t, owner);
  assert.equal(await installed(owner), VERSION);
  await linked(owner);
  const asks = await works(owner, 'asks');
  t.diagnostic(`the row after the update: ${JSON.stringify(asks)}`);
  assert.deepEqual([asks.shown.on, asks.shown.disabled], [false, false]);
  await guestSays(both, 'Please tell us how many cakes we need.');
  assert.deepEqual(await agrees(owner, CAKES), ['write', 'bash']);

  await network(owner);
  await press(owner, 'li[data-seat] [data-action="guest-work"]');
  await works(owner, 'free');
  const from = (await calls(owner)).length;
  await guestSays(both, 'Please write down when the band plays.');
  await answered(owner, MUSIC);
  assert.deepEqual((await calls(owner)).slice(from), [
    ['write', true, 'done'],
    ['bash', true, 'done'],
  ]);
  await noMarks(guest);
});

test('a guest invited with work without asking switched off has each call asked about', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const { guest, owner } = await pair(t);
  const both = { guest, owner };
  const { offered, chosen } = await invites(both, { work: false });
  t.diagnostic(`the invite with the switch off says: ${chosen}`);
  assert.equal(offered.checked, true);
  await works(owner, 'asks');
  await guestSays(both, 'Please tell us how many lanterns we need.');
  assert.deepEqual(await agrees(owner, LIGHTS), ['write', 'bash']);
  assert.deepEqual(await calls(owner), [
    ['write', false, 'done'],
    ['bash', false, 'done'],
  ]);
  await shot(owner, 'row-invited-off', { show: 'network', target: 'section[data-guests]' });
});
