import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, ready, run, shows } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const FILE = 'node_modules/pako/README.md';
const INERT = '/installer-held.html';

async function read(path) {
  let dir = await navigator.storage.getDirectory();
  const names = path.split('/');
  const name = names.pop();
  for (const part of names) dir = await dir.getDirectoryHandle(part);
  return (await (await dir.getFileHandle(name)).getFile()).text();
}

function install() {
  return new Promise((resolve, reject) => {
    const { port } = new SharedWorker('/installer.js', 'slicc-installer-2');
    let last = 'nothing';
    const late = () => reject(new Error(`no answer from the installer in 120 s, only ${last}`));
    const timer = setTimeout(late, 120000);
    port.onmessage = ({ data }) => {
      last = JSON.stringify(data);
      if ('progress' in data) return;
      clearTimeout(timer);
      resolve(data.error ?? data.result.downloaded);
    };
    const from = new URL('/packages/package-lock.json', location.href).href;
    port.postMessage({ id: 1, op: 'packages', args: { from } });
  });
}

function occupy(path) {
  const program = `
    let file = null;
    const open = async (path) => {
      let dir = await navigator.storage.getDirectory();
      const names = path.split('/');
      const name = names.pop();
      for (const part of names) dir = await dir.getDirectoryHandle(part);
      file = await (await dir.getFileHandle(name)).createSyncAccessHandle({ mode: 'readwrite-unsafe' });
      file.write(new TextEncoder().encode('CHANGED'), { at: file.getSize() });
      file.flush();
      return 'open';
    };
    const close = async () => (file.close(), 'closed');
    onmessage = ({ data }) => (data ? open(data) : close()).then(postMessage, (error) => postMessage(String(error)));
  `;
  const worker = new Worker(URL.createObjectURL(new Blob([program])));
  window.program = (message) =>
    new Promise((resolve) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.postMessage(message);
    });
  return window.program(path);
}

function stage() {
  if (window.stale) return null;
  if (location.pathname !== '/') return { path: location.pathname };
  const item = document.querySelector('[data-step][data-state="failed"]');
  return (
    item && {
      path: location.pathname,
      failed: item.dataset.step,
      output: item.querySelector('output').value,
      retry: [...document.querySelectorAll('.retry')].some((button) => !button.hidden),
    }
  );
}

test('an install that puts back a package file while a program in SLICC has it open leaves the installed bytes alone: the program’s next write fails as a stale file', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.goto('/#users=off');
  await ready(page);
  const installed = await page.evaluate(read, FILE);
  await run(page, `exec 3>>/${FILE} && printf CHANGED >&3 && echo open-$((40 + 2))`);
  await shows(page, 'open-42');
  assert.equal(await page.evaluate(read, FILE), `${installed}CHANGED`);

  chrome.cdn.requests.length = 0;
  assert.equal(await page.evaluate(install), 1);
  assert.ok(
    chrome.cdn.requests.some((url) => /\/slicc-kernel@[^/]+\/dist\/index\.js$/.test(url)),
    `the installer fetched ${chrome.cdn.requests.join(', ')}`
  );
  assert.equal(await page.evaluate(read, FILE), installed);
  await run(page, 'printf LATE >&3 || echo refused-$((40 + 2))');
  await shows(page, 'refused-42');
  await shows(page, 'Stale file handle');
  assert.equal(await page.evaluate(read, FILE), installed);
});

test('a BIOS that can’t replace a file another program has open names the file and waits for Try again, which installs it once the program has closed it', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  t.after(() => chrome.overrides.delete(INERT));
  chrome.overrides.set(INERT, '<!doctype html><title>installer-held</title>');
  await boot(page, undefined, { tools: false });
  const installed = await page.evaluate(read, FILE);
  await page.goto(INERT);
  const other = await page.tab();
  await other.goto(INERT);
  assert.equal(await other.evaluate(occupy, FILE), 'open');

  await page.send('Page.bringToFront');
  await page.goto('/');
  assert.deepEqual(await page.within(5 * 60 * 1000, stage), {
    path: '/',
    failed: 'packages',
    output: `A program has /${FILE} open, so SLICC can't change it yet. Close that program, then try again.`,
    retry: true,
  });
  assert.equal(await page.evaluate(read, FILE), `${installed}CHANGED`);

  assert.equal(await other.evaluate(() => window.program(null)), 'closed');
  await page.evaluate(() => {
    window.stale = true;
    document.querySelector('.diagnostics .retry').click();
  });
  assert.deepEqual(await page.within(5 * 60 * 1000, stage), { path: '/os/' });
  await ready(page, undefined, { tools: false });
  assert.equal(await page.evaluate(read, FILE), installed);
});
