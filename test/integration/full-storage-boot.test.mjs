import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { eventually, ready } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

test('with localStorage full before the first boot, the owner tab keeps no sudo gid, still names it in its vault hello, installs the local link and reaches the shell', async (t) => {
  const page = await chrome.page(t);
  chrome.overrides.set('/full.html', '<!doctype html><title>full localStorage</title>');
  await page.goto('/full.html');
  const quota = await page.evaluate(() => {
    let used = '';
    for (let size = 8 * 1024 * 1024; size >= 1; size /= 2) {
      const next = used + 'q'.repeat(size);
      try {
        localStorage.setItem('test.quota', next);
        used = next;
      } catch (error) {
        if (error.name !== 'QuotaExceededError') throw error;
      }
    }
    try {
      localStorage.setItem('test.no-room', '1');
      return 'not full';
    } catch (error) {
      return error.name;
    }
  });
  assert.equal(quota, 'QuotaExceededError');
  const hellos = chrome.vault.log.length;
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  assert.deepEqual(
    await page.evaluate(() => {
      let quota = null;
      try {
        localStorage.setItem('test.no-room', '1');
        localStorage.removeItem('test.no-room');
      } catch (error) {
        quota = error.name;
      }
      return {
        quota,
        gid: localStorage.getItem('slicc-os.vault-sudo-gid'),
        link: typeof globalThis.sliccLinkReceive,
        role: document.querySelector('slicc-app')?.model?.tabs?.state().role,
      };
    }),
    { quota: 'QuotaExceededError', gid: null, link: 'function', role: 'owner' }
  );
  await eventually(() =>
    assert.ok(
      chrome.vault.log
        .slice(hellos)
        .some(
          (entry) =>
            entry.op === 'hello' && entry.role === 'page' && Number.isInteger(entry.sudoGid)
        ),
      JSON.stringify(chrome.vault.log.slice(hellos).filter((entry) => entry.op === 'hello'))
    )
  );
  assert.ok(
    !page.errors.some((line) => line.includes('slicc-os.vault-sudo-gid')),
    page.errors.join('\n')
  );
});
