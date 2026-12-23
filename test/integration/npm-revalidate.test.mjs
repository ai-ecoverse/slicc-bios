import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexedDB } from 'fake-indexeddb';
import { pickTransport } from '../../src/seed/transport.js';

const NPM = 'https://registry.npmjs.org/@ai-ecoverse%2fwasm-xxd';
const FIXED = [
  'https://registry.npmjs.org/@ai-ecoverse/wasm-xxd/-/wasm-xxd-9.2.1192-1.tgz',
  'https://registry.npmjs.org/-/npm/v1/attestations/@ai-ecoverse%2fwasm-xxd@9.2.1192-1',
];
const ELSEWHERE = [
  'https://registry.npmjs.org.example.test/x',
  'http://registry.npmjs.org/x',
  'https://api.github.com/x',
];
const GIVEN = [
  ['Accept', 'application/json'],
  ['If-Modified-Since', 'Mon, 21 Dec 2026 22:43:40 GMT'],
  ['IF-NONE-MATCH', '"91ab"'],
];
const KEPT = { accept: 'application/json' };
const ALL = Object.fromEntries(GIVEN.map(([name, value]) => [name.toLowerCase(), value]));

function setup(t) {
  const { fetch, indexedDB: db, sliccExtension, crestNetwork } = globalThis;
  t.after(() => Object.assign(globalThis, { fetch, indexedDB: db, sliccExtension, crestNetwork }));
  Object.assign(globalThis, { indexedDB, sliccExtension: undefined, crestNetwork: undefined });
  const sent = [];
  const record = async (url, init) => {
    sent.push([Object.fromEntries(new Headers(init.headers)), init.cache]);
    return new Response('{}');
  };
  const ask = async (transport, url, headers = GIVEN) => {
    const signal = new AbortController().signal;
    const { status } = await transport.fetch({ url, method: 'GET', headers, signal });
    assert.equal(status, 200);
    return sent.pop();
  };
  return { record, ask };
}

test('the page’s own fetch asks npm without if-modified-since and if-none-match, whose preflight npm refuses, and lets the browser revalidate metadata every time, but not tarballs or attestations, which never change', async (t) => {
  const { record, ask } = setup(t);
  globalThis.fetch = record;
  const { kind, transport, credentialed } = await pickTransport();
  assert.equal(kind, 'page');
  for (const one of [transport, credentialed]) {
    assert.deepEqual(await ask(one, NPM), [KEPT, 'no-cache']);
    assert.deepEqual(await ask(one, NPM, GIVEN.slice(0, 1)), [KEPT, 'no-cache']);
    for (const url of FIXED)
      assert.deepEqual(await ask(one, url, GIVEN.slice(0, 1)), [KEPT, undefined], url);
    assert.deepEqual(await ask(one, FIXED[0]), [KEPT, 'no-cache']);
    for (const url of ELSEWHERE) assert.deepEqual(await ask(one, url), [ALL, undefined], url);
  }
});

test('through the extension or Crest, npm still gets both headers', async (t) => {
  const { record, ask } = setup(t);
  globalThis.fetch = () => assert.fail('the page fetched it');
  globalThis.sliccExtension = { version: '7.11.0', fetch: record };
  const extension = await pickTransport();
  assert.equal(extension.kind, 'extension');
  assert.deepEqual(await ask(extension.transport, NPM), [ALL, undefined]);
  globalThis.sliccExtension = undefined;
  globalThis.crestNetwork = { fetch: record };
  const crest = await pickTransport();
  assert.equal(crest.kind, 'crest');
  assert.deepEqual(await ask(crest.transport, NPM), [ALL, undefined]);
});
