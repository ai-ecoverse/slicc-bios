import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retried, retryable, WAITS } from './polyglot-binaries.mjs';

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
  const { createServer } = await import('node:http');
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
