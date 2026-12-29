import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { ready } from './bios.mjs';
import { launch, VAULT_KEY } from './chrome.mjs';
import { startWww } from './fake-six.mjs';

const chrome = await launch({ tools: false });
const www = await startWww(new URL(chrome.url));
const { origin, state } = www;
state.moved = true;
after(async () => {
  await www.close();
  await chrome.close();
});

const current = await readFile(new URL('../../src/sw.js', import.meta.url), 'utf8');
const FIXED = '  if (!response.body || EMPTY.has(response.status)) return response;\n';
const STUCK = `  if (response.type === 'opaqueredirect')
    throw new RangeError('Status must be between 200 and 599');
  if (!response.body) return response;
`;
const FAILURE = 'sw: / failed: Status must be between 200 and 599';

const shown = (page) => page.evaluate(() => document.body.textContent.trim());

test('someone whose installed service worker fails on the redirect at / gets the next release by opening only /, and the time after that SLICC starts', async (t) => {
  assert.equal(current.split(FIXED).length, 2, 'src/sw.js has the line this test takes back once');
  chrome.overrides.set('/sw.js', current.replace(FIXED, STUCK));
  const page = await chrome.page(t);
  await page.init(
    `() => {
      if (location.origin !== ${JSON.stringify(origin)}) return;
      if (!localStorage.getItem(${JSON.stringify(VAULT_KEY)})) localStorage.setItem(${JSON.stringify(VAULT_KEY)}, ${JSON.stringify(chrome.vault.origin)});
      navigator.serviceWorker.addEventListener('controllerchange', () => { globalThis.workerReplaced = true; });
    }`
  );
  await page.goto(`${origin}/`);
  await ready(page, undefined, { tools: false });
  await page.goto(`${origin}/`);
  assert.equal(await shown(page), FAILURE);

  chrome.overrides.delete('/sw.js');
  state.asked.length = 0;
  await page.goto(`${origin}/`);
  assert.equal(await shown(page), FAILURE);
  await page.within(120_000, () => globalThis.workerReplaced === true);
  assert.ok(state.asked.includes('/7/sw.js'), state.asked.join(' '));
  assert.ok(!state.asked.includes('/7/'), state.asked.join(' '));

  await page.goto(`${origin}/`);
  await ready(page, undefined, { tools: false });
  assert.equal(await page.evaluate(() => location.pathname), '/os/');
});
