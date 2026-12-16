import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { ready } from './bios.mjs';
import { observeOrdinaryPage } from './ordinary-extension-boundaries.mjs';
import { ordinaryGuardBuild } from './ordinary-guard-decision.mjs';
import { realExtension, SEVEN } from './real-extension.mjs';
import { within } from './remote-cdp-waits.mjs';

const extension = {
  version: '7.21.0',
  url: 'https://github.com/ai-ecoverse/slicc-extension/releases/download/v7.21.0/slicc-extension.zip',
  sha256: 'bb873c171a7f50f09e5e0fdedb67d0859dc5bd1cc212b09dfd0f73914b367fbc',
};
const binary = new URL('fixtures/ordinary-navigation/ordinary-navigation.wasm', import.meta.url);
const wasmSha = 'e16fce635802cc2080d37be3fad7ebf149672139cb6ce57630ed82e73b65edfd';
const boundarySha = '8b438811f79a70e1729a91c91a31789437303083079863e76b3ae97d2317df44';

async function install(encoded) {
  const client = await globalThis.sliccKernelClient();
  try {
    await client.fs.writeFile('/tmp/ordinary-navigation.wasm', Uint8Array.fromBase64(encoded));
    const chmod = await client.run(['chmod', '755', '/tmp/ordinary-navigation.wasm']);
    if (chmod.status !== 0) throw new Error('ordinary fixture install failed');
  } finally {
    await client.close();
  }
}

function decisionSnapshot(page, destination) {
  return within(
    page.evaluate(async (url) => {
      const guard = await import(new URL('guard.js', location.href).href);
      return typeof guard.ordinaryGuardReceipt === 'function'
        ? guard.ordinaryGuardReceipt(url)
        : { calibration: 'overlay-not-installed' };
    }, destination),
    5000,
    'fixture guard calibration'
  ).catch(() => ({ calibration: 'snapshot-unavailable' }));
}

async function calibratedGuest(guest, page, destination, t) {
  const outcome = await guest.then(
    (result) => ({ result }),
    (error) => ({ error })
  );
  const { calibration, ...receipt } = await decisionSnapshot(page, destination);
  t.diagnostic(`ordinary-guard-calibration ${calibration}`);
  assert.equal(
    calibration,
    'fixture-navigation-at-guard',
    `fixture setup: ${calibration}; ${outcome.result ? 'guest returned' : 'guest did not return successfully'}; no guard decision established`
  );
  t.diagnostic(`ordinary-guard-decision ${JSON.stringify(receipt)}`);
  if ('error' in outcome) throw outcome.error;
  return outcome.result;
}

async function exercise(mode, destination) {
  const client = await globalThis.sliccKernelClient();
  try {
    const { status, stdout, stderr } = await client.run(
      ['/tmp/ordinary-navigation.wasm', mode, destination],
      { cwd: '/tmp' }
    );
    const lines = stdout.trim().split('\n');
    return {
      status,
      started: lines.includes('navigation-start'),
      receipt:
        lines.find((line) =>
          /^navigation-result sent=(true|false) returned=(true|false) reply=(true|false) load=(true|false)$/.test(
            line
          )
        ) ?? 'no receipt',
      failure: /^navigation-failed [a-z-]+$/.test(stderr.trim()) ? stderr.trim() : undefined,
    };
  } finally {
    await client.close();
  }
}

for (const mode of ['notify', 'await', 'notify-boundary', 'notify-guard-decision'])
  test(`ordinary navigation with ${mode} through the real extension and the kernel tab helper`, {
    timeout: 300000,
  }, async (t) => {
    const decision = mode === 'notify-guard-decision';
    const observe = mode === 'notify-boundary' || decision;
    const wasm = await readFile(observe ? new URL('ordinary-boundary.wasm', binary) : binary);
    const digest = observe ? boundarySha : wasmSha;
    assert.equal(createHash('sha256').update(wasm).digest('hex'), digest);
    let requests = 0;
    const site = createServer((req, res) => {
      if (req.method !== 'GET' || req.url !== '/ordinary.html') return res.writeHead(404).end();
      requests++;
      res
        .writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
        .end('<!doctype html><title>Ordinary navigation fixture</title>');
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
    const url = `http://navigation.test:${site.address().port}/ordinary.html`;
    const page = await chrome.page(t);
    if (decision) chrome.overrides.set('/seed/guard.js', await ordinaryGuardBuild(url));
    await page.init(() => {
      globalThis.sliccKernelDebug = true;
    });
    await page.goto(SEVEN);
    await ready(page, undefined, { tools: false });
    await page.until(() => typeof globalThis.sliccKernelClient === 'function');
    assert.equal(await page.evaluate(() => globalThis.sliccExtension.version), extension.version);
    if (decision) {
      const installed = await decisionSnapshot(page, url);
      t.diagnostic(`ordinary-guard-install ${installed.calibration}`);
      assert.deepEqual(
        installed,
        { calibration: 'module-only' },
        'fixture setup: expected bound installed module before guest; navigation not started'
      );
    }
    await page.evaluate(install, wasm.toString('base64'));
    let atResult = 'unknown';
    if (observe)
      await page.expose('reportGuestResult', () => {
        atResult = requests > 0 ? 'seen' : 'not-seen';
      });
    const { product } = await chrome.cdp.send('Browser.getVersion');
    t.diagnostic(
      `mode=${mode} runtime=${product} extension=${extension.version}:${extension.sha256} wasm=${digest} cdp-client=2.15.9 target=wasm32-wasip1 navigation=10s`
    );
    const guest = within(
      observe ? page.evaluate(observeOrdinaryPage, url) : page.evaluate(exercise, mode, url),
      50000,
      () =>
        `ordinary ${mode} guest did not finish setup, navigation and cleanup; fixture GET count=${requests}`
    );
    const result = decision ? await calibratedGuest(guest, page, url, t) : await guest;
    t.diagnostic(
      `mode=${mode} started=${result.started} ${result.receipt} status=${result.status} firstGET=${requests !== 0} ${result.failure ?? ''}`
    );
    if (observe)
      t.diagnostic(
        `${mode} ${JSON.stringify({ extensionAtResult: result.atResult ?? 'unknown', extensionAfterExit: result.afterExit, serverAtResultDelivery: atResult, serverAfterExit: requests !== 0, wire: result.wire, continuation: result.continuation, rejectionWording: result.rejectionWording })}`
      );
    assert.equal(
      result.receipt,
      'navigation-result sent=true returned=true reply=true load=true',
      JSON.stringify(result)
    );
    assert.ok(result.started);
    assert.equal(result.status, 0);
    assert.equal(requests, 1, 'fresh ordinary page must have requested the fixture exactly once');
  });
