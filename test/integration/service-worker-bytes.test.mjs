import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { files, hash, ledger, reset, start } from './seven-host-worker-fixture.mjs';

const PAGE = '<!doctype html><title>SLICC</title>';
const reads = { failing: 0, count: 0 };

globalThis.File = class extends File {
  stream() {
    return new ReadableStream({
      start: (body) => body.error(new DOMException('the file has changed', 'NotFoundError')),
    });
  }

  async arrayBuffer() {
    reads.count += 1;
    if (reads.failing) {
      reads.failing -= 1;
      throw new DOMException('the file has changed', 'NotReadableError');
    }
    return super.arrayBuffer();
  }
};

beforeEach(async () => {
  await reset();
  Object.assign(reads, { failing: 0, count: 0 });
  files.set('/os/index.html', PAGE);
  files.set('/home/notes.txt', 'my notes');
  await ledger.record(
    'os',
    [{ path: '/os/index.html', size: PAGE.length, sha256: hash(PAGE) }],
    'sha512-os'
  );
  await ledger.bump('os');
});

test('the service worker answers with the bytes of a file, so the answer stays whole when the file changes afterwards', async () => {
  const running = await start();
  for (const again of [false, true]) {
    const page = await running.fetchFile('/os/');
    files.set('/os/index.html', 'changed');
    assert.equal(page.status, 200);
    assert.equal(await page.text(), PAGE, again ? 'a page it has checked before' : 'a new page');
    files.set('/os/index.html', PAGE);
  }
});

test('the service worker reads a file again when it changed while it was read', async () => {
  const running = await start();
  for (const [path, text] of [
    ['/os/', PAGE],
    ['/home/notes.txt', 'my notes'],
  ]) {
    reads.failing = 1;
    assert.deepEqual(await running.request(path), { status: 200, body: text }, path);
    assert.equal(reads.failing, 0);
  }
});

test('the service worker says so when it can’t read a file twice', async () => {
  const running = await start();
  reads.failing = 2;
  const { status, body } = await running.request('/os/');
  assert.equal(status, 502);
  assert.match(body, /the file has changed/);
});

test('the service worker answers with the bytes of the part of a runtime’s file that was asked for', async () => {
  files.set('/opt/slicc/runtimes/image.img', '0123456789');
  const running = await start();
  const url = 'https://seven.sliccy.ai/opt/slicc/runtimes/image.img';
  const part = await running.fetchFile('/opt/slicc/runtimes/image.img', {
    request: new Request(url, { headers: { range: 'bytes=2-5' } }),
  });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), '2345');
  const head = await running.fetchFile('/opt/slicc/runtimes/image.img', {
    request: new Request(url, { method: 'HEAD' }),
  });
  assert.deepEqual([head.status, head.headers.get('content-length')], [200, '10']);
  assert.equal(await head.text(), '');
});
