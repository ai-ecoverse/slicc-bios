import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createNodeKernel, memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { setTestRootChannel } from '@ai-ecoverse/slicc-kernel/testing';
import { IDBFactory } from 'fake-indexeddb';
import { packTar } from 'modern-tar';
import { openIntegrity } from '../../src/sw/integrity.js';
import { INSTALLER } from './installer-imports.mjs';

const ORIGIN = 'https://fixture.invalid';
const CHANNEL = 'slicc-kernel-dirs:slicc-kernel';
export const ASKED = `${CHANNEL}:watch#asker:`;

const HOLDER = `export default async function main(ctx) {
  const [, path, dir, mode] = ctx.argv;
  const bytes = (text) => new TextEncoder().encode(text);
  const append = mode === 'append';
  const file = await ctx.open(path, append ? { write: true, append } : { read: true, write: true });
  await file.write(0, bytes('CHANGED'));
  await file.sync();
  await ctx.fs.writeFile(dir + '/opened', '');
  while (!(await ctx.fs.exists(dir + '/go'))) await new Promise((r) => setTimeout(r, 5));
  let said = 'wrote';
  try {
    await file.write(0, bytes('LATE'));
    await file.sync();
  } catch (error) {
    said = String(error?.code ?? error);
  }
  await file.close().catch(() => {});
  await ctx.fs.writeFile(dir + '/said', said);
}
`;

export let root;
let runs = 0;
let instances = 0;
let served = new Map();
const tarballs = new Map();
const { locks } = navigator;

const network = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (!url.startsWith(`${ORIGIN}/`)) return network(input, init);
  const body = tarballs.get(url) ?? served.get(url) ?? null;
  const response = new Response(body, { status: body === null ? 404 : 200 });
  Object.defineProperty(response, 'type', { value: 'cors' });
  return response;
};

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { locks, storage: { getDirectory: async () => root } },
});

export async function pack(name, version, extra) {
  const files = { 'package.json': JSON.stringify({ name, version }), ...extra };
  const tar = await packTar(
    Object.entries(files).map(([file, body]) => ({
      header: { name: `package/${file}`, size: Buffer.byteLength(body) },
      body,
    }))
  );
  const bytes = gzipSync(Buffer.from(tar));
  const resolved = `${ORIGIN}/${name}/-/${name}-${version}.tgz`;
  tarballs.set(resolved, bytes);
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  return { name, files, entry: { version, resolved, integrity } };
}

async function parent(path, create = false) {
  const names = path.split('/').filter(Boolean);
  const name = names.pop();
  let dir = root;
  for (const part of names) dir = await dir.getDirectoryHandle(part, { create });
  return [dir, name];
}

export async function read(path) {
  try {
    const [dir, name] = await parent(path);
    return await (await (await dir.getFileHandle(name)).getFile()).text();
  } catch (error) {
    if (error?.name === 'NotFoundError') return null;
    throw error;
  }
}

export async function put(path, text) {
  const [dir, name] = await parent(path, true);
  const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await writable.write(text);
  await writable.close();
}

export async function filesOf({ name, files }) {
  const found = {};
  for (const file of Object.keys(files)) found[file] = await read(`node_modules/${name}/${file}`);
  return found;
}

export async function profile() {
  root = memoryRoot();
  globalThis.indexedDB = new IDBFactory();
  return start();
}

export async function start() {
  const closed = Promise.withResolvers();
  globalThis.self = { location: INSTALLER, close: closed.resolve };
  const url = new URL(INSTALLER);
  url.searchParams.set('release', String((instances += 1)));
  await import(url.href);
  return { ledger: await openIntegrity(), closed: closed.promise };
}

export function ask(op, args) {
  const { promise, resolve } = Promise.withResolvers();
  const port = {
    postMessage: (message) => ('progress' in message ? undefined : resolve(message)),
  };
  self.onconnect({ ports: [port] });
  void port.onmessage({ data: { id: 1, op, args } });
  return promise;
}

export function deploy(...pinned) {
  const lock = Object.fromEntries(pinned.map(({ name, entry }) => [`node_modules/${name}`, entry]));
  served = new Map([
    [`${ORIGIN}/packages/package-lock.json`, JSON.stringify({ packages: { '': {}, ...lock } })],
    [`${ORIGIN}/packages/package.json`, '{}\n'],
    [`${ORIGIN}/packages/pnpm-lock.yaml`, 'lock\n'],
    [`${ORIGIN}/packages/pnpm-workspace.yaml`, 'packages: []\n'],
  ]);
  return { from: `${ORIGIN}/packages/package-lock.json`, base: 'opt/slicc/base' };
}

export function packages(...pinned) {
  return ask('packages', deploy(...pinned));
}

export function release(files) {
  served = new Map(Object.entries(files).map(([name, text]) => [`${ORIGIN}/seed/${name}`, text]));
  return { from: `${ORIGIN}/seed/`, to: 'os/', files: Object.keys(files), source: 'os' };
}

export function seeds(files) {
  return ask('install', release(files));
}

export async function kernelTab(t) {
  setTestRootChannel(CHANNEL);
  const kernel = await createNodeKernel({ root });
  setTestRootChannel(undefined);
  t.after(() => kernel.terminate());
  const commands = { holder: { abi: 'js', module: 'main.mjs' } };
  await kernel.writeFile(
    '/node_modules/holder/package.json',
    JSON.stringify({ name: 'holder', slicc: { commands } })
  );
  await kernel.writeFile('/node_modules/holder/main.mjs', HOLDER);
  return kernel;
}

export async function holding(kernel, path, mode = 'write') {
  const dir = `/holder-${(runs += 1)}`;
  await kernel.writeFile(`${dir}/path`, path);
  const running = kernel.run(['holder', path, dir, mode], { cwd: '/' });
  let ended = null;
  void running.then(({ status, stderr }) => (ended = `ended with ${status}: ${stderr}`));
  const until = Date.now() + 20000;
  while ((await read(`${dir}/opened`)) === null) {
    if (ended) throw new Error(`the program that opens ${path} ${ended}`);
    if (Date.now() > until) throw new Error(`no program opened ${path} within 20 s`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return async () => {
    await kernel.writeFile(`${dir}/go`, '');
    await running;
    return read(`${dir}/said`);
  };
}

export async function fakeTab(t, { speaks }) {
  const tab = crypto.randomUUID();
  const gone = Promise.withResolvers();
  t.after(gone.resolve);
  const names = [`${CHANNEL}:watch:${tab}`, ...(speaks ? [`${CHANNEL}:watch#release:${tab}`] : [])];
  await Promise.all(
    names.map(
      (name) =>
        new Promise((granted) => {
          void locks.request(name, () => {
            granted();
            return gone.promise;
          });
        })
    )
  );
}

export function asks(t) {
  const asked = new Map();
  const request = locks.request.bind(locks);
  t.mock.method(locks, 'request', (name, ...rest) => {
    if (name.startsWith(ASKED)) asked.set(name, decodeURIComponent(name.split(':').at(-1)));
    return request(name, ...rest);
  });
  return () => [...asked.values()];
}
