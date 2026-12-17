import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentState, agentUp, connectAccount, connected, listsAccount, ready } from './bios.mjs';
import {
  AGENT_KEYS,
  ANSWER,
  BEDROCK,
  chrome,
  cli,
  SNAPSHOT_KEYS,
  STATUSES,
  slicc,
} from './inventory-fixture.mjs';

const KEY = 'dummy-bedrock-key-0000';

const SENTINEL = 'INVENTORY-PROMPT-SENTINEL-4Z';

function checkSnapshot(snapshot) {
  assert.deepEqual(
    Object.keys(snapshot).filter((key) => !SNAPSHOT_KEYS.includes(key)),
    [],
    JSON.stringify(snapshot)
  );
  assert.equal(snapshot.v, 1);
  assert.match(snapshot.instance.id, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(Object.keys(snapshot.instance).sort(), ['id', 'name']);
  assert.match(snapshot.instance.name, /^SLICC on /);
  assert.deepEqual(Object.keys(snapshot.counts), STATUSES);
  assert.equal(
    Object.values(snapshot.counts).reduce((sum, n) => sum + n, 0),
    snapshot.agents.length
  );
  for (const agent of snapshot.agents) {
    assert.deepEqual(
      Object.keys(agent).filter((key) => !AGENT_KEYS.includes(key)),
      [],
      JSON.stringify(agent)
    );
    assert.match(agent.id, /^[A-Za-z0-9_-]{22}$/);
    assert.ok(STATUSES.includes(agent.status));
  }
}

test('slicc agents lists the agents over a local link, once and as they run, with opaque ids and no prompt or answer in any line', {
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

  const once = slicc(page, ['agents', '--signal', 'stdio']);
  current = once;
  const code = await once.exited;
  if (code !== 0)
    assert.fail(
      `slicc agents exited ${code}: ${once.stderr.join('')}\n${once.lines.join('\n')}\n${await agentState(page)}`
    );
  const [snapshot] = once.events.filter((event) => event.event === 'inventory');
  assert.ok(snapshot, once.lines.join('\n'));
  checkSnapshot(snapshot);
  assert.equal(snapshot.agents[0].kind, 'cone');
  assert.equal(snapshot.agents[0].provider, 'amazon-bedrock');
  assert.equal(snapshot.agents[0].status, 'idle');
  assert.notEqual(snapshot.agents[0].id, 'cone');

  const watcher = slicc(page, ['agents', '--signal', 'stdio', '--watch']);
  current = watcher;
  t.after(() => watcher.node.kill('SIGINT'));
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.state === 'connected')
  );
  const seen = (status) =>
    watcher.events.some(
      (event) => event.event === 'inventory' && event.agents[0]?.status === status
    );
  for (let i = 0; i < 240 && !seen('idle'); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(seen('idle'), watcher.lines.join('\n'));
  const prompt = slicc(page, ['prompt', '--signal', 'stdio', SENTINEL]);
  current = prompt;
  assert.equal(await prompt.exited, 0, prompt.stderr.join(''));
  assert.ok(prompt.lines.join('\n').includes(ANSWER));
  current = watcher;
  const ran = () => {
    const at = watcher.events.findIndex(
      (event) => event.event === 'inventory' && event.agents[0]?.status === 'running'
    );
    return (
      at >= 0 &&
      watcher.events
        .slice(at)
        .some((event) => event.event === 'inventory' && event.agents[0]?.status === 'idle')
    );
  };
  for (let i = 0; i < 240 && !ran(); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(ran(), watcher.lines.join('\n'));
  const devices = await page.evaluate(
    () => document.querySelector('slicc-app').model.network.status().links.devices
  );
  assert.ok(
    devices.every((d) => d.controlling !== 'watch'),
    JSON.stringify(devices)
  );
  watcher.node.kill('SIGINT');
  assert.equal(await watcher.exited, 0, watcher.stderr.join(''));
  const inventories = watcher.events.filter((event) => event.event === 'inventory');
  for (const each of inventories) checkSnapshot(each);
  const ids = new Set(inventories.map((each) => each.agents[0].id));
  assert.deepEqual([...ids], [snapshot.agents[0].id]);
  assert.equal(new Set(inventories.map((each) => each.instance.id)).size, 1);
  const all = [...once.lines, ...watcher.lines, ...once.stderr, ...watcher.stderr].join('\n');
  for (const secret of [SENTINEL, ANSWER, KEY, BEDROCK, '"id":"cone"', '"parent":"cone"', 'sliccy'])
    assert.equal(all.includes(secret), false, `${secret} reached slicc agents`);
});
