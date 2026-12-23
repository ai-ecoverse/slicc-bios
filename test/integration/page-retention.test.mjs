import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import manifest from '../../package.json' with { type: 'json' };
import { agentUp, boot, vaultReady } from './bios.mjs';
import { launch, VAULT_KEY } from './chrome.mjs';
import { realVault } from './real-vault.mjs';

const chrome = await launch({ agent: true, vault: false, tools: false });
const seven = new URL(chrome.url).origin;
const vault = await realVault(seven, {
  version: manifest.devDependencies['@ai-ecoverse/slicc-vault'],
});
const site = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end('<!doctype html><title>Ordinary page</title>');
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const port = site.address().port;
const away = `http://localhost:${port}/away`;
const { product } = await chrome.cdp.send('Browser.getVersion');
after(async () => {
  await chrome.close();
  await vault.close();
  await new Promise((resolve) => site.close(resolve));
});

async function observer(t) {
  const page = await chrome.page(t);
  await page.init(() => {
    if (self !== top) return;
    addEventListener('pageshow', ({ persisted }) => {
      const nav = performance.getEntriesByType('navigation')[0];
      const reasons = (node) => [
        ...(node.reasons ?? []).map(({ reason }) => reason),
        ...(node.children ?? []).flatMap(reasons),
      ];
      window.retentionSample = {
        persisted,
        type: nav.type,
        reasons: nav.notRestoredReasons
          ? [...new Set(reasons(nav.notRestoredReasons))].sort()
          : null,
      };
    });
  });
  return page;
}

async function measure(t, page, label, url) {
  await page.within(30000, (url) => location.href === url && !!window.retentionSample, url);
  const { entries, currentIndex } = await page.send('Page.getNavigationHistory');
  const entry = entries[currentIndex];
  assert.equal(entry.url, url);
  await page.evaluate(() => {
    delete window.retentionSample;
  });
  await page.goto(away);
  await page.within(30000, (url) => location.href === url && !!window.retentionSample, away);
  await page.send('Page.navigateToHistoryEntry', { entryId: entry.id });
  const sample = await page.within(
    30000,
    (url) => location.href === url && window.retentionSample,
    url
  );
  assert.equal(typeof sample.persisted, 'boolean');
  if (!sample.persisted) assert.equal(sample.type, 'back_forward');
  assert.ok(
    sample.reasons === null || sample.reasons.every((reason) => /^[a-z0-9_-]+$/i.test(reason)),
    'expected reason codes only'
  );
  t.diagnostic(`PAGE-RETENTION ${JSON.stringify({ label, product, ...sample })}`);
  return sample;
}

test('Chrome keeps an ordinary fixture on a history return', async (t) => {
  const page = await observer(t);
  const url = `http://127.0.0.1:${port}/control`;
  await page.goto(url);
  assert.equal((await measure(t, page, 'ordinary', url)).persisted, true);
});

test('Chrome reports whether it kept seven after boot with its agent running and vault ready', async (t) => {
  const page = await observer(t);
  await page.init(
    `() => { if (location.origin === ${JSON.stringify(seven)}) localStorage.setItem(${JSON.stringify(VAULT_KEY)}, ${JSON.stringify(vault.origin)}); }`
  );
  await boot(page, undefined, { tools: false });
  await agentUp(page);
  await vaultReady(page);
  await measure(t, page, 'seven-with-agent', `${seven}/os/`);
});

test('Chrome reports whether it kept the pinned vault as a top-level page', async (t) => {
  const page = await observer(t);
  const url = `${vault.origin}/`;
  await page.goto(url);
  await page.within(30000, (url) => performance.getEntriesByName(`${url}frame.js`).length > 0, url);
  await measure(t, page, 'vault-top-level', url);
});
