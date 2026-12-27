import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { agentUp } from './bios.mjs';
import {
  decide,
  joined,
  LABEL,
  owners,
  plan,
  startPair,
  waitsFor,
} from './follow-guests-fixture.mjs';

const BEFORE = '10.16.21';
const older = Object.fromEntries(
  ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'].map((file) => [
    `/packages/agent/${file}`,
    readFileSync(new URL(`fixtures/agent-${BEFORE}/${file}`, import.meta.url), 'utf8'),
  ])
);
const CAKES = 'Four cakes are enough.';
const MUSIC = 'The band plays at five.';
const ASKS = /each step needs approval\.$/;

for (const [words, id, answer] of [
  ['how many cakes', 'cakes', CAKES],
  ['when the band plays', 'music', MUSIC],
])
  plan(
    words,
    id,
    [
      ['write', { path: `${id}.md`, content: `${answer}\n` }],
      ['bash', { command: `cat ${id}.md` }],
    ],
    answer
  );

const helpers = () => {
  window.chatModel = () => document.querySelector('slicc-app, slicc-chat').model;
};

async function pair(t, files) {
  const pages = await startPair(t, { files, init: helpers });
  await pages.guest.init(helpers);
  return pages;
}

const linked = (owner) =>
  owner.within(180000, () => window.chatModel().guests?.list()[0]?.connected === true);

async function rejoins(guest, restart) {
  await guest.evaluate(() => {
    window.modelBefore = window.chatModel();
  });
  await restart();
  const seen = () => {
    const chat = document.querySelector('slicc-chat');
    return {
      chat: chat.hidden ? 'hidden' : 'shown',
      connection: chat.model === window.modelBefore ? 'the one before the restart' : 'new',
      seat: chat.model?.seat?.label ?? null,
      says: document.querySelector('[data-seat-state]')?.textContent,
    };
  };
  await guest
    .within(
      180000,
      `(label) => {
        const { chat, connection, seat } = (${seen})();
        return chat === 'shown' && connection === 'new' && seat === label;
      }`,
      LABEL
    )
    .catch(async (error) => {
      const state = JSON.stringify(await guest.evaluate(seen));
      throw new Error(`the guest's page has no new connection, but ${state}: ${error.message}`);
    });
}

const choice = (page, find) =>
  page.evaluate(
    `(() => { const root = (${find})(); const own = root?.querySelector('[data-action="guest-work"]'); return own ? { on: own.checked, disabled: own.disabled, text: root.querySelector('#guest-work-text, [data-work-text]')?.textContent.trim() } : null; })`
  );

const inRow = (owner) =>
  choice(owner, () => window.netPanel()?.querySelector('li[data-seat] [data-guest-work]'));

async function invites({ guest, owner }) {
  await owner.evaluate(() => document.querySelector('slicc-app').show('network'));
  await owner.until(() => !!window.netPanel()?.querySelector('[data-action=invite-guest]'));
  await owner.evaluate(() => window.netPanel().querySelector('[data-action=invite-guest]').click());
  await owner.until(
    () =>
      window.invite('dialog[open]') &&
      window.invite('#guest-name') === window.deep('slicc-guest-invite').shadowRoot.activeElement
  );
  await owner.insert(LABEL);
  const offered = await choice(owner, () => window.deep('slicc-guest-invite').shadowRoot);
  await owner.evaluate(() => window.invite('[data-action=create-guest-link]').click());
  await owner.until(() => !!window.invite('dialog[data-guest-invite=link]'));
  const url = await owner.evaluate(() => window.invite('[data-copy=guest-url]').value);
  await owner.evaluate(() => window.invite('[data-action=done-guest]').click());
  await owner.until(() => !window.deep('slicc-guest-invite'));
  await guest.goto(`/${new URL(url).hash}`);
  await guest.until(() => location.pathname === '/os/join.html' && !location.hash);
  await joined(guest);
  await linked(owner);
  return offered;
}

async function eachStepAsks({ guest, owner }, text, answer) {
  await guest.evaluate((words) => {
    const { agent } = window.chatModel();
    return agent.send(agent.active(), words);
  }, text);
  await decide(owner, await waitsFor(owner, 'guest-message'), 'once');
  let last = null;
  for (const tool of ['write', 'bash']) {
    const step = await waitsFor(owner, 'guest-tool', last);
    assert.equal(step.tool, tool);
    last = step.id;
    await decide(owner, step, 'once');
  }
  await guest.within(
    180000,
    (words) => {
      const { agent } = window.chatModel();
      const id = agent.active();
      return !agent.busy(id) && JSON.stringify(agent.messages(id)).includes(words);
    },
    answer
  );
}

test('the invitation can’t switch work without asking on and says that each step needs approval, and each step of the new guest asks, also once the owner has chosen that they work without asking', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const both = await pair(t);
  const { guest, owner } = both;
  const offered = await invites(both);
  assert.deepEqual([offered?.on, offered?.disabled], [false, true]);
  assert.match(offered.text, ASKS);
  await eachStepAsks(both, 'Please tell us how many cakes we need.', CAKES);
  const { on, disabled, text } = await inRow(owner);
  assert.deepEqual([on, disabled], [false, true]);
  assert.match(text, ASKS);

  await owner.evaluate(() => {
    const { guests } = window.chatModel();
    return guests.setWork(guests.list()[0].id, 'free');
  });
  await owner.until(
    () => window.netPanel()?.querySelector('[data-guest-work]')?.dataset.state === 'held'
  );
  const chosen = await inRow(owner);
  assert.equal(chosen.on, true);
  assert.match(chosen.text, ASKS);
  await eachStepAsks(both, 'Please write down when the band plays.', MUSIC);
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});

test('after the agent’s update, each step of a guest invited before it still asks', {
  timeout: 40 * 60 * 1000,
}, async (t) => {
  const both = await pair(t, older);
  const { guest, owner } = both;
  assert.equal(await invites(both), null);
  for (const path of Object.keys(older)) owners.overrides.delete(path);
  await owner.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await owner.within(10 * 60 * 1000, () => {
    const agent = window
      .chatModel()
      .updates.list()
      .find(({ id }) => id === 'agent');
    return agent?.state === 'ready' && agent.actions.includes('restart-agent');
  });
  await rejoins(guest, async () => {
    await owner.evaluate(() => {
      void window.chatModel().updates.act('agent', 'restart-agent');
    });
    await owner.within(5 * 60 * 1000, () => !!window.chatModel().guests?.work);
    await agentUp(owner, { label: 'the updated agent' });
  });
  await linked(owner);
  await eachStepAsks(both, 'Please tell us how many cakes we need.', CAKES);
  const { on, disabled } = await inRow(owner);
  assert.deepEqual([on, disabled], [false, true]);
  for (const page of [owner, guest]) assert.deepEqual(page.errors, []);
});
