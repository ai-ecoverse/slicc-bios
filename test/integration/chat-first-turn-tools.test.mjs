import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connectAccount, ready } from './bios.mjs';
import {
  chrome,
  eventually,
  helpers,
  KEY,
  persisted,
  storageStub,
  toolResults,
} from './chat-fixture.mjs';

test('a fresh profile’s first agent turn finds seven’s tools after boot: rg runs and curl reaches an https upstream, since the agent waits for them to settle', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.init(persisted);
  await page.init(storageStub);
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await agentUp(page);
  await connectAccount(page, 'amazon-bedrock', KEY);
  await page.until(() =>
    document.querySelector('slicc-app').dock.api.panels.some((panel) => panel.id === 'chat:cone')
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(
    () => !!window.chatView() && !!window.deep(window.chatView().shadowRoot, 'textarea')
  );
  const before = toolResults.length;
  await page.evaluate(() => window.deep(window.chatView().shadowRoot, 'textarea').focus());
  await page.insert(
    'RUN: rg --version | head -1 && curl -sI https://tools.example.test/ | tr -d "\\r"'
  );
  await page.enter();
  await eventually(() => toolResults.length > before, 120000);
  const result = toolResults[before];
  assert.match(result.text, /^ripgrep \d/m, JSON.stringify(result));
  assert.match(result.text, /^x-upstream: tools$/im, JSON.stringify(result));
  assert.notEqual(result.status, 'error', JSON.stringify(result));
});
