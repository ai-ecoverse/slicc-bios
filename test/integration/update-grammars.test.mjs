import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REGISTRY as NPM } from '../../src/seed/beta.js';
import { loadCatalog } from '../../src/seed/packages.js';
import { OWNER, REGISTRY } from '../../src/seed/releases.js';
import { loadTools } from '../../src/seed/tools.js';
import { boot, opfs, run, shows } from './bios.mjs';
import { CHECKED, chrome, GRAMMARS, OLD_GRAMMARS, OWNED, row } from './update-fixture.mjs';

async function updateCheck() {
  const { entries, retired } = await loadCatalog(new URL('packages/optional/', chrome.url));
  const noted = new Set([...entries, ...retired].map((entry) => entry.package.replace('/', '%2F')));
  const tools = await loadTools(new URL('packages/', chrome.url));
  const latest = new Set(tools.map((tool) => `${NPM}${tool.package}/latest`));
  const doc = ({ origin, pathname }) => {
    const [, name, version, ...rest] = pathname.split('/');
    return origin === REGISTRY && noted.has(name) && /^\d/.test(version ?? '') && !rest.length;
  };
  const releases = ({ origin, pathname }) => {
    const [, repos, owner, repo, list, ...rest] = pathname.split('/');
    return (
      origin === chrome.github.origin &&
      repos === 'repos' &&
      owner === OWNER &&
      Boolean(repo) &&
      list === 'releases' &&
      !rest.length
    );
  };
  return (url) => latest.has(url) || doc(new URL(url)) || releases(new URL(url));
}

const plant = (page, files) =>
  page.evaluate(async (files) => {
    for (const [path, text] of Object.entries(files)) {
      let dir = await navigator.storage.getDirectory();
      const names = path.split('/');
      const name = names.pop();
      for (const part of names) dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(text);
      await writable.close();
    }
  }, files);

const grammarFiles = (page) =>
  page.evaluate(async (roots) => {
    const found = {};
    const walk = async (dir, at) => {
      for await (const [name, handle] of dir.entries()) {
        const path = `${at}/${name}`;
        if (handle.kind === 'directory') await walk(handle, path);
        else {
          const file = await handle.getFile();
          found[path] = { text: await file.text(), modified: file.lastModified };
        }
      }
    };
    for (const root of roots) {
      let dir = await navigator.storage.getDirectory();
      try {
        for (const part of root.split('/')) dir = await dir.getDirectoryHandle(part);
      } catch (error) {
        found[root] = error.name;
        continue;
      }
      await walk(dir, root);
    }
    return found;
  }, GRAMMARS);

const texts = (found) =>
  Object.fromEntries(Object.entries(found).map(([path, entry]) => [path, entry?.text ?? entry]));

async function bootChecked(page) {
  await page.init(OWNED);
  await boot(page);
  const seen = await page
    .within(CHECKED, () =>
      import('/os/start.js').then(() => ({ owned: window.sliccOwnedAtLoad ?? null }))
    )
    .catch((error) => {
      throw new Error(
        `seven's /os/start.js didn't settle its top-level await start() within ${CHECKED / 1000} s, so the boot's update check() didn't finish\n${error.message}`,
        { cause: error }
      );
    });
  assert.deepEqual(
    seen,
    { owned: true },
    'the page didn’t take seven’s owner lock as it loaded, so its settled start() didn’t wait for its own boot update check()'
  );
}

test('code is highlighted offline by spectrum’s own highlighter, and a profile’s old /opt/grammars and its receipt stay as they were through a finished update check', async (t) => {
  const page = await chrome.page(t);
  const background = await updateCheck();
  await boot(page);
  await plant(page, OLD_GRAMMARS);
  const planted = await grammarFiles(page);
  assert.deepEqual(texts(planted), OLD_GRAMMARS);
  await bootChecked(page);
  assert.deepEqual(await grammarFiles(page), planted);
  assert.equal(await row(page, 'grammars'), undefined);
  assert.equal(
    await page.evaluate(() => document.querySelector('slicc-app').grammarBase),
    undefined
  );

  await run(
    page,
    `clear; mkdir -p /home/hl && printf 'fn main() {\\n    let answer: u32 = 42;\\n    println!("{}", answer);\\n}\\n' > /home/hl/main.rs && echo written-$((40 + 2))`
  );
  await shows(page, 'written-42');
  await page.send('Network.enable');
  await page.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  t.after(() =>
    page
      .send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      })
      .catch(() => {})
  );
  chrome.cdn.requests.length = 0;
  const before = await page.evaluate(() => performance.getEntriesByType('resource').length);
  await page.evaluate(() => document.querySelector('slicc-app').open('file', '/home/hl/main.rs'));
  const colours = await page.within(60000, () => {
    const view = document.querySelector('slicc-app').dock.content('file:/home/hl/main.rs');
    const code = view?.shadowRoot
      ?.querySelector('slicc-code-view')
      ?.shadowRoot?.querySelector('diffs-container')?.shadowRoot;
    const tokens = [...(code?.querySelectorAll('[data-line] span') ?? [])].filter((span) =>
      span.textContent.trim()
    );
    const text = tokens.map((span) => span.textContent).join('');
    if (!text.includes('answer')) return false;
    const seen = new Set(tokens.map((span) => getComputedStyle(span).color));
    return seen.size >= 3 && [...seen];
  });
  assert.ok(colours.length >= 3, JSON.stringify(colours));
  const fetched = await page.evaluate(
    (before) =>
      performance
        .getEntriesByType('resource')
        .slice(before)
        .map((entry) => entry.name)
        .filter((name) => new URL(name).origin !== location.origin),
    before
  );
  assert.deepEqual(
    fetched.filter((url) => !background(url)),
    []
  );
  assert.deepEqual(
    chrome.cdn.requests.filter((url) => !background(url)),
    []
  );
  assert.deepEqual(
    (await opfs(page)).filter((path) => path.includes('@shikijs')),
    Object.keys(OLD_GRAMMARS).filter((path) => path.includes('@shikijs'))
  );
  assert.deepEqual(page.errors, []);
});

test('a profile without the old grammars receipt keeps its own /opt/grammars through a finished update check', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await plant(page, { 'opt/grammars/keep': 'mine\n' });
  const planted = await grammarFiles(page);
  assert.deepEqual(texts(planted), {
    'opt/grammars/keep': 'mine\n',
    'var/lib/slicc/grammars': 'NotFoundError',
  });
  await bootChecked(page);
  assert.deepEqual(await grammarFiles(page), planted);
  assert.deepEqual(page.errors, []);
});
