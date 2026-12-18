import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, handedOff, prompt, ready, run, shows } from './bios.mjs';
import {
  asked,
  blockedBy,
  chrome,
  cutoverMock,
  locks,
  log,
  photos,
  press,
  SEVEN_WORKERS,
  seeded,
  shownPrompt,
  snapshot,
  steps,
  untouchedAfterCancel,
  WAITING,
  WRITERS,
} from './cutover-fixture.mjs';

const CLOSE_OTHERS = 'Close all other SLICC tabs and workers using this storage, then retry.';

test('a normal boot with no cutover state shows no prompt, and seven hands no kernel a cutover hook without the debug flag or the exact protocol', async (t) => {
  const page = await chrome.page(t);
  await page.init(cutoverMock);
  await boot(page);
  assert.deepEqual(await log(page), []);
  assert.equal(await page.evaluate(() => typeof globalThis.sliccCutoverKernel), 'undefined');
  assert.equal(await page.evaluate(shownPrompt, 'cutover-required'), null);
  assert.ok((await locks(page)).held.includes(`${WRITERS} shared`));
  await blockedBy(page, { first: 'cutover-required', debug: false });
  await ready(page, [prompt], { tools: false });
  assert.equal(await page.evaluate(() => typeof globalThis.sliccCutoverKernel), 'function');
  assert.equal(await page.evaluate(() => globalThis.sliccKernelDebug), undefined);
  assert.deepEqual(await log(page), []);
  await run(page, 'cat /home/nothing-here 2>/dev/null || echo plain-$((30+3))');
  await shows(page, 'plain-33');
  assert.deepEqual(await log(page), []);
  await blockedBy(page, { first: 'cutover-required', protocol: false });
  await ready(page, [prompt], { tools: false });
  assert.equal(await page.evaluate(() => globalThis.sliccKernelDebug), true);
  assert.equal(await page.evaluate(() => globalThis.sliccCutoverKernel.protocol), undefined);
  assert.deepEqual(await log(page), []);
  assert.equal(await page.evaluate(shownPrompt, 'cutover-required'), null);
});

test('cutover-required asks before anything changes, says what the update means, and Cancel leaves the storage byte for byte as it was', async (t) => {
  const page = await seeded(t);
  await blockedBy(page, { first: 'cutover-required' });
  const shown = await asked(page, 'cutover-required');
  assert.deepEqual(shown, {
    title: 'Update SLICC’s storage?',
    scope: `Storage: SLICC’s files in this browser (${new URL(chrome.url).host})`,
    lead: 'This version of SLICC keeps its files in a faster format, so it has to update this storage before it can open it. SLICC won’t convert this storage unless you choose Update storage.',
    steps: ['Before you update, close all other SLICC tabs and workers using this storage.'],
    facts: [
      'Older versions of SLICC can’t open this storage after the update.',
      'Until the update commits, you can cancel the conversion. Once it has committed, it can’t be undone.',
      'Going back to an older version of SLICC later needs a separate backup of this storage, made before the update and verified. Resetting SLICC’s version in place doesn’t bring the old format back. SLICC doesn’t make this backup for you.',
    ],
    choices: [
      ['cancel', 'Cancel'],
      ['confirm', 'Update storage'],
    ],
    parent: 'sp-theme',
  });
  await photos(page, 'required', 'cutover-required');
  await untouchedAfterCancel(page, 'cutover-required');
  await photos(page, 'cancelled', 'cancelled');
  assert.deepEqual(await steps(page, 'lease'), []);
  assert.deepEqual(
    (await page.evaluate(() => globalThis.sliccLiveWorkers())).filter((name) =>
      SEVEN_WORKERS.includes(name)
    ),
    []
  );
});

test('close-other-tabs: a follower makes the lease busy, closing it retries nothing on its own, Retry quiesces seven’s workers, holds new tabs back and boots', async (t) => {
  const a = await seeded(t);
  await blockedBy(a, { first: 'cutover-required', hold: true });
  await asked(a, 'cutover-required');
  const b = await a.tab();
  await b.goto('/');
  await handedOff(b);
  await a.until(
    async () =>
      (await navigator.locks.query()).held.filter(({ name }) => name.startsWith('slicc-tab:'))
        .length === 2
  );
  await press(a, 'confirm');
  const close = await asked(a, 'close-other-tabs', 60000);
  assert.equal(close.lead, CLOSE_OTHERS);
  assert.equal(close.facts.length, 3);
  assert.deepEqual(close.choices, [
    ['cancel', 'Cancel'],
    ['retry', 'Retry'],
  ]);
  const [busy] = await steps(a, 'lease');
  assert.equal(busy.status, 'busy');
  assert.ok(busy.held.includes(`${WRITERS} shared`), JSON.stringify(busy));
  assert.ok(!busy.held.includes(`${WRITERS} exclusive`), JSON.stringify(busy));
  await photos(a, 'close-other-tabs', 'close-other-tabs');

  await b.close();
  await a.until(async () => {
    const { held } = await navigator.locks.query();
    return (
      held.filter(({ name }) => name.startsWith('slicc-tab:')).length === 1 &&
      held.filter(({ name }) => name === 'slicc-storage-writers').length === 1
    );
  });
  await a.evaluate(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    for (const type of ['focus', 'online', 'pageshow', 'storage'])
      window.dispatchEvent(new Event(type));
    await new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = resolve;
      port2.postMessage(null);
    });
  });
  assert.equal((await steps(a, 'lease')).length, 1, 'seven retried without a click');
  assert.ok(await a.evaluate(shownPrompt, 'close-other-tabs'));

  await press(a, 'retry');
  await a.until(() => globalThis.sliccCutoverLog.some(({ step }) => step === 'holding'));
  const [, held] = await steps(a, 'lease');
  assert.equal(held.status, 'held');
  assert.ok(held.held.includes(`${WRITERS} exclusive`), JSON.stringify(held));
  assert.equal(held.held.filter((name) => name.startsWith('slicc-tab:')).length, 1);
  assert.deepEqual(
    held.pending.filter((name) => name.startsWith(WRITERS) || name.startsWith('slicc-agent')),
    []
  );
  assert.deepEqual(held.census, { windows: 0, shared: 0 });
  assert.deepEqual(
    held.workers.filter((name) => SEVEN_WORKERS.includes(name)),
    []
  );
  assert.ok(await a.evaluate(shownPrompt, 'working'));

  const c = await a.tab();
  await c.goto('/');
  await c.until(
    (waiting) => document.querySelector('[data-step="opfs"] output')?.value?.includes(waiting),
    WAITING
  );
  assert.equal(
    await c.evaluate(() => document.querySelector('[data-step="opfs"]').dataset.state),
    'active'
  );
  assert.ok((await locks(a)).pending.includes(`${WRITERS} shared`));

  await a.send('Page.bringToFront');
  await a.evaluate(() => globalThis.sliccCutoverCommit());
  await ready(a, [prompt], { tools: false }).catch(async (cause) => {
    const seen = await a.evaluate(() => {
      const app = document.querySelector('slicc-app');
      return {
        visible: document.visibilityState,
        role: app?.model?.tabs?.state(),
        panels: app?.dock?.api.panels.map(({ id }) => id),
        cutover: globalThis.sliccCutoverLog.map(({ step }) => step),
      };
    });
    throw new Error(
      `no owner shell after release: ${JSON.stringify(seen)}; errors: ${JSON.stringify(a.errors)}`,
      { cause }
    );
  });
  const [released] = await steps(a, 'released');
  assert.ok(released.held.includes(`${WRITERS} shared`), JSON.stringify(released));
  assert.ok(!released.held.includes(`${WRITERS} exclusive`), JSON.stringify(released));
  await run(a, 'cat /home/kept.txt');
  await shows(a, 'kept-21');
  await handedOff(c);
  await c.until(
    () => document.querySelector('slicc-app')?.model?.tabs?.state().role === 'follower'
  );
  const after = await locks(a);
  assert.ok(after.held.filter((name) => name === `${WRITERS} shared`).length >= 2);
  assert.ok(!after.held.includes(`${WRITERS} exclusive`));
  assert.deepEqual(
    (await log(a)).filter(({ step }) => step === 'click' || step === 'choice'),
    [
      { step: 'click', choice: 'confirm' },
      { step: 'choice', choice: 'confirm' },
      { step: 'click', choice: 'retry' },
      { step: 'choice', choice: 'retry' },
    ]
  );
  assert.equal(await a.evaluate(shownPrompt, 'working'), null);
});

test('cutover-unavailable: a lease seven can’t establish is never offered as a retry, and Cancel changes nothing', async (t) => {
  const page = await seeded(t);
  await blockedBy(page, { first: 'cutover-required' });
  await asked(page, 'cutover-required');
  await page.evaluate(() => {
    navigator.locks.query = () => Promise.reject(new Error('the test took the census away'));
  });
  await press(page, 'confirm');
  const shown = await asked(page, 'cutover-unavailable', 60000);
  assert.equal(shown.title, 'SLICC can’t update this storage');
  assert.match(shown.lead, /can’t make sure that nothing else is writing to this storage/);
  assert.match(shown.lead, /Retrying won’t change that/);
  assert.deepEqual(shown.choices, [['cancel', 'Cancel']]);
  assert.deepEqual(shown.facts, []);
  const [unknown] = await steps(page, 'lease');
  assert.equal(unknown.status, 'unknown');
  assert.ok(!unknown.held.includes(`${WRITERS} exclusive`), JSON.stringify(unknown));
  await photos(page, 'unavailable', 'cutover-unavailable');
  const before = await page.evaluate(snapshot);
  await press(page, 'cancel');
  await page.until(() => document.querySelector('main[data-cutover="cancelled"]'));
  assert.deepEqual(await page.evaluate(snapshot), before);
  assert.equal((await steps(page, 'lease')).length, 1);
  assert.deepEqual(
    (await steps(page, 'blocked')).map(({ reason, retryable }) => [reason, retryable]),
    [
      ['cutover-required', false],
      ['cutover-unavailable', false],
    ]
  );
});

test('ambiguous-legacy-rename asks for a verified export, offers nothing but Cancel, and neither Cancel nor leaving the page touches either tree', async (t) => {
  const page = await seeded(t);
  await blockedBy(page, { first: 'ambiguous-legacy-rename' });
  const shown = await asked(page, 'ambiguous-legacy-rename');
  assert.equal(shown.title, 'This storage needs an export first');
  assert.match(shown.lead, /won’t merge, delete, overwrite or hide either folder/);
  assert.match(shown.steps.join(' '), /export to separate storage, each verified on its own/);
  assert.deepEqual(shown.choices, [['cancel', 'Cancel']]);
  await photos(page, 'ambiguous', 'ambiguous-legacy-rename');
  const said = await untouchedAfterCancel(page, 'ambiguous-legacy-rename');
  assert.match(said, /left both folders and their metadata as they were/);
  await photos(page, 'kept-both', 'cancelled');
  await blockedBy(page, { first: 'ambiguous-legacy-rename' });
  await asked(page, 'ambiguous-legacy-rename');
  const before = await page.evaluate(snapshot);
  await page.goto('/manifest.json');
  assert.deepEqual(await page.evaluate(snapshot), before);
});
