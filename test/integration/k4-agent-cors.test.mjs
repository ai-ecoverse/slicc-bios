import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { chrome } from './k4-agent-fixture.mjs';

test('slicc-agent 6.12+: without a CORS-free route, a provider that needs one shows as blocked, neither missing nor failing, and one that doesn’t stays open', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page, ['slicc:/home# '], { tools: 'first' });
  await agentUp(page);
  const offered = await page.within(5 * 60 * 1000, () => {
    const providers = document.querySelector('slicc-app').model.settings.providers?.() ?? [];
    return (
      providers.length > 10 &&
      providers.map(({ id, blocked }) => ({ id, blocked: blocked ?? null }))
    );
  });
  const by = Object.fromEntries(offered.map(({ id, blocked }) => [id, blocked]));
  assert.equal(by.cerebras, 'cors-free-transport', JSON.stringify(offered));
  assert.equal(by.anthropic, null, JSON.stringify(offered));
  assert.equal(by['amazon-bedrock'], null, JSON.stringify(offered));
  assert.deepEqual(page.errors, []);
});
