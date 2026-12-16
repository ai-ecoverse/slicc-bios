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

const VAULT_HOST = 'vault.sliccy.ai';

async function observeSeed(t) {
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  const seeds = targetInfos.filter((info) => info.type === 'page' && info.url === at('/seed'));
  assert.equal(seeds.length, 1, `one seed tab: ${JSON.stringify(seeds.map((i) => i.url))}`);
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', {
    targetId: seeds[0].targetId,
    flatten: true,
  });
  t.after(() => chrome.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {}));
  const commits = [];
  t.after(
    chrome.cdp.on(({ method, params, sessionId: from }) => {
      if (from === sessionId && method === 'Page.frameNavigated' && !params.frame.parentId)
        commits.push(params.frame);
    })
  );
  await chrome.cdp.send('Page.enable', {}, sessionId);
  return {
    commits,
    root: async () => (await chrome.cdp.send('Page.getFrameTree', {}, sessionId)).frameTree.frame,
  };
}

const vaulted = (frame) => URL.parse(frame?.unreachableUrl ?? '')?.hostname === VAULT_HOST;

for (const route of Object.keys(routes))
  test(`on the ${route} route, a released playwright-cli goto whose redirect into the vault is blocked: a tab whose root document survives takes the next goto in the same tab, and a tab whose root committed an error for the vault stays refused while an explicit new tab reaches the destination`, {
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
    const seed = await observeSeed(t);
    served.length = 0;
    await run(
      page,
      `${cli} goto ${at('/to-vault')} > /tmp/blocked 2>&1; echo blocked-$? >> /tmp/blocked; echo "blocked-""done"`
    );
    await shows(page, 'blocked-done', 120000);
    const blocked = await file(page, '/tmp/blocked');
    assert.doesNotMatch(blocked, /^blocked-0$/m, `the protected redirect is refused: ${blocked}`);
    assert.doesNotMatch(blocked, /AWAYMARK|VAULT-MARK/, blocked);
    assert.ok(!served.some((hit) => hit.startsWith(VAULT_HOST)), served.join(' '));
    const root = await seed.root();
    const survived = root.url === at('/seed') && !seed.commits.length;
    const errored = root.url.startsWith('chrome-error:') && vaulted(root);
    t.diagnostic(
      `observed root after the blocked goto: ${JSON.stringify({ survived, errored, url: root.url.split('?')[0], unreachable: vaulted(root) ? VAULT_HOST : null, commits: seed.commits.map((f) => f.url.split('?')[0]) })}`
    );
    assert.ok(survived || errored, `the root neither survived nor committed the vault error`);
    const destination = () => served.filter((hit) => hit.endsWith('/destination')).length;
    if (errored) {
      await run(
        page,
        `${cli} goto ${at('/destination')} > /tmp/same 2>&1; echo same-$? >> /tmp/same; echo "same-""done"`
      );
      await shows(page, 'same-done', 120000);
      const same = await file(page, '/tmp/same');
      assert.doesNotMatch(same, /^same-0$/m, `the error tab stays refused: ${same}`);
      assert.match(same, /slicc: refused:/, same);
      assert.equal(destination(), 0, 'no destination GET from the error tab');
    }
    await run(
      page,
      `${cli} ${errored ? 'tab-new' : 'goto'} ${at('/destination')} > /tmp/landed 2>&1; echo goto-$? >> /tmp/landed; ${cli} eval "[location.href, document.title, sessionStorage.tab ?? 'fresh'].join(' ')" >> /tmp/landed 2>&1; echo read-$? >> /tmp/landed; echo "landed-""done"`
    );
    await shows(page, 'landed-done', 180000);
    const landed = await file(page, '/tmp/landed');
    for (const step of ['goto', 'read'])
      assert.match(landed, new RegExp(`^${step}-0$`, 'm'), landed);
    const tab = errored ? 'fresh' : 'same-tab';
    assert.ok(landed.includes(`${at('/destination')} Destination page ${tab}`), landed);
    assert.equal(destination(), 1, `one destination GET: ${served.join(' ')}`);
    if (!errored) assert.equal((await seed.root()).url, at('/destination'), 'the same root tab');
    assert.deepEqual(page.errors, []);
  });
