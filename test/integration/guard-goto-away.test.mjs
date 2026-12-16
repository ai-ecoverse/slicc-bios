import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { boot, ready, run, shows } from './bios.mjs';
import { devtools as boundPort, debuggerUrl, launch } from './chrome.mjs';
import { extensionOver } from './fake-extension.mjs';
import { linkNode } from './linked-node.mjs';

const served = [];
const stand = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  served.push(`${url.host}${url.pathname}`);
  if (url.pathname === '/to-vault') {
    res.writeHead(302, { location: `http://vault.sliccy.ai:${url.port}/vault?code=AWAYMARK` });
    return res.end();
  }
  const title = { '/seed': 'Seed page', '/destination': 'Destination page' }[url.pathname];
  res.writeHead(title ? 200 : 404, { 'content-type': 'text/html', 'cache-control': 'no-store' });
  res.end(title ? `<!doctype html><title>${title}</title><h1>${title}</h1>` : 'VAULT-MARK');
});
await new Promise((resolve) => stand.listen(0, '127.0.0.1', resolve));
const at = (path) => `http://localhost:${stand.address().port}${path}`;
const chrome = await launch({
  args: ['--remote-allow-origins=*', '--host-resolver-rules=MAP vault.sliccy.ai 127.0.0.1'],
});
const { port } = await boundPort(chrome);
const browser = await debuggerUrl(port);
const fakeExtension = extensionOver(browser);
after(() => {
  chrome.close();
  stand.close();
});

const routes = {
  async devtools(t, page) {
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.defineProperty(globalThis, 'crestDevTools', { configurable: true, value: Object.freeze({ webSocketDebuggerUrl: ${JSON.stringify(browser)} }) });`,
    });
    await boot(page);
  },
  async extension(t, page) {
    const extension = await fakeExtension(page);
    t.after(extension.close);
    await boot(page);
  },
  async link(t, page) {
    await page.init(() => {
      globalThis.sliccKernelDebug = true;
    });
    await page.goto('/');
    await ready(page);
    await linkNode(t, page, port);
    await page.until(
      () => document.querySelector('slicc-app').model.network.status().browser.via === 'link'
    );
  },
};

async function file(page, path) {
  return page.evaluate(async (path) => {
    let dir = await navigator.storage.getDirectory();
    const names = path.split('/').filter(Boolean);
    const name = names.pop();
    for (const part of names) dir = await dir.getDirectoryHandle(part);
    return (await (await dir.getFileHandle(name)).getFile()).text();
  }, path);
}

const STAYS = { devtools: true, extension: true, link: false };

for (const route of Object.keys(routes))
  test(STAYS[route]
    ? `on the ${route} route, a goto whose redirect into the vault is blocked before it commits leaves the tab ordinary, and the released playwright-cli's next goto lands in that same tab`
    : `on the ${route} route, the CLI's own guard fails a redirect into the vault onto an error page, so that tab stays refused and the destination opens in an explicit new tab`, {
    timeout: 10 * 60 * 1000,
  }, async (t) => {
    const page = await chrome.page(t);
    await routes[route](t, page);
    const cli = route === 'link' ? 'playwright-cli' : `playwright-cli --runtime ${route}`;
    await run(
      page,
      `${cli} open ${at('/seed')} > /tmp/away 2>&1; ${cli} eval "sessionStorage.tab = 'same-tab'" >> /tmp/away 2>&1; echo seed-$? >> /tmp/away; echo "seed-""done"`
    );
    await shows(page, 'seed-done', 120000);
    assert.match(await file(page, '/tmp/away'), /^seed-0$/m, await file(page, '/tmp/away'));
    served.length = 0;
    await run(
      page,
      `${cli} goto ${at('/to-vault')} > /tmp/blocked 2>&1; echo blocked-$? >> /tmp/blocked; ${cli} eval "location.href" >> /tmp/blocked 2>&1; echo "blocked-""done"`
    );
    await shows(page, 'blocked-done', 120000);
    const blocked = await file(page, '/tmp/blocked');
    assert.doesNotMatch(blocked, /^blocked-0$/m, `the protected redirect is refused: ${blocked}`);
    assert.doesNotMatch(blocked, /AWAYMARK|VAULT-MARK/, blocked);
    assert.ok(!served.some((hit) => hit.startsWith('vault.sliccy.ai')), served.join(' '));
    if (STAYS[route])
      assert.ok(
        blocked.includes(at('/seed')),
        `the blocked load left the tab on its page: ${blocked}`
      );
    else {
      assert.match(blocked, /net::ERR_BLOCKED_BY_CLIENT/, `the CLI failed the hop: ${blocked}`);
      assert.match(blocked, /slicc: refused:/, `the error tab stays refused: ${blocked}`);
      assert.ok(!blocked.includes(at('/seed')), blocked);
    }
    const reach = STAYS[route] ? 'goto' : 'tab-new';
    await run(
      page,
      `${cli} ${reach} ${at('/destination')} > /tmp/landed 2>&1; echo goto-$? >> /tmp/landed; ${cli} eval "[location.href, document.title, sessionStorage.tab].join(' ')" >> /tmp/landed 2>&1; echo read-$? >> /tmp/landed; echo "landed-""done"`
    );
    await shows(page, 'landed-done', 180000);
    const landed = await file(page, '/tmp/landed');
    for (const step of ['goto', 'read'])
      assert.match(landed, new RegExp(`^${step}-0$`, 'm'), landed);
    const tab = STAYS[route] ? 'same-tab' : '';
    assert.ok(landed.includes(`${at('/destination')} Destination page ${tab}`.trim()), landed);
    if (!STAYS[route])
      assert.doesNotMatch(landed, /same-tab/, `a new tab, not the seed: ${landed}`);
    assert.equal(
      served.filter((hit) => hit.endsWith('/destination')).length,
      1,
      `one destination GET: ${served.join(' ')}`
    );
    assert.deepEqual(page.errors, []);
  });
