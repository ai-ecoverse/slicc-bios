import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, row, swap, up } from './agent-worker-fixture.mjs';
import { agentUp, ready } from './bios.mjs';

const STUCK = "Couldn't start the agent. Retry, or reload the page.";

const failedWith = (page, stuck) =>
  page
    .within(
      5 * 60 * 1000,
      (stuck) => {
        const { updates } = document.querySelector('slicc-app').model;
        const item = updates.list().find((entry) => entry.id === 'agent');
        return item?.state === 'failed' && item.error === stuck;
      },
      stuck
    )
    .catch(async (error) => {
      throw new Error(`${error.message}\n${JSON.stringify(await row(page))}`);
    });

const retry = async (page) => {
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
};

const failed = async (page) => {
  await failedWith(page, STUCK);
  assert.deepEqual(await row(page), {
    state: 'failed',
    error: STUCK,
    actions: ['retry'],
    cones: 0,
  });
};

test('an agent worker that doesn’t load or throws before it connects fails the start with Retry instead of leaving the chat starting, and Retry starts it once it loads', {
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
  await failed(page);

  await swap(page, 'throw new Error("seven broke this on purpose");\n');
  await retry(page);
  await failed(page);

  await swap(page, original);
  await retry(page);
  await up(page, 'agent after Retry');
});
