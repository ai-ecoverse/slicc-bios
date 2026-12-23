import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as kernelModule from '@ai-ecoverse/slicc-kernel';
import { OS_RELEASE, releaseOf } from '../../src/seed/firmware.js';
import {
  KERNEL_WORKER_POLICY,
  STRICT,
  STRICT_WORKER_POLICY,
} from '../../src/seed/kernel-worker-policy.js';
import { chosenWorkers, strictNote, strictWorkers } from '../../src/seed/strict-workers.js';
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

const kept = () => {
  const items = new Map();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
};
const refusing = () => {
  const refuse = () => {
    throw new DOMException('no storage', 'SecurityError');
  };
  return { getItem: refuse, setItem: refuse, removeItem: refuse };
};

const UNFINISHED = 'the last strict start didn’t finish';
const STAYS = 'two strict starts in a row didn’t finish, so it stays until SLICC’s version changes';

function starter(storage) {
  const warned = [];
  const headers = { 'content-security-policy': STRICT_WORKER_POLICY };
  const ask = async () => new Response('', { headers });
  const start = async ({ version = '4.0.0', chromium = true, ends = 'well' } = {}) => {
    const text = async (_, path) => {
      assert.equal(path, OS_RELEASE);
      return version && `NAME=SLICC\nVERSION_ID=${version}\n`;
    };
    const note = strictNote(storage, releaseOf({}, text), (line) => warned.push(line));
    const options = { base: 'https://seven.sliccy.ai/os/', chromium, ask };
    const { said, options: given } = await chosenWorkers(
      strictWorkers(kernelModule, note, options),
      note,
      () => {}
    );
    assert.equal('worker' in given, said.policy === 'strict');
    if (ends === 'well') await note.until(Promise.resolve());
    if (ends === 'badly') await note.until(Promise.reject(new Error('no bash')));
    return said.policy === 'strict' ? 'strict' : said.reason;
  };
  return { warned, start };
}

async function starts(storage, list) {
  const { warned, start } = starter(storage);
  const went = [];
  for (const options of list) went.push(await start(options));
  return { went, warned };
}

test('after a strict start that didn’t finish, one start goes as before, and the next one is strict again', async () => {
  const { went, warned } = await starts(kept(), [
    {},
    { ends: 'badly' },
    {},
    {},
    { ends: 'never' },
    { ends: 'never' },
    {},
    {},
  ]);
  assert.deepEqual(went, [
    'strict',
    'strict',
    UNFINISHED,
    'strict',
    'strict',
    UNFINISHED,
    'strict',
    'strict',
  ]);
  assert.deepEqual(warned, ['no bash']);
});

test('after two strict starts in a row that didn’t finish, SLICC stays with the earlier policy until its version changes', async () => {
  for (const version of ['4.0.0', null]) {
    const never = { version, ends: 'never' };
    const next = { version: '4.0.1' };
    const { went } = await starts(kept(), [
      never,
      { version },
      never,
      { version },
      { version },
      never,
      next,
      next,
    ]);
    assert.deepEqual(went, [
      'strict',
      UNFINISHED,
      'strict',
      STAYS,
      STAYS,
      STAYS,
      'strict',
      'strict',
    ]);
  }
});

test('a strict start that didn’t finish gives way once in another version too, and doesn’t count there', async () => {
  const next = { version: '4.0.1', ends: 'never' };
  const { went } = await starts(kept(), [{ ends: 'never' }, next, next, next, next, next]);
  assert.deepEqual(went, ['strict', UNFINISHED, 'strict', UNFINISHED, 'strict', STAYS]);
});

test('a start without the stricter policy leaves no note, and a storage that refuses or holds something else changes nothing', async () => {
  const reason = 'this browser isn’t Chromium';
  const other = { chromium: false, ends: 'never' };
  assert.deepEqual((await starts(kept(), [other, other])).went, [reason, reason]);
  const never = { ends: 'never' };
  assert.deepEqual((await starts(refusing(), [never, never])).went, ['strict', 'strict']);
  for (const text of ['{', '5', '{"version":"4.0.0","failed":"9"}']) {
    const storage = { ...kept(), getItem: () => text };
    assert.deepEqual((await starts(storage, [never])).went, ['strict'], text);
  }
});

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
      const note = strictNote(kept(), null);
      const lines = [];
      const { options: given, said } = await chosenWorkers(
        strictWorkers(kernel, note, { ...page, ...options }),
        note,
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
