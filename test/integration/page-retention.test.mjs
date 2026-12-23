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
const site = createServer((request, response) => {
  const headers = { 'content-type': 'text/html; charset=utf-8' };
  const paired = ['/no-store', '/opt-out'].includes(request.url);
  if (paired)
    Object.assign(headers, { 'cache-control': 'no-store', 'permissions-policy': 'unload=(self)' });
  const listener =
    request.url === '/opt-out' ? "<script>addEventListener('unload', () => {});</script>" : '';
  response.writeHead(200, headers);
  response.end(`<!doctype html><title>Ordinary page</title>${listener}`);
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const port = site.address().port;
const away = `http://localhost:${port}/away`;
after(async () => {
  await chrome.close();
  await vault.close();
  await new Promise((resolve) => site.close(resolve));
});

async function observer(t) {
  const page = await chrome.page(t);
  await page.init(() => {
    if (self !== top || !/^https?:$/.test(location.protocol)) return;
    addEventListener('pageshow', ({ persisted, isTrusted }) => {
      if (!isTrusted) return;
      window.retentionShown = true;
      if (sessionStorage.getItem('test.retention.awaiting') !== location.href) return;
      const nav = performance.getEntriesByType('navigation')[0];
      const reasons = (node) => [
        ...(node.reasons ?? []).map(({ reason }) => reason),
        ...(node.children ?? []).flatMap(reasons),
      ];
      sessionStorage.setItem(
        'test.retention.result',
        JSON.stringify({
          persisted,
          type: nav.type,
          reasons: nav.notRestoredReasons
            ? [...new Set(reasons(nav.notRestoredReasons))].sort()
            : null,
        })
      );
      sessionStorage.removeItem('test.retention.awaiting');
    });
  });
  return page;
}

async function measure(t, page, label, url) {
  await page.within(30000, (url) => location.href === url && window.retentionShown, url);
  const { entries, currentIndex } = await page.send('Page.getNavigationHistory');
  const entry = entries[currentIndex];
  assert.equal(entry.url, url);
  await page.evaluate(() => {
    sessionStorage.removeItem('test.retention.result');
    sessionStorage.setItem('test.retention.awaiting', location.href);
  });
  await page.goto(away);
  await page.within(30000, (url) => location.href === url && window.retentionShown, away);
  await page.send('Page.navigateToHistoryEntry', { entryId: entry.id });
  const sample = await page.within(
    30000,
    (url) => location.href === url && JSON.parse(sessionStorage.getItem('test.retention.result')),
    url
  );
  assert.equal(typeof sample.persisted, 'boolean');
  if (!sample.persisted) assert.equal(sample.type, 'back_forward');
  assert.ok(
    sample.reasons === null || sample.reasons.every((reason) => /^[a-z0-9_-]+$/i.test(reason)),
    'expected reason codes only'
  );
  t.diagnostic(
    `PAGE-RETENTION ${label}: ${JSON.stringify({ persisted: sample.persisted, reasons: sample.reasons })}`
  );
  return sample;
}

test('Chrome keeps an ordinary fixture on a history return', async (t) => {
  const page = await observer(t);
  const url = `http://127.0.0.1:${port}/control`;
  await page.goto(url);
  assert.equal((await measure(t, page, 'ordinary', url)).persisted, true);
});

for (const label of ['no-store', 'opt-out'])
  test(`Chrome reports the ${label} fixture on a history return`, async (t) => {
    const page = await observer(t);
    const url = `http://127.0.0.1:${port}/${label}`;
    await page.goto(url);
    const sample = await measure(t, page, label, url);
    if (label === 'opt-out') {
      assert.equal(sample.persisted, false);
      assert.ok(
        sample.reasons?.includes('unload-listener'),
        `Chrome reported ${JSON.stringify(sample.reasons)}`
      );
    }
  });

test('Chrome loads seven fresh on Back after boot with its agent running and vault ready', async (t) => {
  const page = await observer(t);
  await page.init(
    `() => { if (location.origin === ${JSON.stringify(seven)}) localStorage.setItem(${JSON.stringify(VAULT_KEY)}, ${JSON.stringify(vault.origin)}); }`
  );
  await boot(page, undefined, { tools: false });
  await agentUp(page);
  await vaultReady(page);
  assert.equal((await measure(t, page, 'seven-with-agent', `${seven}/os/`)).persisted, false);
});

test('Chrome loads the pinned vault fresh on Back to its top-level page', async (t) => {
  const page = await observer(t);
  const url = `${vault.origin}/`;
  await page.goto(url);
  await page.within(30000, (url) => performance.getEntriesByName(`${url}frame.js`).length > 0, url);
  assert.equal((await measure(t, page, 'vault-top-level', url)).persisted, false);
});
