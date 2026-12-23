import assert from 'node:assert/strict';
import { env } from 'node:process';
import { test } from 'node:test';
import { publishSeven } from '../../edge/publish.mjs';
import { OS_RELEASE } from '../../edge/release.mjs';
import { tree as scratch } from './publish-tree.mjs';
import { cloudflare, key, log, TOKEN } from './seven-publish-fixture.mjs';

const BOOT = 'seven/seed/boot.js';
const GONE = 'seven/old/gone.js';
const layout = {
  'bios.js': 'export {};\n',
  'packages/package-lock.json': '{}\n',
  'packages/pnpm-lock.yaml': 'lock\n',
  'seed/zed.js': 'export {};\n',
  'sw.js': 'export {};\n',
  'sw/lock.js': 'export {};\n',
};
const busy = (status, headers) => () => new Response('', { status, headers });
const offline = () => {
  throw new TypeError('fetch failed');
};

async function publish(t, { failing = {}, parallel = 1 } = {}) {
  const { src: root } = await scratch(t, layout);
  const answers = new Map(Object.entries(failing));
  const r2 = cloudflare({
    manifest: { branch: 'main', files: ['old/gone.js'] },
    answer: (method, at) => answers.get(`${method} ${at}`)?.shift()?.(),
  });
  const { fetcher, sleep } = r2;
  const error = await publishSeven({ token: TOKEN, fetcher, sleep, root, parallel }).then(
    () => null,
    (error) => error
  );
  return { r2, error };
}

const around = (r2, method, at) =>
  log(r2).filter((line) => line === `${method} ${key(at)}` || line.startsWith('SLEEP '));

const targets = [
  ['PUT', BOOT],
  ['DELETE', GONE],
  ['PUT', 'seven.json'],
];

test('an upload, a deletion or the new manifest that meets 429, 5xx or a network error is sent again, up to five times, and the release then leaves what it would have left', async (t) => {
  const { r2: clean } = await publish(t);
  for (const [method, at] of targets) {
    for (const fail of [...[429, 500, 502, 503, 504].map((status) => busy(status)), offline]) {
      const { r2, error } = await publish(t, {
        failing: { [`${method} ${at}`]: Array(4).fill(fail) },
      });
      assert.equal(error, null);
      const line = `${method} ${key(at)}`;
      assert.deepEqual(around(r2, method, at), [
        ...['SLEEP 1000', 'SLEEP 3000', 'SLEEP 5000', 'SLEEP 10000'].flatMap((wait) => [
          line,
          wait,
        ]),
        line,
      ]);
      assert.deepEqual(new Map([...r2.bucket].sort()), new Map([...clean.bucket].sort()));
    }
  }
});

test('an upload is signed again for each attempt', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-23T12:14:31Z') });
  const { src: root } = await scratch(t);
  let failures = 2;
  const r2 = cloudflare({
    answer: (_method, at) => (at === BOOT && failures-- > 0 ? busy(503)() : null),
  });
  const sleep = async (ms) => t.mock.timers.tick(ms);
  await publishSeven({ token: TOKEN, fetcher: r2.fetcher, sleep, root, parallel: 1 });
  const dates = r2.requests
    .filter(({ url }) => url === key(BOOT))
    .map(({ headers }) => headers['x-amz-date']);
  assert.deepEqual(dates, ['20261223T121431Z', '20261223T121432Z', '20261223T121435Z']);
});

test('an upload waits as long as Retry-After asks before it’s sent again, at most 30 s', async (t) => {
  const { r2, error } = await publish(t, {
    failing: {
      [`PUT ${BOOT}`]: [busy(503, { 'retry-after': '7' }), busy(429, { 'retry-after': '3600' })],
    },
  });
  assert.equal(error, null);
  const line = `PUT ${key(BOOT)}`;
  assert.deepEqual(around(r2, 'PUT', BOOT), [line, 'SLEEP 7000', line, 'SLEEP 30000', line]);
});

test('an upload, a deletion or the new manifest that meets another 4xx isn’t sent again', async (t) => {
  for (const [method, at] of targets) {
    for (const status of [400, 403, 404, 408, 412]) {
      const { r2, error } = await publish(t, {
        failing: { [`${method} ${at}`]: [busy(status)] },
      });
      assert.ok(error.message.includes(`Failed: ${method} ${at}: ${status}.`), error.message);
      assert.deepEqual(around(r2, method, at), [`${method} ${key(at)}`]);
    }
  }
});

test('when files still fail, the release sends the others, holds back what points to them, and names every file that wasn’t sent', async (t) => {
  for (const parallel of [1, 3]) {
    const { r2, error } = await publish(t, {
      parallel,
      failing: {
        [`PUT ${BOOT}`]: Array(9).fill(busy(503)),
        'PUT seven/index.html': [busy(403)],
      },
    });
    const [, failed, held] = error.message.match(
      /^seven is only partly published\. Failed: (.+)\. Not tried: (.+)\.$/
    );
    assert.deepEqual(failed.split(', ').sort(), [
      'PUT seven/index.html: 403',
      `PUT ${BOOT}: 503 after 5 attempts`,
    ]);
    assert.deepEqual(held.split(', '), [
      'PUT seven/bios.js',
      'PUT seven/packages/package-lock.json',
      'PUT seven/packages/pnpm-lock.yaml',
      'PUT seven/sw.js',
      `PUT seven/${OS_RELEASE}`,
      `DELETE ${GONE}`,
      'PUT seven.json',
    ]);
    assert.deepEqual([...r2.bucket.keys()].sort(), [
      'seven.json',
      GONE,
      'seven/seed/lease-build.js',
      'seven/seed/zed.js',
      'seven/sw/lock.js',
    ]);
  }
});

test('a lockfile that still fails holds back seed/os-release, so seven doesn’t name a version it doesn’t have', async (t) => {
  const { r2, error } = await publish(t, {
    parallel: 3,
    failing: { 'PUT seven/packages/pnpm-lock.yaml': Array(9).fill(offline) },
  });
  assert.equal(
    error.message,
    `seven is only partly published. Failed: PUT seven/packages/pnpm-lock.yaml: fetch failed after 5 attempts. Not tried: PUT seven/${OS_RELEASE}, DELETE ${GONE}, PUT seven.json.`
  );
  assert.ok(r2.bucket.has('seven/packages/package-lock.json'));
  assert.ok(!r2.bucket.has(`seven/${OS_RELEASE}`));
});

test('a release run again, where semantic-release leaves package.json alone, still names the released version', async (t) => {
  const before = env.RELEASE_VERSION;
  t.after(() => {
    if (before === undefined) delete env.RELEASE_VERSION;
    else env.RELEASE_VERSION = before;
  });
  env.RELEASE_VERSION = '3.25.0';
  const { r2, error } = await publish(t);
  assert.equal(error, null);
  assert.match(r2.bucket.get(`seven/${OS_RELEASE}`), /^VERSION_ID=3\.25\.0$/m);
});
