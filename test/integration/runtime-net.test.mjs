import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { type } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/server.mjs';
import { boot } from './bios.mjs';
import { debug, installFiles, patchedKernel, sh } from './boxes.mjs';
import { launch } from './chrome.mjs';
import { REMOTES } from './fake-npm.mjs';

const chrome = await launch({ tools: false, intercept: [] });
after(() => chrome.close());

const SITE = [
  'http://guest.test/',
  'https://guest.test/',
  'http://203.0.113.7/',
  'https://203.0.113.7/',
  'http://[2001:db8::7]/',
  'https://[2001:db8::7]/',
];
const BIG = 16 * 1024 * 1024;
const seen = [];
const big = Buffer.alloc(BIG, 0x61);

chrome.cdp.on(async ({ method, params }) => {
  if (method !== 'Fetch.requestPaused') return;
  const { requestId, request } = params;
  const ours = SITE.some((site) => request.url.startsWith(site));
  if (ours && request.method === 'OPTIONS')
    return chrome.cdp
      .send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 204,
        responseHeaders: [
          { name: 'access-control-allow-origin', value: '*' },
          { name: 'access-control-allow-headers', value: '*' },
          { name: 'access-control-allow-methods', value: '*' },
        ],
      })
      .catch(() => {});
  if (ours) seen.push({ url: request.url, headers: request.headers });
  const body = ours
    ? new URL(request.url).pathname === '/big'
      ? big
      : Buffer.from(`hello ${new URL(request.url).pathname}`)
    : await download(request.url).catch(() => null);
  if (body === null)
    return chrome.cdp
      .send('Fetch.failRequest', { requestId, errorReason: 'Failed' })
      .catch(() => {});
  await chrome.cdp
    .send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'access-control-allow-origin', value: '*' },
        { name: 'content-type', value: ours ? 'text/plain' : type(new URL(request.url).pathname) },
        { name: 'content-length', value: String(body.length) },
      ],
      body: body.toString('base64'),
    })
    .catch(() => {});
});
await chrome.cdp.send('Fetch.enable', {
  patterns: [...REMOTES, ...SITE].map((remote) => ({ urlPattern: `${remote}*` })),
});

const TOP = '/opt/slicc/runtimes/node_modules/@test/net-runtime';
const PAGE = `
export async function activate(host) {
  globalThis.guestDial = host.network.dial;
  return {};
}
`;

async function seven(t) {
  const page = await chrome.page(t);
  await page.init(debug);
  await patchedKernel(chrome);
  await boot(page);
  await installFiles(page, {
    [`${TOP}/package.json`]: JSON.stringify({
      name: '@test/net-runtime',
      version: '1.0.0',
      slicc: { runtime: { id: 'net', page: './page.mjs', facade: { name: 'linux', port: 7401 } } },
    }),
    [`${TOP}/page.mjs`]: PAGE,
  });
  await page.evaluate(() => globalThis.sliccRuntimes.refresh());
  return page;
}

const GET = (path, extra = '', host = 'guest.test') =>
  `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nCache-Control: no-cache\r\nnpm-session: abc\r\nX-Kept: yes\r\n${extra}Connection: close\r\n\r\n`;

function exchange(page, how, path, host = 'guest.test') {
  return page.evaluate(
    async (how, head, host) => {
      const started = performance.now();
      let conn;
      if (how === 'guest') conn = await globalThis.guestDial(host.replace(/^\[(.*)\]$/, '$1'), 80);
      else {
        globalThis.directClient ??= await globalThis.sliccKernelClient();
        const raw = await globalThis.directClient.dial({ port: 3128 });
        const writer = raw.writable.getWriter();
        await writer.write(
          new TextEncoder().encode(`CONNECT ${host}:80 HTTP/1.1\r\nHost: ${host}:80\r\n\r\n`)
        );
        writer.releaseLock();
        conn = raw;
      }
      const writer = conn.writable.getWriter();
      await writer.write(new TextEncoder().encode(head));
      writer.releaseLock();
      const reader = conn.readable.getReader();
      let size = 0;
      let text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (text.length < 2000) text += new TextDecoder().decode(value.subarray(0, 2000));
      }
      conn.close();
      return { size, text, ms: performance.now() - started };
    },
    how,
    GET(path, '', host),
    host
  );
}

test("a runtime guest's http is upgraded and its advisory headers are dropped", async (t) => {
  const page = await seven(t);
  seen.length = 0;
  const guest = await exchange(page, 'guest', '/plain');
  assert.match(guest.text, /^HTTP\/1\.1 200/, guest.text);
  assert.match(guest.text, /hello \/plain/, guest.text);
  const asked = seen.find(({ url }) => url.endsWith('/plain'));
  assert.equal(asked.url, 'https://guest.test/plain');
  const literal = await exchange(page, 'guest', '/by-address', '203.0.113.7');
  assert.match(literal.text, /^HTTP\/1\.1 200/, literal.text);
  assert.equal(
    seen.find(({ url }) => url.endsWith('/by-address')).url,
    'https://203.0.113.7/by-address'
  );
  const v6 = await exchange(page, 'guest', '/by-v6-address', '[2001:db8::7]');
  assert.match(v6.text, /^HTTP\/1\.1 200/, v6.text);
  assert.equal(
    seen.find(({ url }) => url.endsWith('/by-v6-address')).url,
    'https://[2001:db8::7]/by-v6-address'
  );
  const names = Object.keys(asked.headers).map((name) => name.toLowerCase());
  assert.ok(names.includes('x-kept'), names.join());
  assert.ok(!names.includes('cache-control'), names.join());
  assert.ok(!names.includes('npm-session'), names.join());

  const ps = await page.evaluate(async () => {
    globalThis.sliccTestClient ??= await globalThis.sliccKernelClient();
    return globalThis.sliccTestClient.ps();
  });
  assert.equal(ps.filter((one) => /slicc-runtime-net/.test(JSON.stringify(one))).length, 1);
  const user = await sh(page, 'slicc-runtime-net </dev/null');
  assert.equal(user.status, 2);
  assert.equal(user.stderr, 'slicc-runtime-net: seven starts this relay itself\n');
  await exchange(page, 'guest', '/again');
  const again = await page.evaluate(() => globalThis.sliccTestClient.ps());
  assert.equal(again.filter((one) => /slicc-runtime-net/.test(JSON.stringify(one))).length, 1);
});

test("everyone else's requests keep their scheme and headers", async (t) => {
  const page = await seven(t);
  seen.length = 0;
  const direct = await exchange(page, 'direct', '/direct');
  assert.match(direct.text, /^HTTP\/1\.1 200/, direct.text);
  const asked = seen.find(({ url }) => url.endsWith('/direct'));
  assert.equal(asked.url, 'http://guest.test/direct');
  const names = Object.keys(asked.headers).map((name) => name.toLowerCase());
  assert.ok(names.includes('cache-control'), names.join());
  assert.ok(names.includes('npm-session'), names.join());
});

test("a guest's loopback keeps http and every other host, IP literals too, gets https", async (t) => {
  const page = await seven(t);
  const kept = ['http://127.0.0.2/a', 'http://localhost./a', 'http://foo.localhost/a'];
  const upgrades = {
    'http://203.0.113.7/a': 'https://203.0.113.7/a',
    'http://[2001:db8::7]/a': 'https://[2001:db8::7]/a',
    'http://0.0.0.0/a': 'https://0.0.0.0/a',
    'http://[::]/a': 'https://[::]/a',
  };
  const sent = await page.evaluate(
    async (urls) => {
      const { guestTransport } = await import('/os/runtime-net.js');
      const out = [];
      const transport = guestTransport({ fetch: async ({ url }) => out.push(url) }, () => true);
      for (const url of urls) await transport.fetch({ url, headers: [] }, 1);
      return out;
    },
    [...kept, ...Object.keys(upgrades)]
  );
  assert.deepEqual(sent, [...kept, ...Object.values(upgrades)]);
});

test('the relay costs this much throughput', async (t) => {
  const page = await seven(t);
  const rates = {};
  for (const how of ['direct', 'guest', 'direct', 'guest']) {
    const run = await exchange(page, how, '/big');
    assert.ok(run.size > BIG, `${how}: ${run.size}`);
    rates[how] = Math.max(rates[how] ?? 0, run.size / 1024 / 1024 / (run.ms / 1000));
  }
  console.log(
    `RELAY-THROUGHPUT plain http, 16 MiB: direct ${rates.direct.toFixed(1)} MB/s, through the relay ${rates.guest.toFixed(1)} MB/s`
  );
});
