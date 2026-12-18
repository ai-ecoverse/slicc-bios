import assert from 'node:assert/strict';
import { after } from 'node:test';
import { boot, handedOff, pressDeep, run, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

export const chrome = await launch({ tools: false });

after(() => chrome.close());

const photo = process.env.SLICC_CUTOVER_PHOTO ?? 'light-1280';

assert.match(photo, /^(light|dark)-(1280|420)$/);

const [color, pixels] = photo.split('-');

const width = Number(pixels);

const system = width === 1280 ? color : color === 'dark' ? 'light' : 'dark';

const SCENARIO = 'slicc-test.cutover';

export const WAITING = 'waiting for another SLICC tab to finish updating SLICC’s storage';

export const WRITERS = 'slicc-storage-writers';

export const SEVEN_WORKERS = ['slicc-kernel', 'slicc-agent', 'slicc-tailscale'];

export function cutoverMock() {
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

export async function snapshot() {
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

export function shownPrompt(reason) {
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

export const asked = (page, reason, ms = 120000) => page.within(ms, shownPrompt, reason);

export async function press(page, choice) {
  await page.send('Page.bringToFront');
  await page.evaluate(
    (choice) => globalThis.sliccCutoverLog.push({ step: 'click', choice }),
    choice
  );
  await pressDeep(page, `[data-choice="${choice}"]`);
}

export const log = (page) => page.evaluate(() => globalThis.sliccCutoverLog);

export const steps = async (page, step) => (await log(page)).filter((entry) => entry.step === step);

export const locks = (page) =>
  page.evaluate(async () => {
    const { held = [], pending = [] } = await navigator.locks.query();
    const names = (list) => list.map(({ name, mode }) => `${name} ${mode}`).sort();
    return { held: names(held), pending: names(pending) };
  });

export function renderedCutover({ color, system, width, reason }) {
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

export const media = (page, value) =>
  page.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value }],
  });

export async function photos(page, name, reason) {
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

export async function seeded(t) {
  const page = await chrome.page(t);
  await page.init(cutoverMock);
  await boot(page);
  await run(page, 'echo kept-$((20+1)) > /home/kept.txt && echo wrote-$((40+2))');
  await shows(page, 'wrote-42');
  return page;
}

export async function blockedBy(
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

export async function untouchedAfterCancel(page, reason) {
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
