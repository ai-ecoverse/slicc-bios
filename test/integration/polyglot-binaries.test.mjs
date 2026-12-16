import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { BINARIES, binary, mirrored, retried, retryable, WAITS } from './polyglot-binaries.mjs';

const hash = (text) => createHash('sha256').update(text).digest('hex');
const run = promisify(execFile);
const CACHE = new URL('../../node_modules/.cache/polyglot/', import.meta.url);

async function mirrors(routes) {
  const hits = [];
  const server = createServer((request, response) => {
    hits.push(request.url);
    const [status, body] = routes[request.url] ?? [404, ''];
    response.writeHead(status, { 'content-length': String(Buffer.byteLength(body)) });
    response.end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    hits,
    url: (path) => `${base}${path}`,
    close: () => new Promise((done) => server.close(done)),
  };
}

const answers = (list) => {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    const next = list.shift();
    if (next instanceof Error) throw next;
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      arrayBuffer: async () => {
        if (next.cut)
          throw Object.assign(new TypeError('terminated'), { cause: { code: 'ECONNRESET' } });
        return new TextEncoder().encode(next.body ?? '').buffer;
      },
    };
  };
  return { asked, fetcher };
};

test('an upstream download retries on 5xx, 618, 429 and network errors, with backoff', async () => {
  const waited = [];
  const network = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  const { asked, fetcher } = answers([
    { status: 618 },
    { status: 503 },
    network,
    { status: 429 },
    { status: 200, body: 'archive' },
  ]);
  const body = await retried('https://up.test/a.tar.xz', {
    fetcher,
    sleep: async (ms) => waited.push(ms),
  });
  assert.equal(body.toString(), 'archive');
  assert.equal(asked.length, 5);
  assert.deepEqual(waited, WAITS.slice(0, 4));
});

test('a download that keeps failing names every try, and a 404 fails at once', async () => {
  const { fetcher } = answers(Array.from({ length: 10 }, () => ({ status: 618 })));
  await assert.rejects(
    retried('https://up.test/a', { fetcher, waits: [1, 1], sleep: async () => {} }),
    { message: "polyglot: couldn't download https://up.test/a after 3 tries (618, 618, 618)" }
  );
  const missing = answers([{ status: 404 }]);
  await assert.rejects(retried('https://up.test/b', { fetcher: missing.fetcher }), {
    message: "polyglot: couldn't download https://up.test/b after 1 try (404)",
  });
  assert.equal(missing.asked.length, 1);
  const thrown = answers([new Error('boom')]);
  await assert.rejects(retried('https://up.test/c', { fetcher: thrown.fetcher, waits: [] }), {
    message: "polyglot: couldn't download https://up.test/c after 1 try (boom)",
  });
  assert.deepEqual([408, 429, 500, 502, 618, 404, 403].map(retryable), [
    true,
    true,
    true,
    true,
    true,
    false,
    false,
  ]);
});

test('a body that breaks off mid-download is retried too', async () => {
  const waited = [];
  const { asked, fetcher } = answers([
    { status: 200, cut: true },
    { status: 200, body: 'whole' },
  ]);
  const body = await retried('https://up.test/a', {
    fetcher,
    sleep: async (ms) => waited.push(ms),
  });
  assert.equal(body.toString(), 'whole');
  assert.equal(asked.length, 2);
  assert.deepEqual(waited, [WAITS[0]]);
  const always = answers([
    { status: 200, cut: true },
    { status: 200, cut: true },
  ]);
  await assert.rejects(
    retried('https://up.test/b', { fetcher: always.fetcher, waits: [1], sleep: async () => {} }),
    {
      message:
        "polyglot: couldn't download https://up.test/b after 2 tries (ECONNRESET, ECONNRESET)",
    }
  );
});

test('a real server that cuts the body short is retried', async () => {
  let hits = 0;
  const server = createServer((request, response) => {
    hits++;
    response.writeHead(200, { 'content-length': '10' });
    if (hits === 1) {
      response.write('abc');
      response.destroy();
    } else response.end('0123456789');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    const url = `http://127.0.0.1:${server.address().port}/a`;
    const body = await retried(url, { sleep: async () => {} });
    assert.equal(body.toString(), '0123456789');
    assert.equal(hits, 2);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('a mirror that answers 503 hands the download to the next mirror at once, which serves the pinned bytes', async () => {
  const server = await mirrors({ '/busy': [503, 'Service Unavailable'], '/kept': [200, 'pinned'] });
  const waited = [];
  try {
    const body = await mirrored([server.url('/busy'), server.url('/kept')], {
      sha256: hash('pinned'),
      sleep: async (ms) => waited.push(ms),
    });
    assert.equal(body.toString(), 'pinned');
    assert.deepEqual(server.hits, ['/busy', '/kept']);
    assert.deepEqual(waited, []);
  } finally {
    await server.close();
  }
});

test('a mirror that serves other bytes is rejected and the next mirror is tried', async () => {
  const server = await mirrors({
    '/tampered': [200, 'tampered'],
    '/kept': [200, 'pinned'],
    '/busy': [503, ''],
  });
  try {
    const body = await mirrored([server.url('/tampered'), server.url('/kept')], {
      sha256: hash('pinned'),
      sleep: async () => assert.fail('a mirror with other bytes is not waited on'),
    });
    assert.equal(body.toString(), 'pinned');
    assert.deepEqual(server.hits, ['/tampered', '/kept']);

    server.hits.length = 0;
    await assert.rejects(
      mirrored([server.url('/tampered'), server.url('/busy')], {
        sha256: hash('pinned'),
        waits: [1],
        sleep: async () => {},
      }),
      {
        message: `polyglot: couldn't download ${server.url('/tampered')} after 1 try (sha256 ${hash('tampered')} instead of ${hash('pinned')}); ${server.url('/busy')} after 2 tries (503, 503)`,
      }
    );
    assert.deepEqual(server.hits, ['/tampered', '/busy', '/busy']);
  } finally {
    await server.close();
  }
});

test('while every mirror fails, each round asks the live mirrors in order, and a 404 drops a mirror', async () => {
  const waited = [];
  const network = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  const { asked, fetcher } = answers([
    { status: 503 },
    { status: 404 },
    network,
    { status: 502 },
    { status: 200, body: 'pinned' },
  ]);
  const body = await mirrored(['https://a.test/z', 'https://b.test/z', 'https://c.test/z'], {
    sha256: hash('pinned'),
    fetcher,
    sleep: async (ms) => waited.push(ms),
  });
  assert.equal(body.toString(), 'pinned');
  assert.deepEqual(asked, [
    'https://a.test/z',
    'https://b.test/z',
    'https://c.test/z',
    'https://a.test/z',
    'https://c.test/z',
  ]);
  assert.deepEqual(waited, [WAITS[0]]);
});

test('every curl comes from the fixtures-polyglot release first and its upstream after it', () => {
  const fixtures = 'https://github.com/ai-ecoverse/slicc-bios/releases/download/fixtures-polyglot/';
  const static8230 = 'https://github.com/stunnel/static-curl/releases/download/8.23.0-1/';
  const upstream = {
    'curl-linux': `${static8230}curl-linux-aarch64-musl-8.23.0-1.tar.xz`,
    'curl.exe': `${static8230}curl-windows-i686-8.23.0-1.tar.xz`,
    'curl64.exe': 'https://curl.se/windows/dl-8.23.0_10/curl-8.23.0_10-win64-mingw.zip',
    'curl-macos': `${static8230}curl-macos-arm64-8.23.0-1.tar.xz`,
  };
  assert.deepEqual(Object.keys(BINARIES), Object.keys(upstream));
  for (const [name, { urls }] of Object.entries(BINARIES))
    assert.deepEqual(
      urls,
      [`${fixtures}${upstream[name].slice(upstream[name].lastIndexOf('/') + 1)}`, upstream[name]],
      name
    );
});

test('a curl unpacked from a tar.xz is read whole before its scratch directory is removed, however late the read finishes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'synthetic-curl-'));
  const name = basename(root);
  const archive = `${name}.tar.xz`;
  const bytes = Buffer.from('synthetic curl bytes, never run\n');
  await mkdir(join(root, 'in'));
  await writeFile(join(root, 'in', 'curl'), bytes);
  await run('tar', ['-cJf', join(root, archive), '-C', join(root, 'in'), 'curl']);
  const packed = await readFile(join(root, archive));
  await mkdir(CACHE, { recursive: true });
  await writeFile(new URL(archive, CACHE), packed);
  BINARIES[name] = { who: 'synthetic', archive, urls: [], sha256: hash(packed), member: 'curl' };
  const real = fs.promises.readFile;
  const reads = [];
  fs.promises.readFile = (path, ...rest) => {
    const at = String(path);
    if (basename(at) !== 'curl' || !basename(dirname(at)).startsWith('polyglot-'))
      return real(path, ...rest);
    reads.push(at);
    return { then: (done, failed) => real(path, ...rest).then(done, failed) };
  };
  syncBuiltinESMExports();
  t.after(async () => {
    fs.promises.readFile = real;
    syncBuiltinESMExports();
    delete BINARIES[name];
    await rm(new URL(archive, CACHE), { force: true });
    await rm(root, { recursive: true, force: true });
  });
  assert.deepEqual(await binary(name), bytes);
  assert.equal(reads.length, 1, `reads of the unpacked curl: ${reads.join(', ')}`);
  assert.equal(existsSync(dirname(reads[0])), false, `${dirname(reads[0])} is left behind`);
});
