import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { CAP } from '../../src/seed/tools.js';
import { agentUp, ready, toolsSettled } from './bios.mjs';
import { launch } from './chrome.mjs';
import { TARBALL } from './wasi-pnpm-candidate.mjs';

const listed = JSON.parse(
  readFileSync(new URL('../../src/packages/tools.json', import.meta.url), 'utf8')
);
const ROUND_TWO = Object.values(listed)
  .filter((entry) => !entry.first)
  .map((entry) => `tools:${entry.id}`);

const withAgent = await launch({ agent: true, intercept: [TARBALL], timeout: 120000 });
const without = await launch({ intercept: [TARBALL], timeout: 120000 });
after(() => Promise.all([withAgent.close(), without.close()]));

function record() {
  if (location.pathname !== '/os/') return;
  const log = [];
  globalThis.toolsOrder = log;
  const attach = () => {
    const updates = document.querySelector('slicc-app')?.model?.updates;
    if (typeof updates?.on !== 'function') return setTimeout(attach, 20);
    let agent = null;
    const seen = new Set();
    const note = (line) => log.push({ line, at: Math.round(performance.now()) });
    const agentRow = (list) => {
      const state = list.find((item) => item.id === 'agent')?.state ?? null;
      if (state === agent) return;
      agent = state;
      note(`agent ${state}`);
    };
    const toolRows = (list) => {
      for (const row of list) {
        if (!row.id.startsWith('tools:')) continue;
        const key = `${row.id} ${row.state}`;
        if (seen.has(key)) continue;
        seen.add(key);
        note(key);
      }
    };
    agentRow(updates.list());
    toolRows(updates.packages());
    updates.on('items', agentRow);
    updates.on('packages', toolRows);
    note('recording');
  };
  attach();
}

const order = (page) => page.evaluate(() => globalThis.toolsOrder ?? []);
const firstAt = (log, test) => log.findIndex((entry) => test(entry.line));
const roundTwoStarts = (log) =>
  firstAt(log, (line) => ROUND_TWO.some((id) => line === `${id} installing`));

test('a fresh profile installs seven’s second tools round only after the agent’s first start attempt ends, and then installs every tool', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await withAgent.page(t);
  await page.init(record);
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await agentUp(page);
  await toolsSettled(page);
  const log = await order(page);
  const shown = log.map((entry) => entry.line).join('\n');
  const starting = firstAt(log, (line) => line === 'agent starting');
  assert.ok(starting >= 0, `the agent row never said starting:\n${shown}`);
  assert.ok(
    firstAt(log, (line) => line === 'recording') < starting,
    `the recorder attached after the start began:\n${shown}`
  );
  const ended = log.findIndex(
    (entry, i) => i > starting && entry.line.startsWith('agent ') && entry.line !== 'agent starting'
  );
  assert.ok(ended > starting, `the agent’s start attempt never ended:\n${shown}`);
  const begun = roundTwoStarts(log);
  assert.ok(begun > ended, `round two started before the agent’s start ended:\n${shown}`);
  const rows = await page.evaluate(() =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .filter((row) => row.id.startsWith('tools:'))
      .map((row) => ({
        line: `${row.id} ${row.state}`,
        why: JSON.stringify({
          error: row.error,
          withheld: row.withheld,
          registry: row.registry,
          offered: row.offered,
          log: String(row.log ?? '').slice(-400),
        }),
      }))
  );
  const left = rows.filter((one) => !one.line.endsWith(' installed'));
  assert.deepEqual(
    left.map((one) => one.line),
    [],
    `every tool is installed: ${left.map((one) => `${one.line} ${one.why}`).join('; ')}`
  );
});

test('a fresh profile without an agent installs seven’s second tools round at once after the first, not after the tools’ two-minute cap', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await without.page(t);
  await page.init(record);
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await toolsSettled(page);
  const log = await order(page);
  const shown = log.map((entry) => `${entry.at} ${entry.line}`).join('\n');
  const firstDone = log.filter(
    (entry) =>
      entry.line.endsWith(' installed') && !ROUND_TWO.some((id) => entry.line.startsWith(`${id} `))
  );
  const begun = roundTwoStarts(log);
  assert.ok(firstDone.length > 0 && begun >= 0, `round one or round two never showed:\n${shown}`);
  const waited = log[begun].at - firstDone.at(-1).at;
  assert.ok(
    waited < CAP / 2,
    `round two started ${waited} ms after round one ended, so it waited for the cap:\n${shown}`
  );
});
