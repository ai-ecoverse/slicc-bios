import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reset, start } from './seven-host-worker-fixture.mjs';

const WWW = 'https://www.sliccy.ai/7/sw.js';
const KERNEL_WORKER = '/node_modules/@ai-ecoverse/slicc-kernel/dist/kernel-worker.js';

const streamed = (response, extra = {}) =>
  Object.defineProperties(response, {
    body: { value: new ReadableStream() },
    ...Object.fromEntries(Object.entries(extra).map(([name, value]) => [name, { value }])),
  });

async function answering(t, response) {
  const { fetch } = globalThis;
  t.after(() => {
    globalThis.fetch = fetch;
  });
  await reset();
  const running = await start(WWW);
  globalThis.fetch = async () => response;
  return running;
}

test('a redirect from the server reaches the browser untouched, also when it has a body stream, as in WebKit', async (t) => {
  const redirect = streamed(Response.error(), { type: 'opaqueredirect' });
  assert.deepEqual([redirect.status, redirect.type], [0, 'opaqueredirect']);
  const running = await answering(t, redirect);
  assert.equal(await running.fetchFile('/'), redirect);
});

for (const status of [204, 205, 304])
  test(`a ${status} with a body stream reaches the page untouched, and as a kernel worker it still gets its policy`, async (t) => {
    const empty = streamed(new Response(null, { status, headers: { etag: '"kept"' } }));
    const running = await answering(t, empty);
    assert.equal(await running.fetchFile('/'), empty);
    const policed = await running.fetchFile(KERNEL_WORKER);
    assert.deepEqual([policed.status, policed.headers.get('etag')], [status, '"kept"']);
    assert.match(policed.headers.get('content-security-policy') ?? '', /script-src/);
  });
