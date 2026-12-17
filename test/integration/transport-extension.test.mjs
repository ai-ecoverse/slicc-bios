import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ready, run, shows } from './bios.mjs';
import { chrome, network, shown, transport } from './transport-fixture.mjs';

test('the extension route turns red when slicc-extension stops answering, lists the failure, and a refused header does not turn it green again', async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    Object.defineProperty(globalThis, 'sliccExtension', {
      value: Object.freeze({
        version: '7.11.0',
        fetch: (input, init) =>
          window.extensionDown
            ? Promise.reject(new TypeError('Failed to fetch'))
            : fetch(input, init),
      }),
    });
  });
  await page.goto('/');
  await ready(page);
  assert.equal((await shown(page)).health, 'ok');
  await page.evaluate(() => {
    window.extensionDown = true;
  });
  await run(page, 'curl -sS https://example.test/');
  await page.until(
    () =>
      document.querySelector('slicc-app').shadowRoot.querySelector('[data-network]')?.dataset
        .health === 'failing'
  );
  const status = await network(page);
  assert.equal(status.indicator, 'failing');
  assert.equal(
    status.detail,
    'slicc-extension stopped answering: check that it is still installed and enabled'
  );
  assert.ok(status.failures.some((failure) => failure.url === 'https://example.test/'));
  await page.screenshot(new URL('failing.png', page.dir));
  await run(page, "curl -sS -H 'DNT: 1' https://example.test/refused");
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .failures.some((failure) => failure.url === 'https://example.test/refused')
  );
  assert.equal((await network(page)).health, 'failing', 'a refused header turned the route green');
});

test('under the page fetch, the 502 curl shows points at the slicc CLI and slicc-extension', async (t) => {
  const page = await chrome.page(t);
  await page.goto('/');
  await ready(page);
  assert.deepEqual(await shown(page), {
    route: 'page',
    health: 'limited',
    detail: null,
    indicator: 'limited',
  });
  await run(page, 'curl -sS https://unreachable.invalid/');
  await shows(page, 'for the whole web, run npx sliccy@next');
  await shows(page, 'install slicc-extension');
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .failures.some((failure) => failure.url.startsWith('https://unreachable.invalid/'))
  );
});

test('the extension relay is used when it is there', async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    Object.defineProperty(globalThis, 'sliccExtension', {
      value: Object.freeze({ version: '7.11.0', fetch: (input, init) => fetch(input, init) }),
    });
  });
  await page.goto('/');
  await ready(page);
  assert.equal(await transport(page), 'extension');
  assert.deepEqual(await shown(page), {
    route: 'extension',
    health: 'ok',
    detail: null,
    indicator: 'ok',
  });
});

test('an older extension stays selected and clearly asks for an update', async (t) => {
  const page = await chrome.page(t);
  await page.init(() => {
    Object.defineProperty(globalThis, 'sliccExtension', {
      value: Object.freeze({ version: '7.10.0', fetch: (input, init) => fetch(input, init) }),
    });
  });
  await page.goto('/');
  await ready(page);
  assert.equal(await transport(page), 'extension');
  assert.deepEqual(await shown(page), {
    route: 'extension',
    health: 'limited',
    detail: 'update slicc-extension before using manual redirects or credentialed requests',
    indicator: 'limited',
  });
  assert.deepEqual(page.errors, []);
});
