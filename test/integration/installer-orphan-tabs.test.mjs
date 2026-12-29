import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { INSTALLER_NAME } from '../../src/seed/writers.js';
import { boot, ready } from './bios.mjs';
import {
  deploy,
  expected,
  FIXTURE,
  installers,
  listen,
  NEW_LOCK,
  noInstaller,
  OLD_LOCK,
  release,
  snapshot,
  V1,
  V2,
} from './interrupt-fixture.mjs';
import { shorter } from './limits.mjs';
import {
  bootOlder,
  chrome,
  deploy as deployShipped,
  row,
  SHIPPED,
  version,
} from './update-fixture.mjs';

const INERT = '/installer-orphan.html';
const INSTALLER = '/installer.js';
const CHANNEL = 'installer-orphan';
const NOTES = 'home/installer-orphan/notes.txt';
const PACKAGES = 'slicc-packages';
const LIFE = `slicc-installer-alive:${INSTALLER_NAME}${INSTALLER}:frozen`;
const TIMEOUT = { timeout: 12 * 60 * 1000 };
const V3 = {
  'package.json': V2['package.json'].replace('2.0.0', '3.0.0'),
  'a.js': 'a3',
  'b.js': 'b3',
};
const FIRST = await release(chrome, '1.0.0', V1);
const MIDDLE = await release(chrome, '2.0.0', V2);
const LAST = await release(chrome, '3.0.0', V3);
const updated = expected({ files: V3, from: LAST, lock: NEW_LOCK, user: null });
const source = await readFile(new URL('../../src/installer.js', import.meta.url), 'utf8');

function pausing({ channel, path }) {
  if (!location.search) return;
  const say = new BroadcastChannel(channel);
  const { createWritable } = FileSystemFileHandle.prototype;
  FileSystemFileHandle.prototype.createWritable = async function (...args) {
    const root = await navigator.storage.getDirectory();
    const writable = await createWritable.apply(this, args);
    if ((await root.resolve(this))?.join('/') === path) {
      const go = new Promise((resolve) => (say.onmessage = resolve));
      say.postMessage('in the middle');
      await go;
    }
    return writable;
  };
}

function startOld(name) {
  window.old = new SharedWorker('/installer.js?old', name).port;
  window.old.onmessage = () => {};
  window.old.postMessage({
    id: 1,
    op: 'packages',
    args: {
      from: new URL('/packages/package-lock.json', location.href).href,
      base: 'opt/slicc/base',
    },
  });
}

function holdLocks(...names) {
  window.lost = [];
  const held = names.map(
    (name) =>
      new Promise((resolve) => {
        navigator.locks
          .request(name, () => {
            resolve();
            return new Promise(() => {});
          })
          .catch(() => window.lost.push(name));
      })
  );
  return Promise.all(held).then(() => true);
}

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

const running = async () => (await installers(chrome)).map(({ url }) => new URL(url).search);

async function begin(t) {
  const page = await chrome.page(t);
  t.after(() => {
    for (const path of [INSTALLER, '/seed/limits.js']) chrome.overrides.delete(path);
  });
  chrome.overrides.set(INERT, '<!doctype html><title>installer-orphan</title>');
  deploy(chrome, FIRST, OLD_LOCK);
  await boot(page, undefined, { tools: false });
  await page.goto(INERT);
  await noInstaller(chrome, page);
  const holder = await page.tab();
  await holder.goto(INERT);
  await page.send('Page.bringToFront');
  return { page, holder };
}

test(
  'when an earlier installer that no window can reach is in the middle of an update, SLICC stops it, installs the current version, and the earlier one writes nothing more',
  TIMEOUT,
  async (t) => {
    const { page, holder } = await begin(t);
    await holder.evaluate(listen, CHANNEL);
    const path = `${FIXTURE}/b.js`;
    chrome.overrides.set(
      INSTALLER,
      `(${pausing})(${JSON.stringify({ channel: CHANNEL, path })});\n${source}`
    );
    deploy(chrome, MIDDLE, NEW_LOCK);
    await holder.evaluate(startOld, INSTALLER_NAME);
    await holder.within(60000, () => window.heard.includes('in the middle'));
    assert.deepEqual(await running(), ['?old']);

    deploy(chrome, LAST, NEW_LOCK);
    await page.goto('/');
    assert.deepEqual(await page.within(5 * 60 * 1000, stage), { path: '/os/' });
    await holder.evaluate((channel) => new BroadcastChannel(channel).postMessage('go'), CHANNEL);
    await ready(page, undefined, { tools: false });
    assert.ok(!(await running()).includes('?old'), 'the earlier installer is gone');
    assert.deepEqual(await page.evaluate(snapshot, FIXTURE, NOTES), updated);
  }
);

test(
  'an earlier installer that doesn’t run any more but keeps its locks doesn’t keep SLICC from updating',
  TIMEOUT,
  async (t) => {
    const { page, holder } = await begin(t);
    assert.equal(await holder.evaluate(holdLocks, LIFE, PACKAGES), true);
    deploy(chrome, LAST, NEW_LOCK);
    await page.goto('/');
    assert.deepEqual(await page.within(5 * 60 * 1000, stage), { path: '/os/' });
    await ready(page, undefined, { tools: false });
    assert.deepEqual(await page.evaluate(snapshot, FIXTURE, NOTES), updated);
    assert.deepEqual((await holder.evaluate(() => window.lost)).sort(), [LIFE, PACKAGES].sort());
  }
);

test(
  'an install of an older version that never ends makes the BIOS say so after its limit, and Try again takes over and finishes',
  TIMEOUT,
  async (t) => {
    const { page, holder } = await begin(t);
    assert.equal(await holder.evaluate(holdLocks, PACKAGES), true);
    await shorter(chrome, { INSTALL_WAIT_MS: 4000 });
    deploy(chrome, LAST, NEW_LOCK);
    await page.goto('/');
    assert.deepEqual(await page.within(60000, stage), {
      path: '/',
      failed: 'packages',
      output: "An earlier install hasn't finished in 1 min. Try again to take over from it.",
      retry: true,
    });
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
  'an update from Install / Update finishes too while an earlier installer that doesn’t run any more keeps its locks',
  TIMEOUT,
  async (t) => {
    const page = await chrome.page(t);
    chrome.overrides.set(INERT, '<!doctype html><title>installer-orphan</title>');
    await bootOlder(page);
    await noInstaller(chrome, page);
    const holder = await page.tab();
    await holder.goto(INERT);
    assert.equal(await holder.evaluate(holdLocks, LIFE, PACKAGES), true);
    await page.send('Page.bringToFront');
    deployShipped();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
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
