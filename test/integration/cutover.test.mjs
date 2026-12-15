import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, handedOff, pressDeep, prompt, ready, run, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const photo = process.env.SLICC_CUTOVER_PHOTO ?? 'light-1280';
assert.match(photo, /^(light|dark)-(1280|420)$/);
const [color, pixels] = photo.split('-');
const width = Number(pixels);
const system = width === 1280 ? color : color === 'dark' ? 'light' : 'dark';

const SCENARIO = 'slicc-test.cutover';
const CLOSE_OTHERS = 'Close all other SLICC tabs and workers using this storage, then retry.';
const WAITING = 'waiting for another SLICC tab to finish updating SLICC’s storage';
const WRITERS = 'slicc-storage-writers';
const SEVEN_WORKERS = ['slicc-kernel', 'slicc-agent', 'slicc-tailscale'];

function cutoverMock() {
  const log = [];
  const live = new Map();
  globalThis.sliccCutoverLog = log;
  globalThis.sliccLiveWorkers = () => [...live.values()];
  const Native = globalThis.Worker;
  globalThis.Worker = class extends Native {
    constructor(url, options) {
      super(url, options);
      live.set(this, options?.name ?? String(url));
      const end = this.terminate.bind(this);
      this.terminate = () => {
        live.delete(this);
        end();
      };
    }
  };
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function shown() {
    const host = this.getRootNode()?.host;
    if (host?.dataset && 'cutover' in host.dataset) log.push({ step: 'modal' });
    return showModal.call(this);
  };
  const scenario = JSON.parse(localStorage.getItem('slicc-test.cutover') ?? 'null');
  if (!scenario || !/\/os\/(index\.html)?$/.test(location.pathname)) return;
  if (scenario.debug !== false) globalThis.sliccKernelDebug = true;
  const query = navigator.locks.query.bind(navigator.locks);
  const names = (list) => list.map(({ name, mode }) => `${name} ${mode}`).sort();
  const scope = scenario.unscoped ? {} : { key: 'opfs:disposable-test-context' };
  const attempt = new AbortController();
  globalThis.sliccCutoverKernel = (create) => async (options) => {
    const { cutover, ...rest } = options;
    log.push({
      step: 'createKernel',
      protocol: cutover?.protocol,
      signal: cutover?.signal instanceof AbortSignal,
    });
    const blocked = async (reason, retryable) => {
      log.push({ step: 'blocked', reason, retryable });
      const choice = await cutover.onBlocked({ scope, reason, retryable }, attempt.signal);
      log.push({ step: 'choice', choice });
      return choice;
    };
    let choice = await blocked(scenario.first, false);
    for (;;) {
      if (choice !== 'confirm' && choice !== 'retry') {
        log.push({ step: 'aborted' });
        throw new DOMException('the cutover was cancelled before it committed', 'AbortError');
      }
      const lease = await cutover.acquireManagedWriters(scope, attempt.signal);
      const { held = [], pending = [] } = await query();
      const census = await fetch('/__slicc/clients', { cache: 'no-store' })
        .then((response) => response.json())
        .catch((error) => error.message);
      log.push({
        step: 'lease',
        status: lease.status,
        held: names(held),
        pending: names(pending),
        census,
        workers: [...live.values()],
        landed: await navigator.storage
          .getDirectory()
          .then((root) => root.getDirectoryHandle('home'))
          .then((home) => home.getFileHandle('pending.txt'))
          .then((handle) => handle.getFile())
          .then((file) => file.text())
          .catch(() => null),
      });
      if (lease.status === 'held') {
        if (scenario.hold)
          await new Promise((resolve) => {
            globalThis.sliccCutoverCommit = resolve;
            log.push({ step: 'holding' });
          });
        if (scenario.fail) {
          log.push({ step: 'failed' });
          throw scenario.fail === 'abort'
            ? new DOMException('the mock kernel aborted before its commit', 'AbortError')
            : new Error('the mock kernel lost its worker during the commit');
        }
        log.push({ step: 'committed' });
        await lease.release();
        log.push({ step: 'released', held: names((await query()).held) });
        return create(rest);
      }
      await lease.release?.();
      choice = await blocked(
        lease.status === 'busy' ? 'close-other-tabs' : 'cutover-unavailable',
        lease.status === 'busy'
      );
    }
  };
  if (scenario.protocol !== false) globalThis.sliccCutoverKernel.protocol = 'slicc7-cutover-v0';
}

async function snapshot() {
  const digest = async (bytes) =>
    [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  const canon = async (value) => {
    if (value === undefined) return '«undefined»';
    if (typeof value === 'bigint') return `${value}n`;
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof ArrayBuffer) return { bytes: await digest(value) };
    if (ArrayBuffer.isView(value))
      return {
        [value.constructor.name]: await digest(
          value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
        ),
      };
    if (value instanceof Blob)
      return { blob: value.type, size: value.size, bytes: await digest(await value.arrayBuffer()) };
    if (value instanceof Date) return { date: value.toISOString() };
    if (value instanceof FileSystemHandle) return { handle: `${value.kind}:${value.name}` };
    if (value instanceof CryptoKey)
      return {
        key: `${value.type}:${value.algorithm.name}:${value.extractable}:${value.usages.join(',')}`,
      };
    if (value instanceof Map)
      return {
        map: await Promise.all([...value].map(async ([k, v]) => [await canon(k), await canon(v)])),
      };
    if (value instanceof Set) return { set: await Promise.all([...value].map(canon)) };
    if (Array.isArray(value)) return Promise.all(value.map(canon));
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = await canon(value[key]);
    return out;
  };
  const files = {};
  const walk = async (dir, prefix) => {
    for await (const [name, handle] of dir.entries()) {
      const path = `${prefix}${name}`;
      if (handle.kind === 'directory') {
        files[`${path}/`] = 'directory';
        await walk(handle, `${path}/`);
      } else {
        const file = await handle.getFile();
        files[path] = `${file.size} ${file.lastModified} ${await digest(await file.arrayBuffer())}`;
      }
    }
  };
  await walk(await navigator.storage.getDirectory(), '');
  const databases = {};
  for (const { name, version } of await indexedDB.databases()) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onupgradeneeded = () => request.transaction.abort();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const stores = {};
    for (const store of db.objectStoreNames) {
      const rows = await new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const keys = tx.objectStore(store).getAllKeys();
        const values = tx.objectStore(store).getAll();
        tx.oncomplete = () => resolve(keys.result.map((key, at) => [key, values.result[at]]));
        tx.onerror = () => reject(tx.error);
      });
      stores[store] = await canon(rows);
    }
    db.close();
    databases[name] = { version, stores };
  }
  return { files, databases };
}

function shownPrompt(reason) {
  const host = document.querySelector('slicc-app')?.shadowRoot?.querySelector('[data-cutover]');
  const dialog = host?.shadowRoot?.querySelector('dialog');
  if (host?.dataset.cutover !== reason || !dialog?.open) return null;
  const text = (selector) => [...dialog.querySelectorAll(selector)].map((node) => node.textContent);
  const buttons = [...dialog.querySelectorAll('[data-choice]')];
  if (buttons.some((button) => !(button.getBoundingClientRect().width > 0))) return null;
  return {
    title: text('h2')[0],
    scope: text('[data-scope]')[0],
    lead: text('[data-lead]')[0],
    steps: text('[data-steps] li'),
    facts: text('[data-facts] li'),
    choices: buttons.map((button) => [button.dataset.choice, button.textContent]),
    parent: host.parentElement?.localName,
  };
}

const asked = (page, reason, ms = 120000) => page.within(ms, shownPrompt, reason);

async function press(page, choice) {
  await page.send('Page.bringToFront');
  await page.evaluate(
    (choice) => globalThis.sliccCutoverLog.push({ step: 'click', choice }),
    choice
  );
  await pressDeep(page, `[data-choice="${choice}"]`);
}

const log = (page) => page.evaluate(() => globalThis.sliccCutoverLog);
const steps = async (page, step) => (await log(page)).filter((entry) => entry.step === step);

const locks = (page) =>
  page.evaluate(async () => {
    const { held = [], pending = [] } = await navigator.locks.query();
    const names = (list) => list.map(({ name, mode }) => `${name} ${mode}`).sort();
    return { held: names(held), pending: names(pending) };
  });

function renderedCutover({ color, system, width, reason }) {
  const app = document.querySelector('slicc-app');
  const theme = app?.shadowRoot.querySelector('sp-theme');
  const host =
    theme?.querySelector('[data-cutover]') ?? document.querySelector('main[data-cutover]');
  const dialog = host?.shadowRoot?.querySelector('dialog:modal');
  const box = (dialog ?? host)?.getBoundingClientRect();
  const style = (node) => node && getComputedStyle(node);
  const surface = style(app ? dialog : document.documentElement);
  const background = style(app ? theme : host?.querySelector('button'))?.backgroundColor;
  const seen = {
    state: host?.dataset.cutover,
    visibility: document.visibilityState,
    ready: document.readyState,
    width: innerWidth,
    system: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    model: app?.color,
    setting: app?.model?.settings.get().color,
    events: globalThis.sliccThemeEvents,
    provider: theme?.getAttribute('color'),
    scheme: surface?.colorScheme,
    surface: surface?.backgroundColor,
    background,
  };
  const matchesTone = (value) => {
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
    return rgb?.slice(1).every((c) => (color === 'dark' ? Number(c) < 128 : Number(c) > 128));
  };
  if (app && (seen.model !== color || seen.provider !== color || seen.scheme !== color))
    throw new Error(`waiting for ${color} on the mounted dialog: ${JSON.stringify(seen)}`);
  if (!matchesTone(seen.surface) || !matchesTone(background))
    throw new Error(`waiting for two opaque ${color} backgrounds: ${JSON.stringify(seen)}`);
  if (
    seen.state !== reason ||
    seen.visibility !== 'visible' ||
    seen.system !== system ||
    innerWidth !== width ||
    !(box?.width > 0 && box.left >= 0 && box.right <= width) ||
    document.fonts.status !== 'loaded'
  )
    throw new Error(`waiting for ${reason} laid out at ${width}: ${JSON.stringify(seen)}`);
  return seen;
}

const media = (page, value) =>
  page.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value }],
  });

async function photos(page, name, reason) {
  await page.send('Page.bringToFront');
  const resultPage = reason === 'cancelled' || reason === 'interrupted';
  if (resultPage) await media(page, color);
  const seen = await page.within(10000, renderedCutover, {
    color,
    system: resultPage ? color : system,
    width,
    reason,
  });
  console.log(`cutover photo ${name} ${photo}: ${JSON.stringify(seen)}`);
  await page.screenshot(new URL(`cutover-${name}-${photo}.png`, page.dir));
}

async function seeded(t) {
  const page = await chrome.page(t);
  await page.init(cutoverMock);
  await boot(page);
  await run(page, 'echo kept-$((20+1)) > /home/kept.txt && echo wrote-$((40+2))');
  await shows(page, 'wrote-42');
  return page;
}

async function blockedBy(
  page,
  scenario,
  view = { width, system, setting: width === 1280 ? 'system' : color }
) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: view.width,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await media(page, view.system);
  await page.evaluate((setting) => {
    const settings = document.querySelector('slicc-app')?.model?.settings;
    if (settings && settings.get().color !== setting) settings.update({ color: setting });
  }, view.setting);
  await page.evaluate(
    ([key, value]) => localStorage.setItem(key, JSON.stringify(value)),
    [SCENARIO, scenario]
  );
  await page.goto('/');
  await handedOff(page);
}

async function untouchedAfterCancel(page, reason) {
  const before = await page.evaluate(snapshot);
  assert.ok(before.files['home/kept.txt'], 'the root has the file written before the prompt');
  await press(page, 'cancel');
  const said = await page.until(
    () => document.querySelector('main[data-cutover="cancelled"]')?.textContent
  );
  assert.match(said, /SLICC didn’t open its storage/);
  assert.deepEqual(await page.evaluate(snapshot), before, `${reason}: cancel changed the storage`);
  assert.deepEqual(
    (await log(page)).filter(({ step }) => step !== 'modal' && step !== 'click'),
    [
      { step: 'createKernel', protocol: 'slicc7-cutover-v0', signal: true },
      { step: 'blocked', reason, retryable: false },
      { step: 'choice', choice: 'cancel' },
      { step: 'aborted' },
    ]
  );
  return said;
}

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
