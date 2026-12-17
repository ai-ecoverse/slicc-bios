import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actPackage, boot, run, shows } from './bios.mjs';
import {
  chrome,
  devtools,
  elsewhere,
  fakeExtension,
  listed,
  port,
  standPort,
  tabAt,
  VAULT,
} from './cdp-fixture.mjs';

test('a cone’s .jsh script, with sliccy:browser installed from the catalog, opens an ordinary tab and reads its title, and never finds seven or the vault', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await boot(page);
  const vault = await tabAt(VAULT, 'VAULT-MARK');
  const opened = [];
  t.after(async () => {
    const tabs = await devtools('/json/list');
    const walker = tabs.filter((tab) => tab.url.includes('/walker')).map((tab) => tab.id);
    await Promise.all(
      [vault, ...opened, ...walker].map((id) => fetch(`http://127.0.0.1:${port}/json/close/${id}`))
    );
  });
  await page.until(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === id),
    'jsh-browser'
  );
  assert.equal(await actPackage(page, 'jsh-browser', 'install'), 'ok');
  const script = `const browser = require('sliccy:browser');
(async () => {
  const tab = await browser.ensureTab(${JSON.stringify(`http://127.0.0.1:${standPort}/walker`)});
  console.log('title', await browser.eval(tab, 'document.title'));
  console.log('vault', JSON.stringify(await browser.findTab({ domain: 'vault.sliccy.ai' })));
  console.log('seven', JSON.stringify(await browser.findTab({ urlMatch: '/os/' })));
  console.log('user', require('node:os').userInfo().username);
})().catch((error) => console.log('failed', error.message));
`;
  await run(
    page,
    `clear; cd /; sudo -u cone bash -c 'cd && echo ${Buffer.from(script).toString('base64')} | base64 -d > browse.jsh && jsh browse.jsh'; echo browsed-$((40 + 2))`
  );
  await shows(page, 'browsed-42', 5 * 60 * 1000);
  const text = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    return dock.content(
      dock.api.panels.map((panel) => panel.id).findLast((id) => id.startsWith('terminal:'))
    ).screen.textContent;
  });
  assert.match(text, /title WALKER-MARK/);
  assert.match(text, /vault null/);
  assert.match(text, /seven null/);
  assert.match(text, /user cone/);
  assert.doesNotMatch(text, /failed /);
  assert.equal(await listed(vault), true);
  assert.deepEqual(page.errors, []);
});

test('a cone runs playwright-cli from a directory it cannot write, and it drives the browser', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await boot(page);
  chrome.overrides.set(
    '/read-only.html',
    '<!doctype html><title>READ-ONLY-MARK</title><h1>Read-only cwd</h1>'
  );
  const target = elsewhere('/read-only.html');
  t.after(async () => {
    const tabs = await devtools('/json/list');
    await Promise.all(
      tabs
        .filter((tab) => tab.url.includes('/read-only.html'))
        .map((tab) => fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`))
    );
  });
  await run(
    page,
    `clear; cd /; sudo -u cone bash -c 'cd /usr/local && touch probe 2> /dev/null; echo writable=$?; playwright-cli open ${target} > /dev/null && playwright-cli tab-list; echo listed=$?'; echo done-$((40 + 2))`
  );
  await shows(page, 'done-42', 2 * 60 * 1000);
  const text = await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    return dock.content(
      dock.api.panels.map((panel) => panel.id).findLast((id) => id.startsWith('terminal:'))
    ).screen.textContent;
  });
  assert.match(text, /writable=1/);
  assert.match(text, /READ-ONLY-MARK/);
  assert.match(text, /listed=0/);
  assert.doesNotMatch(text, /Permission denied/);
  assert.deepEqual(page.errors, []);
});
