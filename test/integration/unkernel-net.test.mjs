import assert from 'node:assert/strict';
import { env } from 'node:process';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({
  tools: false,
  timeout: 300000,
  intercept: [
    'https://cdn.jsdelivr.net/',
    'https://registry.npmjs.org/',
    'https://raw.githubusercontent.com/',
    'https://dl-cdn.alpinelinux.org/',
    'https://deb.debian.org/',
  ],
});
after(() => chrome.close());

const BOOT = 240000;
const BIG = 'https://cdn.jsdelivr.net/npm/unkernel@0.2.0-261127-3b71fa5/dist/unkernel.wasm';
const BIG_SIZE = 11328192;
const ROOT = { user: 'root' };
const PLACEHOLDER = 'fnox_proxy_0123456789abcdef01234567';
const COMMUNITY =
  'echo https://dl-cdn.alpinelinux.org/alpine/v3.24/community >> /etc/apk/repositories';

async function bootUnkernel(page, query) {
  await page.goto(`/os/unkernel.html${query}`);
  await page.within(BOOT, () =>
    Boolean(globalThis.sliccUnkernel?.vm || globalThis.sliccUnkernel?.error)
  );
  const failed = await page.evaluate(() => globalThis.sliccUnkernel.error ?? null);
  assert.equal(failed, null, failed ?? '');
  return page.evaluate(() => globalThis.sliccUnkernel.info);
}

function sh(page, script, options = {}) {
  return page.evaluate(
    async (script, options) => {
      const started = performance.now();
      const result = await globalThis.sliccUnkernel.vm.exec('sh', ['-lc', script], options);
      return { ...result, ms: Math.round(performance.now() - started) };
    },
    script,
    options
  );
}

async function ok(t, page, script, options) {
  const result = await sh(page, script, options);
  t.diagnostic(`${script.slice(0, 90)} → ${result.exitCode} in ${result.ms} ms`);
  assert.equal(result.exitCode, 0, `${script}\n${result.stdout}\n${result.stderr}`);
  return result;
}

async function policy(t, page) {
  const issuer = await ok(t, page, 'curl -sv -o /dev/null https://registry.npmjs.org/ 2>&1');
  assert.match(issuer.stdout, /issuer: .*slicc/i);
  const sealed = await ok(
    t,
    page,
    `curl -sS -w '\\n%{http_code}' -H 'Authorization: Bearer ${PLACEHOLDER}' https://registry.npmjs.org/unkernel`
  );
  assert.match(sealed.stdout, /sealed placeholder/);
  assert.match(sealed.stdout, /\n403$/);
  const gone = await ok(t, page, "curl -sS -w '\\n%{http_code}' https://nowhere.invalid/");
  assert.match(gone.stdout, /slicc-extension/);
  assert.match(gone.stdout, /\n502$/);
}

async function big(t, page) {
  const result = await ok(
    t,
    page,
    `curl -sS -o /tmp/big -w '%{http_code} %{size_download} %{time_total}\\n' ${BIG} && sha256sum /tmp/big`
  );
  const [code, size, seconds] = result.stdout.trim().split(/\s+/);
  assert.equal(code, '200');
  assert.equal(Number(size), BIG_SIZE);
  return Number(seconds);
}

test('inline: transparent NetBackend over seven transport, TLS terminated by slicc-kernel', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const info = await bootUnkernel(page, '?worker=0&data=0');
  t.diagnostic(`booted in ${info.booted} ms (${info.said})`);
  assert.equal(info.seven, 'page');
  const https = await ok(t, page, 'wget -qO- https://registry.npmjs.org/unkernel | head -c 300');
  assert.match(https.stdout, /"name":"unkernel"/);
  const http = await ok(t, page, 'wget -qO- http://registry.npmjs.org/unkernel | head -c 300');
  assert.match(http.stdout, /"name":"unkernel"/);
  const proxyless = await ok(t, page, 'env | grep -i _proxy || true');
  assert.equal(proxyless.stdout.trim(), '');
  const ssh = await sh(page, 'nc -w 5 github.com 22 </dev/null');
  assert.notEqual(ssh.exitCode, 0);
  assert.ok(ssh.ms < 3000, `ssh without an uplink failed in ${ssh.ms} ms`);
  await ok(t, page, 'apk add -q curl', ROOT);
  await policy(t, page);
  t.diagnostic(`11 MB in ${await big(t, page)} s`);
  const python = await ok(t, page, 'apk add -q python3 && python3 -c "print(6*7)"', ROOT);
  assert.match(python.stdout, /42/);
});

test('worker: explicit proxy over vsock, kept by sudo, for apk, curl and npm', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const info = await bootUnkernel(page, '?worker=1&cpus=2&data=0');
  t.diagnostic(`booted in ${info.booted} ms (${info.said})`);
  const https = await ok(t, page, 'wget -qO- https://registry.npmjs.org/unkernel | head -c 300');
  assert.match(https.stdout, /"name":"unkernel"/);
  const sudo = await ok(t, page, 'sudo apk add -q curl jq && jq --version');
  assert.match(sudo.stdout, /jq-/);
  await policy(t, page);
  t.diagnostic(`11 MB in ${await big(t, page)} s`);
  await ok(t, page, `${COMMUNITY} && apk add -q nodejs npm`, ROOT);
  const npm = await ok(t, page, 'npm view unkernel name');
  assert.equal(npm.stdout.trim(), 'unkernel');
  const node = await ok(
    t,
    page,
    'node -e "fetch(process.argv[1]).then((r) => r.json()).then((j) => console.log(j.name))" https://registry.npmjs.org/unkernel'
  );
  assert.equal(node.stdout.trim(), 'unkernel');
});

test('worker, Debian: apt over plain HTTP sources, upgraded to HTTPS by the transport', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  const info = await bootUnkernel(page, '?worker=1&cpus=2&data=0&distro=debian');
  t.diagnostic(`booted in ${info.booted} ms (${info.said})`);
  const sources = await ok(t, page, 'cat /etc/apt/sources.list.d/debian.sources');
  assert.match(sources.stdout, /URIs: http:\/\/deb\.debian\.org/);
  const update = await ok(t, page, 'sudo apt-get update 2>&1');
  assert.match(update.stdout, /Get:\d+ http:\/\/deb\.debian\.org\/debian trixie InRelease/);
  assert.doesNotMatch(update.stdout, /Err:|Failed to fetch|^W:/m);
  const jq = await ok(t, page, 'sudo apt-get install -y -q jq >/dev/null && jq --version');
  assert.match(jq.stdout, /jq-1/);
  const curl = await ok(t, page, 'curl -sS https://registry.npmjs.org/unkernel | head -c 300');
  assert.match(curl.stdout, /"name":"unkernel"/);
});

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

async function bench(t, query) {
  const page = await chrome.page(t);
  await boot(page);
  const info = await bootUnkernel(page, query);
  const first = await ok(t, page, 'wget -qO /dev/null https://registry.npmjs.org/unkernel');
  const curl = await ok(t, page, 'apk add -q curl', ROOT);
  const gets = async (scheme) => {
    const out = await ok(
      t,
      page,
      `for i in 1 2 3 4 5 6 7; do curl -sS -o /dev/null -w '%{time_appconnect} %{time_total}\\n' ${scheme}://registry.npmjs.org/unkernel; done`
    );
    const rows = out.stdout
      .trim()
      .split('\n')
      .map((line) => line.split(' ').map(Number));
    return {
      handshake: Math.round(median(rows.map(([a]) => a)) * 1000),
      total: Math.round(median(rows.map(([, b]) => b)) * 1000),
    };
  };
  const https = await gets('https');
  const http = await gets('http');
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const out = await ok(t, page, `curl -sS -o /dev/null -w '%{time_total}' ${BIG}`);
    runs.push(Number(out.stdout));
  }
  const direct = await page.evaluate(async (url) => {
    const started = performance.now();
    await (await fetch(url)).arrayBuffer();
    return Math.round(performance.now() - started);
  }, BIG);
  const python = await ok(t, page, 'apk add -q python3', ROOT);
  return {
    mode: query,
    boot: info.booted,
    setup: Number(/setup (\d+) ms/.exec(info.said)?.[1]),
    firstHttps: first.ms,
    apkCurl: curl.ms,
    httpsHandshake: https.handshake,
    httpsGet: https.total,
    httpGet: http.total,
    bigMBps: Number((BIG_SIZE / 1e6 / median(runs)).toFixed(1)),
    pageFetchBig: direct,
    apkPython3: python.ms,
  };
}

test('bench: seven networking modes', { skip: env.SLICC_UNKERNEL_BENCH !== '1' }, async (t) => {
  const rows = [];
  for (const query of [
    '?worker=0&data=0',
    '?worker=0&data=0&proxy=1',
    '?worker=1&cpus=1&data=0',
    '?worker=1&cpus=4&data=0',
  ])
    await t.test(query, async (t) => {
      rows.push(await bench(t, query));
    });
  const keys = Object.keys(rows[0]);
  t.diagnostic(`| ${keys.join(' | ')} |`);
  for (const row of rows) t.diagnostic(`| ${keys.map((key) => row[key]).join(' | ')} |`);
});
