import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { createExitRouter } from '../../src/seed/exits.js';
import { guardOf } from '../../src/seed/guard-engine.js';
import { createTailnet, tailnetExit } from '../../src/seed/tailscale.js';
import { pickTransport } from '../../src/seed/transport.js';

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

const PROTECTED = {
  status: 403,
  code: 'EACCES',
  message: 'the request names a protected origin',
};

test('the plain path and the scrubbed route let a request to https://ntfy.sliccy.ai out that follows redirects or fails on one, without a credentialed selection; one that would show the program a redirect is refused', async () => {
  const router = createExitRouter({ protectedUrl, credentialHost });
  const sent = [];
  const base = {
    traits: { manualRedirects: true, redirectPolicy: true, encodedBodies: false },
    fetch: async (request) => {
      sent.push([request.url, request.redirect]);
      return { status: 204, statusText: '', url: request.url, headers: [], body: [] };
    },
  };
  const transport = router.transport(base, sender);
  const url = 'https://ntfy.sliccy.ai/alerts';
  const request = (redirect) => ({
    url,
    method: 'GET',
    headers: [],
    redirect,
    signal: new AbortController().signal,
  });
  const routes = [];
  router.scrubWith(async (_request, _stamp, route, send) => {
    routes.push([route.selected, route.why]);
    return send();
  });
  const stamp = { pid: 1, users: 'enforce' };
  for (const given of [undefined, stamp]) {
    await assert.rejects(transport.fetch(request('manual'), 1, given), PROTECTED);
    for (const redirect of ['follow', 'error'])
      assert.equal((await transport.fetch(request(redirect), 1, given)).status, 204, redirect);
  }
  const both = [
    [url, 'follow'],
    [url, 'error'],
  ];
  assert.deepEqual(sent, [...both, ...both]);
  assert.deepEqual(routes, [
    [null, 'destination-protected'],
    [null, 'destination-protected'],
  ]);
});

test('a route that can’t honour the redirect policy answers 502 for a protected origin too, and sends nothing', async () => {
  const router = createExitRouter({ protectedUrl, credentialHost });
  const traits = { manualRedirects: true, encodedBodies: false };
  const transport = router.transport({ traits, fetch: async () => assert.fail('it was sent') });
  const request = { url: 'https://ntfy.sliccy.ai/alerts', method: 'GET', headers: [] };
  await assert.rejects(transport.fetch({ ...request, redirect: 'error' }), {
    status: 502,
    code: 'EACCES',
    message: 'the selected exit cannot honor this redirect policy',
  });
});

const TARGET = 'elsewhere-synthetic-0452';

async function moving(t) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push([req.url, req.headers['x-key']]);
    const to = { '/moved': `/${TARGET}`, '/broken': `http://%zz/${TARGET}` }[req.url];
    if (to) res.writeHead(302, { location: to });
    res.end('plain');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { seen, origin: `http://127.0.0.1:${server.address().port}` };
}

function tailnetWorker(origin) {
  const worker = new EventTarget();
  const say = (data) => worker.dispatchEvent(Object.assign(new Event('message'), { data }));
  const answers = new Map();
  worker.postMessage = async ({ fetch: asked, read }) => {
    if (read !== undefined) {
      const { value } = await answers.get(read).read();
      say(value ? { chunk: { id: read, bytes: value } } : { end: { id: read } });
    } else if (asked) {
      const { id, url, method, headers, manualRedirects } = asked;
      const redirect = manualRedirects ? 'manual' : 'follow';
      const answer = await fetch(`${origin}${new URL(url).pathname}`, {
        method,
        headers,
        redirect,
      });
      const to = answer.headers.get('location');
      if (to && !URL.canParse(to, url)) {
        const message = `Get "${url}": failed to parse Location header "${to}": invalid URL escape`;
        return say({ error: { id, message } });
      }
      answers.set(id, answer.body.getReader());
      const { status, statusText } = answer;
      say({ head: { id, status, statusText, headers: [...answer.headers], url } });
    }
  };
  return worker;
}

const ROUTES = {
  'the page': () => pickTransport(),
  'slicc-extension': async (t) => {
    t.after(() => delete globalThis.sliccExtension);
    globalThis.sliccExtension = { version: '99.0.0', fetch: (...args) => fetch(...args) };
    return pickTransport();
  },
  Tailscale: async (_t, origin) => {
    const traits = { manualRedirects: false, encodedBodies: false };
    const current = createTailnet({ worker: tailnetWorker(origin), traits });
    const exit = { ...tailnetExit({ current }), active: () => true, claims: () => true };
    const transport = { traits: {}, fetch: async () => assert.fail('the page sent it') };
    return { kind: 'tailnet', transport, exit };
  },
};

for (const [name, open] of Object.entries(ROUTES))
  test(`through ${name}, a request to a protected origin that fails on a redirect gets a plain answer; after a redirect nothing goes to the next address, and the failure doesn’t say where it is`, {
    timeout: 20_000,
  }, async (t) => {
    const { seen, origin } = await moving(t);
    const { kind, transport: base, exit } = await open(t, origin);
    assert.equal(kind, { 'the page': 'page', 'slicc-extension': 'extension' }[name] ?? 'tailnet');
    const router = createExitRouter({ protectedUrl: () => true, credentialHost });
    if (exit) router.add(exit);
    const transport = router.transport(base);
    const at = exit ? 'https://ntfy.sliccy.ai' : origin;
    const send = (path, redirect) =>
      transport.fetch({
        url: `${at}${path}`,
        method: 'GET',
        headers: [['x-key', 'synthetic-key']],
        redirect,
        signal: new AbortController().signal,
      });
    const plain = await send('/plain', 'error');
    assert.equal(plain.status, 200);
    let text = '';
    for await (const chunk of plain.body) text += new TextDecoder().decode(chunk);
    assert.equal(text, 'plain');
    const paths = ['/moved', '/broken'];
    for (const path of paths) {
      const error = await send(path, 'error').then(
        () => assert.fail(`${path} was answered`),
        (failed) => failed
      );
      assert.equal(error.status, 502, inspect(error));
      assert.doesNotMatch(inspect(error, { depth: null, showHidden: true }), /elsewhere|%zz/);
      await assert.rejects(send(path, 'manual'), PROTECTED);
    }
    assert.deepEqual(
      seen,
      ['/plain', ...paths].map((path) => [path, 'synthetic-key'])
    );
  });
