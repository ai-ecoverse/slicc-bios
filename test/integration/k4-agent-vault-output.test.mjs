import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connectAccount, listsAccount, ready } from './bios.mjs';
import { chrome, KEY } from './k4-agent-fixture.mjs';

test('kernel#1099: with a secret in the vault, the agent’s bash shows jq’s and cat’s output intact, as the vault scrubs it, and whatever endpoints the agent’s worker sets go only to its own agent port', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  chrome.vault.set({ secrets: ['API_TOKEN'] });
  t.after(() => chrome.vault.set({ secrets: [] }));
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page, ['slicc:/home# '], { tools: 'first' });
  await agentUp(page);
  await listsAccount(page, 'amazon-bedrock');
  await connectAccount(page, 'amazon-bedrock', KEY);
  await page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    document.querySelector('slicc-app').show('chat');
    void agent.send(agent.active(), 'Show the bytes');
  });
  await page.within(5 * 60 * 1000, () => {
    const { agent } = document.querySelector('slicc-app').model;
    const id = agent.active();
    return (
      !agent.busy(id) && JSON.stringify(agent.messages(id)).includes('The output came through')
    );
  });
  const output = await page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    return JSON.stringify(agent.messages(agent.active()));
  });
  assert.doesNotMatch(output, /must be bytes/);
  assert.match(output, /jq-1\.8/);
  assert.match(output, /\{\\"a\\":1\}/);
  assert.match(output, /cat-said-hi/);
  assert.match(output, /bytes-42/);
  assert.ok(chrome.vault.log.some((entry) => entry.role === 'agent' && entry.op === 'push'));
  const sent = chrome.vault.log.filter((entry) => /^endpoints/.test(entry.op));
  assert.deepEqual(
    sent.filter((entry) => entry.role !== 'agent'),
    [],
    'endpoints reached the vault on a port other than the agent’s'
  );
  assert.deepEqual(page.errors, []);
});
