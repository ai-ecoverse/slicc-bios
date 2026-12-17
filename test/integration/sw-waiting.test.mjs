import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot } from './bios.mjs';
import { shoot } from './shots.mjs';
import {
  bumpWorker,
  chrome,
  current,
  hold,
  SIZE,
  settled,
  stayingWorker,
  update,
  workers,
} from './sw-waiting-fixture.mjs';

const deep = (selector) => {
  const walk = (root) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && walk(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return walk(document);
};

const ANSWER = 'prune().then(() => source.postMessage';

function lateAnswers() {
  assert.ok(current.includes(ANSWER));
  chrome.overrides.set(
    '/sw.js',
    current.replace(
      ANSWER,
      'new Promise((late) => setTimeout(late, 3000)).then(prune).then(() => source.postMessage'
    )
  );
}

const NAMED =
  'This tab is still loading /os/held.bin with the old version. Reload to apply the update; that load stops.';

test('while the tab holds a half-read download from the old worker, it says seven updated and names the download, and Reload reloads the tab (#710)', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await settled(page);
  chrome.overrides.set('/os/held.bin', Buffer.alloc(SIZE, 7));
  await hold(page);
  bumpWorker();
  assert.ok(await update(page));
  const notice = await page.within(30000, () =>
    document
      .querySelector('slicc-app')
      .model.notices.list()
      .find((notice) => notice.id.startsWith('sw-waiting:'))
  );
  assert.deepEqual(
    { title: notice.title, body: notice.body, actions: notice.actions },
    {
      title: 'SLICC updated',
      body: 'This tab is still loading /os/held.bin with the old version. Reload to apply the update; that load stops.',
      actions: [{ id: 'reload', label: 'Reload' }],
    }
  );
  assert.deepEqual(await workers(page), {
    active: 'activated',
    waiting: 'installed',
    installing: null,
  });
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.within(30000, new Function(`return !!(${deep})('[data-notice^="sw-waiting:"]')`));
  assert.deepEqual(
    await page.evaluate(
      new Function(
        `const p = (${deep})('[data-notice^="sw-waiting:"] p'); return [p.textContent, p.children.length];`
      )
    ),
    [notice.body, 0],
    'the notice names the stream by its path as plain text, without its query or fragment'
  );
  await shoot(page, 'sw-waiting', { show: 'chat', target: '[data-notice^="sw-waiting:"]' });
  await page.evaluate(
    new Function(`(${deep})('[data-notice^="sw-waiting:"] [data-action="reload"]').click()`)
  );
  await page.until(() => !window.heldReader && location.pathname === '/os/');
  assert.deepEqual(page.errors, []);
});

test('a download its tab still read after the update began to wait is left alone once the tab stops: seven updated names it, and the tab reads it to the end (#2108)', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await settled(page);
  chrome.overrides.set('/os/held.bin', Buffer.alloc(SIZE, 7));
  await hold(page);
  stayingWorker();
  assert.ok(await update(page));
  await page.within(15000, async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration.waiting?.state === 'installed';
  });
  await page.evaluate(() => {
    window.asked = null;
    navigator.serviceWorker.addEventListener('message', ({ data }) => {
      if (Array.isArray(data?.streams))
        window.asked ??= data.streams.map(({ url }) => new URL(url).pathname);
    });
    navigator.serviceWorker.controller.postMessage({ streams: 'mine' });
  });
  assert.deepEqual(
    await page.within(5000, () => window.asked),
    ['/os/held.bin'],
    'the old worker answers once the update waits'
  );
  const more = await page.evaluate(
    async (least) => {
      let bytes = 0;
      while (bytes < least) bytes += (await window.heldReader.read()).value.byteLength;
      window.heldBytes += bytes;
      return bytes;
    },
    8 * 1024 * 1024
  );
  t.diagnostic(`the tab read ${more} more bytes after the update began to wait, then stopped`);
  const notice = await page.within(30000, () =>
    document
      .querySelector('slicc-app')
      .model.notices.list()
      .find((notice) => notice.id.startsWith('sw-waiting:'))
  );
  assert.equal(notice.body, NAMED);
  assert.deepEqual(await workers(page), {
    active: 'activated',
    waiting: 'installed',
    installing: null,
  });
  const rest = await page.evaluate(async () => {
    let bytes = window.heldBytes;
    try {
      for (;;) {
        const { done, value } = await window.heldReader.read();
        if (done) return { bytes, end: 'done' };
        bytes += value.byteLength;
      }
    } catch (error) {
      return { bytes, end: `${error.name}: ${error.message}` };
    }
  });
  assert.deepEqual(rest, { bytes: SIZE, end: 'done' });
  assert.deepEqual(page.errors, []);
});

test('when the old worker is slow to say which streams it serves, seven updated still names the download the tab holds, not only Reload (#2108)', async (t) => {
  const page = await chrome.page(t);
  lateAnswers();
  await boot(page);
  await settled(page);
  chrome.overrides.set('/os/held.bin', Buffer.alloc(SIZE, 7));
  await hold(page);
  bumpWorker();
  assert.ok(await update(page));
  const notice = await page.within(30000, () =>
    document
      .querySelector('slicc-app')
      .model.notices.list()
      .find((notice) => notice.id.startsWith('sw-waiting:'))
  );
  assert.deepEqual(
    { title: notice.title, body: notice.body, actions: notice.actions },
    { title: 'SLICC updated', body: NAMED, actions: [{ id: 'reload', label: 'Reload' }] }
  );
  assert.deepEqual(await workers(page), {
    active: 'activated',
    waiting: 'installed',
    installing: null,
  });
  assert.deepEqual(page.errors, []);
});

test('when another seven tab holds the download, the owner names that tab instead, and it stops naming that tab once the tab closes (#710)', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await settled(page);
  const second = await page.tab();
  await boot(second);
  chrome.overrides.set('/os/held.bin', Buffer.alloc(SIZE, 7));
  await hold(second);
  bumpWorker();
  assert.ok(await update(page));
  const notice = await page.within(30000, () =>
    document
      .querySelector('slicc-app')
      .model.notices.list()
      .find((notice) => notice.id.startsWith('sw-waiting:') && notice.body.startsWith('Another'))
  );
  assert.deepEqual(
    { body: notice.body, actions: notice.actions },
    {
      body: 'Another SLICC tab is still loading /os/held.bin with the old version. Close or reload that tab to apply the update.',
      actions: [],
    }
  );
  assert.equal(
    await second.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.notices.list()
        .some((notice) => notice.id.startsWith('sw-waiting:'))
    ),
    false
  );
  assert.deepEqual(second.errors, []);
  await second.close();
  await page.within(15000, async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const notice = document
      .querySelector('slicc-app')
      .model.notices.list()
      .find((notice) => notice.id.startsWith('sw-waiting:'));
    return !registration.waiting || notice?.body === 'Reload to apply the update.';
  });
  assert.deepEqual(page.errors, []);
});

test('an ordinary update shows no notice: the updated worker activates before any notice could show, and nothing said seven updated (#710)', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await settled(page);
  await page.evaluate(() => {
    window.noticed = [];
    document
      .querySelector('slicc-app')
      .model.notices.on('notices', (list) => window.noticed.push(...list.map(({ id }) => id)));
  });
  bumpWorker();
  assert.ok(await update(page));
  await page.within(30000, async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return !registration.waiting && !registration.installing;
  });
  assert.deepEqual(
    await page.evaluate(() => window.noticed.filter((id) => id.startsWith('sw-waiting:'))),
    []
  );
  assert.deepEqual(page.errors, []);
});
