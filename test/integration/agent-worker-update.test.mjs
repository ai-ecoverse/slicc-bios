import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chrome, DIST, row, swap, up } from './agent-worker-fixture.mjs';
import { agentUp, ready } from './bios.mjs';

const HOLD = 'seven-test-agent-hold';

const locks = (page) =>
  page.evaluate(async () => {
    const { held, pending } = await navigator.locks.query();
    return { held: held.map((lock) => lock.name), pending: pending.map((lock) => lock.name) };
  });

test('an agent update found while the agent starts waits for the worker to connect, then offers Restart agent', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await agentUp(page);
  const original = await swap(page, null);
  await swap(page, original, `${DIST}/agent-worker-held.js`);
  await swap(
    page,
    [
      'const early = [];',
      'const keep = (event) => early.push(event);',
      'self.addEventListener("message", keep);',
      'await new Promise((resolve) => {',
      `  const channel = new BroadcastChannel(${JSON.stringify(HOLD)});`,
      '  channel.onmessage = () => {',
      '    channel.close();',
      '    resolve();',
      '  };',
      '});',
      'await import("./agent-worker-held.js");',
      'self.removeEventListener("message", keep);',
      'for (const { data, ports } of early)',
      '  self.dispatchEvent(new MessageEvent("message", { data, ports: [...ports] }));',
      '',
    ].join('\n')
  );
  t.after(async () => {
    await swap(page, original).catch(() => {});
    await swap(page, undefined, `${DIST}/agent-worker-held.js`).catch(() => {});
  });
  const lock = await readFile(
    new URL('../../src/packages/agent/pnpm-lock.yaml', import.meta.url),
    'utf8'
  );
  chrome.overrides.set('/packages/agent/pnpm-lock.yaml', `${lock}# updated\n`);
  t.after(() => chrome.overrides.delete('/packages/agent/pnpm-lock.yaml'));
  await page.reload();
  await ready(page, undefined, { tools: false });
  await page
    .within(50 * 1000, async () => {
      const { held, pending } = await navigator.locks.query();
      const install = (lock) => lock.name === 'slicc-agent-install';
      return held.some(install) && pending.some(install);
    })
    .catch(async (error) => {
      throw new Error(
        `${error.message}\n${JSON.stringify({ ...(await row(page)), ...(await locks(page)) })}`
      );
    });
  const waiting = await row(page);
  assert.equal(waiting.cones, 0);
  assert.notEqual(waiting.state, 'ready');
  assert.equal(
    await page.evaluate(
      () =>
        document
          .querySelector('slicc-app')
          .model.updates.list()
          .find((entry) => entry.id === 'agent').progress ?? null
    ),
    null
  );

  await page.evaluate((name) => {
    const channel = new BroadcastChannel(name);
    window.sliccHold = setInterval(() => channel.postMessage('go'), 200);
  }, HOLD);
  await up(page, 'agent after the hold');
  await page.evaluate(() => clearInterval(window.sliccHold));
  await page
    .within(5 * 60 * 1000, () => {
      const item = document
        .querySelector('slicc-app')
        .model.updates.list()
        .find((entry) => entry.id === 'agent');
      return item?.state === 'ready' && item.actions.includes('restart-agent');
    })
    .catch(async (error) => {
      throw new Error(`${error.message}\n${JSON.stringify(await row(page))}`);
    });
});
