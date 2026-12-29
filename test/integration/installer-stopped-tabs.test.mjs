import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { STOPPED } from '../../src/seed/ask-installer.js';
import { boot, ready, watch } from './bios.mjs';
import {
  deploy,
  expected,
  FIXTURE,
  hookWorker,
  listen,
  NEW_LOCK,
  noInstaller,
  OLD_LOCK,
  release,
  snapshot,
  stopInstallers,
  unhookWorker,
  V1,
  V2,
} from './interrupt-fixture.mjs';
import {
  bootOlder,
  chrome,
  deploy as deployShipped,
  row,
  SHIPPED,
  version,
} from './update-fixture.mjs';

const INERT = '/installer-stopped.html';
const INSTALLER = '/installer.js';
const CHANNEL = 'installer-stopped';
const NOTES = 'home/installer-stopped/notes.txt';
const TIMEOUT = { timeout: 12 * 60 * 1000 };
const FIRST = await release(chrome, '1.0.0', V1);
const NEXT = await release(chrome, '2.0.0', V2);
const updated = expected({ files: V2, from: NEXT, lock: NEW_LOCK, user: null });
const source = await readFile(new URL('../../src/installer.js', import.meta.url), 'utf8');

function stage() {
  if (window.stale) return null;
  if (location.pathname !== '/') return { path: location.pathname };
  const item = document.querySelector('[data-step][data-state="failed"]');
  if (!item) return null;
  return {
    path: location.pathname,
    failed: item.dataset.step,
    output: item.querySelector('output').value,
    retry: [...document.querySelectorAll('.retry')].some((button) => !button.hidden),
  };
}

async function begin(t) {
  const page = await chrome.page(t);
  t.after(() => {
    unhookWorker(chrome);
    chrome.overrides.delete(INSTALLER);
  });
  chrome.overrides.set(INERT, '<!doctype html><title>installer-stopped</title>');
  deploy(chrome, FIRST, OLD_LOCK);
  await boot(page, undefined, { tools: false });
  await page.goto(INERT);
  await noInstaller(chrome, page);
  return page;
}

test(
  'when the installer stops while one tab updates and another waits for it, both start it again, the update finishes, and both tabs open SLICC',
  TIMEOUT,
  async (t) => {
    const page = await begin(t);
    const holder = await page.tab();
    await holder.goto(INERT);
    await holder.evaluate(listen, CHANNEL);
    await hookWorker(chrome, {
      channel: CHANNEL,
      dir: `${FIXTURE}/`,
      content: V2['b.js'],
      how: 'stuck',
    });
    deploy(chrome, NEXT, NEW_LOCK);
    await page.send('Page.bringToFront');
    const first = await watch(page);
    await page.goto('/');
    await holder.within(
      5 * 60 * 1000,
      (half) => window.heard.includes(half),
      `half of ${V2['b.js']}`
    );
    unhookWorker(chrome);
    const other = await page.tab();
    const second = await watch(other);
    await other.goto('/');
    await other.within(60000, () =>
      /^waiting \d+ s for another install of the packages/.test(
        document.querySelector('[data-step="packages"] output')?.value ?? ''
      )
    );

    await stopInstallers(chrome);
    for (const tab of [page, other])
      assert.deepEqual(await tab.within(5 * 60 * 1000, stage), { path: '/os/' });
    for (const bios of [first, second])
      assert.ok(
        bios.texts('packages').includes('the installer stopped, starting it again'),
        bios.texts('packages').join('\n')
      );
    await other.send('Page.bringToFront');
    await ready(other, undefined, { tools: false });
    assert.deepEqual(await other.evaluate(snapshot, FIXTURE, NOTES), updated);
  }
);

test(
  'when the installer stops each time it is started, the BIOS says so and offers Try again, which finishes the update once the installer keeps running',
  TIMEOUT,
  async (t) => {
    const page = await begin(t);
    deploy(chrome, NEXT, NEW_LOCK);
    chrome.overrides.set(
      INSTALLER,
      `${source}\nops.packages = () => {\n  self.close();\n  return new Promise(() => {});\n};\n`
    );
    await page.goto('/');
    assert.deepEqual(await page.within(5 * 60 * 1000, stage), {
      path: '/',
      failed: 'packages',
      output: STOPPED,
      retry: true,
    });
    chrome.overrides.delete(INSTALLER);
    await page.evaluate(() => {
      window.stale = true;
      document.querySelector('.diagnostics .retry').click();
    });
    assert.deepEqual(await page.within(5 * 60 * 1000, stage), { path: '/os/' });
    await ready(page, undefined, { tools: false });
    assert.deepEqual(await page.evaluate(snapshot, FIXTURE, NOTES), updated);
  }
);

test(
  'when the installer stops during an update from Install / Update, the update starts it again and finishes',
  TIMEOUT,
  async (t) => {
    const page = await chrome.page(t);
    t.after(() => chrome.overrides.delete(INSTALLER));
    await bootOlder(page);
    await noInstaller(chrome, page);
    await page.evaluate(listen, CHANNEL);
    chrome.overrides.set(
      INSTALLER,
      `${source}\nops.packages = () => {\n  new BroadcastChannel('${CHANNEL}').postMessage('asked');\n  return new Promise(() => {});\n};\n`
    );
    deployShipped();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.within(5 * 60 * 1000, () => window.heard.includes('asked'));
    chrome.overrides.delete(INSTALLER);
    await stopInstallers(chrome);
    await page.within(5 * 60 * 1000, () =>
      /ready|failed/.test(
        document
          .querySelector('slicc-app')
          .model.updates.list()
          .find((item) => item.id === 'bios').state
      )
    );
    const bios = await row(page, 'bios');
    assert.equal(bios.state, 'ready', bios.error);
    assert.equal(await version(page), SHIPPED);
  }
);
