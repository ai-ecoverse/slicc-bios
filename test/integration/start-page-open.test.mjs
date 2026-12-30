import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { boot, ready, watch } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const worker = await readFile(new URL('../../src/sw.js', import.meta.url), 'utf8');

function unopened(answer, times = 'Infinity') {
  const start = "self.addEventListener('fetch', (event) => {\n";
  assert.equal(worker.split(start).length, 2);
  chrome.overrides.set(
    '/sw.js',
    worker.replace(
      start,
      `let left = ${times};
self.addEventListener('fetch', (event) => {
  if (left && event.request.mode === 'navigate' && new URL(event.request.url).pathname === '/os/') {
    left -= 1;
    event.respondWith(${answer});
    event.stopImmediatePropagation();
  }
});
${start}`
    )
  );
}

const SILENT = 'new Promise(() => {})';
const DROPPED = 'new Response(null, { status: 204 })';

test('the start page asks for SLICC again when its first request gets no answer', async (t) => {
  const page = await chrome.page(t);
  unopened(SILENT, 1);
  t.after(() => chrome.overrides.delete('/sw.js'));
  await page.goto('/');
  await page.within(
    120000,
    () =>
      document.querySelector('.detail')?.textContent ===
      'SLICC hasn’t opened yet, asking for it again'
  );
  await ready(page, undefined, { tools: false });
  assert.deepEqual(page.errors, []);
});

test('the start page says that SLICC didn’t open when the browser drops every answer, and Try again opens it', async (t) => {
  const page = await chrome.page(t);
  unopened(DROPPED);
  t.after(() => chrome.overrides.delete('/sw.js'));
  const bios = await watch(page);
  await page.goto('/');
  const said = await page.within(180000, () => {
    const button = document.querySelector('.status .retry');
    if (!button || button.hidden) return null;
    return {
      verb: document.querySelector('.verb').textContent,
      detail: document.querySelector('.detail').textContent,
      step: document.querySelector('[data-step="navigate"]').dataset.state,
      button: button.textContent,
      path: location.pathname,
    };
  });
  assert.deepEqual(said, {
    verb: 'Couldn’t start SLICC',
    detail: 'the browser didn’t open SLICC within 53 s, although the page asked 3 times',
    step: 'failed',
    button: 'Try again',
    path: '/',
  });
  assert.equal(bios.states().at(-1), 'navigate:failed');
  chrome.overrides.delete('/sw.js');
  await page.evaluate(() => document.querySelector('.status .retry').click());
  await ready(page, undefined, { tools: false });
});

test('a start that works asks for SLICC once', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const asked = page.responses.filter(({ url }) => new URL(url).pathname === '/os/');
  assert.equal(asked.length, 1);
});
