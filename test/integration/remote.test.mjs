import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentState, agentUp, connectAccount, connected, listsAccount, ready } from './bios.mjs';
import { chrome, cli, KEY, slicc } from './remote-fixture.mjs';

test('a linked slicc CLI prompts the agent, watches it, and aborts, over the link', {
  skip: !cli,
  timeout: 35 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page);
  await agentUp(page);
  await listsAccount(page, 'amazon-bedrock');
  await connectAccount(page, 'amazon-bedrock', KEY);
  await connected(page, 'amazon-bedrock');
  let current = null;
  await page.expose('sliccLinkSend', (message) =>
    current?.node.stdin.write(`${JSON.stringify(message)}\n`)
  );

  const watcher = slicc(page, ['watch', '--signal', 'stdio']);
  current = watcher;
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.controlling === 'watch')
  );
  t.after(() => watcher.node.kill('SIGINT'));
  const prompt = slicc(page, ['prompt', '--signal', 'stdio', 'Say hello']);
  current = prompt;
  const code = await prompt.exited;
  if (code !== 0) {
    const devices = await page.evaluate(
      () => document.querySelector('slicc-app').model.network.status().links?.devices
    );
    assert.fail(
      `slicc prompt exited ${code}: ${prompt.stderr.join('')}\nits events: ${JSON.stringify(prompt.events)}\nthe watcher's events: ${JSON.stringify(watcher.events)}\nlinked devices: ${JSON.stringify(devices)}\n${await agentState(page)}`
    );
  }
  const kinds = prompt.events.map((e) => e.t);
  assert.equal(kinds[0], 'user');
  assert.equal(prompt.events[0].text, 'Say hello');
  assert.ok(kinds.includes('text'));
  assert.equal(
    prompt.events
      .filter((e) => e.t === 'text')
      .map((e) => e.delta)
      .join(''),
    'Hello from the remote prompt.'
  );
  assert.deepEqual(prompt.events.at(-1), { t: 'end', reason: 'stop' });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(
    watcher.events.some((e) => e.t === 'user' && e.text === 'Say hello'),
    JSON.stringify(watcher.events)
  );
  assert.ok(watcher.events.some((e) => e.t === 'text'));
  const abort = slicc(page, ['abort', '--signal', 'stdio']);
  current = abort;
  assert.equal(await abort.exited, 0, abort.stderr.join(''));
  assert.match(abort.stderr.join(''), /nothing was running/);
  const devices = await page.evaluate(
    () => document.querySelector('slicc-app').model.network.status().links.devices
  );
  assert.ok(devices.every((d) => d.control?.fixed === true));
});
