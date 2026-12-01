import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, agent: true, timeout: 120000 });
after(() => chrome.close());

const WORKER = 'opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist/agent-worker.js';
const STUCK = "Couldn't start the agent. Retry, or reload the page.";

const swap = (page, text) =>
  page.evaluate(
    async (path, text) => {
      const names = path.split('/');
      const name = names.pop();
      let dir = await navigator.storage.getDirectory();
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      const handle = await dir.getFileHandle(name);
      const was = await (await handle.getFile()).text();
      if (text !== null) {
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
      }
      return was;
    },
    WORKER,
    text
  );

const row = (page) =>
  page.evaluate(() => {
    const { updates, agent } = document.querySelector('slicc-app').model;
    const item = updates.list().find((entry) => entry.id === 'agent');
    return {
      state: item?.state ?? null,
      error: item?.error ?? null,
      actions: item?.actions ?? [],
      cones: agent?.list?.().length ?? 0,
    };
  });

test('an agent worker that doesn’t load fails the start with Retry instead of leaving the chat starting, and Retry starts it once it loads', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await agentUp(page);
  const original = await swap(page, 'import "./seven-left-this-out.js";\n');
  t.after(() => swap(page, original).catch(() => {}));
  await page.reload();
  await ready(page, undefined, { tools: false });
  await page
    .within(
      5 * 60 * 1000,
      (stuck) => {
        const { updates } = document.querySelector('slicc-app').model;
        const item = updates.list().find((entry) => entry.id === 'agent');
        return item?.state === 'failed' && item.error === stuck;
      },
      STUCK
    )
    .catch(async (error) => {
      throw new Error(`${error.message}\n${JSON.stringify(await row(page))}`);
    });
  assert.deepEqual(await row(page), {
    state: 'failed',
    error: STUCK,
    actions: ['retry'],
    cones: 0,
  });

  await swap(page, original);
  await page.evaluate(() => {
    window.sliccRetry = document
      .querySelector('slicc-app')
      .model.updates.act('agent', 'retry')
      .then(
        () => 'done',
        (error) => error.message
      );
  });
  assert.equal(await page.until(() => window.sliccRetry), 'done');
  await agentUp(page, { label: 'agent after Retry' });
  await page.until(() => document.querySelector('slicc-app').model.agent.list().length > 0);
});
