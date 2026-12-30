import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, eventually, ready, run, shows } from './bios.mjs';
import { launch } from './chrome.mjs';
import { bounded } from './full-storage-security-fixture.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const start = (page) => boot(page, undefined, { tools: false });

const is = (page, role) =>
  page.within(
    60000,
    (role) => document.querySelector('slicc-app')?.model?.tabs?.state().role === role,
    role
  );

async function front(page) {
  await page.send('Page.bringToFront');
  await ready(page, undefined, { tools: false });
}

async function sharesFiles(from, to, word) {
  await front(from);
  await run(from, `echo ${word}-$((40+2)) > /tmp/${word}; echo wrote-$((40+1))`);
  await shows(from, 'wrote-41', 30000);
  await front(to);
  await run(to, `echo "$(</tmp/${word})"`);
  await shows(to, `${word}-42`, 30000);
}

async function switchboards() {
  const href = new URL('/os/switchboard-worker.js', chrome.url).href;
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  return targetInfos
    .filter(({ type, url }) => type === 'shared_worker' && url === href)
    .map(({ targetId }) => targetId);
}

async function pause(t) {
  const running = await switchboards();
  assert.equal(running.length, 1, `switchboards: ${running}`);
  const [targetId] = running;
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const detach = () => chrome.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  t.after(detach);
  const paused = Promise.withResolvers();
  const off = chrome.cdp.on((message) => {
    if (message.sessionId === sessionId && message.method === 'Debugger.paused') paused.resolve();
  });
  t.after(off);
  await chrome.cdp.send('Debugger.enable', {}, sessionId);
  await chrome.cdp.send('Debugger.pause', {}, sessionId);
  await bounded(paused.promise, 'the pause of the switchboard', 30000);
  return { targetId, resume: detach };
}

function lose() {
  const Known = globalThis.SharedWorker;
  globalThis.SharedWorker = class extends Known {
    constructor(url, options) {
      const lost = options?.name === 'slicc-switchboard';
      super(url, lost ? { ...options, name: 'slicc-switchboard, after it was lost' } : options);
    }
  };
}

function cutOff() {
  window.cutOff = true;
  const lost = async () => {
    throw new DOMException('Connection is lost', 'UnknownError');
  };
  for (const name of ['getDirectoryHandle', 'getFileHandle', 'removeEntry', 'resolve'])
    FileSystemDirectoryHandle.prototype[name] = lost;
  for (const name of ['getFile', 'createWritable']) FileSystemFileHandle.prototype[name] = lost;
}

const role = () =>
  window.cutOff ? 'cut off' : document.querySelector('slicc-app')?.model?.tabs?.state().role;

async function together(pages, ms = 90000) {
  const deadline = Date.now() + ms;
  let roles = [];
  while (Date.now() < deadline) {
    roles = await Promise.all(pages.map((page) => page.evaluate(role).catch(String)));
    if (roles.toSorted().join() === 'follower,owner') return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`no tab runs SLICC with the other following after ${ms} ms: ${roles}`);
}

const late = () => {
  const box = document.querySelector('[data-refused="late"]');
  if (!box?.checkVisibility()) return null;
  return {
    title: box.querySelector('h1').textContent,
    text: box.querySelector('p').textContent,
    button: box.querySelector('button').textContent,
    app: document.querySelector('slicc-app').checkVisibility(),
  };
};

test('SLICC starts, and a second tab joins it and takes over, although another page never lets go of the switchboard’s lock', async (t) => {
  const first = await chrome.page(t);
  chrome.overrides.set('/hold.html', '<!doctype html><title>hold</title>');
  const holder = await first.tab();
  await holder.goto('/hold.html');
  await holder.evaluate(
    () =>
      new Promise((held) => {
        navigator.locks
          .request('slicc-switchboard', () => {
            held(true);
            return new Promise(() => {});
          })
          .catch(() => {});
      })
  );
  await first.send('Page.bringToFront');
  await start(first);
  await is(first, 'owner');
  const second = await first.tab();
  await start(second);
  await is(second, 'follower');
  await sharesFiles(first, second, 'first');
  assert.deepEqual(first.errors, []);
  await first.close();
  await is(second, 'owner');
  await run(second, 'echo after-$((40+4))');
  await shows(second, 'after-44', 30000);
  assert.deepEqual(second.errors, []);
});

test('a tab that still runs SLICC and a new tab meet at the new switchboard when the browser has lost track of the old one', async (t) => {
  const first = await chrome.page(t);
  await start(first);
  await is(first, 'owner');
  const [old] = await switchboards();
  await first.evaluate(lose);
  const second = await first.tab();
  await second.init(lose);
  await start(second);
  await is(second, 'follower');
  await is(first, 'owner');
  await eventually(async () => {
    const running = await switchboards();
    assert.equal(running.length, 1, `switchboards: ${running}`);
    assert.notEqual(running[0], old);
  });
  await sharesFiles(second, first, 'second');
  assert.deepEqual(first.errors, []);
  await first.close();
  await is(second, 'owner');
  assert.deepEqual(second.errors, []);
});

test('a tab whose switchboard is slow says so and offers Reload, and goes on by itself once the switchboard answers', async (t) => {
  const first = await chrome.page(t);
  await start(first);
  await is(first, 'owner');
  const { targetId, resume } = await pause(t);
  const second = await first.tab();
  await second.goto('/');
  const said = {
    title: 'SLICC is still starting',
    text: 'It’s waiting for the part that all SLICC tabs share, and that part hasn’t answered. Reload this page. If that doesn’t help, close SLICC’s other tabs, or quit the browser and open SLICC again.',
    button: 'Reload',
    app: false,
  };
  assert.deepEqual(await second.within(90000, late), said);
  await second.evaluate(() => {
    window.beforeReload = true;
    document.querySelector('[data-refused="late"] button').click();
  });
  await second.within(60000, () => !window.beforeReload && location.pathname === '/os/');
  assert.deepEqual(await second.within(90000, late), said);
  assert.deepEqual(await switchboards(), [targetId], 'the slow switchboard is still the only one');
  await resume();
  await is(second, 'follower');
  assert.equal(await second.evaluate(() => document.querySelector('[data-refused]')), null);
  await is(first, 'owner');
  await sharesFiles(first, second, 'slow');
  assert.deepEqual(await switchboards(), [targetId]);
  assert.deepEqual(first.errors, []);
  assert.deepEqual(second.errors, []);
});

for (const [name, at] of [
  ['the tab that runs SLICC', 0],
  ['the tab that follows', 1],
]) {
  test(`after the browser cut two tabs off from SLICC’s files, reloading ${name} brings both back`, async (t) => {
    const first = await chrome.page(t);
    await start(first);
    await is(first, 'owner');
    const second = await first.tab();
    await start(second);
    await is(second, 'follower');
    const pages = [first, second];
    for (const page of pages) {
      await page.init(lose);
      await page.evaluate(lose);
      await page.evaluate(cutOff);
    }
    await pages[at].reload();
    await together(pages);
    await sharesFiles(first, second, `cut-${at}`);
    await sharesFiles(second, first, `back-${at}`);
  });
}
