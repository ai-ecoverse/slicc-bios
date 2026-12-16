import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentState, connectAccount, listsAccount } from './bios.mjs';
import {
  attempts,
  fixture,
  followers,
  followsAgain,
  installed,
  NOTICE,
  PINNED,
  PINNED_AGENT,
  pair,
} from './follow-version-fixture.mjs';

const OLD_VERSION = '7.34.0';

const followed = (page) =>
  page.evaluate((id) => {
    const { model } = document.querySelector('slicc-app');
    const state = model.follow.state();
    return {
      link: state.link,
      owner: state.owner,
      refused: state.refused ?? null,
      notice: model.notices.list().some((notice) => notice.id === id),
    };
  }, NOTICE);

async function tried(page, count, ms, why) {
  const deadline = Date.now() + ms;
  while (attempts(page).length < count) {
    if (Date.now() >= deadline)
      throw new Error(
        `${why}: waited ${ms / 1000} s for attempt ${count} and saw ${attempts(page).length}:\n${attempts(page).join('\n')}`
      );
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

test('a 7.x follower of a 10.x owner only sees its link close: no chat, no other-version warning, it keeps trying while the owner answers, and it follows once it takes the pin', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const { owner, page } = await pair(t, { follower: fixture(OLD_VERSION) });
  assert.equal(await installed(owner), PINNED);

  await tried(page, 3, 3 * 60 * 1000, 'the 7.x follower stopped trying').catch(async (error) => {
    throw new Error(`${error.message}\nowner: ${await agentState(owner)}`);
  });
  assert.equal(await installed(page), OLD_VERSION);
  const before = attempts(page).length;
  await tried(
    page,
    before + 1,
    60 * 1000,
    `the 7.x follower didn't try again after attempt ${before}, so it joined the 10.x owner or gave up`
  );
  const seen = await followed(page);
  assert.equal(seen.link, 'connected', JSON.stringify(seen));
  assert.equal(seen.refused, null, JSON.stringify(seen));
  assert.equal(seen.notice, false, JSON.stringify(seen));

  await listsAccount(owner, 'amazon-bedrock');
  await connectAccount(owner, 'amazon-bedrock', 'dummy-bedrock-key-0000');
  await owner.evaluate(() => {
    const { notices } = document.querySelector('slicc-app').model;
    for (const notice of notices.list()) notices.dismiss(notice.id);
    const { agent } = document.querySelector('slicc-app').model;
    document.querySelector('slicc-app').show('chat');
    void agent.send(agent.active(), 'Are you there?');
  });
  await owner.within(5 * 60 * 1000, () => {
    const { agent } = document.querySelector('slicc-app').model;
    const id = agent.active();
    return !agent.busy(id) && JSON.stringify(agent.messages(id)).includes('Owner still here.');
  });
  assert.deepEqual(owner.errors, []);

  for (const [path, body] of Object.entries(PINNED_AGENT)) followers.overrides.set(path, body);
  await page.reload();
  await followsAgain(page, 'once it took the pinned agent', 5 * 60 * 1000);
  assert.equal(await installed(page), PINNED);
});
