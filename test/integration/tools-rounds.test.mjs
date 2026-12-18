import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolsSettled } from './bios.mjs';
import { shorter } from './limits.mjs';
import {
  act,
  chrome,
  JQ,
  jqRow,
  listed,
  prepare,
  registry,
  rows,
  sh,
  TOOLS,
  versionOf,
} from './tools-fixture.mjs';

const IDLE = 10;

test('a tools round whose pnpm goes quiet gives up after its idle limit and releases the pnpm store, so the tools settle and the agent install still finishes', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  prepare();
  registry.hold = /\/@ai-ecoverse\/wasm-jq\/-\/wasm-jq-[^/]+\.tgz$/;
  await shorter(chrome, { PNPM_IDLE: IDLE });
  await page.goto('/');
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
  assert.match(log, new RegExp(`pnpm wrote nothing for ${IDLE} s`), log);
  const later = (await rows(page)).filter((row) => !listed[row.name]?.first);
  if (!later.every((row) => row.state === 'installed')) {
    const logs = await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .filter((row) => row.id.startsWith('tools:') && row.state === 'failed')
        .map((row) => `${row.id}:\n${String(row.log ?? '').slice(-3000)}`)
    );
    const locks = await page.evaluate(async () => JSON.stringify(await navigator.locks.query()));
    console.log(`TOOLS-PROBE failed rows logs:\n${logs.join('\n----\n')}\nlocks ${locks}`);
  } else console.log('TOOLS-PROBE clean');
  assert.ok(
    later.every((row) => row.state === 'installed'),
    `the second round still installs: ${JSON.stringify(later)}`
  );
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
  registry.hold = null;
  assert.equal(await act(page, 'tools:jq', 'retry'), 'ok', 'the failed round runs again');
  assert.equal((await jqRow(page)).state, 'installed');
  assert.ok(await versionOf(page, `${TOOLS}/${JQ}`), 'jq is installed once npm answers');
  assert.deepEqual(page.errors, []);
});

test('while the first tools round runs, a tool’s command says seven is still installing it; once the round ends, an installed tool runs and one that didn’t install is plainly not found', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  prepare();
  registry.hold = /\/@ai-ecoverse\/wasm-jq\/-\/wasm-jq-[^/]+\.tgz$/;
  t.after(() => {
    registry.hold = null;
  });
  await shorter(chrome, { PNPM_IDLE: IDLE });
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/');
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
    'jq --version; echo "rc=$?"; command -v jq || echo "no-jq"; less --version | head -1; test -e /opt/slicc/pending || echo "no-pending"'
  );
  assert.match(after.out, /jq: command not found/, after.out);
  assert.doesNotMatch(after.out, /still installing/, after.out);
  assert.match(after.out, /^rc=127$/m, after.out);
  assert.match(after.out, /^no-jq$/m, after.out);
  assert.match(after.out, /^less \d/m, 'a tool that installed runs');
  assert.match(after.out, /^no-pending$/m, after.out);
  assert.deepEqual(page.errors, []);
});
