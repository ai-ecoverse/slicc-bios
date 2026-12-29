import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexedDB } from 'fake-indexeddb';
import { createNetwork } from '../../src/seed/network.js';
import { pickTransport } from '../../src/seed/transport.js';

const TARGET = 'https://cors-free.example.test/data';

function bridge(t, { extension, fails } = {}) {
  const old = {
    indexedDB: globalThis.indexedDB,
    crest: globalThis.crestNetwork,
    extension: globalThis.sliccExtension,
    fetch: globalThis.fetch,
  };
  const sent = [];
  let native = 0;
  globalThis.indexedDB = indexedDB;
  globalThis.fetch = async () => {
    native += 1;
    throw new TypeError('the page fetch was used');
  };
  globalThis.crestNetwork = Object.freeze({
    fetch: async (url, init) => {
      sent.push({ url, init });
      if (fails) throw new TypeError('Sliccy Browser: this page may not reach other sites');
      return new Response(init.redirect === 'manual' ? null : 'through crest', {
        status: init.redirect === 'manual' ? 302 : 200,
        headers: init.redirect === 'manual' ? { location: '/next' } : { 'x-crest': 'yes' },
      });
    },
  });
  if (extension) globalThis.sliccExtension = extension;
  t.after(() => {
    globalThis.indexedDB = old.indexedDB;
    globalThis.crestNetwork = old.crest;
    globalThis.sliccExtension = old.extension;
    globalThis.fetch = old.fetch;
  });
  return { sent, native: () => native };
}

const request = (extra = {}) => ({
  url: TARGET,
  method: 'GET',
  headers: [['cookie', 'session=example']],
  signal: new AbortController().signal,
  ...extra,
});

const text = async (response) => {
  const decoder = new TextDecoder();
  let out = '';
  for await (const chunk of response.body) out += decoder.decode(chunk, { stream: true });
  return out;
};

test("in Sliccy Browser, seven reaches every site through crestNetwork, past CORS and with the headers a page can't send, instead of the page's own fetch", async (t) => {
  const crest = bridge(t);
  const choice = await pickTransport();
  assert.equal(choice.kind, 'crest');
  assert.equal(choice.transport.traits.crossOrigin, 'any');
  const network = createNetwork(choice);
  assert.deepEqual(
    (({ route, health, detail }) => ({ route, health, detail }))(network.port.status()),
    { route: 'crest', health: 'ok', detail: null }
  );
  const response = await network.transport.fetch(request());
  assert.equal(response.status, 200);
  assert.equal(await text(response), 'through crest');
  assert.ok(response.headers.some(([name, value]) => name === 'x-crest' && value === 'yes'));
  assert.equal(crest.sent.length, 1);
  assert.equal(crest.sent[0].url, TARGET);
  assert.equal(crest.sent[0].init.redirect, 'follow');
  assert.equal(new Headers(crest.sent[0].init.headers).get('cookie'), 'session=example');
  assert.equal(crest.native(), 0);
});

test('credentialed requests go through Sliccy Browser one redirect at a time, only while that bridge is the one on the page', async (t) => {
  const crest = bridge(t);
  const choice = await pickTransport();
  assert.equal(choice.credentialed.active(), true);
  const response = await choice.credentialed.fetch(request({ redirect: 'manual' }));
  assert.equal(response.status, 302);
  assert.equal(crest.sent.at(-1).init.redirect, 'manual');
  globalThis.crestNetwork = Object.freeze({ fetch: async () => new Response('other') });
  assert.equal(choice.credentialed.active(), false);
  assert.equal(crest.native(), 0);
});

test('when Sliccy Browser refuses or stops answering, the network turns red and says where to look', async (t) => {
  bridge(t, { fails: true });
  const network = createNetwork(await pickTransport());
  await assert.rejects(network.transport.fetch(request()));
  const status = network.port.status();
  assert.equal(status.route, 'crest');
  assert.equal(status.health, 'failing');
  assert.match(
    status.detail,
    /^Sliccy Browser stopped answering: check that Let allowed websites reach any site is on/
  );
  assert.equal(status.failures[0].url, TARGET);
});

test('slicc-extension stays the route when Sliccy Browser offers its bridge too', async (t) => {
  const crest = bridge(t, {
    extension: { version: '7.11.0', fetch: async () => new Response('through the extension') },
  });
  const choice = await pickTransport();
  assert.equal(choice.kind, 'extension');
  const response = await choice.transport.fetch(request());
  assert.equal(await text(response), 'through the extension');
  assert.equal(crest.sent.length, 0);
});

test("behind a Tailscale exit node, the Network panel says this computer's own services still go through Sliccy Browser", async (t) => {
  bridge(t);
  const tailnet = { status: () => ({ state: 'running', exitNode: 'exit' }), on: () => {} };
  const status = createNetwork(await pickTransport(), { tailnet }).port.status();
  assert.equal(status.route, 'tailnet');
  assert.equal(status.detail, "This computer's own services still go through Sliccy Browser.");
});
