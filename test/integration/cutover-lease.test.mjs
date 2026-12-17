import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handedOff, prompt, ready, run, shows } from './bios.mjs';
import {
  asked,
  blockedBy,
  locks,
  media,
  photos,
  press,
  renderedCutover,
  seeded,
  snapshot,
  steps,
  untouchedAfterCancel,
  WAITING,
  WRITERS,
} from './cutover-fixture.mjs';

function pendingWriter() {
  const code = `
    onmessage = async ({ data }) => {
      if (data !== 'start') return;
      await navigator.locks.request('slicc-storage-writers', { mode: 'shared' }, async () => {
        const root = await navigator.storage.getDirectory();
        const home = await root.getDirectoryHandle('home');
        const handle = await home.getFileHandle('pending.txt', { create: true });
        const writable = await handle.createWritable();
        await writable.write('after');
        postMessage('written');
        await new Promise((resolve) => {
          onmessage = ({ data }) => data === 'close' && resolve();
        });
        await writable.close();
        postMessage('closed');
      });
    };
  `;
  const said = [];
  const worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  worker.onmessage = ({ data }) => said.push(data);
  worker.postMessage('start');
  globalThis.sliccPendingWriter = { worker, said };
}

const pendingText = (page) =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const home = await root.getDirectoryHandle('home');
    return (await (await home.getFileHandle('pending.txt')).getFile()).text();
  });

test('a kernel that fails with no known outcome while holding the lease keeps it, so no managed writer starts until the tab goes, and seven never claims it left the storage alone', async (t) => {
  const a = await seeded(t);
  await blockedBy(a, { first: 'cutover-required', hold: true, fail: 'unknown' });
  await asked(a, 'cutover-required');
  await press(a, 'confirm');
  await a.until(() => globalThis.sliccCutoverLog.some(({ step }) => step === 'holding'));
  await photos(a, 'working', 'working');
  await a.evaluate(() => globalThis.sliccCutoverCommit());
  const said = await a.until(
    () => document.querySelector('main[data-cutover="interrupted"]')?.textContent
  );
  assert.match(said, /SLICC stopped while updating its storage/);
  assert.match(said, /doesn’t know whether the update finished/);
  assert.match(said, /Error: the mock kernel lost its worker during the commit/);
  assert.doesNotMatch(said, /left this storage as it was/);
  await photos(a, 'interrupted', 'interrupted');
  const [lease] = await steps(a, 'lease');
  assert.equal(lease.status, 'held');
  assert.ok((await locks(a)).held.includes(`${WRITERS} exclusive`));
  const c = await a.tab();
  await c.goto('/');
  await c.until(
    (waiting) => document.querySelector('[data-step="opfs"] output')?.value?.includes(waiting),
    WAITING
  );
  await a.close();
  await handedOff(c);
});

test('a kernel that aborts before its commit while holding the lease gets it released, and seven says nothing changed', async (t) => {
  const page = await seeded(t);
  await blockedBy(page, { first: 'cutover-required', fail: 'abort' });
  await asked(page, 'cutover-required');
  const before = await page.evaluate(snapshot);
  await press(page, 'confirm');
  const said = await page.until(
    () => document.querySelector('main[data-cutover="cancelled"]')?.textContent
  );
  assert.match(said, /stopped before the conversion committed/);
  assert.deepEqual(await page.evaluate(snapshot), before);
  await photos(page, 'stopped-before-commit', 'cancelled');
  const [lease] = await steps(page, 'lease');
  assert.equal(lease.status, 'held');
  assert.ok(lease.held.includes(`${WRITERS} exclusive`));
  const now = await locks(page);
  assert.ok(now.held.includes(`${WRITERS} shared`), JSON.stringify(now));
  assert.ok(!now.held.includes(`${WRITERS} exclusive`), JSON.stringify(now));
});

for (const wide of [1280, 420])
  test(`the mounted cutover dialog and app at ${wide} follow live OS and app theme changes`, async (t) => {
    const page = await seeded(t);
    await blockedBy(
      page,
      { first: 'cutover-required' },
      { width: wide, system: 'light', setting: 'system' }
    );
    await asked(page, 'cutover-required');
    await page.send('Page.bringToFront');
    await page.evaluate(() => {
      const app = document.querySelector('slicc-app');
      const events = [];
      globalThis.sliccThemeEvents = events;
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) =>
        events.push(`system ${e.matches ? 'dark' : 'light'}`)
      );
      app.model.settings.on('settings', () =>
        events.push(`setting ${app.model.settings.get().color}`)
      );
    });
    const observe = async (step, wanted, preference) => {
      const seen = await page.within(10000, renderedCutover, {
        color: wanted,
        system: preference,
        width: wide,
        reason: 'cutover-required',
      });
      t.diagnostic(`live theme ${step} at ${wide}: ${JSON.stringify(seen)}`);
      return seen;
    };
    await observe('initial', 'light', 'light');
    await media(page, 'dark');
    const changed = await observe('OS switched', 'dark', 'dark');
    assert.equal(changed.setting, 'system');
    await page.evaluate(() => document.querySelector('slicc-app').toggleColor());
    const selected = await observe('app switched light', 'light', 'dark');
    assert.equal(selected.setting, 'light');
    await media(page, 'light');
    await observe('OS switched with explicit setting', 'light', 'light');
    await page.evaluate(() => document.querySelector('slicc-app').toggleColor());
    await observe('app switched dark', 'dark', 'light');
    assert.deepEqual(await steps(page, 'choice'), [], 'theme changes never answer the prompt');
    await press(page, 'cancel');
    await page.until(() => document.querySelector('main[data-cutover="cancelled"]'));
  });

test('unknown notices and notices without a scope offer only Cancel', async (t) => {
  const page = await seeded(t);
  for (const [scenario, state] of [
    [{ first: 'unexpected-reason' }, 'blocked'],
    [{ first: 'cutover-required', unscoped: true }, 'unscoped'],
  ]) {
    await blockedBy(page, scenario);
    const shown = await asked(page, state);
    assert.deepEqual(shown.choices, [['cancel', 'Cancel']]);
    assert.equal(Boolean(shown.scope), !scenario.unscoped);
    await photos(page, state, state);
    await untouchedAfterCancel(page, scenario.first);
  }
});

test('a managed writer with a close still pending keeps the lease from being held: past the bound it is busy, and once the close lands Retry gets a lease that sees it', async (t) => {
  const page = await seeded(t);
  await run(page, 'printf before > /home/pending.txt && echo seeded-$((50+5))');
  await shows(page, 'seeded-55');
  await blockedBy(page, { first: 'cutover-required' });
  await asked(page, 'cutover-required');
  await page.evaluate(pendingWriter);
  await page.until(() => globalThis.sliccPendingWriter.said.includes('written'));
  assert.equal(await pendingText(page), 'before', 'the write is issued, its close is not');
  await press(page, 'confirm');
  await page.until(async () => {
    const { pending = [] } = await navigator.locks.query();
    return pending.some(
      ({ name, mode }) => name === 'slicc-storage-writers' && mode === 'exclusive'
    );
  });
  assert.deepEqual(await steps(page, 'lease'), [], 'no lease while the close is pending');
  await asked(page, 'close-other-tabs', 30000);
  const [busy] = await steps(page, 'lease');
  assert.equal(busy.status, 'busy');
  assert.equal(busy.landed, 'before');
  assert.equal(await pendingText(page), 'before');
  await page.evaluate(() => globalThis.sliccPendingWriter.worker.postMessage('close'));
  await page.until(() => globalThis.sliccPendingWriter.said.includes('closed'));
  assert.equal(await pendingText(page), 'after');
  assert.equal((await steps(page, 'lease')).length, 1, 'the close landing retried nothing');
  await press(page, 'retry');
  await ready(page, [prompt], { tools: false });
  const [, held] = await steps(page, 'lease');
  assert.equal(held.status, 'held');
  assert.equal(held.landed, 'after', 'the held lease came after the close landed');
  assert.ok(held.held.includes(`${WRITERS} exclusive`), JSON.stringify(held));
});
