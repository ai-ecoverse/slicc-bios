import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createNodeKernel, memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { IDBFactory } from 'fake-indexeddb';
import { packTar, unpackTar } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import * as seed from '../../src/seed/update.js';

const INSTALLER = new URL('../../src/installer.js', import.meta.url);
const TAR = /const TAR = '([^']+)'/.exec(readFileSync(INSTALLER, 'utf8'))[1];

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === TAR
      ? { url: import.meta.resolve('modern-tar'), shortCircuit: true }
      : next(specifier, context),
});

export const KERNEL = '@ai-ecoverse/slicc-kernel';
export const BASH = '@ai-ecoverse/wasm-bash';
export const PLAIN = 'floors-fixture';
export const RETIRED = 'retired-fixture';
export const ADDED = 'added-fixture';
export const LOCKED = 'var/lib/slicc/pnpm-lock.yaml';
const ORIGIN = 'https://fixture.invalid';
export const FROM = `${ORIGIN}/packages/`;

const DIST = dirname(fileURLToPath(import.meta.resolve(`${KERNEL}/node`)));
const { version } = JSON.parse(readFileSync(join(DIST, '..', 'package.json'), 'utf8'));
const [major, minor, patch] = version.split('.').map(Number);
export const RUNNING = version;
export const NEWER = `${major}.${minor}.${patch + 1}`;

const pinned = JSON.parse(
  readFileSync(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
).packages[`node_modules/${BASH}`];
export const BASH_NOW = pinned.version;
export const BASH_NEXT = `${pinned.version.split('-')[0]}-999`;

const tarballs = new Map();

function published(name, at, bytes, engines) {
  const resolved = `${ORIGIN}/${name}/-/${at}.tgz`;
  tarballs.set(resolved, bytes);
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  return { version: at, resolved, integrity, ...(engines ? { engines } : {}) };
}

export async function pack(name, manifest, files = {}) {
  const all = { 'package.json': JSON.stringify({ name, ...manifest }), ...files };
  const tar = await packTar(
    Object.entries(all).map(([file, body]) => ({
      header: { name: `package/${file}`, size: Buffer.byteLength(body), mode: 0o755 },
      body,
    }))
  );
  return published(name, manifest.version, gzipSync(Buffer.from(tar)), manifest.engines);
}

const meta = { 'dist/meta.js': readFileSync(join(DIST, 'meta.js'), 'utf8') };
const kernelPackage = (at) =>
  pack(KERNEL, { version: at, exports: { './meta': './dist/meta.js' } }, meta);

const bashTarball = await download(pinned.resolved);

async function nextBash() {
  const files = {};
  for (const { header, data } of await unpackTar(gunzipSync(bashTarball)))
    if (header.type === 'file') files[header.name.replace(/^package\//, '')] = Buffer.from(data);
  const { name, ...manifest } = JSON.parse(files['package.json']);
  delete files['package.json'];
  const engines = { ...manifest.engines, 'slicc-kernel': `>=${NEWER}` };
  return pack(name, { ...manifest, version: BASH_NEXT, engines }, files);
}

export const NOW = {
  [KERNEL]: await kernelPackage(RUNNING),
  [BASH]: published(BASH, BASH_NOW, bashTarball, pinned.engines),
  [PLAIN]: await pack(PLAIN, { version: '1.0.0' }),
  [RETIRED]: await pack(RETIRED, { version: '1.0.0' }),
};

export const NEXT = {
  [KERNEL]: await kernelPackage(NEWER),
  [BASH]: await nextBash(),
  [PLAIN]: await pack(PLAIN, { version: '2.0.0' }),
  [ADDED]: await pack(ADDED, { version: '1.0.0', engines: { 'slicc-kernel': `>=${NEWER}` } }),
};

export const served = { files: new Map(), asked: [], down: null, damaged: null };

let deployments = 0;

export function deploy(set) {
  const packages = Object.entries(set).map(([name, entry]) => [`node_modules/${name}`, entry]);
  const dependencies = Object.fromEntries(
    Object.entries(set).map(([name, entry]) => [name, entry.version])
  );
  const lines = Object.entries(dependencies).map(([name, at]) => `  ${name}: ${at}\n`);
  served.files = new Map([
    [
      'package-lock.json',
      JSON.stringify({ packages: { '': {}, ...Object.fromEntries(packages) } }),
    ],
    ['package.json', JSON.stringify({ dependencies })],
    ['pnpm-lock.yaml', `deployment: ${(deployments += 1)}\ndependencies:\n${lines.join('')}`],
    ['pnpm-workspace.yaml', 'packages: []\n'],
    ['tools.json', '{}'],
  ]);
}

globalThis.fetch = async (input) => {
  const url = String(input);
  served.asked.push(url);
  const found = tarballs.get(url) ?? served.files.get(url.slice(FROM.length));
  const body = url === served.down ? null : url === served.damaged ? 'damaged' : found;
  const response = new Response(body ?? 'not here', { status: body ? 200 : 503 });
  Object.defineProperty(response, 'type', { value: 'cors' });
  Object.defineProperty(response, 'url', { value: url });
  return response;
};

let root;
let profiles = 0;
const { locks } = navigator;
seed.protectInstalls(true);
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { locks, storage: { getDirectory: async () => root } },
});

export async function read(path) {
  let dir = root;
  const names = path.split('/');
  const name = names.pop();
  for (const part of names) dir = await dir.getDirectoryHandle(part);
  return (await (await dir.getFileHandle(name)).getFile()).text();
}

export async function onDisk(...names) {
  const at = (name) =>
    read(`node_modules/${name}/package.json`).then(
      (data) => JSON.parse(data).version,
      () => null
    );
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await at(name)])));
}

const connect = () => {
  const { port1, port2 } = new MessageChannel();
  self.onconnect({ ports: [port2] });
  return { port: port1 };
};

export const record = (op, args) => seed.installer(op, args, connect);

const args = { from: `${FROM}package-lock.json`, base: 'opt/slicc/base' };

export const bios = (keep = [], spare = []) => record('packages', { ...args, keep, spare });

export const secondTab = async () =>
  bios(await seed.installedOf([...(await seed.outgrown(args.from)).keys()]));

export const reload = async () => bios([], await seed.spares(args.from));

export async function profile(set) {
  root = memoryRoot();
  globalThis.indexedDB = new IDBFactory();
  globalThis.self = { location: INSTALLER };
  const url = new URL(INSTALLER);
  url.searchParams.set('profile', String((profiles += 1)));
  await import(url.href);
  deploy(set);
  await bios();
}

export function newerKernel(t) {
  const dir = mkdtempSync(join(tmpdir(), 'floors-kernel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(DIST, dir, { recursive: true, filter: (path) => !path.endsWith('.map') });
  const file = join(dir, 'node.js');
  const code = readFileSync(file, 'utf8');
  assert.equal(code.split(`"${RUNNING}"`).length, 2, 'node.js names its own version once');
  writeFileSync(file, code.replace(`"${RUNNING}"`, `"${NEWER}"`));
  return import(pathToFileURL(file).href);
}

export async function start(t, version, create = createNodeKernel) {
  const real = await create({ root, users: 'off' });
  const { promise, resolve: release } = Promise.withResolvers();
  const held = locks.request(`slicc-kernel-running:${version}`, { mode: 'shared' }, () => promise);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    real.terminate();
    release();
    await held;
  };
  t.after(stop);
  const pnpm = async () => {
    await record('packages', { ...args, held: true });
    return { status: 0, stderr: '' };
  };
  return {
    stop,
    run: (argv, options) => (argv.includes('pnpm') ? pnpm() : real.run(argv, options)),
    bash: async () => {
      const { status, stdout, stderr } = await real.run(['bash', '-c', 'echo "bash $((40 + 2))"']);
      return { status, said: `${stdout}${stderr}`.trim() };
    },
  };
}
