import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  attachKernel,
  createNodeKernel,
  fetchTransport,
  memoryRoot,
} from '@ai-ecoverse/slicc-kernel/node';
import { packTar, unpackTar } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { closeAtStart, GUESTS_GID } from '../../src/seed/guest-folders.js';
import { text, write } from '../../src/seed/update.js';
import { createUserPackages } from '../../src/seed/user.js';
import { eventually } from './bios.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
const PUBLISHED = '2026-01-01T00:00:00.000Z';
const MANIFEST = 'opt/user/package.json';
const BASE = [
  '@ai-ecoverse/wasi-pnpm',
  '@ai-ecoverse/wasm-coreutils',
  '@ai-ecoverse/wasm-findutils',
];

const locked = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
).packages;
const base = [];
for (const name of BASE) {
  const path = `node_modules/${name}`;
  const files = await unpackTar(gunzipSync(await download(locked[path].resolved)));
  for (const { header, data } of files)
    if (data) base.push([header.name.replace(/^package/, path), data]);
}

async function release(name, dependencies = {}) {
  const body = JSON.stringify({ name, version: '1.0.0', dependencies });
  const header = { name: 'package/package.json', size: body.length, type: 'file', mode: 0o644 };
  const tarball = gzipSync(await packTar([{ header, body }]));
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  const dist = { tarball: `${REGISTRY}${name}/-/${name}-1.0.0.tgz`, integrity };
  const versions = { '1.0.0': { name, version: '1.0.0', dependencies, dist } };
  const time = { created: PUBLISHED, modified: PUBLISHED, '1.0.0': PUBLISHED };
  return { tarball, doc: { name, 'dist-tags': { latest: '1.0.0' }, versions, time } };
}

const RELEASES = {
  good: await release('good'),
  gone: await release('gone'),
  lost: await release('lost'),
  plan9: await release('plan9'),
  parent: await release('parent', { gone: '^1.0.0' }),
};

RELEASES.plan9.doc.versions['1.0.0'].os = ['plan9'];

const kernels = [];
after(() => Promise.all(kernels.map((kernel) => kernel.terminate())));

const optional = (root, names) =>
  write(
    root,
    MANIFEST,
    JSON.stringify({
      name: 'mine',
      private: true,
      dependencies: { good: '^1.0.0' },
      optionalDependencies: Object.fromEntries(names.map((name) => [name, '^1.0.0'])),
    })
  );

async function world(dependencies, npm = {}, prepare = async () => {}, users = 'off') {
  const root = memoryRoot();
  const downloads = [];
  const asked = new Set();
  const others = () =>
    assert.ok(asked.size > 1, `pnpm asked the registry only for ${[...asked].join()}`);
  const first = Promise.withResolvers();
  const inOrder = async (name) => {
    await eventually(others);
    if (name === npm.last) await first.promise;
    else setImmediate(first.resolve);
  };
  const answer = async (url) => {
    const [name, file] = decodeURIComponent(new URL(url).pathname.slice(1)).split('/-/');
    asked.add(name);
    if (npm.last) await inOrder(name);
    if (npm.offline) throw new TypeError('Failed to fetch');
    if (npm.status) return new Response('', { status: npm.status });
    const missing = file ? npm.withoutTarball : npm.without;
    if (missing?.includes(name)) return Response.json({ error: 'Not found' }, { status: 404 });
    if (file) downloads.push(name);
    return file ? new Response(RELEASES[name].tarball) : Response.json(RELEASES[name].doc);
  };
  for (const [path, data] of base) await write(root, path, data);
  await write(root, MANIFEST, JSON.stringify({ name: 'mine', private: true, dependencies }));
  const kernel = await createNodeKernel({
    root,
    users,
    network: { transport: fetchTransport({ fetch: answer }) },
  });
  kernels.push(kernel);
  const once = { pnpm_config_fetch_retries: '0' };
  const yours = createUserPackages({
    root,
    kernel: () => ({
      run: (argv, options) => kernel.run(argv, { ...options, env: { ...options.env, ...once } }),
    }),
    projects: {},
    strict: () => true,
    notices: { show() {} },
  });
  const terminal = async (...argv) => {
    const { status, stdout, stderr } = await kernel.run(['pnpm', ...argv], {
      cwd: '/opt/user',
      env: { HOME: '/home', PNPM_HOME: '/usr/local/share/pnpm' },
    });
    assert.equal(status, 0, stdout + stderr);
  };
  await prepare({ root, terminal, kernel });
  await yours.tidy();
  return {
    root,
    run: (...argv) => kernel.run(argv, { cwd: '/opt/user' }),
    downloads,
    others,
    tidy: yours.tidy,
    npm,
    act: yours.act,
    rows: async () =>
      Object.fromEntries(
        (await yours.rows()).map(({ package: name, state, error, actions }) => [
          name,
          { state, error, actions },
        ])
      ),
    wanted: async () => Object.keys(JSON.parse(await text(root, MANIFEST)).dependencies),
  };
}

const installed = { state: 'installed', error: null, actions: ['remove'] };
const failed = (error) => ({ state: 'failed', error, actions: ['retry', 'remove'] });
const waits = (name) => failed(`Waits for ${name}, which SLICC couldn't install.`);
const absent = (name, what = `${name}@^1.0.0`) =>
  failed(
    `SLICC couldn't install ${name}: the registry doesn't have ${what}. Remove it, or Retry later.`
  );

test('a package the registry no longer has is named on its own row, the others wait for it, and removing it installs them and clears their errors', async () => {
  const { root, act, rows } = await world(
    { good: '^1.0.0', gone: '^1.0.0' },
    { without: ['gone'] }
  );
  assert.deepEqual(await rows(), { good: waits('gone'), gone: absent('gone') });
  await act('good', 'retry');
  assert.deepEqual(await rows(), { good: waits('gone'), gone: absent('gone') });
  await act('gone', 'remove');
  assert.deepEqual(await rows(), { good: installed });
  const manifest = JSON.parse(await text(root, MANIFEST));
  manifest.dependencies.lost = '^1.0.0';
  await write(root, MANIFEST, JSON.stringify(manifest));
  assert.deepEqual(await rows(), {
    good: installed,
    lost: failed('Not installed in /opt/user yet. Retry installs it.'),
  });
});

test('a version or a download the registry doesn’t have is named the same way, and Retry installs everything once it is there', async () => {
  const version = await world({ good: '^1.0.0', gone: '^9.0.0' });
  assert.deepEqual(await version.rows(), {
    good: waits('gone'),
    gone: absent('gone', 'gone@^9.0.0'),
  });
  const { npm, act, rows } = await world(
    { good: '^1.0.0', gone: '^1.0.0' },
    { withoutTarball: ['gone'] }
  );
  assert.deepEqual((await rows()).gone, absent('gone', 'gone'));
  npm.withoutTarball = [];
  await act('gone', 'retry');
  assert.deepEqual(await rows(), { good: installed, gone: installed });
});

test('a package that needs one the registry doesn’t have carries the error, since it is the one to remove', async () => {
  const { act, rows } = await world({ good: '^1.0.0', parent: '^1.0.0' }, { without: ['gone'] });
  assert.deepEqual(await rows(), {
    good: waits('parent'),
    parent: absent('parent', 'gone@^1.0.0, which it needs'),
  });
  await act('parent', 'remove');
  assert.deepEqual(await rows(), { good: installed });
});

test('with two packages gone, removing one says it goes with the other, and removing the other takes both out', async () => {
  const { act, rows, wanted } = await world(
    { good: '^1.0.0', gone: '^1.0.0', lost: '^1.0.0' },
    { without: ['gone', 'lost'] }
  );
  await act('gone', 'remove');
  assert.deepEqual(await rows(), {
    good: waits('lost'),
    gone: failed(
      "Not removed yet, because SLICC couldn't install lost: the registry doesn't have lost@^1.0.0. Remove lost, and SLICC removes this too."
    ),
    lost: absent('lost'),
  });
  await act('lost', 'remove');
  assert.deepEqual(await rows(), { good: installed });
  assert.deepEqual(await wanted(), ['good']);
});

for (const last of ['good', 'gone'])
  test(`without a network no package is blamed or named, also when pnpm hears about ${last} last`, async () => {
    const { npm, act, rows, others } = await world(
      { good: '^1.0.0', gone: '^1.0.0' },
      { offline: true, last }
    );
    others();
    const away = failed(
      "SLICC couldn't reach the package registry (ECONNREFUSED). Retry, or check the network."
    );
    assert.deepEqual(await rows(), { good: away, gone: away });
    await act('gone', 'remove');
    assert.deepEqual(await rows(), { good: away, gone: away });
    npm.offline = false;
    await act('good', 'retry');
    assert.deepEqual(await rows(), { good: installed, gone: installed });
  });

test('a registry that answers 503 is named, not a package', async () => {
  const { npm, act, rows } = await world({ good: '^1.0.0', gone: '^1.0.0' }, { status: 503 });
  const busy = failed("The package registry couldn't answer (503). Retry later.");
  assert.deepEqual(await rows(), { good: busy, gone: busy });
  npm.status = 0;
  await act('good', 'retry');
  assert.deepEqual(await rows(), { good: installed, gone: installed });
});

const STORED = 'opt/user/node_modules/.modules.yaml';
const SHARED = '/usr/local/share/pnpm/store/';
const OWN_STORE = 'storeDir: ./mine\n';
const WORKSPACE = 'opt/user/pnpm-workspace.yaml';

const storeOf = async (root) => /"?storeDir"?: "?([^",\n]+)/.exec(await text(root, STORED))?.[1];

test('SLICC installs in /opt/user from its package store, whatever store pnpm-workspace.yaml names', async () => {
  const { root, act, rows } = await world({ good: '^1.0.0', lost: '^1.0.0' }, {}, ({ root }) =>
    write(root, WORKSPACE, OWN_STORE)
  );
  assert.deepEqual(await rows(), { good: installed, lost: installed });
  assert.ok((await storeOf(root)).startsWith(SHARED), await storeOf(root));
  await act('lost', 'remove');
  assert.deepEqual(await rows(), { good: installed });
  const names = [];
  const folder = await (await root.getDirectoryHandle('opt')).getDirectoryHandle('user');
  for await (const [name] of folder.entries()) names.push(name);
  assert.ok(!names.includes('mine'), names.join());
});

test('packages pnpm installed in /opt/user before keep working and aren’t downloaded again', async () => {
  const { root, downloads, tidy, rows } = await world(
    { good: '^1.0.0' },
    {},
    async ({ root, terminal }) => {
      await terminal('install');
      assert.ok((await storeOf(root)).startsWith(SHARED), await storeOf(root));
    }
  );
  assert.deepEqual(await rows(), { good: installed });
  const manifest = JSON.parse(await text(root, MANIFEST));
  manifest.dependencies.lost = '^1.0.0';
  await write(root, MANIFEST, JSON.stringify(manifest));
  await tidy();
  assert.deepEqual(await rows(), { good: installed, lost: installed });
  assert.deepEqual(downloads, ['good', 'lost']);
});

test('Remove still works on packages pnpm installed from another store', async () => {
  const { root, act, rows } = await world(
    { good: '^1.0.0', lost: '^1.0.0' },
    {},
    async ({ root, terminal }) => {
      await write(root, WORKSPACE, OWN_STORE);
      await terminal('install');
    }
  );
  assert.match(await storeOf(root), /\/mine\//);
  await act('lost', 'remove');
  assert.deepEqual(await rows(), { good: installed });
  assert.ok((await storeOf(root)).startsWith(SHARED), await storeOf(root));
});

const UNINSTALLED = failed('Not installed in /opt/user yet. Retry installs it.');

test('Retry installs a missing optional package, which a boot leaves alone', async () => {
  const { root, run, downloads, tidy, act, rows } = await world({ good: '^1.0.0' });
  await optional(root, ['lost']);
  await tidy();
  assert.deepEqual(await rows(), { good: installed, lost: UNINSTALLED });
  assert.deepEqual(downloads, ['good']);
  await act('lost', 'retry');
  assert.deepEqual(await rows(), { good: installed, lost: installed });
  for (const name of ['lost', 'good']) {
    const { status, stderr } = await run('rm', '-r', `node_modules/${name}`);
    assert.equal(status, 0, stderr);
    assert.deepEqual((await rows())[name], UNINSTALLED);
    await act(name, 'retry');
    assert.deepEqual(await rows(), { good: installed, lost: installed });
  }
});

test('an optional package Retry can’t install says why, also after the next check', async () => {
  const { npm, root, tidy, act, rows } = await world({ good: '^1.0.0' }, { without: ['gone'] });
  await optional(root, ['gone']);
  await act('gone', 'retry');
  assert.deepEqual(await rows(), { good: installed, gone: absent('gone') });
  await tidy();
  assert.deepEqual(await rows(), { good: installed, gone: absent('gone') });
  npm.without = [];
  npm.withoutTarball = ['gone'];
  await optional(root, ['gone', 'plan9']);
  await act('gone', 'retry');
  const left = {
    good: installed,
    gone: failed(
      "pnpm left out gone, because it couldn't download it. It's optional, so your other packages don't need it. Retry later."
    ),
    plan9: failed(
      "pnpm left out plan9, because it isn't made for SLICC's platform. It's optional, so your other packages don't need it."
    ),
  };
  assert.deepEqual(await rows(), left);
  await tidy();
  assert.deepEqual(await rows(), left);
  npm.withoutTarball = [];
  await act('gone', 'retry');
  assert.deepEqual(await rows(), { ...left, gone: installed });
});

test('installing keeps your packages readable for cones and closed to guests', async () => {
  const seen = async (run, path) => (await run('stat', '-c', '%g %a', path)).stdout.trim();
  for (const [closes, top] of [
    [true, `${GUESTS_GID} 705`],
    [false, '0 755'],
  ]) {
    const { root, act, run, rows } = await world(
      { good: '^1.0.0' },
      {},
      ({ kernel }) => closes && closeAtStart(kernel, attachKernel, { warn: assert.fail }),
      'enforce'
    );
    assert.equal(await seen(run, '/opt/user'), top);
    await optional(root, ['lost']);
    assert.equal((await run('chmod', 'o-rx', '/opt/user', 'package.json')).status, 0);
    assert.equal((await run('ln', '-s', '/root', '/opt/user/link')).status, 0);
    await act('lost', 'retry');
    assert.deepEqual(await rows(), { good: installed, lost: installed });
    assert.equal(await seen(run, '/opt/user'), top);
    assert.equal(await seen(run, '/opt/user/package.json'), '0 644');
    assert.equal(await seen(run, '/opt/user/node_modules/lost/package.json'), '0 644');
    assert.equal(await seen(run, '/root'), '0 700');
  }
});
