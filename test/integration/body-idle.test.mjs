import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { indexedDB } from 'fake-indexeddb';
import { pickTransport } from '../../src/seed/transport.js';

const URL = 'https://quiet.example.test/stream';

function route(t, kind) {
  const old = {
    indexedDB: globalThis.indexedDB,
    fetch: globalThis.fetch,
    extension: globalThis.sliccExtension,
    crest: globalThis.crestNetwork,
  };
  t.after(() => {
    globalThis.indexedDB = old.indexedDB;
    globalThis.fetch = old.fetch;
    globalThis.sliccExtension = old.extension;
    globalThis.crestNetwork = old.crest;
    mock.timers.reset();
  });
  globalThis.indexedDB = indexedDB;
  const stream = { cancelled: 0 };
  const respond = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          stream.say = (text) => controller.enqueue(new TextEncoder().encode(text));
        },
        cancel() {
          stream.cancelled += 1;
        },
      })
    );
  globalThis.fetch = kind === 'page' ? respond : async () => assert.fail('the page fetch was used');
  if (kind === 'extension') globalThis.sliccExtension = { version: '7.11.0', fetch: respond };
  if (kind === 'crest') globalThis.crestNetwork = { fetch: respond };
  return stream;
}

const said = async (next) => new TextDecoder().decode((await next).value);

const settled = (next) =>
  Promise.race([
    next.then(
      () => 'a chunk',
      (error) => error
    ),
    new Promise((resolve) => setImmediate(() => resolve('still reading'))),
  ]);

for (const kind of ['page', 'extension', 'crest'])
  test(`under the ${kind} fetch, a response body quiet for 50 s, or for 95 s after a keepalive (one missed 45 s keepalive plus latency), or for just under 120 s still arrives, and one silent for 120 s fails with ETIMEDOUT and is cancelled`, async (t) => {
    const stream = route(t, kind);
    const choice = await pickTransport();
    assert.equal(choice.kind, kind);
    mock.timers.enable({ apis: ['setTimeout'] });
    const response = await choice.transport.fetch({
      url: URL,
      method: 'GET',
      headers: [],
      signal: new AbortController().signal,
    });
    const body = response.body[Symbol.asyncIterator]();
    let next = body.next();
    mock.timers.tick(50_000);
    stream.say('spoke after 50 s\n');
    assert.equal(await said(next), 'spoke after 50 s\n');
    next = body.next();
    stream.say('keepalive\n');
    assert.equal(await said(next), 'keepalive\n');
    next = body.next();
    mock.timers.tick(95_000);
    stream.say('spoke after 95 s\n');
    assert.equal(await said(next), 'spoke after 95 s\n');
    next = body.next();
    mock.timers.tick(119_999);
    stream.say('spoke after 119.999 s\n');
    assert.equal(await said(next), 'spoke after 119.999 s\n');
    next = body.next();
    mock.timers.tick(120_000);
    const failed = await settled(next);
    assert.equal(failed.code, 'ETIMEDOUT', String(failed));
    assert.equal(failed.message, 'the response body sent no data for 120000 ms');
    assert.equal(stream.cancelled, 1);
  });
