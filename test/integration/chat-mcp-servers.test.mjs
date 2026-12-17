import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connected, ready, run, screen, shows } from './bios.mjs';
import { addServer, chrome, helpers, LEDGER } from './chat-fixture.mjs';

test('a server added through the Settings form lands in /etc/slicc/agent/mcp.json as 0600 root:root and connects', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await agentUp(page);
  await addServer(page, 'ledger', `${LEDGER}mcp`);
  await connected(page, 'mcp:ledger');
  await page.until(() => {
    const row = window.settingsPart('.accounts[data-group=mcp] [data-id="mcp:ledger"]');
    return !!row && /Connected/.test(window.deepText(row));
  });
  assert.deepEqual(
    await page.evaluate(() => {
      const { auth, identity, state } = document
        .querySelector('slicc-app')
        .model.settings.accounts()
        .find((item) => item.id === 'mcp:ledger');
      return { auth, identity, state };
    }),
    { auth: 'local', identity: 'ledger.example.com', state: 'connected' }
  );

  await run(
    page,
    `cat /etc/slicc/agent/mcp.json; stat -c 'mcp %U:%G %a' /etc/slicc/agent/mcp.json`
  );
  await shows(page, 'mcp root:root 600');
  const text = await screen(page);
  assert.deepEqual(
    JSON.parse(
      text.slice(text.indexOf('{', text.lastIndexOf('mcp.json')), text.lastIndexOf('}') + 1)
    ),
    { mcpServers: { ledger: { url: `${LEDGER}mcp` } } }
  );
});
