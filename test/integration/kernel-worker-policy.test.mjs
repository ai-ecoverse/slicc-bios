import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as kernelModule from '@ai-ecoverse/slicc-kernel';
import {
  KERNEL_WORKER_POLICY,
  STRICT,
  STRICT_WORKER_POLICY,
} from '../../src/seed/kernel-worker-policy.js';
import { chosenWorkers, strictWorkers } from '../../src/seed/strict-workers.js';
import { seedPlan } from './seed.mjs';
import { files, hash, ledger, reset, SCRIPT, start } from './seven-host-worker-fixture.mjs';

const MOUNTS = [SCRIPT, 'https://www.sliccy.ai/7/sw.js'];
const FRAMING = "frame-ancestors 'self'";
const POLICY = `${FRAMING}, script-src 'self' 'unsafe-eval' blob: data:; connect-src 'self' blob: data:; font-src 'none'`;
const STRICTER = `${FRAMING}, default-src 'none'; script-src 'unsafe-eval' blob: data:; worker-src blob:; connect-src blob: data:`;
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

test('the stricter policy is the one the pinned kernel asks for', () => {
  assert.equal(
    kernelModule.WORKER_POLICY,
    STRICT_WORKER_POLICY,
    'copy WORKER_POLICY from the kernel to STRICT_WORKER_POLICY in src/sw/kernel-worker-policy.js'
  );
});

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
  assert.equal(`${FRAMING}, ${STRICT_WORKER_POLICY}`, STRICTER);
  assert.ok(plan.files.includes('strict-workers.js'));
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
    for (const path of paths) {
      const url = `${path}${STRICT}`;
      assert.deepEqual(await asked(running, script, url), {
        url,
        status: 200,
        body: SOURCE,
        from: 'opfs',
        policy: STRICTER,
        embedder: 'require-corp',
      });
    }
  });

  test(`a page asks for the stricter policy, and declares it once the service worker sends it, on ${host}${pathname}`, async (t) => {
    const folder = `/node_modules/${PACKAGE}`;
    await install(
      t,
      WORKERS.map((name) => `${folder}${name}`)
    );
    const running = await start(script);
    const base = new URL('/os/strict-workers.js', script).href;
    const asking = [];
    const ask = async (url) => {
      asking.push(url);
      return running.fetchFile(new URL(url).pathname, { request: new Request(url) });
    };
    const page = { base, ask, chromium: true };
    const worker = new URL(`${folder}kernel-worker.js${STRICT}`, script).href;
    const choose = async (kernel, options) => {
      const lines = [];
      const { options: given, said } = await chosenWorkers(
        strictWorkers(kernel, { ...page, ...options }),
        (line) => lines.push(line)
      );
      const { policy, reason, asked: took, waited } = said;
      assert.ok(took >= 0 && waited >= 0);
      assert.deepEqual(lines, [
        `kernel workers: content policy ${policy}, ${reason} (asked in ${took} ms, the start waited ${waited} ms)`,
      ]);
      return { given, policy, reason };
    };
    assert.deepEqual(await choose(kernelModule), {
      given: {
        worker,
        workerPolicy: {
          kernel: STRICT_WORKER_POLICY,
          process: STRICT_WORKER_POLICY,
          driver: STRICT_WORKER_POLICY,
        },
      },
      policy: 'strict',
      reason: 'the service worker sends it and the kernel asks for it',
    });
    assert.deepEqual(asking, [worker]);
    const answer =
      (policy, status = 200) =>
      async () =>
        new Response('', { status, headers: policy ? { 'content-security-policy': policy } : {} });
    const another = 'the kernel asks for another one';
    const older = 'the service worker sends another one';
    for (const [reason, kernel, options] of [
      [another, {}],
      [another, { WORKER_POLICY: `${STRICT_WORKER_POLICY} 'self'` }],
      ['this browser isn’t Chromium', kernelModule, { chromium: false }],
      [older, kernelModule, { ask: answer(POLICY) }],
      [older, kernelModule, { ask: answer(`${STRICTER} 'self'`) }],
      [older, kernelModule, { ask: answer(null) }],
      ['the service worker answered 500', kernelModule, { ask: answer(STRICTER, 500) }],
      [
        'the service worker didn’t answer: Failed to fetch',
        kernelModule,
        { ask: () => Promise.reject(new TypeError('Failed to fetch')) },
      ],
    ])
      assert.deepEqual(await choose(kernel, options), { given: {}, policy: 'as before', reason });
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
