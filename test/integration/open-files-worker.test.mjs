import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from './open-files-fixture.mjs';
import { start } from './seven-host-worker-fixture.mjs';

const MOUNTS = ['https://seven.sliccy.ai/sw.js', 'https://www.sliccy.ai/7/sw.js'];

for (const script of MOUNTS)
  test(`the service worker at ${script} serves a shown file from the SLICC page that shows it, and nothing near it`, async () => {
    const { origin } = new URL(script);
    const seven = page({ url: `${origin}/os/` });
    const running = await start(script);
    globalThis.self.clients.matchAll = async () => [seven.client];
    const request = {
      options: { name: 'page.html', type: 'text/html' },
      stamp: {},
      signal: new AbortController().signal,
      body: new Blob(['<h1>Shown</h1>']).stream(),
    };
    const url = (await seven.opens['open.file'](request, { gesture: async () => {} })).trim();
    assert.equal(new URL(url).origin, origin);
    const { pathname } = new URL(url);
    const response = await running.fetchFile(pathname);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '<h1>Shown</h1>');
    assert.match(response.headers.get('content-security-policy'), /^sandbox /);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    for (const near of ['other.html', './', '../'])
      assert.equal((await running.fetchFile(new URL(near, url).pathname)).status, 404, near);
    globalThis.self.clients.matchAll = async () => [];
    assert.equal((await running.fetchFile(pathname)).status, 404);
  });
