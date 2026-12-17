import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connectAccount, connected, listsAccount, ready, run, shows } from './bios.mjs';
import { BEDROCK, chrome, hub, KEY, llm } from './remote-fixture.mjs';

test('a webhook from the tray hub reaches the agent as a lick, without secret headers', {
  timeout: 35 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page);
  await page.evaluate((url) => localStorage.setItem('slicc-os.tray-hub', url), hub.url);
  await page.reload();
  await ready(page);
  await agentUp(page);
  await listsAccount(page, 'amazon-bedrock');
  await connectAccount(page, 'amazon-bedrock', KEY);
  await connected(page, 'amazon-bedrock');
  await page.until(
    () => document.querySelector('slicc-app').model.network.status().links?.webhookUrl
  );
  assert.equal(
    await page.evaluate(
      () => document.querySelector('slicc-app').model.network.status().links.webhookUrl
    ),
    `${hub.url}/webhook/w1`
  );
  await run(
    page,
    `mkdir -p /root/.slicc/webhooks && echo '{ "target": "cone", "message": "Deploy finished" }' > /root/.slicc/webhooks/deploy.json && echo hook-ready`
  );
  await shows(page, 'hook-ready');
  await new Promise((resolve) => setTimeout(resolve, 2000));
  hub.send({
    type: 'webhook.event',
    webhookId: 'deploy',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer hush-hush',
      'x-github-delivery': 'd-1',
    },
    body: { ref: 'refs/heads/main', marker: 'webhook-marker-42' },
    timestamp: new Date().toISOString(),
  });
  const asked = () =>
    llm.requests.filter((r) => r.url.startsWith(BEDROCK) && r.body.includes('webhook-marker-42'));
  for (let i = 0; i < 240 && !asked().length; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 250));
  const [request] = asked();
  assert.ok(request, 'the agent ran on the webhook');
  assert.match(request.body, /Deploy finished/);
  assert.match(request.body, /channel=\\"webhook\\"/);
  assert.doesNotMatch(request.body, /hush-hush/);
});
