import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { IDBFactory } from 'fake-indexeddb';
import { packTar } from 'modern-tar';
import { installer } from '../../src/seed/update.js';
import { openIntegrity } from '../../src/sw/integrity.js';
import { INSTALLER } from './installer-imports.mjs';

const ORIGIN = 'https://fixture.invalid';

const FROM = `${ORIGIN}/packages/package-lock.json`;

export const TARGET = 'node_modules/receipt-fixture';

export const NEIGHBOR = 'node_modules/neighbor-fixture';

export const RECEIPT = `var/lib/bios/${TARGET}.json`;

const NOTES = 'home/user/notes.txt';

const KERNEL = 'node_modules/@ai-ecoverse/slicc-kernel';

const kids = Symbol('children');

const sha = (body) => createHash('sha256').update(body).digest('hex');

async function pack(name, version, extra) {
  const files = { 'package.json': JSON.stringify({ name, version }), ...extra };
  const tar = await packTar(
    Object.entries(files).map(([file, body]) => ({
      header: { name: `package/${file}`, size: Buffer.byteLength(body) },
      body,
    }))
  );
  const bytes = gzipSync(Buffer.from(tar));
  const resolved = `${ORIGIN}/${name}/-/${name}-${version}.tgz`;
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  return { files, bytes, entry: { version, resolved, integrity } };
}

export const neighbor = await pack('neighbor-fixture', '1.0.0', {
  'index.js': 'export default 0;\n',
});

export const v1 = await pack('receipt-fixture', '1.0.0', {
  'index.js': 'export default 1;\n',
  'old.js': 'export default 0;\n',
});

export const v2 = await pack('receipt-fixture', '2.0.0', { 'index.js': 'export default 2;\n' });

const tarballs = new Map([neighbor, v1, v2].map(({ entry, bytes }) => [entry.resolved, bytes]));

let deployed = '';

let manifest = '';

export const shared = {
  lock: 'fixture\n',
  base: '',
  faults: [],
  late: null,
  armed: [],
  served: {},
};

export const fetched = [];

globalThis.fetch = async (input) => {
  const url = String(input);
  fetched.push(url);
  const project = url.startsWith(`${ORIGIN}/packages/`) && !url.endsWith('/tools.json');
  const file = url.endsWith('/pnpm-lock.yaml')
    ? shared.lock
    : url.endsWith('/package.json')
      ? manifest
      : (shared.served[url.split('/').pop()] ?? 'fixture\n');
  const body = url === FROM ? deployed : (tarballs.get(url) ?? (project ? file : null));
  const response = new Response(body, { status: body === null ? 404 : 200 });
  Object.defineProperty(response, 'type', { value: 'cors' });
  return response;
};

let root;

let clock = 0;

export const writes = [];

function refuse(op, path) {
  const at = shared.faults.findIndex((fault) => fault.op === op && fault.path === path);
  if (at < 0) return;
  const [{ name }] = shared.faults.splice(at, 1);
  throw new DOMException(`${op} of ${path} refused`, name);
}

function file(name, path) {
  const handle = { kind: 'file', name, bytes: new Uint8Array(), lastModified: ++clock };
  handle.getFile = async () =>
    new File([handle.bytes], name, { lastModified: handle.lastModified });
  handle.createWritable = async ({ keepExistingData = false } = {}) => {
    refuse('write', path);
    const chunks = keepExistingData ? [handle.bytes] : [];
    return {
      seek: async (at) => assert.equal(at, handle.bytes.length, `${path} is only appended to`),
      write: async (data) => void chunks.push(data),
      close: async () => {
        handle.bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
        handle.lastModified = ++clock;
        writes.push(path);
      },
    };
  };
  return handle;
}

function folder(name, path) {
  const children = new Map();
  const child = (part) => (path ? `${path}/${part}` : part);
  const lookup = (part, create, kind, make) => {
    const found = children.get(part);
    if (found?.kind === kind) return found;
    if (found || !create)
      throw new DOMException(child(part), found ? 'TypeMismatchError' : 'NotFoundError');
    children.set(part, make(part, child(part)));
    return children.get(part);
  };
  return {
    kind: 'directory',
    name,
    [kids]: children,
    getDirectoryHandle: async (part, { create = false } = {}) =>
      lookup(part, create, 'directory', folder),
    getFileHandle: async (part, { create = false } = {}) => {
      refuse(create ? 'create' : 'open', child(part));
      return lookup(part, create, 'file', file);
    },
    removeEntry: async (part) => {
      refuse('remove', child(part));
      if (!children.delete(part)) throw new DOMException(child(part), 'NotFoundError');
    },
    values: async function* () {
      yield* [...children.values()];
    },
  };
}

export function at(path) {
  let node = root;
  for (const part of path.split('/')) node = node?.[kids]?.get(part);
  return node ?? null;
}

function put(path, body) {
  const parts = path.split('/');
  const name = parts.pop();
  let dir = root;
  parts.forEach((part, depth) => {
    if (!dir[kids].has(part))
      dir[kids].set(part, folder(part, parts.slice(0, depth + 1).join('/')));
    dir = dir[kids].get(part);
  });
  dir[kids].set(name, Object.assign(file(name, path), { bytes: new TextEncoder().encode(body) }));
}

export const text = (path) => (at(path) ? new TextDecoder().decode(at(path).bytes) : null);

function walk(node, path, out = []) {
  if (node?.kind === 'file') out.push([`/${path}`, sha(node.bytes), node.lastModified]);
  for (const [name, child] of node?.[kids] ?? []) walk(child, `${path}/${name}`, out);
  return out.sort();
}

export async function holds(ledger, path, pkg = null) {
  const disk = walk(at(path), path).map(([file, hash]) => [file, hash]);
  const recorded = (await ledger.files(path)).map(({ path, sha256 }) => [path, sha256]).sort();
  const integrity = (await ledger.source(path))?.integrity ?? null;
  const want = Object.entries(pkg?.files ?? {})
    .map(([name, body]) => [`/${path}/${name}`, sha(body)])
    .sort();
  assert.deepEqual(
    { disk, recorded, integrity },
    { disk: want, recorded: want, integrity: pkg?.entry.integrity ?? null },
    `${path} on disk and in the ledger`
  );
}

export async function others(ledger) {
  return {
    files: walk(at(NEIGHBOR), NEIGHBOR),
    ledger: await ledger.files(NEIGHBOR),
    receipt: [
      text(`var/lib/bios/${NEIGHBOR}.json`),
      at(`var/lib/bios/${NEIGHBOR}.json`)?.lastModified,
    ],
    notes: walk(at(NOTES), NOTES),
  };
}

const { locks } = navigator;

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { locks, storage: { getDirectory: async () => root } },
});

const stamped = [];

globalThis.stampedModes = stamped;

let instance = 0;

export async function profile() {
  root = folder('', '');
  shared.lock = 'fixture\n';
  shared.base = '';
  globalThis.indexedDB = new IDBFactory();
  put(`${KERNEL}/package.json`, JSON.stringify({ exports: { './meta': './meta.js' } }));
  put(
    `${KERNEL}/meta.js`,
    'export const writeMetadata = async (_root, entries) => void globalThis.stampedModes.push(...entries.map(({ path }) => path));'
  );
  put(NOTES, 'the user’s own notes\n');
  globalThis.self = { location: INSTALLER };
  const url = new URL(INSTALLER);
  url.searchParams.set('profile', String(++instance));
  await import(url.href);
  return openIntegrity();
}

function deploy(pkg) {
  deployed = JSON.stringify({
    lockfileVersion: 3,
    packages: { '': {}, [NEIGHBOR]: neighbor.entry, ...(pkg && { [TARGET]: pkg.entry }) },
  });
  manifest = JSON.stringify({
    dependencies: {
      'neighbor-fixture': neighbor.entry.version,
      ...(pkg && { 'receipt-fixture': pkg.entry.version }),
    },
  });
}

export function run(pkg, ...refusals) {
  deploy(pkg);
  return call('packages', { from: FROM, base: shared.base }, ...refusals);
}

export async function call(asked, args, ...refusals) {
  shared.faults = refusals.map(([op, path, name = 'QuotaExceededError']) => ({ op, path, name }));
  fetched.length = 0;
  writes.length = 0;
  stamped.length = 0;
  const messages = [];
  const port = { postMessage: (message) => messages.push(message) };
  self.onconnect({ ports: [port] });
  await port.onmessage({ data: { id: 1, op: asked, args } });
  assert.deepEqual(shared.faults, [], 'the run reached every refusal');
  const answer = messages.find((message) => 'result' in message || 'error' in message);
  const { result, error, name } = answer;
  return {
    result,
    error,
    name,
    tarballs: fetched.filter((url) => url.endsWith('.tgz')),
    receipts: writes.filter((path) => path.startsWith('var/lib/bios/')),
    stamped: stamped.filter((path) => path.startsWith(`/${TARGET}/`)).length,
  };
}

export const DEPLOYMENT = `${ORIGIN}/packages/`;

let pinned = null;

export let pnpmed = 0;

export let replays = 0;

export const kernel = {
  run: async () => {
    pnpmed += 1;
    for (const [name, body] of Object.entries(pinned.files)) put(`${TARGET}/${name}`, body);
    return { status: 0, stderr: '' };
  },
};

export async function record(op, args) {
  replays += 1;
  const result = await installer(op, args, () => {
    const { port1, port2 } = new MessageChannel();
    self.onconnect({ ports: [port2] });
    return { port: port1 };
  });
  shared.faults.push(...shared.armed.splice(0));
  if (!shared.late) return result;
  const error = shared.late;
  shared.late = null;
  throw error;
}

export async function installed(pkg, next, first = v1) {
  const ledger = await profile();
  shared.lock = 'old lock\n';
  assert.equal((await run(first)).error, undefined);
  const untouched = await others(ledger);
  [pinned, pnpmed, replays] = [pkg, 0, 0];
  shared.lock = next;
  deploy(pkg);
  return { ledger, untouched };
}

export const refused = { op: 'write', path: `${TARGET}/index.js`, name: 'QuotaExceededError' };

export const upgraded = [{ name: 'receipt-fixture', from: v1.entry.version, to: v2.entry.version }];

export const unreadable = { op: 'open', path: `${TARGET}/package.json`, name: 'NotAllowedError' };

export const refusal = { name: 'NotAllowedError', message: `open of ${unreadable.path} refused` };
