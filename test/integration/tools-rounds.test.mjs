import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { toolsSettled } from './bios.mjs';
import {
  act,
  chrome,
  JQ,
  jqRow,
  prepare,
  registry,
  rows,
  sh,
  TOOLS,
  versionOf,
} from './tools-fixture.mjs';

const IDLE = 10;
const HELD = /\/@ai-ecoverse\/wasm-jq\/-\/wasm-jq-[^/]+\.tgz$/;

async function shortForTheHeldRound(page) {
  const shipped = await readFile(new URL('../../src/seed/limits.js', import.meta.url), 'utf8');
  const stock = /^export const PNPM_IDLE = (\d+);$/m.exec(shipped);
  assert.ok(stock, 'src/seed/limits.js exports PNPM_IDLE');
  chrome.overrides.set(
    '/seed/limits.js',
    shipped.replace(
      stock[0],
      `export let PNPM_IDLE = ${IDLE};\nglobalThis.sliccPnpmIdle = (seconds) => {\n  PNPM_IDLE = seconds;\n};`
    )
  );
  return async () => {
    const deadline = Date.now() + 5 * 60 * 1000;
    while (!registry.asked.some((url) => HELD.test(new URL(url).pathname))) {
      if (Date.now() > deadline)
        throw new Error(
          `pnpm never asked for the held jq tarball; asked: ${registry.asked.slice(-5).join(', ')}`
        );
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await page.evaluate((seconds) => globalThis.sliccPnpmIdle(seconds), Number(stock[1]));
  };
}

test('a tools round whose pnpm goes quiet gives up after its idle limit and releases the pnpm store, so the tools settle and the agent install still finishes', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  prepare();
  registry.hold = HELD;
  const stockAgain = await shortForTheHeldRound(page);
  await page.goto('/');
  await stockAgain();
  await toolsSettled(page, 12 * 60 * 1000);
  const jq = await jqRow(page);
  assert.equal(jq.state, 'failed', JSON.stringify(jq));
  const log = await page.evaluate(
    () =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((row) => row.id === 'tools:jq')?.log ?? ''
  );
  assert.match(log, /pnpm wrote nothing for \d+ s/, log);
  registry.hold = null;
  const later = (await rows(page)).filter((row) => row.name !== JQ);
  if (!later.every((row) => row.state === 'installed')) {
    const logs = await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .filter((row) => row.id.startsWith('tools:') && row.state === 'failed')
        .map((row) => `${row.id}: ${String(row.log ?? '').slice(-600)}`)
    );
    assert.fail(`every other tool still installs: ${JSON.stringify(later)}\n${logs.join('\n')}`);
  }
  await page.within(10 * 60 * 1000, () => {
    const agent = document
      .querySelector('slicc-app')
      .model.updates.list()
      .find((item) => item.id === 'agent');
    window.sliccAgentSeen = agent?.state ?? 'absent';
    return !!agent && !/queued|starting|checking|downloading|linking|installing/.test(agent.state);
  });
  const held = await page.evaluate(async () =>
    ((await navigator.locks.query()).held ?? []).map((lock) => lock.name)
  );
  assert.ok(!held.includes('slicc-pnpm-store'), `the pnpm store is free: ${held.join(', ')}`);
  assert.equal(await act(page, 'tools:jq', 'retry'), 'ok', 'the failed round runs again');
  assert.equal((await jqRow(page)).state, 'installed');
  assert.ok(await versionOf(page, `${TOOLS}/${JQ}`), 'jq is installed once npm answers');
  assert.deepEqual(page.errors, []);
});

test('while the first tools round runs, a tool’s command says seven is still installing it; once the round ends, an installed tool runs and one that didn’t install says SLICC couldn’t get it yet', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  prepare();
  registry.hold = HELD;
  t.after(() => {
    registry.hold = null;
  });
  const stockAgain = await shortForTheHeldRound(page);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/');
  await stockAgain();
  const pending = await page.within(5 * 60 * 1000, async () => {
    if (typeof globalThis.sliccKernelClient !== 'function') return false;
    globalThis.pendingClient ??= await globalThis.sliccKernelClient();
    const { status, stdout, stderr } = await globalThis.pendingClient.run(
      ['bash', '-c', 'jq --version; echo "rc=$?"; command -v less'],
      { cwd: '/' }
    );
    const out = `${stdout}${stderr}`;
    window.pendingSeen = out;
    return status === 0 && /still installing/.test(out) && out;
  });
  assert.match(
    pending,
    /^jq: SLICC is still installing it; Install \/ Update shows its progress$/m,
    pending
  );
  assert.match(pending, /^rc=127$/m, pending);
  assert.match(pending, /^\/usr\/bin\/less$/m, 'every tool’s command has its placeholder');

  await toolsSettled(page, 15 * 60 * 1000);
  assert.equal((await jqRow(page)).state, 'failed');
  const after = await sh(
    page,
    'jq --version; echo "rc=$?"; less --version | head -1; ls /opt/slicc/pending/node_modules/slicc-pending-tools/bin'
  );
  assert.match(
    after.out,
    /^jq: SLICC couldn't get it yet; Install \/ Update shows why$/m,
    after.out
  );
  assert.doesNotMatch(after.out, /still installing/, after.out);
  assert.match(after.out, /^rc=127$/m, after.out);
  assert.match(after.out, /^less \d/m, 'a tool that installed runs');
  assert.deepEqual(
    after.out.split('\n').filter((line) => /^\S+$/.test(line) && !line.startsWith('rc=')),
    ['jq'],
    `only jq keeps its placeholder: ${after.out}`
  );
  assert.deepEqual(page.errors, []);
});
