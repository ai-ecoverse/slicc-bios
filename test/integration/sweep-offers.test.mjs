import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { LIVE_EXCEPTIONS } from '../../src/seed/packages.js';
import { fetcherOf, npmOf, offered } from './catalog.mjs';
import { fakeCatalog } from './fake-catalog.mjs';
import { atOffers, snapshot } from './sweep-offers.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
const SLSA = 'https://slsa.dev/provenance/v1';
const CDP = '@ai-ecoverse/slicc-cdp';
const OLD = '9.0.0';
const NEW = '9.1.0';
const sources = JSON.parse(
  await readFile(new URL('../../src/packages/optional/sources.json', import.meta.url), 'utf8')
);

function release(version) {
  const sha512 = createHash('sha512').update(`tarball of ${CDP}@${version}`).digest();
  const url = `${REGISTRY}-/npm/v1/attestations/${CDP.replace('/', '%2f')}@${version}`;
  const doc = {
    name: CDP,
    version,
    dist: {
      tarball: `${REGISTRY}${CDP}/-/slicc-cdp-${version}.tgz`,
      integrity: `sha512-${sha512.toString('base64')}`,
      attestations: { url, provenance: { predicateType: SLSA } },
    },
  };
  const workflow = {
    repository: `https://github.com/${sources[CDP].repo}`,
    path: sources[CDP].workflow[0],
    ref: 'refs/heads/main',
  };
  const statement = {
    _type: 'https://in-toto.io/Statement/v1',
    subject: [
      {
        name: `pkg:npm/${CDP.replace('@', '%40')}@${version}`,
        digest: { sha512: sha512.toString('hex') },
      },
    ],
    predicateType: SLSA,
    predicate: { buildDefinition: { externalParameters: { workflow } } },
  };
  const payload = Buffer.from(JSON.stringify(statement)).toString('base64');
  const proof = { attestations: [{ predicateType: SLSA, bundle: { dsseEnvelope: { payload } } }] };
  return { version, doc, url, proof };
}

function npmWith(proven) {
  const releases = [OLD, NEW].map(release);
  const versions = Object.fromEntries(releases.map((one) => [one.version, one.doc]));
  const answers = new Map([
    [LIVE_EXCEPTIONS, { schema: 1, entries: [] }],
    [`${REGISTRY}${CDP}/latest`, versions[NEW]],
    [`${REGISTRY}${CDP}`, { name: CDP, 'dist-tags': { latest: NEW }, versions }],
    ...releases.map((one) => [`${REGISTRY}${CDP}/${one.version}`, one.doc]),
  ]);
  return async (url) => {
    const signed = releases.find((one) => one.url === url);
    const body = signed ? proven.has(signed.version) && signed.proof : answers.get(url);
    if (!body) throw new Error(`404 ${url}`);
    return Buffer.from(JSON.stringify(body));
  };
}

function devtools() {
  const listeners = [];
  const answers = new Map();
  let next = 0;
  return {
    on: (listener) => listeners.push(listener),
    send: async (method, params) => {
      if (method !== 'Fetch.enable') answers.set(params.requestId, { method, ...params });
    },
    async fetch(url) {
      const params = { requestId: String(next++), request: { url } };
      await Promise.all(listeners.map((one) => one({ method: 'Fetch.requestPaused', params })));
      const answer = answers.get(params.requestId);
      assert.ok(answer, `the fake catalog left ${url} unanswered`);
      if (answer.method !== 'Fetch.fulfillRequest')
        throw new TypeError(`the fake catalog failed ${url}: ${answer.errorReason}`);
      const ok = answer.responseCode === 200;
      return new Response(ok ? Buffer.from(answer.body, 'base64') : null, {
        status: answer.responseCode,
      });
    },
  };
}

const offerOf = async (fetch) => (await npmOf(fetch)).npm.offer({ package: CDP });

async function installing(download) {
  const browser = devtools();
  const upstream = [];
  const registry = await fakeCatalog(browser, (url) => {
    upstream.push(url);
    return download(url);
  });
  return { browser, upstream, registry };
}

test('a provenance npm publishes between the sweep’s lookup and the install leaves both at the older verified release, which a lookup after the install no longer offers', async () => {
  const proven = new Set([OLD]);
  const download = npmWith(proven);
  const looked = snapshot(fetcherOf(download));
  const offer = await offerOf(looked.fetch);
  assert.equal(offer.version, OLD, `the sweep's lookup: ${JSON.stringify(offer)}`);
  assert.equal(offer.newer?.version, NEW, `the sweep's lookup: ${JSON.stringify(offer)}`);
  assert.match(offer.newer.reason, /no record of where it was built/);
  const base = [{ name: CDP, version: await offered(CDP, looked.fetch) }];
  const { browser, upstream, registry } = await installing(download);
  assert.deepEqual(await looked.serve(registry), [release(NEW).url]);
  proven.add(NEW);
  const install = await offerOf(browser.fetch);
  assert.deepEqual(upstream, [], 'the install reached npm past what the sweep saw');
  assert.deepEqual(install.newer, offer.newer, `the install: ${JSON.stringify(install)}`);
  atOffers(base, { [CDP]: { version: install.version, commands: [] } });
  const later = [{ name: CDP, version: await offered(CDP, fetcherOf(download)) }];
  assert.throws(() => atOffers(later, { [CDP]: { version: install.version, commands: [] } }), {
    actual: OLD,
    expected: NEW,
  });
});

test('against an offer that holds still, the sweep and the install both take the newest verified release, and an install of the older one fails the sweep', async () => {
  const download = npmWith(new Set([OLD, NEW]));
  const looked = snapshot(fetcherOf(download));
  const base = [{ name: CDP, version: await offered(CDP, looked.fetch) }];
  const { browser, upstream, registry } = await installing(download);
  assert.deepEqual(await looked.serve(registry), []);
  const install = await offerOf(browser.fetch);
  assert.deepEqual(
    [base[0].version, install.version, install.newer, upstream],
    [NEW, NEW, undefined, []]
  );
  atOffers(base, { [CDP]: { version: install.version, commands: [] } });
  assert.throws(() => atOffers(base, { [CDP]: { version: OLD, commands: [] } }), {
    actual: OLD,
    expected: NEW,
  });
});
