import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fullStorage } from '../../src/seed/full.js';
import { boot, eventually, installable, ready, watch } from './bios.mjs';
import { launch } from './chrome.mjs';
import {
  deploy,
  expected,
  FIXTURE,
  hookWorker,
  listen,
  NEW_LOCK,
  OLD_LOCK,
  release,
  snapshot,
  unhookWorker,
  V1,
  V2,
} from './interrupt-fixture.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const INERT = '/base-interrupt.html';
const USER = 'home/base-interrupt/notes.txt';
const NOTES = 'the user’s own notes\n';
const CHANNEL = 'base-interrupt';
const FIRST = await release(chrome, '1.0.0', V1);
const NEXT = await release(chrome, '2.0.0', V2);

async function put(path, text) {
  let dir = await navigator.storage.getDirectory();
  const parts = path.split('/');
  const name = parts.pop();
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
  const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await writable.write(text);
  await writable.close();
}

function hold() {
  return new Promise((resolve, reject) => {
    const { port } = new SharedWorker('/installer.js', 'slicc-installer-2');
    window.held = port;
    port.onmessage = ({ data }) => {
      if ('progress' in data) return;
      if ('error' in data) reject(new Error(data.error));
      else resolve(typeof data.result?.born === 'number');
    };
    port.postMessage({ id: 1, op: 'hello' });
  });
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

test('a base package whose write runs out of space partway through a file keeps the old lock, receipt and hashes and leaves /home alone, and Try again rolls forward to the deployed lock', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  const served = [
    INERT,
    FIRST.path,
    NEXT.path,
    '/packages/package-lock.json',
    '/packages/pnpm-lock.yaml',
  ];
  t.after(() => {
    for (const path of served) chrome.overrides.delete(path);
    unhookWorker(chrome);
  });
  chrome.overrides.set(INERT, '<!doctype html><title>base-interrupt</title>');
  deploy(chrome, FIRST, OLD_LOCK);
  await boot(page, undefined, { tools: false });
  await page.goto(INERT);
  await page.evaluate(put, USER, NOTES);
  const before = await page.evaluate(snapshot, FIXTURE, USER);
  assert.equal(before.user?.text, NOTES);
  assert.deepEqual(before, expected({ files: V1, from: FIRST, lock: OLD_LOCK, user: before.user }));

  const holder = await page.tab();
  await holder.goto(INERT);
  assert.equal(await holder.evaluate(hold), true);
  await holder.evaluate(listen, CHANNEL);
  await hookWorker(chrome, {
    channel: CHANNEL,
    dir: `${FIXTURE}/`,
    content: V2['b.js'],
    how: 'full',
  });
  deploy(chrome, NEXT, NEW_LOCK);
  await page.send('Page.bringToFront');
  const bios = await watch(page);
  await page.goto('/');
  const stopped = await page.within(5 * 60 * 1000, stage);
  const output = fullStorage({ name: 'QuotaExceededError' });
  assert.deepEqual(stopped, { path: '/', failed: 'packages', output, retry: true });
  const failed = await holder.evaluate(() => window.heard);
  t.diagnostic(`fixture writes in the failed run: ${failed.join(', ')}`);
  assert.deepEqual(
    [...new Set(failed)].sort(),
    [`half of ${V2['b.js']}`, `stored ${FIXTURE}/a.js`],
    'the run stored the first file of the new version and ran out of space in the second'
  );
  assert.deepEqual(
    await page.evaluate(snapshot, FIXTURE, USER),
    expected({
      files: { ...V1, 'a.js': V2['a.js'] },
      recorded: V1,
      from: FIRST,
      lock: OLD_LOCK,
      user: before.user,
    })
  );

  await hookWorker(chrome, { channel: CHANNEL, dir: `${FIXTURE}/` });
  await page.evaluate(() => {
    window.stale = true;
    document.querySelector('.diagnostics .retry').click();
  });
  assert.deepEqual(await page.within(5 * 60 * 1000, stage), { path: '/os/' });
  await ready(page, undefined, { tools: false });
  const retried = (await holder.evaluate(() => window.heard)).slice(failed.length);
  t.diagnostic(`fixture writes in the retry: ${retried.join(', ')}`);
  assert.deepEqual([...new Set(retried)].sort(), [
    `stored ${FIXTURE}/b.js`,
    `stored ${FIXTURE}/package.json`,
  ]);
  assert.equal(retried.at(-1), `stored ${FIXTURE}/package.json`, 'the entry file comes last');
  await eventually(() =>
    assert.match(
      bios.texts('packages').at(-1) ?? '',
      new RegExp(`^1/${installable + 1} downloaded from npm, `)
    )
  );
  assert.deepEqual(
    await page.evaluate(snapshot, FIXTURE, USER),
    expected({ files: V2, from: NEXT, lock: NEW_LOCK, user: before.user })
  );
});
