import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  agentLogin,
  authorized,
  chrome,
  debug,
  fakeExtension,
} from './agent-sign-in-held-fixture.mjs';
import { agentUp, boot } from './bios.mjs';

const UNHELD = "SLICC couldn't protect the sign-in window. Try again.";

test('with no bios holder answering, the agent’s MCP sign-in fails and never opens the authorization page', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await page.init(debug);
  await boot(page, undefined, { tools: false });
  await agentUp(page);
  await page.evaluate(() => {
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (data) {
      if (data?.type === 'hold') return;
      return post.call(this, data);
    };
  });
  const asked = authorized.length;
  await agentLogin(page, 'authorize-unheld');
  await page.within(60000, () => window.mcpAnswer !== null);
  assert.equal(await page.evaluate(() => window.mcpAnswer), UNHELD);
  assert.equal(authorized.length, asked, 'the authorization page was requested');
  assert.deepEqual(page.errors, []);
});
