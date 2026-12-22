import assert from 'node:assert/strict';
import { test } from 'node:test';
import 'fake-indexeddb/auto';
import { memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { appendLog, LOG, WAITING } from '../../src/sw/integrity.js';
import { hash, ledger, reset, start } from './seven-host-worker-fixture.mjs';

const KEPT = `${LOG}.waiting`;

async function fileAt(root, path, create = false) {
  const names = path.split('/').filter(Boolean);
  const name = names.pop();
  let dir = root;
  for (const part of names) dir = await dir.getDirectoryHandle(part, { create });
  return dir.getFileHandle(name, { create });
}

async function put(root, path, text) {
  const writable = await (await fileAt(root, path, true)).createWritable();
  await writable.write(text);
  await writable.close();
}

const read = (root, path) =>
  fileAt(root, path).then(
    async (handle) => (await handle.getFile()).text(),
    (error) => (error.name === 'NotFoundError' ? null : Promise.reject(error))
  );

async function profile(t) {
  await reset();
  const root = memoryRoot();
  t.mock.method(navigator.storage, 'getDirectory', async () => root);
  await put(root, LOG, '');
  const program = { open: true };
  const file = Object.getPrototypeOf(await fileAt(root, LOG));
  const create = file.createWritable;
  t.mock.method(file, 'createWritable', function (...args) {
    if (program.open && this.name === LOG.split('/').pop())
      throw new DOMException(`${LOG} is open`, 'NoModificationAllowedError');
    return create.apply(this, args);
  });
  return { root, program };
}

const paths = (lines) =>
  lines
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).path);

test('while a program has the integrity log open, the service worker still refuses a changed file and keeps the log’s line; after a restart of the worker, the next change writes both lines in order', async (t) => {
  const { root, program } = await profile(t);
  const files = ['/os/held-one.js', '/os/held-two.js'];
  for (const path of files) await put(root, path, 'changed');
  await ledger.record(
    'held-log',
    files.map((path) => ({ path, size: 8, sha256: hash('original') }))
  );
  await ledger.bump('os');
  t.after(() => ledger.forget('held-log'));

  const first = await start();
  self.clients.matchAll = async () => [];
  const refused = { status: 500, body: `sw: ${files[0]} was changed after SLICC installed it\n` };
  assert.deepEqual(await first.request(files[0]), refused);
  assert.equal(await read(root, LOG), '');
  assert.deepEqual(paths(await read(root, KEPT)), [files[0]]);

  program.open = false;
  const second = await start();
  self.clients.matchAll = async () => [];
  assert.equal((await second.request(files[1])).status, 500);
  assert.deepEqual(paths(await read(root, LOG)), files);
  assert.equal(await read(root, KEPT), null);
});

test('the lines kept for an open integrity log stay within their limit, and the oldest go first', async (t) => {
  const { root, program } = await profile(t);
  const count = 40;
  const long = (at) => `/os/${at}/${'x'.repeat(WAITING / 16)}`;
  for (let at = 0; at < count; at += 1) await appendLog(root, { event: 'changed', path: long(at) });
  const kept = await read(root, KEPT);
  assert.ok(kept.length <= WAITING && kept.length > WAITING / 2, `${kept.length} characters`);
  program.open = false;
  await appendLog(root, { event: 'changed', path: long(count) });
  const written = paths(await read(root, LOG));
  assert.ok(written.length > 2 && written.length < 17, `${written.length} lines`);
  assert.deepEqual(
    written,
    written.map((_, at) => long(count + 1 - written.length + at))
  );
  assert.equal(await read(root, KEPT), null);
});
