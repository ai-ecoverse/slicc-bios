import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExitRouter } from '../../src/seed/exits.js';
import { guardOf } from '../../src/seed/guard-engine.js';

const guard = guardOf('https://seven.sliccy.ai');
const protectedUrl = (url) => guard.url(url);
const credentialHost = (url) => guard.credentialHost(url);

const sender = {
  traits: { manualRedirects: true, encodedBodies: false, maxRequestBody: 1024 },
  active: () => true,
  fetch: async () => {
    throw new Error('nothing is sent in these tests');
  },
};

const routed = (router, url, refuses = protectedUrl) => {
  let said = 'nothing';
  const selected = router.selectCredentialed(url, sender, refuses, (cause) => {
    said = cause;
  });
  return selected ? 'selected' : said;
};

const FILLED = [
  'https://ntfy.sliccy.ai/alerts/json',
  'https://ntfy.sliccy.ai:443/alerts',
  'https://NTFY.sliccy.ai/alerts',
  'https://ntfy.sliccy.ai/',
];

const KEPT = [
  'https://seven.sliccy.ai/',
  'https://vault.sliccy.ai/',
  'https://vault-preview.sliccy.ai/',
  'https://www.sliccy.ai/',
  'https://bb-seal-ntfy.sliccy.ai/',
  'https://ntfy-preview.sliccy.ai/',
  'https://xn--ntf-ffd.sliccy.ai/',
  'https://ntfy.sliccy.ai./alerts',
  'https://ntfy.sliccy.ai:8443/alerts',
  'https://ntfy.sliccy.ai:0443/alerts',
  'http://ntfy.sliccy.ai/alerts',
  'https://user:secret@ntfy.sliccy.ai/alerts',
];

test('a credentialed request reaches the vault for https://ntfy.sliccy.ai on port 443 only; seven, the vault, branch previews, look-alikes, other ports, plain http and userinfo stay refused', () => {
  const router = createExitRouter({ protectedUrl, credentialHost });
  for (const url of [...FILLED, ...KEPT]) assert.equal(guard.url(url), true, url);
  for (const url of FILLED) assert.equal(routed(router, url), 'selected', url);
  for (const url of KEPT) assert.equal(routed(router, url), 'destination-protected', url);
  const before = createExitRouter({ protectedUrl });
  for (const url of FILLED) assert.equal(routed(before, url), 'destination-protected', url);
});

test('loopback, SLICC’s own, reserved and kernel names are refused before the credential host check, even when it says yes', () => {
  const router = createExitRouter({ protectedUrl: () => true, credentialHost: () => true });
  for (const url of [
    'http://localhost/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://slicc/',
    'https://wasmer.sh./',
    'http://169.254.169.254/',
    'http://[::ffff:169.254.169.254]/',
    'http://kernel.localhost/',
    'http://1.kernel.localhost/',
  ])
    assert.equal(
      routed(router, url, () => true),
      'destination-protected',
      url
    );
  assert.equal(
    routed(router, 'https://ntfy.sliccy.ai/', () => true),
    'selected'
  );
});

test('the plain path and the scrubbed route treat https://ntfy.sliccy.ai as before: a plain request that keeps redirects is refused, a following one goes out, and the scrubbed route has no credentialed selection', async () => {
  const router = createExitRouter({ protectedUrl, credentialHost });
  const sent = [];
  const base = {
    traits: { manualRedirects: true, redirectPolicy: true, encodedBodies: false },
    fetch: async (request) => {
      sent.push(request.url);
      return { status: 204, statusText: '', url: request.url, headers: [], body: [] };
    },
  };
  const transport = router.transport(base, sender);
  const request = (redirect) => ({
    url: 'https://ntfy.sliccy.ai/alerts',
    method: 'GET',
    headers: [],
    redirect,
    signal: new AbortController().signal,
  });
  for (const redirect of ['manual', 'error'])
    await assert.rejects(transport.fetch(request(redirect)), {
      status: 403,
      code: 'EACCES',
      message: 'the request names a protected origin',
    });
  assert.deepEqual(sent, []);
  const routes = [];
  router.scrubWith(async (_request, _stamp, route, send) => {
    routes.push(route);
    return send();
  });
  const answer = await transport.fetch(request('follow'), 1, { pid: 1, users: 'enforce' });
  assert.equal(answer.status, 204);
  assert.deepEqual(sent, ['https://ntfy.sliccy.ai/alerts']);
  assert.deepEqual(
    routes.map(({ selected, why }) => [selected, why]),
    [[null, 'destination-protected']]
  );
});
