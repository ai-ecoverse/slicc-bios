import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardOf } from '../../src/seed/held.js';
import { NTFY } from '../../src/seed/ntfy.js';
import { CLASSIFYING, decoder, kernelWith, routes } from './security-scrub-forward-fixture.mjs';

const TOKEN = `tk_${'a'.repeat(29)}`;

test('a kernel program reaches the ntfy gateway through seven’s exit router and the vault’s scrub, although the guard keeps ntfy.sliccy.ai out of browser automation', async (t) => {
  const guard = guardOf('https://seven.sliccy.ai');
  assert.equal(guard.url(`${NTFY}/github/json`), true);
  const route = routes(t, { protectedUrl: (url) => guard.url(url) });
  await route.vault.welcome(CLASSIFYING);
  const { probe } = await kernelWith(t, route);
  const env = { PROBE_AUTH: `Bearer ${TOKEN}` };
  const polled = await probe(`${NTFY}/github/json?poll=1`, 'GET', undefined, env);
  const published = await probe(`${NTFY}/alerts`, 'POST', 'deploy finished', env);
  assert.deepEqual(
    [polled.status, published.status, polled.failed, published.failed],
    [200, 200, undefined, undefined]
  );
  assert.deepEqual(
    route.plain.sent.map(({ url, method, headers, body }) => [
      method,
      url,
      headers.find(([name]) => name === 'authorization')?.[1],
      body ? decoder.decode(body) : null,
    ]),
    [
      ['GET', `${NTFY}/github/json?poll=1`, `Bearer ${TOKEN}`, null],
      ['POST', `${NTFY}/alerts`, `Bearer ${TOKEN}`, 'deploy finished'],
    ]
  );
  assert.deepEqual(
    route.vault.classifies.map(({ data }) => data.url),
    [`${NTFY}/github/json`, `${NTFY}/alerts`]
  );
  assert.equal(route.scrubbed.sent.length, 0);
});
