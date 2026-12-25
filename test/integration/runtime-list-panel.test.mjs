import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createNodeKernel, fetchTransport, memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { packTar, unpackTar } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { createPackages } from '../../src/seed/packages.js';
import { text, write } from '../../src/seed/update.js';

const REGISTRY = 'https://registry.npmjs.org/';
const PUBLISHED = '2026-01-01T00:00:00.000Z';
const FOLDER = 'opt/slicc/runtimes';
const LIST = `${FOLDER}/package.json`;
const LOCK = `${FOLDER}/pnpm-lock.yaml`;
const LINUX = '@ai-ecoverse/slicc-linux';
const ENGINE = '@ai-ecoverse/wasm-unkernel';
const WINDOWS = '@ai-ecoverse/slicc-windows';
const DARWIN = '@ai-ecoverse/slicc-darwin';
const IDS = { linux: LINUX, windows: WINDOWS, darwin: DARWIN };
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
  for (const { header, data } of await unpackTar(gunzipSync(await download(locked[path].resolved))))
    if (data) base.push([header.name.replace(/^package/, path), data]);
}

async function release(name, dependencies = {}) {
  const body = JSON.stringify({ name, version: '1.0.0', dependencies });
  const header = { name: 'package/package.json', size: body.length, type: 'file', mode: 0o644 };
  const tarball = gzipSync(await packTar([{ header, body }]));
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  const dist = { tarball: `${REGISTRY}${name}/-/${name.split('/')[1]}-1.0.0.tgz`, integrity };
  const versions = { '1.0.0': { name, version: '1.0.0', dependencies, dist } };
  const time = { created: PUBLISHED, modified: PUBLISHED, '1.0.0': PUBLISHED };
  return { tarball, doc: { name, 'dist-tags': { latest: '1.0.0' }, versions, time } };
}

const RELEASES = {
  [LINUX]: await release(LINUX, { [ENGINE]: '1.0.0' }),
  [ENGINE]: await release(ENGINE),
  [WINDOWS]: await release(WINDOWS),
  [DARWIN]: await release(DARWIN),
};

const kernels = [];
after(() => Promise.all(kernels.map((kernel) => kernel.terminate())));

async function answer(url) {
  const [name, file] = decodeURIComponent(new URL(url).pathname.slice(1)).split('/-/');
  const found = RELEASES[name];
  if (!found) return Response.json({ error: 'Not found' }, { status: 404 });
  return file ? new Response(found.tarball) : Response.json(found.doc);
}

async function panel() {
  const root = memoryRoot();
  for (const [path, data] of base) await write(root, path, data);
  const kernel = await createNodeKernel({
    root,
    users: 'off',
    network: { transport: fetchTransport({ fetch: answer }) },
  });
  kernels.push(kernel);
  const info = { version: '1.0.0', description: 'A runtime.' };
  const packages = createPackages({
    catalog: {
      entries: Object.entries(IDS).map(([id, name]) => ({
        id,
        label: id,
        kind: 'runtime',
        package: name,
        requires: [],
        offered: null,
      })),
      npm: {
        lookAll: async () => new Map(Object.values(IDS).map((name) => [name, info])),
        offer: async () => info,
        gate: async () => null,
        insecure: () => null,
      },
    },
    root,
    kernel,
    ask: async () => true,
    emit: () => {},
  });
  await packages.refresh();
  const rows = () => Object.fromEntries(packages.list().map(({ id, state }) => [id, state]));
  const version = async (name) =>
    JSON.parse((await text(root, `${FOLDER}/node_modules/${name}/package.json`)) ?? '{}').version;
  const disk = async () => {
    const names = [];
    for (const name of Object.keys(RELEASES)) if (await version(name)) names.push(name);
    return names;
  };
  const list = async () => Object.keys(JSON.parse(await text(root, LIST)).dependencies);
  return { root, packages, rows, disk, list };
}

const zeros = (length) => '\0'.repeat(length);

for (const [what, damage] of [
  ['its list is zeros', async (root) => write(root, LIST, zeros(120))],
  [
    'its list and lockfile are zeros',
    async (root) => {
      await write(root, LIST, zeros(120));
      await write(root, LOCK, zeros(400));
    },
  ],
])
  test(`when ${what}, Install and Remove in Install / Update keep the other runtimes installed`, async () => {
    const { root, packages, rows, disk, list } = await panel();
    await packages.act('linux', 'install');
    await damage(root);
    await packages.refresh();
    assert.deepEqual(rows(), { linux: 'installed', windows: 'available', darwin: 'available' });

    await packages.act('windows', 'install');
    assert.deepEqual(rows(), { linux: 'installed', windows: 'installed', darwin: 'available' });
    assert.deepEqual(await disk(), [LINUX, ENGINE, WINDOWS]);
    assert.deepEqual(await list(), [LINUX, WINDOWS]);

    await damage(root);
    await packages.act('windows', 'remove');
    assert.deepEqual(rows(), { linux: 'installed', windows: 'available', darwin: 'available' });
    assert.deepEqual(await disk(), [LINUX, ENGINE]);
    assert.deepEqual(await list(), [LINUX]);
  });

test('when nothing says which runtimes are installed, Install changes nothing on disk and its row says why', async () => {
  const { root, packages, rows, disk } = await panel();
  await packages.act('linux', 'install');
  const engine = `${FOLDER}/node_modules/${ENGINE}/package.json`;
  const intact = await text(root, engine);
  for (const path of [LIST, LOCK, engine]) await write(root, path, zeros(120));
  await assert.rejects(packages.act('windows', 'install'));
  const { state, error, actions } = packages.list().find(({ id }) => id === 'windows');
  assert.deepEqual(
    [state, error, actions],
    [
      'failed',
      "SLICC can't read /opt/slicc/runtimes/package.json, its list of installed runtimes, or tell from the runtimes themselves which are installed. So it changed nothing. Retry later.",
      ['retry'],
    ]
  );
  for (const path of [LIST, LOCK, engine]) assert.equal(await text(root, path), zeros(120), path);
  await write(root, engine, intact);
  assert.deepEqual(await disk(), [LINUX, ENGINE]);
  await packages.act('windows', 'retry');
  assert.deepEqual(rows(), { linux: 'installed', windows: 'installed', darwin: 'available' });
});
