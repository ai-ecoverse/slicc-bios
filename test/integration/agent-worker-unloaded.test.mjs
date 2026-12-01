import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { agentUp, ready } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, agent: true, timeout: 120000 });
after(() => chrome.close());

const DIST = 'opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist';
const WORKER = `${DIST}/agent-worker.js`;
const STUCK = "Couldn't start the agent. Retry, or reload the page.";

const swap = (page, text, path = WORKER) =>
  page.evaluate(
    async (path, text) => {
      const names = path.split('/');
      const name = names.pop();
      let dir = await navigator.storage.getDirectory();
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      if (text === undefined) {
        await dir.removeEntry(name).catch(() => {});
        return null;
      }
      const handle = await dir.getFileHandle(name, { create: true });
      const was = await (await handle.getFile()).text();
      if (text !== null) {
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
      }
      return was;
    },
    path,
    text
  );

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

const failed = async (page) => {
  await failedWith(page, STUCK);
  assert.deepEqual(await row(page), {
    state: 'failed',
    error: STUCK,
    actions: ['retry'],
    cones: 0,
  });
};

const up = async (page, label) => {
  await agentUp(page, { label });
  await page.until(() => document.querySelector('slicc-app').model.agent.list().length > 0);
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
