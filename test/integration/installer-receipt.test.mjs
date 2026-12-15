import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { IDBFactory } from 'fake-indexeddb';
import { packTar } from 'modern-tar';
import { installer, update } from '../../src/seed/update.js';
import { openIntegrity } from '../../src/sw/integrity.js';

const INSTALLER = new URL('../../src/installer.js', import.meta.url);
const TAR = /const TAR = '([^']+)'/.exec(readFileSync(INSTALLER, 'utf8'))[1];
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === TAR
      ? { url: import.meta.resolve('modern-tar'), shortCircuit: true }
      : next(specifier, context),
});

const ORIGIN = 'https://fixture.invalid';
const FROM = `${ORIGIN}/packages/package-lock.json`;
const TARGET = 'node_modules/receipt-fixture';
const NEIGHBOR = 'node_modules/neighbor-fixture';
const RECEIPT = `var/lib/bios/${TARGET}.json`;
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

const neighbor = await pack('neighbor-fixture', '1.0.0', { 'index.js': 'export default 0;\n' });
const v1 = await pack('receipt-fixture', '1.0.0', {
  'index.js': 'export default 1;\n',
  'old.js': 'export default 0;\n',
});
const v2 = await pack('receipt-fixture', '2.0.0', { 'index.js': 'export default 2;\n' });
const tarballs = new Map([neighbor, v1, v2].map(({ entry, bytes }) => [entry.resolved, bytes]));

let deployed = '';
let manifest = '';
let lock = 'fixture\n';
let base = '';
const fetched = [];
globalThis.fetch = async (input) => {
  const url = String(input);
  fetched.push(url);
  const project = url.startsWith(`${ORIGIN}/packages/`) && !url.endsWith('/tools.json');
  const file = url.endsWith('/pnpm-lock.yaml')
    ? lock
    : url.endsWith('/package.json')
      ? manifest
      : 'fixture\n';
  const body = url === FROM ? deployed : (tarballs.get(url) ?? (project ? file : null));
  const response = new Response(body, { status: body === null ? 404 : 200 });
  Object.defineProperty(response, 'type', { value: 'cors' });
  return response;
};

let root;
let clock = 0;
let faults = [];
const writes = [];

function refuse(op, path) {
  const at = faults.findIndex((fault) => fault.op === op && fault.path === path);
  if (at < 0) return;
  const [{ name }] = faults.splice(at, 1);
  throw new DOMException(`${op} of ${path} refused`, name);
}

function file(name, path) {
  const handle = { kind: 'file', name, bytes: new Uint8Array(), lastModified: ++clock };
  handle.getFile = async () =>
    new File([handle.bytes], name, { lastModified: handle.lastModified });
  handle.createWritable = async () => {
    refuse('write', path);
    const chunks = [];
    return {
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
      if (!children.delete(part)) throw new DOMException(child(part), 'NotFoundError');
    },
    values: async function* () {
      yield* [...children.values()];
    },
  };
}

function at(path) {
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

const text = (path) => (at(path) ? new TextDecoder().decode(at(path).bytes) : null);
const receipt = () => (text(RECEIPT) ? JSON.parse(text(RECEIPT)) : text(RECEIPT));

function walk(node, path, out = []) {
  if (node?.kind === 'file') out.push([`/${path}`, sha(node.bytes), node.lastModified]);
  for (const [name, child] of node?.[kids] ?? []) walk(child, `${path}/${name}`, out);
  return out.sort();
}

async function holds(ledger, path, pkg = null) {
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

async function others(ledger) {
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

async function profile() {
  root = folder('', '');
  lock = 'fixture\n';
  base = '';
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

async function run(pkg, ...refusals) {
  deploy(pkg);
  faults = refusals.map(([op, path, name = 'QuotaExceededError']) => ({ op, path, name }));
  fetched.length = 0;
  writes.length = 0;
  stamped.length = 0;
  const messages = [];
  const port = { postMessage: (message) => messages.push(message) };
  self.onconnect({ ports: [port] });
  await port.onmessage({ data: { id: 1, op: 'packages', args: { from: FROM, base } } });
  assert.deepEqual(faults, [], 'the run reached every refusal');
  const { result, error } = messages.find((message) => 'result' in message || 'error' in message);
  return {
    result,
    error,
    tarballs: fetched.filter((url) => url.endsWith('.tgz')),
    receipts: writes.filter((path) => path.startsWith('var/lib/bios/')),
    stamped: stamped.filter((path) => path.startsWith(`/${TARGET}/`)).length,
  };
}

test('a current package with a healthy receipt is reused without a receipt write or a download, and a receipt it cannot read is left as it is', {
  timeout: 30000,
}, async () => {
  const ledger = await profile();
  assert.equal((await run(v1)).error, undefined);
  const kept = [text(RECEIPT), at(RECEIPT).lastModified];
  const quiet = { tarballs: [], receipts: [], stamped: 0, downloaded: 0, restamped: 0 };
  for (const refusal of [[], [['open', RECEIPT, 'NotAllowedError']]]) {
    const { result, error, tarballs, receipts, stamped } = await run(v1, ...refusal);
    assert.equal(error, undefined);
    const { downloaded, restamped } = result;
    assert.deepEqual({ tarballs, receipts, stamped, downloaded, restamped }, quiet);
    assert.deepEqual([text(RECEIPT), at(RECEIPT).lastModified], kept);
    await holds(ledger, TARGET, v1);
  }
});

for (const [kind, before, after, refusal] of [
  ['missing', null, v1, 'create'],
  ['empty', null, v1, 'write'],
  ['stale', v1, v2, 'write'],
]) {
  test(`a receipt left ${kind} by a refused write after the package and its hashes were recorded is restored by Retry, so a later lock without the package removes its files and hashes`, {
    timeout: 30000,
  }, async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const ledger = await profile();
    assert.equal((await run(before)).error, undefined);
    const untouched = await others(ledger);
    const old = text(RECEIPT);

    const failed = await run(after, [refusal, RECEIPT]);
    assert.equal(failed.error, `${refusal} of ${RECEIPT} refused`);
    await holds(ledger, TARGET, after);
    const left = text(RECEIPT);
    assert.equal(left, { missing: null, empty: '', stale: old }[kind]);
    if (kind === 'stale') assert.equal(receipt().integrity, v1.entry.integrity);

    const refused = await run(after, [refusal, RECEIPT]);
    assert.equal(refused.error, undefined, 'a receipt it can’t restore yet doesn’t fail the run');
    assert.deepEqual([refused.result.downloaded, refused.tarballs, text(RECEIPT)], [0, [], left]);
    assert.deepEqual(
      warn.mock.calls.map(({ arguments: [line] }) => line),
      [`receipt of ${TARGET} not restored yet: ${refusal} of ${RECEIPT} refused`]
    );

    const retried = await run(after);
    assert.equal(retried.error, undefined);
    assert.deepEqual(
      [retried.result.downloaded, retried.result.restamped, retried.tarballs, retried.receipts],
      [0, 1, [after.entry.resolved], [RECEIPT, RECEIPT]]
    );
    assert.equal(retried.stamped, Object.keys(after.files).length);
    const { resolved, integrity } = after.entry;
    assert.deepEqual(receipt(), { resolved, integrity, modes: true });
    await holds(ledger, TARGET, after);

    const reused = await run(after);
    assert.deepEqual([reused.error, reused.tarballs, reused.receipts], [undefined, [], []]);

    const dropped = await run(null);
    assert.equal(dropped.error, undefined);
    assert.equal(dropped.result.removed, 1);
    assert.equal(text(RECEIPT), null);
    await holds(ledger, TARGET);
    await holds(ledger, NEIGHBOR, neighbor);
    assert.deepEqual(await others(ledger), untouched);
  });
}

test('a refused save of the deployed lockfile after the packages and their receipts were replayed fails the run and keeps the saved lockfile, and Try again downloads nothing and copies the project files and the lockfile', {
  timeout: 30000,
}, async () => {
  const ledger = await profile();
  const SAVED = 'var/lib/slicc/pnpm-lock.yaml';
  base = 'opt/slicc/base';
  lock = 'old lock\n';
  assert.equal((await run(v1)).error, undefined);
  const untouched = await others(ledger);
  const kept = [text(SAVED), at(SAVED).lastModified];
  lock = 'new lock\n';

  const failed = await run(v2, ['write', SAVED]);
  assert.equal(failed.error, `write of ${SAVED} refused`);
  await holds(ledger, TARGET, v2);
  const { resolved, integrity } = v2.entry;
  assert.deepEqual(receipt(), { resolved, integrity, modes: true });
  assert.equal(text(`${base}/pnpm-lock.yaml`), lock);
  assert.deepEqual([text(SAVED), at(SAVED).lastModified], kept);
  assert.deepEqual(await others(ledger), untouched);

  const retried = await run(v2);
  assert.deepEqual(
    [retried.error, retried.result.downloaded, retried.tarballs],
    [undefined, 0, []]
  );
  const copied = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];
  assert.deepEqual(writes, [...copied.map((name) => `${base}/${name}`), SAVED]);
  assert.equal(text(SAVED), lock);
  await holds(ledger, TARGET, v2);
  assert.deepEqual(receipt(), { resolved, integrity, modes: true });
  assert.deepEqual(await others(ledger), untouched);
});

const LOCKED = 'var/lib/slicc/pnpm-lock.yaml';
const DEPLOYMENT = `${ORIGIN}/packages/`;
const LOST = 'the integrity ledger lost its IndexedDB connection';
let pinned = null;
let pnpmed = 0;
let replays = 0;
let late = null;
let armed = [];

const kernel = {
  run: async () => {
    pnpmed += 1;
    for (const [name, body] of Object.entries(pinned.files)) put(`${TARGET}/${name}`, body);
    return { status: 0, stderr: '' };
  },
};

async function record(op, args) {
  replays += 1;
  const result = await installer(op, args, () => {
    const { port1, port2 } = new MessageChannel();
    self.onconnect({ ports: [port2] });
    return { port: port1 };
  });
  faults.push(...armed.splice(0));
  if (!late) return result;
  const error = late;
  late = null;
  throw error;
}

function check() {
  fetched.length = 0;
  return update(kernel, { from: DEPLOYMENT, record });
}

async function installed(pkg, next, first = v1) {
  const ledger = await profile();
  lock = 'old lock\n';
  assert.equal((await run(first)).error, undefined);
  const untouched = await others(ledger);
  [pinned, pnpmed, replays] = [pkg, 0, 0];
  lock = next;
  deploy(pkg);
  return { ledger, untouched };
}

const refused = { op: 'write', path: `${TARGET}/index.js`, name: 'QuotaExceededError' };

for (const [when, fail, error, saved, again] of [
  ['rejects after it saved the deployed lockfile', () => (late = new Error(LOST)), LOST, 'new', 1],
  [
    'is refused a package file, twice as the installer tries it again',
    () => (faults = [refused, { ...refused }]),
    `write of ${refused.path} refused`,
    'old',
    2,
  ],
]) {
  test(`an update check that installs a new version with pnpm and whose installer run ${when} fails with that error, and the next check that succeeds reports the version installed before the failed check, so the rows offer Reload`, {
    timeout: 30000,
  }, async () => {
    const { ledger, untouched } = await installed(v2, 'new lock\n');
    fail();
    await assert.rejects(check(), { message: error });
    assert.deepEqual([faults, pnpmed, replays], [[], 1, 1]);
    assert.equal(text(LOCKED), `${saved} lock\n`);

    const { version: from } = v1.entry;
    const { version: to } = v2.entry;
    assert.deepEqual(await check(), [{ name: 'receipt-fixture', from, to }]);
    assert.deepEqual([text(LOCKED), pnpmed, replays], [lock, again, again]);
    await holds(ledger, TARGET, v2);
    assert.equal(await check(), null);
    assert.deepEqual(fetched, [`${DEPLOYMENT}pnpm-lock.yaml`]);
    assert.deepEqual(await others(ledger), untouched);
  });
}

test('an update check that rejects after it saved a deployed lockfile that changes no version reports no change on the next check', {
  timeout: 30000,
}, async () => {
  const { ledger, untouched } = await installed(v1, 'relocked\n');
  late = new Error(LOST);
  await assert.rejects(check(), { message: LOST });
  assert.equal(await check(), null);
  assert.equal(await check(), null);
  assert.deepEqual([text(LOCKED), pnpmed, replays], [lock, 1, 1]);
  await holds(ledger, TARGET, v1);
  assert.deepEqual(await others(ledger), untouched);
});

test('another page, which has no versions from before the failed check, reports no change after it, and the page whose check failed still does', {
  timeout: 30000,
}, async () => {
  await installed(v2, 'new lock\n');
  late = new Error(LOST);
  await assert.rejects(check(), { message: LOST });
  const page = await import('../../src/seed/update.js?page=other');
  assert.equal(await page.update(kernel, { from: DEPLOYMENT, record }), null);
  const { version: from } = v1.entry;
  const { version: to } = v2.entry;
  assert.deepEqual(await check(), [{ name: 'receipt-fixture', from, to }]);
  assert.deepEqual([pnpmed, replays], [1, 1]);
});

const upgraded = [{ name: 'receipt-fixture', from: v1.entry.version, to: v2.entry.version }];

for (const [what, first, pkg, next, found] of [
  [
    'adds a package reports it as new',
    null,
    v1,
    'new lock\n',
    [{ name: 'receipt-fixture', from: null, to: v1.entry.version }],
  ],
  ['upgrades a package reports both versions', v1, v2, 'new lock\n', upgraded],
  ['changes no version reports no change', v1, v1, 'relocked\n', []],
]) {
  test(`an update check whose deployed lockfile ${what}, and the next check reports nothing`, {
    timeout: 30000,
  }, async () => {
    const { ledger, untouched } = await installed(pkg, next, first);
    assert.deepEqual(await check(), found);
    assert.deepEqual([text(LOCKED), pnpmed, replays], [lock, 1, 1]);
    assert.equal(await check(), null);
    await holds(ledger, TARGET, pkg);
    assert.deepEqual(await others(ledger), untouched);
  });
}

const unreadable = { op: 'open', path: `${TARGET}/package.json`, name: 'NotAllowedError' };
const refusal = { name: 'NotAllowedError', message: `open of ${unreadable.path} refused` };

for (const [what, pkg, next, installs, compares] of [
  ['changes no version', v1, 'relocked\n', [], null],
  ['upgrades the package', v2, 'new lock\n', upgraded, upgraded],
]) {
  test(`an update check that can't read a package's installed version before it installs a lockfile that ${what} fails with that error and installs nothing, and Retry installs and reports only a version that changed`, {
    timeout: 30000,
  }, async () => {
    const { ledger, untouched } = await installed(pkg, next);
    faults = [{ ...unreadable }];
    await assert.rejects(check(), refusal);
    assert.deepEqual([faults, text(LOCKED), pnpmed, replays], [[], 'old lock\n', 0, 0]);
    await holds(ledger, TARGET, v1);

    assert.deepEqual(await check(), installs);
    assert.deepEqual([text(LOCKED), pnpmed, replays], [lock, 1, 1]);
    assert.equal(await check(), null);
    await holds(ledger, TARGET, pkg);
    assert.deepEqual(await others(ledger), untouched);
  });

  test(`an update check that can't read a package's version after it installed a lockfile that ${what} fails with that error, as does a Retry that can't read it either, and the next Retry compares with the version read before the install without installing again`, {
    timeout: 30000,
  }, async () => {
    const { ledger, untouched } = await installed(pkg, next);
    armed = [{ ...unreadable }];
    await assert.rejects(check(), refusal);
    assert.deepEqual([faults, armed, text(LOCKED), pnpmed, replays], [[], [], lock, 1, 1]);
    await holds(ledger, TARGET, pkg);

    faults = [{ ...unreadable }];
    await assert.rejects(check(), refusal);
    assert.deepEqual([faults, fetched], [[], [`${DEPLOYMENT}pnpm-lock.yaml`]]);

    assert.deepEqual(await check(), compares);
    assert.deepEqual(fetched, [`${DEPLOYMENT}pnpm-lock.yaml`]);
    assert.deepEqual([text(LOCKED), pnpmed, replays], [lock, 1, 1]);
    assert.equal(await check(), null);
    await holds(ledger, TARGET, pkg);
    assert.deepEqual(await others(ledger), untouched);
  });
}
