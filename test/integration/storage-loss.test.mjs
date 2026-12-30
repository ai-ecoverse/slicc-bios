import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, ready, run, shows } from './bios.mjs';
import { launch } from './chrome.mjs';
import { cutOff } from './storage-lost-fixture.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const start = (page) => boot(page, undefined, { tools: false });

function track() {
  try {
    const visited = JSON.parse(sessionStorage.getItem('test.visited') ?? '[]');
    sessionStorage.setItem('test.visited', JSON.stringify([...visited, location.pathname]));
  } catch {}
  window.connections = new Set();
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function (...args) {
    const opening = open.apply(this, args);
    opening.addEventListener('success', () => window.connections.add(opening.result));
    return opening;
  };
  const close = IDBDatabase.prototype.close;
  IDBDatabase.prototype.close = function () {
    window.connections.delete(this);
    return close.call(this);
  };
}

function closeConnections() {
  const open = [...window.connections];
  window.connections.clear();
  for (const connection of open) connection.dispatchEvent(new Event('close'));
  return open.length;
}

const is = (page, role) =>
  page.within(
    60000,
    (role) => document.querySelector('slicc-app')?.model?.tabs?.state().role === role,
    role
  );

const watching = (page) =>
  page.within(
    90000,
    () =>
      location.pathname === '/os/' &&
      [...(window.connections ?? [])].some(({ name }) => name === 'slicc-os.connection')
  );

const leaves = (page) => page.within(5000, () => !window.cutOff);

const askAgain = (page) =>
  page.evaluate(async () => {
    await navigator.storage.getDirectory();
  });

const visited = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('test.visited')));

const forget = (page) => page.evaluate(() => sessionStorage.removeItem('test.visited'));

async function lose(page) {
  await page.evaluate(cutOff);
  assert.ok((await page.evaluate(closeConnections)) > 0, 'the page has a connection to close');
}

async function together(pages, ms = 90000) {
  const deadline = Date.now() + ms;
  let roles = [];
  while (Date.now() < deadline) {
    roles = await Promise.all(
      pages.map((page) =>
        page
          .evaluate(() => document.querySelector('slicc-app')?.model?.tabs?.state().role)
          .catch(String)
      )
    );
    if (roles.toSorted().join() === 'follower,owner') return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`no tab runs SLICC with the other following after ${ms} ms: ${roles}`);
}

test('the tab that runs SLICC and the one that follows reload by themselves when the browser cuts them off, but not when only a connection closes', async (t) => {
  const first = await chrome.page(t);
  await first.init(track);
  await start(first);
  await is(first, 'owner');
  const second = await first.tab();
  await second.init(track);
  await start(second);
  await is(second, 'follower');
  const pages = [first, second];
  for (const page of pages) {
    await page.evaluate(() => {
      window.stayed = true;
    });
    assert.ok((await page.evaluate(closeConnections)) > 0, 'the page has a connection to close');
    await watching(page);
    assert.equal(await page.evaluate(() => window.stayed), true);
  }
  await is(first, 'owner');
  await is(second, 'follower');
  await run(second, 'echo stayed-$((40+2))');
  await shows(second, 'stayed-42', 30000);

  await Promise.all(
    pages.map(async (page) => {
      await forget(page);
      await page.evaluate(cutOff);
      await askAgain(page);
      assert.ok((await page.evaluate(closeConnections)) > 0, 'the page has a connection to close');
    })
  );
  await Promise.all(pages.map(leaves));
  await together(pages);
  for (const page of pages)
    assert.deepEqual(await visited(page), ['/os/'], 'it doesn’t go through the start page');
  await first.send('Page.bringToFront');
  await ready(first, undefined, { tools: false });
  await run(first, 'echo back-$((40+3)) > /tmp/back; echo wrote-$((40+1))');
  await shows(first, 'wrote-41', 30000);
  await second.send('Page.bringToFront');
  await ready(second, undefined, { tools: false });
  await run(second, 'echo "$(</tmp/back)"');
  await shows(second, 'back-43', 30000);
});

test('a tab that was cut off while hidden reloads once it’s shown, and offers Reload if it’s cut off again right after', async (t) => {
  const page = await chrome.page(t);
  await page.init(track);
  await start(page);
  await is(page, 'owner');
  const other = await page.tab();
  await other.send('Page.bringToFront');
  await page.within(10000, () => document.visibilityState === 'hidden');
  await page.evaluate(cutOff);
  await askAgain(page);
  await page.send('Page.bringToFront');
  await leaves(page);

  await watching(page);
  await lose(page);
  const said = await page.within(10000, () => {
    const box = document.querySelector('[data-refused="lost"]');
    if (!box?.checkVisibility()) return null;
    return {
      title: box.querySelector('h1').textContent,
      text: box.querySelector('p').textContent,
      button: box.querySelector('button').textContent,
      app: document.querySelector('slicc-app').checkVisibility(),
      cutOff: window.cutOff,
    };
  });
  assert.deepEqual(said, {
    title: 'SLICC lost its files again',
    text: 'The browser cut this tab off from SLICC’s files again, just after the tab had reloaded for the same reason. Reload this page. If that doesn’t help, quit the browser and open SLICC again.',
    button: 'Reload',
    app: false,
    cutOff: true,
  });
  await page.evaluate(() => document.querySelector('[data-refused="lost"] button').click());
  await leaves(page);
  await ready(page, undefined, { tools: false });
  await is(page, 'owner');
  await run(page, 'echo again-$((40+4))');
  await shows(page, 'again-44', 30000);
});

test('a tab that was cut off waits for its files before it reloads, and offers Reload when they stay away', async (t) => {
  const page = await chrome.page(t);
  await page.init(track);
  await start(page);
  await is(page, 'owner');
  await page.evaluate(() => {
    window.storageAway = true;
  });
  await lose(page);
  const title = await page.within(20000, () => {
    const box = document.querySelector('[data-refused="lost"]');
    return box?.checkVisibility() && box.querySelector('h1').textContent;
  });
  assert.equal(title, 'SLICC can’t reach its files');
  assert.equal(await page.evaluate(() => window.cutOff), true);
  await page.evaluate(() => {
    window.storageAway = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await leaves(page);
  await ready(page, undefined, { tools: false });
  await is(page, 'owner');
});

test('a tab that follows a SLICC on another computer reloads when it’s cut off, and still follows', async (t) => {
  const page = await chrome.page(t);
  await page.init(track);
  const following = async () => {
    await watching(page);
    await page.within(30000, () => document.documentElement.dataset.follow === 'on');
  };
  await start(page);
  await page.evaluate(() => {
    const url = 'http://127.0.0.1:9/join/none';
    localStorage.setItem('slicc-os.follow', JSON.stringify({ hub: new URL(url).origin, url }));
  });
  await page.goto('/');
  await following();
  await lose(page);
  await leaves(page);
  await following();
  await page.evaluate(() => localStorage.removeItem('slicc-os.follow'));
});
