import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready, run, shows } from './bios.mjs';
import {
  automation,
  chrome,
  elsewhere,
  fakeExtension,
  hits,
  open,
  PLAIN,
  port,
  read,
  VAULT,
} from './cdp-fixture.mjs';
import { observeExtensionCommands } from './extension-commands.mjs';
import { realExtension, SEVEN, UNSUPPORTED_EXTENSION } from './real-extension.mjs';

test('playwright-cli drives a page through slicc-extension without asking, and the page cannot reach 9222', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await boot(page);
  chrome.overrides.set(
    '/driven.html',
    '<!doctype html><title>driven</title><h1>Driven from the kernel</h1>'
  );
  const target = elsewhere('/driven.html');

  await run(
    page,
    `curl -sf http://127.0.0.1:9222/json/list | jq -r '[.[] | select(.url | endswith("/os/"))] | "seven listed " + (length | tostring)'`
  );
  await shows(page, 'seven listed 0');
  assert.deepEqual(await automation(page), { via: 'extension' });
  assert.equal(await open(page), false);
  await page.evaluate(() =>
    document.querySelector('slicc-app').shadowRoot.querySelector('[data-network]').click()
  );
  await page.until(
    () =>
      document
        .querySelector('slicc-app')
        .dock.content('network')
        ?.shadowRoot?.textContent.includes('Browser automation: through the SLICC extension.') ??
      false
  );
  await page.evaluate(() => {
    const app = document.querySelector('slicc-app');
    if (app.color !== 'light') app.toggleColor();
  });
  await page.screenshot(new URL('network-browser-light.png', page.dir));

  await run(
    page,
    `playwright-cli open about:blank && playwright-cli goto ${target} && playwright-cli snapshot`
  );
  await shows(page, 'heading "Driven from the kernel"');
  await run(
    page,
    `playwright-cli route '**/routed.json' --body '{"routed":42}' --content-type application/json && playwright-cli eval "fetch('/routed.json').then((r) => r.json()).then((j) => 'routed-' + j.routed)"`
  );
  await shows(page, 'routed-42');
  await run(page, 'playwright-cli unroute && echo unrouted-$?');
  await shows(page, 'unrouted-0');
  const driven = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  assert.ok(driven.some(({ url }) => url === target));
  await run(page, 'playwright-cli close && echo closed-$?');
  await shows(page, 'closed-0');
  await run(page, `curlwright http://foreign.test/ > /tmp/curlwright 2>&1; echo "curlwright-$?"`);
  await shows(page, 'curlwright-2');
  assert.match(await read(page, '/tmp/curlwright'), /--tab/);
  assert.equal(await open(page), false);

  for (const method of ['Target.getTargets', 'Target.attachToTarget', 'Runtime.evaluate']) {
    assert.ok(extension.sent.includes(method), `${method} went to the extension`);
  }

  const refused = await page.evaluate(() =>
    fetch('http://9222.kernel.localhost/json/version').then(async (r) => [r.status, await r.text()])
  );
  assert.deepEqual(refused, [502, 'sw: nothing listening on kernel port 9222\n']);
  assert.deepEqual(page.errors, []);
});

test('over the extension’s shield, the guard arms every driven tab with no protected pattern: playwright-cli opens, goes and snapshots, an ordinary document isn’t held, and a protected one still fails before it commits', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await boot(page);
  chrome.overrides.set(
    '/shield.html',
    '<!doctype html><title>shield</title><h1>Past the shield</h1>'
  );
  const target = elsewhere('/shield.html');
  await run(
    page,
    `playwright-cli open about:blank > /tmp/pw 2>&1 && playwright-cli goto ${target} >> /tmp/pw 2>&1 && playwright-cli snapshot >> /tmp/pw 2>&1; echo pw-$? >> /tmp/pw; echo "pw-""done"`
  );
  await shows(page, 'pw-done', 120000);
  const pw = await read(page, '/tmp/pw');
  assert.deepEqual(extension.shielding, [], `the shield refused the guard’s Fetch.enable: ${pw}`);
  assert.ok(
    extension.sent.includes('Fetch.enable'),
    'the guard armed the tab through the extension'
  );
  assert.match(pw, /heading "Past the shield"/, pw);
  assert.match(pw, /pw-0/, pw);

  await run(
    page,
    `playwright-cli goto ${PLAIN} > /tmp/plain 2>&1; echo "plain-$?" >> /tmp/plain; playwright-cli eval '(() => { const n = performance.getEntriesByType("navigation")[0]; return "waited-" + Math.round(n.responseStart - n.startTime); })()' >> /tmp/plain 2>&1; echo "plain-""done"`
  );
  await shows(page, 'plain-done', 60000);
  const plain = await read(page, '/tmp/plain');
  const waited = Number(/waited-(\d+)/.exec(plain)?.[1]);
  assert.match(plain, /plain-0/, plain);
  assert.ok(waited <= 3000, `an ordinary document waited ${waited} ms for its response: ${plain}`);

  hits.length = 0;
  await run(
    page,
    `playwright-cli goto ${VAULT} > /tmp/vault 2>&1; echo vault-$? >> /tmp/vault; playwright-cli eval 'location.href + " " + document.title' >> /tmp/vault 2>&1; echo "vault-""done"`
  );
  await shows(page, 'vault-done', 60000);
  const vault = await read(page, '/tmp/vault');
  assert.ok(
    !hits.some((hit) => hit.startsWith('vault.sliccy.ai')),
    `the vault was served: ${hits.join(' ')}`
  );
  assert.doesNotMatch(vault, /VAULT-MARK|VAULT-BODY-MARK/, vault);
  assert.deepEqual(extension.shielding, []);
  assert.deepEqual(page.errors, []);
});

test('real slicc-extension 7.9.16: unsupported automation refuses with an update message before any extension CDP command', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const real = await realExtension({ extension: UNSUPPORTED_EXTENSION });
  t.after(() => real.close());
  const page = await real.page(t);
  real.overrides.set(
    '/version-fetch.html',
    '<!doctype html><title>Fetch still works</title>extension-fetch-still-works'
  );
  await page.goto(SEVEN);
  await ready(page);
  assert.deepEqual(await automation(page), { via: null });
  const capabilities = await page.evaluate(() => ({
    kind: document.documentElement.dataset.transport,
    signIn: typeof globalThis.sliccExtension.signIn,
  }));
  assert.equal(capabilities.kind, 'extension');
  await run(
    page,
    `curl -fsS ${JSON.stringify(new URL('/version-fetch.html', SEVEN).href)} > /tmp/extension-fetch 2>&1; result=$?; printf '\\nfetch-exit-%s\\n' "$result" >> /tmp/extension-fetch; echo "fetch-""done"`
  );
  await shows(page, 'fetch-done', 60000);
  const fetched = await read(page, '/tmp/extension-fetch');
  assert.match(fetched, /extension-fetch-still-works/);
  assert.match(fetched, /^fetch-exit-0$/m);
  assert.equal(capabilities.signIn, 'function');
  const finish = await observeExtensionCommands(page);
  await run(
    page,
    `playwright-cli open about:blank > /tmp/extension-update 2>&1; echo update-exit-$? >> /tmp/extension-update; echo "update-""done"`
  );
  await shows(page, 'update-done', 60000);
  const refused = await read(page, '/tmp/extension-update');
  assert.match(refused, /slicc: refused: Update slicc-extension/);
  assert.match(refused, /Reload this tab after updating/);
  assert.match(refused, /^update-exit-[1-9]\d*$/m);
  assert.deepEqual(await finish(), {
    bound: true,
    started: true,
    ended: true,
    commands: 0,
    aboutNavigations: 0,
  });
});

test('with no host, the CDP endpoint says what to install', async (t) => {
  const page = await chrome.page(t);
  await boot(page);

  await run(
    page,
    `curl -s -w '%{http_code}' http://127.0.0.1:9222/json/list > /tmp/none; curl -s -w '%{http_code}' 'http://127.0.0.1:9222/json/list?runtime=elsewhere' > /tmp/elsewhere; echo done-$?`
  );
  await shows(page, 'done-0');
  assert.equal(
    await read(page, '/tmp/none'),
    'CDP host: no browser to drive: install slicc-extension, or link a computer with npx sliccy@next\n502'
  );
  assert.equal(
    await read(page, '/tmp/elsewhere'),
    'CDP host: unknown runtime "elsewhere" (extension, devtools)\n502'
  );
  assert.deepEqual(await automation(page), { via: null });
});
