import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  agentLogin,
  chrome,
  debug,
  fakeExtension,
  MARK,
  port,
} from './agent-sign-in-held-fixture.mjs';
import { agentUp, boot } from './bios.mjs';

const devtools = (path) => fetch(`http://127.0.0.1:${port}${path}`).then((r) => r.json());

async function client(page, via) {
  await page.evaluate(async (via) => {
    const connection = await globalThis.sliccBrowserHook({
      runtime: via,
      stamp: { uid: 0, user: 'root' },
    });
    const pending = new Map();
    const events = [];
    let next = 0;
    connection.onmessage = (text) => {
      const message = JSON.parse(text);
      if (message.id !== undefined) {
        pending.get(message.id)?.(message);
        pending.delete(message.id);
        return;
      }
      events.push(text);
    };
    window.poller = {
      events,
      close: () => connection.close(),
      send: (method, params = {}) =>
        new Promise((resolve) => {
          next += 1;
          const id = next;
          const timer = setTimeout(() => {
            pending.delete(id);
            resolve({ error: { message: `${method} got no answer` } });
          }, 20000);
          pending.set(id, (message) => {
            clearTimeout(timer);
            resolve(message);
          });
          connection.send(JSON.stringify({ id, method, params }));
        }),
    };
  }, via);
  return {
    send: (method, params) => page.evaluate(([m, p]) => window.poller.send(m, p), [method, params]),
    seen: () => page.evaluate(() => window.poller.events.join('\n')),
    close: () => page.evaluate(() => window.poller.close()),
  };
}

async function heldThroughout(t, page, via) {
  const poller = await client(page, via);
  t.after(() => poller.close().catch(() => {}));
  await poller.send('Target.setDiscoverTargets', { discover: true });
  await poller.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  const before = new Set((await devtools('/json/list')).map((tab) => tab.id));
  const path = `authorize-${via}`;
  await agentLogin(page, path);
  const replies = [];
  const opened = new Set();
  const listed = new Set();
  const attached = new Set();
  let reached = false;
  for (let n = 0; n < 200 && !(reached && n > 40); n += 1) {
    for (const tab of await devtools('/json/list')) {
      if (before.has(tab.id) || tab.type !== 'page') continue;
      opened.add(tab.id);
      if (tab.url.includes(`/${path}`)) reached = true;
    }
    const listing = await poller.send('Target.getTargets');
    replies.push(JSON.stringify(listing));
    for (const info of listing.result?.targetInfos ?? []) listed.add(info.targetId);
    for (const targetId of opened) {
      const answer = await poller.send('Target.attachToTarget', { targetId, flatten: true });
      replies.push(JSON.stringify(answer));
      if (answer.result?.sessionId) attached.add(targetId);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(reached, 'the agent’s sign-in popup never reached the authorization page');
  assert.equal(await page.evaluate(() => window.mcpAnswer), null);
  for (const id of opened) {
    assert.ok(!listed.has(id), 'the agent’s sign-in popup was listed');
    assert.ok(!attached.has(id), 'the agent’s sign-in popup was attached');
  }
  const all = `${replies.join('\n')}\n${await poller.seen()}`;
  assert.ok(!all.includes(MARK), 'a message carried the popup’s URL fragment');
  await page.evaluate(() => window.mcpAbort.abort());
  await page.until(() => window.mcpAnswer !== null);
}

test('the agent’s real MCP sign-in popup is held through the marker on slicc-extension: a client polling and attaching throughout never lists it', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await page.init(debug);
  await boot(page, undefined, { tools: false });
  await agentUp(page);
  await heldThroughout(t, page, 'extension');
  assert.deepEqual(page.errors, []);
});
