import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { env } from 'node:process';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { launch } from '@ai-ecoverse/slicc-shared-web/harness';
import { pressDeep } from '../bios.mjs';

env.SLICC_CDP_PORTS ??= '9300-9309';

const run = promisify(execFile);
const here = fileURLToPath(new URL('./', import.meta.url));
const pins = JSON.parse(await readFile(new URL('pins.json', import.meta.url), 'utf8'));
const candidate = env.SLICC_CUTOVER_CANDIDATE ? resolve(env.SLICC_CUTOVER_CANDIDATE) : '';
const WRITERS = 'slicc-storage-writers';
let temp;
let chrome;

before(async () => {
  assert.ok(
    candidate && existsSync(join(candidate, 'index.js')),
    `SLICC_CUTOVER_CANDIDATE must name the built dist/ of ${pins.candidate.repo}@${pins.candidate.commit}`
  );
  assert.match(await readFile(join(candidate, 'index.js'), 'utf8'), /slicc7-cutover-v0/);
  temp = await mkdtemp(join(tmpdir(), 'bios-cutover-candidate-'));
  const { package: name, version, integrity } = pins.release;
  await run(
    'npm',
    ['pack', `${name}@${version}`, '--ignore-scripts', '--silent', '--pack-destination', temp],
    {
      timeout: 120000,
    }
  );
  const tarball = join(temp, `ai-ecoverse-slicc-kernel-${version}.tgz`);
  const digest = createHash('sha512')
    .update(await readFile(tarball))
    .digest('base64');
  assert.equal(`sha512-${digest}`, integrity, `${name}@${version} isn't the pinned release`);
  await run('tar', ['-xzf', tarball, '-C', temp, 'package/dist']);
  chrome = await launch({
    roots: [
      ['/fixture/', here],
      ['/seed/', fileURLToPath(new URL('../../../src/seed/', import.meta.url))],
      ['/candidate/', candidate],
      ['/release/', join(temp, 'package/dist')],
    ],
    isolated: true,
    timeout: 60000,
  });
});

after(async () => {
  await chrome?.close();
  if (temp) await rm(temp, { recursive: true, force: true });
});

async function opened(t) {
  const page = await chrome.page(t);
  await page.goto('/fixture/blank.html');
  return page;
}

function begin(worker) {
  return (async () => {
    const library = await import('/candidate/index.js');
    const cutover = await import('/seed/cutover.js');
    const { writers } = await import('/seed/writers.js');
    const scope = `cutover-fixture-${crypto.randomUUID()}`;
    const top = await navigator.storage.getDirectory();
    const root = await top.getDirectoryHandle(scope, { create: true });
    const hold = writers();
    await hold.take();
    globalThis.sliccKernelDebug = true;
    globalThis[cutover.OPT_IN] = cutover.PROTOCOL;
    const log = [];
    globalThis.sliccCandidateLog = log;
    globalThis.sliccFixture = async () => ({
      files: await Array.fromAsync(root.keys()),
      databases: (await indexedDB.databases())
        .filter(({ name }) => name?.includes(scope))
        .map(({ name, version }) => [name, version]),
    });
    const create = (options) =>
      library.createKernel({
        ...options,
        cutover: {
          ...options.cutover,
          onBlocked: async (notice, signal) => {
            log.push(['blocked', notice.reason, notice.retryable, typeof notice.scope?.key]);
            const choice = await options.cutover.onBlocked(notice, signal);
            log.push(['choice', choice]);
            return choice;
          },
          acquireManagedWriters: async (where, signal) => {
            const lease = await options.cutover.acquireManagedWriters(where, signal);
            log.push(['lease', lease.status]);
            if (lease.status !== 'held') return lease;
            return {
              status: 'held',
              release: async () => {
                log.push(['release']);
                await lease.release();
              },
            };
          },
        },
      });
    const before = await globalThis.sliccFixture();
    globalThis.sliccCandidate = cutover
      .storageCutover({
        app: null,
        doc: document,
        hold,
        tab: 'candidate-fixture',
        library,
        clients: async () => ({ windows: 0, shared: 0 }),
        go: () => log.push(['reload']),
      })(create, {
        root,
        metadata: scope,
        ca: false,
        media: false,
        worker: new URL(`/${worker}/kernel-worker.js`, location.href),
      })
      .then(
        (kernel) => ({ kernel: kernel === null ? null : 'writable' }),
        (error) => ({ error: [error.name, error.code ?? null] })
      );
    return { protocol: library.CUTOVER_PROTOCOL, before, scope };
  })();
}

function shown(reason) {
  const host = document.querySelector('[data-cutover]');
  const dialog = host?.shadowRoot?.querySelector('dialog');
  if (host?.dataset.cutover !== reason || !dialog?.open) return null;
  return {
    lead: dialog.querySelector('[data-lead]')?.textContent,
    choices: [...dialog.querySelectorAll('[data-choice]')].map((button) => button.dataset.choice),
  };
}

const outcome = (page) => page.evaluate(() => globalThis.sliccCandidate);
const fixture = (page) => page.evaluate(() => globalThis.sliccFixture());
const log = (page) => page.evaluate(() => globalThis.sliccCandidateLog);
const holds = (page) =>
  page.evaluate(async (name) => {
    const { held = [], pending = [] } = await navigator.locks.query();
    return {
      held: held.filter((lock) => lock.name === name).map(({ mode }) => mode),
      pending: pending.filter((lock) => lock.name === name).map(({ mode }) => mode),
    };
  }, WRITERS);

test('the pinned candidate advertises the protocol, seven hands it the hooks, and Cancel before confirmation leaves the fixture root untouched', async (t) => {
  const page = await opened(t);
  const { protocol, before } = await page.evaluate(begin, 'candidate');
  assert.equal(protocol, 'slicc7-cutover-v0');
  const asked = await page.until(shown, 'cutover-required');
  assert.deepEqual(asked.choices, ['cancel', 'confirm']);
  await pressDeep(page, '[data-choice="cancel"]');
  assert.deepEqual(await outcome(page), { kernel: null });
  const seen = await log(page);
  assert.deepEqual(
    seen.map(([step, reason]) => [step, reason]),
    [
      ['blocked', 'cutover-required'],
      ['choice', 'cancel'],
    ]
  );
  assert.equal(seen[0][3], 'string', 'the candidate names the storage it means');
  assert.match(
    await page.evaluate(
      () => document.querySelector('main[data-cutover="cancelled"]')?.textContent
    ),
    /You cancelled the update. Seven didn’t convert this storage/
  );
  assert.deepEqual(await fixture(page), before);
  assert.deepEqual(await holds(page), { held: ['shared'], pending: [] });
});

test('Update storage gets seven’s held lease, the candidate still refuses a writable kernel, and the lease is released exactly once', async (t) => {
  const page = await opened(t);
  const { before } = await page.evaluate(begin, 'candidate');
  await page.until(shown, 'cutover-required');
  await pressDeep(page, '[data-choice="confirm"]');
  const refused = await page.until(shown, 'cutover-unavailable');
  assert.deepEqual(refused.choices, ['cancel']);
  assert.match(refused.lead, /Retrying won’t change that/);
  await pressDeep(page, '[data-choice="cancel"]');
  assert.deepEqual(await outcome(page), { kernel: null });
  const seen = await log(page);
  const steps = seen.map(([step, reason]) => (reason === undefined ? step : `${step} ${reason}`));
  assert.deepEqual(
    steps.filter((step) => step !== 'release'),
    [
      'blocked cutover-required',
      'choice confirm',
      'lease held',
      'blocked cutover-unavailable',
      'choice cancel',
    ]
  );
  assert.equal(steps.filter((step) => step === 'release').length, 1);
  assert.ok(
    steps.indexOf('release') < steps.indexOf('blocked cutover-unavailable'),
    `the candidate gives the lease back before it asks again: ${steps.join(', ')}`
  );
  assert.deepEqual(await fixture(page), before);
  assert.deepEqual(await holds(page), { held: ['shared'], pending: [] });
});

test('another seven writer makes the lease busy, the candidate asks to close other tabs, and only a click on Retry acquires again', async (t) => {
  const page = await opened(t);
  const other = await page.tab();
  await other.goto('/fixture/blank.html');
  await other.evaluate(async () => {
    const { writers } = await import('/seed/writers.js');
    await writers().take();
  });
  const { before } = await page.evaluate(begin, 'candidate');
  await page.until(shown, 'cutover-required');
  await pressDeep(page, '[data-choice="confirm"]');
  const close = await page.within(60000, shown, 'close-other-tabs');
  assert.equal(
    close.lead,
    'Close all other SLICC tabs and workers using this storage, then retry.'
  );
  assert.deepEqual(close.choices, ['cancel', 'retry']);
  await other.close();
  await page.until(async (name) => {
    const { held = [] } = await navigator.locks.query();
    return held.filter((lock) => lock.name === name).length === 1;
  }, WRITERS);
  const leases = async () => (await log(page)).filter(([step]) => step === 'lease');
  assert.deepEqual(await leases(), [['lease', 'busy']]);
  assert.ok(await page.evaluate(shown, 'close-other-tabs'));
  await pressDeep(page, '[data-choice="retry"]');
  await page.until(shown, 'cutover-unavailable');
  assert.deepEqual(await leases(), [
    ['lease', 'busy'],
    ['lease', 'held'],
  ]);
  await pressDeep(page, '[data-choice="cancel"]');
  assert.deepEqual(await outcome(page), { kernel: null });
  const blocked = (await log(page)).filter(([step]) => step === 'blocked');
  assert.deepEqual(
    blocked.map(([, reason, retryable]) => [
      reason,
      reason === 'close-other-tabs' ? retryable : null,
    ]),
    [
      ['cutover-required', null],
      ['close-other-tabs', true],
      ['cutover-unavailable', null],
    ]
  );
  assert.deepEqual(await fixture(page), before);
  assert.deepEqual(await holds(page), { held: ['shared'], pending: [] });
});

test('a kernel writer lock seven doesn’t count still vetoes the held lease: the candidate gives the lease back before it asks to close other tabs, and Retry rechecks', async (t) => {
  const page = await opened(t);
  const { before, scope } = await page.evaluate(begin, 'candidate');
  await page.evaluate(async (name) => {
    const entered = Promise.withResolvers();
    const leave = Promise.withResolvers();
    globalThis.sliccOldWatch = {
      leave: leave.resolve,
      done: navigator.locks.request(name, async () => {
        entered.resolve();
        await leave.promise;
      }),
    };
    await entered.promise;
  }, `slicc-kernel-dirs:${scope}:watch:old`);
  await page.until(shown, 'cutover-required');
  await pressDeep(page, '[data-choice="confirm"]');
  const close = await page.within(60000, shown, 'close-other-tabs');
  assert.deepEqual(close.choices, ['cancel', 'retry']);
  const first = (await log(page)).map(([step, reason]) =>
    reason === undefined ? step : `${step} ${reason}`
  );
  assert.deepEqual(first, [
    'blocked cutover-required',
    'choice confirm',
    'lease held',
    'release',
    'blocked close-other-tabs',
  ]);
  assert.deepEqual(await holds(page), { held: ['shared'], pending: [] });
  await page.evaluate(async () => {
    globalThis.sliccOldWatch.leave();
    await globalThis.sliccOldWatch.done;
  });
  assert.ok(await page.evaluate(shown, 'close-other-tabs'), 'the lock leaving retried nothing');
  await pressDeep(page, '[data-choice="retry"]');
  await page.until(shown, 'cutover-unavailable');
  await pressDeep(page, '[data-choice="cancel"]');
  assert.deepEqual(await outcome(page), { kernel: null });
  const all = (await log(page)).map(([step, reason]) =>
    reason === undefined ? step : `${step} ${reason}`
  );
  assert.deepEqual(all.slice(first.length), [
    'choice retry',
    'lease held',
    'release',
    'blocked cutover-unavailable',
    'choice cancel',
  ]);
  assert.deepEqual(await fixture(page), before);
  assert.deepEqual(await holds(page), { held: ['shared'], pending: [] });
});

test('the actual pre-upgrade worker is refused before any prompt, and seven reports the refusal instead of a storage state', async (t) => {
  const page = await opened(t);
  const { before } = await page.evaluate(begin, 'release');
  const { error } = await outcome(page);
  assert.equal(error?.[1], 'ECUTOVERUNAVAILABLE', JSON.stringify(error));
  assert.deepEqual(await log(page), []);
  assert.equal(await page.evaluate(() => document.querySelector('[data-cutover]')), null);
  assert.deepEqual(await fixture(page), before);
  assert.deepEqual(await holds(page), { held: ['shared'], pending: [] });
});

test('the pinned pre-upgrade page library advertises no protocol, so seven passes it no cutover hook', async (t) => {
  const page = await opened(t);
  const result = await page.evaluate(async () => {
    const release = await import('/release/index.js');
    const cutover = await import('/seed/cutover.js');
    globalThis.sliccKernelDebug = true;
    globalThis[cutover.OPT_IN] = cutover.PROTOCOL;
    const seen = [];
    const kernel = await cutover.storageCutover({
      app: null,
      doc: document,
      hold: {},
      tab: 'x',
      library: release,
    })(
      async (options) => {
        seen.push('cutover' in options);
        return 'stand-in';
      },
      { root: 'never opened' }
    );
    return { protocol: release.CUTOVER_PROTOCOL ?? null, seen, kernel };
  });
  assert.deepEqual(result, { protocol: null, seen: [false], kernel: 'stand-in' });
});
