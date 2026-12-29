import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready, run, shows, ui } from './bios.mjs';
import { launch } from './chrome.mjs';
import { fakeCrest, memoryFolder } from './fake-crest.mjs';

async function opened(t) {
  const chrome = await launch();
  t.after(() => chrome.close());
  return { page: await chrome.page(t) };
}

async function crest(page) {
  await page.init(`() => {
    if (window !== window.top) return;
    const memoryFolder = ${memoryFolder};
    const fakeCrest = ${fakeCrest};
    const granted = new Map(JSON.parse(localStorage.getItem('test.crest.granted') ?? '[]'));
    const keep = () => localStorage.setItem('test.crest.granted', JSON.stringify([...granted]));
    const set = granted.set.bind(granted);
    const drop = granted.delete.bind(granted);
    granted.set = (key, value) => {
      set(key, value);
      keep();
      return granted;
    };
    granted.delete = (key) => {
      const had = drop(key);
      keep();
      return had;
    };
    window.crestHost = { Docs: memoryFolder({ 'hello.txt': 'from Files 42\\n' }) };
    window.fakeCrest = fakeCrest(window.crestHost, granted);
    window.picked = 0;
    window.showDirectoryPicker = async () => {
      window.picked++;
      throw new DOMException('cancelled', 'AbortError');
    };
    window.arriveCrest = () => {
      window.crestFolders = window.fakeCrest.bridge;
      window.dispatchEvent(new Event('crestfolders'));
    };
    if (localStorage.getItem('test.crest.late') !== '1') window.crestFolders = window.fakeCrest.bridge;
  }`);
  await page.init(() => {
    window.filesPanel = () => document.querySelector('slicc-app').dock.content('files').shadowRoot;
  });
}

const click = (page, selector) =>
  page.until((selector) => {
    const found = window.filesPanel()?.querySelector(selector);
    found?.click();
    return !!found;
  }, selector);
const calls = (page, kind) => page.evaluate((kind) => window.fakeCrest.calls(kind), kind);
const mounts = (page) =>
  page.evaluate(() => document.querySelector('slicc-app').model.files.mounts());

test('in Sliccy Browser, Mount a folder mounts a Files folder with no showDirectoryPicker, the shell uses it, a reload keeps it without a pick, and Eject forgets it', async (t) => {
  const { page } = await opened(t);
  await ui(page);
  await crest(page);
  await boot(page);
  await page.evaluate(() => window.fakeCrest.choose('Docs'));
  await click(page, '[data-action="mount-folder"]');
  await page.until(() => window.ui.tree().paths.includes('mnt/Docs/hello.txt'));
  assert.equal(await page.evaluate(() => window.picked), 0);
  assert.deepEqual(await calls(page, 'pick'), [[]]);
  assert.deepEqual(await calls(page, 'connect'), [['crest:docs-1', { readonly: false }]]);
  await page.until(() => !!window.filesPanel().querySelector('[data-source="Docs"]'));
  await run(
    page,
    'cat /mnt/Docs/hello.txt; echo "made $((2 + 3))" > /mnt/Docs/made.txt && grep -c " /mnt/Docs hostfs " /proc/mounts | sed "s/^/mounted /"'
  );
  await shows(page, 'from Files 42');
  await shows(page, 'mounted 1');
  assert.equal(
    await page.until(() => {
      const host = window.crestHost.Docs;
      return host.has('made.txt') && host.text('made.txt');
    }),
    'made 5\n'
  );

  await page.reload();
  await ready(page);
  await page.until(() => window.ui.tree().paths.includes('mnt/Docs/hello.txt'));
  assert.deepEqual(await calls(page, 'pick'), []);
  assert.deepEqual(await calls(page, 'connect'), [['crest:docs-1', { readonly: false }]]);
  assert.deepEqual(await mounts(page), ['/mnt/Docs']);

  await click(page, '[data-action="eject"][data-path="/mnt/Docs"]');
  await page.until(() => document.querySelector('slicc-app').model.files.mounts().length === 0);
  assert.deepEqual(await calls(page, 'forget'), [['crest:docs-1']]);
  assert.equal(
    await page.evaluate(() => localStorage.getItem('test.crest.granted')),
    '[]',
    'Sliccy Browser no longer holds the grant'
  );
  assert.deepEqual(page.errors, []);
});

test('when crestFolders arrives after seven started, its crestfolders event brings the remembered folder back and Mount a folder goes to Sliccy Browser', async (t) => {
  const { page } = await opened(t);
  await ui(page);
  await crest(page);
  await boot(page);
  await page.evaluate(() => window.fakeCrest.choose('Docs'));
  await click(page, '[data-action="mount-folder"]');
  await page.until(() => window.ui.tree().paths.includes('mnt/Docs/hello.txt'));

  await page.evaluate(() => localStorage.setItem('test.crest.late', '1'));
  await page.reload();
  await ready(page);
  assert.deepEqual(await mounts(page), []);
  assert.deepEqual(await calls(page, 'connect'), []);
  await click(page, '[data-action="mount-folder"]');
  await page.until(() => window.picked === 1);
  assert.deepEqual(await calls(page, 'pick'), []);

  await page.evaluate(() => window.arriveCrest());
  await page.until(() => window.ui.tree().paths.includes('mnt/Docs/hello.txt'));
  assert.deepEqual(await calls(page, 'pick'), []);
  assert.deepEqual(await calls(page, 'connect'), [['crest:docs-1', { readonly: false }]]);

  await page.evaluate(() => window.fakeCrest.choose('Docs'));
  await click(page, '[data-action="mount-folder"]');
  await page.until(() => window.ui.tree().paths.includes('mnt/Docs-2/hello.txt'));
  assert.equal(await page.evaluate(() => window.picked), 1);
  assert.deepEqual(await mounts(page), ['/mnt/Docs', '/mnt/Docs-2']);
  assert.deepEqual(page.errors, []);
});
