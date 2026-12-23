import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { KERNEL_WORKER_POLICY } from '../../src/seed/kernel-worker-policy.js';
import { seedPlan } from './seed.mjs';
import { files, hash, ledger, reset, SCRIPT, start } from './seven-host-worker-fixture.mjs';

const MOUNTS = [SCRIPT, 'https://www.sliccy.ai/7/sw.js'];
const FRAMING = "frame-ancestors 'self'";
const POLICY = `${FRAMING}, script-src 'self' 'unsafe-eval' blob: data:; connect-src 'self' blob: data:; font-src 'none'`;
const PACKAGE = '@ai-ecoverse/slicc-kernel/dist/';
const DIST = new URL(`../../node_modules/${PACKAGE}`, import.meta.url);
const STARTED = /new URL\("\.\/([^"]+)", import\.meta\.url\)/g;
const NAMED = ['index.js', 'kernel-worker.js'].flatMap((name) =>
  [...readFileSync(new URL(name, DIST), 'utf8').matchAll(STARTED)].map(([, script]) => script)
);
const WORKERS = [...new Set(NAMED)];
const { version } = JSON.parse(readFileSync(new URL('../package.json', DIST), 'utf8'));
const FOLDERS = [
  '/node_modules/',
  `/node_modules/.pnpm/@ai-ecoverse+slicc-kernel@${version}/node_modules/`,
  '/opt/agent/node_modules/',
  `/opt/agent/node_modules/.pnpm/@ai-ecoverse+slicc-kernel@${version}/node_modules/`,
];
const SOURCE = 'export {};';
const SOURCE_NAME = 'kernel-worker-policy';
const OTHERS = [
  `/node_modules/${PACKAGE}index.js`,
  `/node_modules/${PACKAGE}driver.js`,
  '/node_modules/other/dist/kernel-worker.js',
  '/os/index.html',
  '/os/os.js',
  '/os/switchboard-worker.js',
  '/os/tailscale-worker.js',
  '/opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist/agent-worker.js',
  '/opt/slicc/runtimes/node_modules/@ai-ecoverse/slicc-windows/dist/worker.js',
];

async function install(t, paths) {
  await reset();
  t.after(async () => {
    for (const path of paths) files.delete(path);
    await ledger.forget(SOURCE_NAME);
  });
  for (const path of paths) files.set(path, SOURCE);
  const size = Buffer.byteLength(SOURCE);
  const entries = paths.map((path) => ({ path, size, sha256: hash(SOURCE) }));
  await ledger.record(SOURCE_NAME, entries);
  for (const tree of ['os', 'node_modules']) await ledger.bump(tree);
}

async function asked(running, script, path, destination = '') {
  const request = new Request(new URL(path, script));
  Object.defineProperty(request, 'destination', { value: destination });
  const response = await running.fetchFile(new URL(request.url).pathname, { request });
  const headers = Object.fromEntries(response.headers);
  return {
    url: path,
    status: response.status,
    body: await response.text(),
    from: headers['x-served-from'],
    policy: headers['content-security-policy'],
    embedder: headers['cross-origin-embedder-policy'],
  };
}

test('the kernel package starts its workers from the scripts this file checks', () => {
  assert.deepEqual(WORKERS.toSorted(), [
    'driver-worker.js',
    'kernel-worker.js',
    'process-worker.js',
  ]);
});

test('the BIOS installs the policy the service worker sends as a module pages can import', async () => {
  const name = 'kernel-worker-policy.js';
  const plan = await seedPlan();
  assert.ok(plan.files.includes(name), `/os/${name} is in the BIOS seed inventory`);
  assert.equal(plan.sources[name], `../sw/${name}`);
  assert.equal(`${FRAMING}, ${KERNEL_WORKER_POLICY}`, POLICY);
});

for (const script of MOUNTS) {
  const { host, pathname } = new URL(script);

  test(`the kernel's worker scripts carry their content policy on ${host}${pathname}`, async (t) => {
    const paths = FOLDERS.flatMap((folder) => WORKERS.map((name) => `${folder}${PACKAGE}${name}`));
    await install(t, paths);
    const running = await start(script);
    const urls = paths.flatMap((path) => [path, `${path}?run=7`, `${path}?v=${version}`]);
    for (const url of [...urls, `/opt/agent/node_modules//${PACKAGE}kernel-worker.js`]) {
      assert.deepEqual(await asked(running, script, url), {
        url,
        status: 200,
        body: SOURCE,
        from: 'opfs',
        policy: POLICY,
        embedder: 'require-corp',
      });
    }
  });

  test(`the kernel's worker scripts carry their content policy from the network on ${host}${pathname}`, async (t) => {
    await install(t, []);
    const running = await start(script);
    t.mock.method(globalThis, 'fetch', async () => {
      const headers = {
        'content-security-policy': FRAMING,
        'cross-origin-embedder-policy': 'require-corp',
      };
      return new Response('from the network', { headers });
    });
    for (const name of [...WORKERS, 'driver.js']) {
      const url = `/node_modules/${PACKAGE}${name}`;
      assert.deepEqual(await asked(running, script, url), {
        url,
        status: 200,
        body: 'from the network',
        from: undefined,
        policy: name === 'driver.js' ? FRAMING : POLICY,
        embedder: 'require-corp',
      });
    }
    const page = await asked(running, script, new URL('./', script).pathname, 'document');
    assert.equal(page.body, 'from the network');
    assert.equal(page.policy, FRAMING, 'the BIOS page keeps its headers');
  });

  test(`pages and other scripts keep their headers on ${host}${pathname}`, async (t) => {
    await install(t, OTHERS);
    const running = await start(script);
    for (const path of OTHERS) {
      const { status, from, policy } = await asked(running, script, path);
      assert.deepEqual({ path, status, from }, { path, status: 200, from: 'opfs' });
      if (path === '/os/index.html') {
        assert.match(policy, /^frame-ancestors 'self' chrome-extension:\/\/[a-p]{32}$/);
      } else assert.equal(policy, FRAMING, path);
    }
  });
}
