import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, shows } from './bios.mjs';
import { chrome, elsewhere, hits, open, port, read, standPort, VAULT } from './cdp-fixture.mjs';
import { devtools as boundPort, debuggerUrl, launch } from './chrome.mjs';
import { linkNode } from './linked-node.mjs';
import { display } from './real-extension.mjs';

test('headed, on the link path: a tab created through the guard with an empty URL opens blank behind seven, which keeps the focus', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const undisplay = await display();
  const cleanup = [];
  t.after(async () => {
    for (const step of cleanup.reverse()) await step().catch(() => undefined);
    undisplay();
  });
  const headed = await launch({ realistic: true });
  const { port: debugging } = await boundPort(headed);
  cleanup.push(() => headed.close());
  await debuggerUrl(debugging);
  const page = await headed.page(t);
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await page.goto('/');
  await ready(page);
  await linkNode(t, page, debugging);
  await page.evaluate(async () => {
    const { guardProtected } = await import(new URL('guard.js', location.href).href);
    const connection = guardProtected(
      await globalThis.sliccLinkedBrowsers()[0].open(),
      location.origin,
      new Map(),
      globalThis.sliccLinkedBrowsers()[0].route
    );
    const pending = new Map();
    let next = 0;
    connection.onmessage = (text) => {
      const message = JSON.parse(text);
      if (message.id === undefined) return;
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    };
    window.guarded = (method, params = {}) =>
      new Promise((resolve) => {
        next += 1;
        const id = next;
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ error: { message: `${method} got no answer` } });
        }, 20000);
        pending.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
        connection.send(JSON.stringify({ id, method, params }));
      });
  }, null);
  const sample = () =>
    page.evaluate(() => ({ shown: document.visibilityState, focused: document.hasFocus() }));
  const before = await sample();
  assert.deepEqual(before, { shown: 'visible', focused: true });
  const created = await page.evaluate(() => window.guarded('Target.createTarget', { url: '' }));
  assert.ok(created.result?.targetId, JSON.stringify(created));
  cleanup.push(() =>
    page.evaluate(
      (targetId) => window.guarded('Target.closeTarget', { targetId }),
      created.result.targetId
    )
  );
  const info = await page.evaluate(
    (targetId) => window.guarded('Target.getTargetInfo', { targetId }),
    created.result.targetId
  );
  assert.equal(info.result?.targetInfo?.url, 'about:blank', JSON.stringify(info));
  const seen = [];
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    seen.push(await sample());
  }
  assert.deepEqual(
    seen,
    Array(4).fill(before),
    `seven after an empty-URL tab: ${JSON.stringify(seen)}`
  );
  assert.deepEqual(page.errors, []);
});

test('on the link path, playwright-cli: a goto that redirects into the vault fails cleanly, and a page whose own URL names a vault redirect_uri, opened in a fresh tab, stays drivable', async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await page.goto('/');
  await ready(page);
  await linkNode(t, page, port);
  await page.until(
    () => document.querySelector('slicc-app').model.network.status().browser.via === 'link'
  );
  await run(page, 'playwright-cli open about:blank');
  await shows(page, 'Opened about:blank');
  hits.length = 0;
  const started = Date.now();
  await run(
    page,
    `playwright-cli goto http://localhost:${standPort}/to-vault > /tmp/hop 2>&1; echo "status $?" >> /tmp/hop; echo "hop-""done"`
  );
  await shows(page, 'hop-done', 60000);
  const hop = await read(page, '/tmp/hop');
  assert.ok(Date.now() - started < 60000, hop);
  assert.doesNotMatch(hop, /HOPMARK77|VAULT-MARK/, hop);
  assert.ok(!hits.some((hit) => hit.startsWith('vault.sliccy.ai')), hits.join(' '));
  const idp = `http://localhost:${standPort}/plain?redirect_uri=${encodeURIComponent(`${VAULT}/cb`)}&state=s`;
  await run(
    page,
    `playwright-cli open '${idp}' > /tmp/idp 2>&1 && playwright-cli snapshot >> /tmp/idp 2>&1; echo "idp-""done"`
  );
  await shows(page, 'idp-done', 120000);
  const idpOut = await read(page, '/tmp/idp');
  assert.match(idpOut, /heading "Plain"/, idpOut);
  await run(page, 'playwright-cli close && echo closed-$?');
  await shows(page, 'closed-0');
  assert.deepEqual(page.errors, []);
});

test('playwright-cli drives a page through a linked slicc CLI’s browser, through the guard', async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await page.goto('/');
  await ready(page);
  await linkNode(t, page, port);
  await page.until(
    () => document.querySelector('slicc-app').model.network.status().browser.via === 'link'
  );
  chrome.overrides.set(
    '/driven.html',
    '<!doctype html><title>driven</title><h1>Driven through the link</h1>'
  );
  const target = elsewhere('/driven.html');

  await run(
    page,
    `curl -sf http://127.0.0.1:9222/json/list | jq -r '[.[] | select(.url | endswith("/os/"))] | "seven listed " + (length | tostring)'`
  );
  await shows(page, 'seven listed 0');

  await run(
    page,
    `playwright-cli open about:blank && playwright-cli goto ${target} && playwright-cli snapshot`
  );
  await shows(page, 'heading "Driven through the link"');
  hits.length = 0;
  await run(
    page,
    `playwright-cli goto ${VAULT} > /tmp/vault 2>&1; playwright-cli eval 'location.href + " " + document.title' >> /tmp/vault 2>&1; echo "vault-""done"`
  );
  await shows(page, 'vault-done', 60000);
  const vault = await read(page, '/tmp/vault');
  assert.ok(
    !hits.some((hit) => hit.startsWith('vault.sliccy.ai')),
    `the vault was served: ${hits.join(' ')}`
  );
  assert.doesNotMatch(vault, /VAULT-MARK|VAULT-BODY-MARK/, vault);
  await run(page, 'playwright-cli close && echo closed-$?');
  await shows(page, 'closed-0');
  assert.equal(await open(page), false);
  assert.deepEqual(page.errors, []);
});
