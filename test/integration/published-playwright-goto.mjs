import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { gunzipSync } from 'node:zlib';
import { unpackTar } from 'modern-tar';
import { ready } from './bios.mjs';
import { realExtension, SEVEN, stableExtension } from './real-extension.mjs';
import { within } from './remote-cdp-waits.mjs';
import { sessionInteropPin } from './session-interop-artifacts.mjs';

const archive = 'https://registry.npmjs.org/@ai-ecoverse/slicc-cdp/-/slicc-cdp-2.16.3.tgz';
const tgzHash = 'f06121978a1e1c5fab971f8e3f691ea93e1f8a3a565a84da0f380563ebeae92f';
const wasmHash = '11aea6ce612f06873ebdba743fe60f439c23b6fee3ee62e544b2c3fffe21728f';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const exe = '/tmp/published-goto/playwright-cli';

async function published() {
  const response = await fetch(archive, { signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 200, 'published cdp package');
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(sha(bytes), tgzHash);
  const files = await unpackTar(gunzipSync(bytes));
  const file = (name) => files.find((item) => item.header.name === `package/${name}`).data;
  const manifest = JSON.parse(new TextDecoder().decode(file('package.json')));
  assert.equal(manifest.name, '@ai-ecoverse/slicc-cdp');
  assert.equal(manifest.version, '2.16.3');
  const wasm = file(manifest.slicc.commands['playwright-cli'].wasm);
  assert.equal(sha(wasm), wasmHash);
  return Buffer.from(wasm).toString('base64');
}

async function setup(path, encoded) {
  const client = await globalThis.sliccKernelClient();
  try {
    await client.fs.mkdir('/tmp/published-goto');
    await client.fs.writeFile(path, Uint8Array.fromBase64(encoded));
    if ((await client.run(['chmod', '755', path])).status !== 0)
      throw new Error('fixture install failed');
    const version = await client.run([path, '--version'], { cwd: '/tmp/published-goto' });
    return {
      code: version.status,
      exactVersion: version.stdout.trim() === 'playwright-cli 2.16.3',
      route: document.querySelector('slicc-app').model.network.status().browser.via,
      extension: globalThis.sliccExtension.version,
    };
  } finally {
    await client.close();
  }
}

async function invoke(path, args) {
  const client = await globalThis.sliccKernelClient();
  try {
    return (await client.run([path, ...args], { cwd: '/tmp/published-goto' })).status;
  } finally {
    await client.close();
  }
}

async function ordinaryGoto(t, extension, comparison) {
  let requested, committedAt, loaded;
  const loadedSignal = Promise.withResolvers();
  const html = '<!doctype html><title>Ordinary navigation fixture</title>';
  const site = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/ordinary.html') {
      requested ??= performance.now();
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(html);
    } else res.writeHead(404).end();
  });
  await new Promise((resolve, reject) => {
    site.once('error', reject);
    site.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => {
    site.closeAllConnections();
    site.close();
  });
  const chrome = await realExtension({
    extension,
    realistic: true,
    tools: false,
    vault: false,
    rules: ['MAP navigation.test 127.0.0.1'],
    args: ['--no-proxy-server'],
  });
  t.after(() => chrome.close());
  const page = await chrome.page(t);
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await page.goto(SEVEN);
  await ready(page, undefined, { tools: false });
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  const { product } = await chrome.cdp.send('Browser.getVersion');
  t.diagnostic(
    `full-bios asset=${extension.url} extension=${extension.version}:${extension.sha256} cli=2.16.3:${wasmHash} chrome=${product} gotoBudget=10s`
  );
  assert.match(product, /^(?:Headless)?Chrome\/\d+(?:\.\d+){3}$/);
  if (comparison)
    assert.ok(comparison.sameChrome(product.split('/')[1]), 'session interop Chrome build differs');
  const installed = await page.evaluate(setup, exe, await published());
  t.diagnostic(`published-version exit=${installed.code} exact=${installed.exactVersion}`);
  assert.deepEqual(installed, {
    code: 0,
    exactVersion: true,
    route: 'extension',
    extension: extension.version,
  });
  const pages = async () =>
    (await chrome.cdp.send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page');
  const before = new Set((await pages()).map((t) => t.targetId));
  const opened = await within(
    page.evaluate(invoke, exe, ['--runtime', 'extension', 'open', 'about:blank']),
    30000,
    'published CLI open about:blank'
  );
  t.diagnostic(`published-open exit=${opened}`);
  assert.equal(opened, 0);
  const fresh = (await pages()).filter((t) => !before.has(t.targetId));
  assert.deepEqual(
    fresh.map((t) => t.url),
    ['about:blank'],
    'open must create one fresh ordinary blank page'
  );
  assert.equal(requested, undefined);
  assert.equal(loaded, undefined);
  const url = `http://navigation.test:${site.address().port}/ordinary.html`;
  const committed = new Set();
  const off = chrome.cdp.on(({ method, params, sessionId }) => {
    if (method === 'Page.frameNavigated' && params.frame && !params.frame.parentId) {
      if (params.frame.url === url && typeof sessionId === 'string') {
        committedAt ??= performance.now();
        committed.add(sessionId);
      } else committed.delete(sessionId);
    }
    if (method === 'Page.loadEventFired' && committed.has(sessionId)) {
      loaded ??= performance.now();
      loadedSignal.resolve();
    }
  });
  t.after(off);
  const start = performance.now();
  const budget = 10000;
  const inBudget = (at) => at >= start && at <= start + budget;
  let exit = 'not-seen';
  const command = page.evaluate(invoke, exe, ['--runtime', 'extension', 'goto', url]).then(
    (code) => {
      if (inBudget(performance.now())) exit = code === 0 ? 'success' : 'failed';
    },
    () => {
      if (inBudget(performance.now())) exit = 'failed';
    }
  );
  const seen = () => ({
    exit,
    firstGET: inBudget(requested),
    documentCommit: inBudget(committedAt),
    documentLoad: inBudget(loaded),
  });
  try {
    await within(
      Promise.all([command, loadedSignal.promise]),
      budget,
      () => `published goto: ${JSON.stringify(seen())}`
    );
  } finally {
    t.diagnostic(`published-goto ${JSON.stringify(seen())}`);
  }
  assert.equal(exit, 'success');
  assert.ok(
    requested >= start && committedAt >= requested && loaded >= committedAt && inBudget(loaded),
    'ordinary GET, root document commit and subsequent load during goto'
  );
}

export function publishedGoto(version, digest, comparison) {
  const extension = comparison
    ? sessionInteropPin(comparison.label, version, digest)
    : stableExtension(version, digest);
  const name = comparison
    ? `extension ${version} (${comparison.label} ${digest})`
    : `released extension ${version}`;
  return [
    `published playwright-cli 2.16.3 opens a blank tab and loads an ordinary page through seven and ${name}`,
    { timeout: 300000 },
    (t) => ordinaryGoto(t, extension, comparison),
  ];
}
