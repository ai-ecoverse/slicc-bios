import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { DB } from '../../src/sw/integrity.js';
import { NEEDS_CONNECTION, required } from '../../src/sw/offline.js';
import { files, hash, LOCK, ledger, start } from './seven-host-worker-fixture.mjs';

const KERNEL = '@ai-ecoverse/slicc-kernel';
const BASH = '@ai-ecoverse/wasm-bash';
const LOCKED = '/var/lib/slicc/pnpm-lock.yaml';
const LOG = '/var/log/slicc/integrity.log';
const MOUNTS = [
  { script: 'https://seven.sliccy.ai/sw.js', pages: ['/', '/index.html'], bios: '/' },
  { script: 'https://www.sliccy.ai/7/sw.js', pages: ['/7/', '/7/index.html', '/7'], bios: '/7/' },
];
const PINS = { [KERNEL]: '2.0.0', [BASH]: '5.0.0', pako: '2.2.0' };
const PAGE = { 'index.html': '<!doctype html>', 'start.js': 'start();' };

const pin = (name, version) => `sha512-${hash(`${name}@${version}`)}==`;

const lockOf = (pins, waiting = []) =>
  [
    "lockfileVersion: '9.0'",
    '',
    'packages:',
    '',
    ...Object.entries({ ...pins, extra: '1.0.0' }).flatMap(([name, version]) => [
      `  '${name}@${version}':`,
      `    resolution: {integrity: ${pin(name, version)}}`,
      '',
    ]),
    'snapshots:',
    '',
    ...Object.entries(pins).flatMap(([name, version]) => [`  '${name}@${version}': {}`, '']),
    '  extra@1.0.0:',
    '    dependencies:',
    '      pako: 2.2.0',
    '    optional: true',
    '',
    ...(waiting.length ? [`# waiting for a newer kernel: ${waiting.join(' ')}`, ''] : []),
  ].join('\n');

const at = (name) => `node_modules/${name}`;

async function put(source, bodies, integrity = null) {
  const entries = Object.entries(bodies).map(([name, body]) => {
    const path = `/${source}/${name}`;
    files.set(path, body);
    return { path, size: Buffer.byteLength(body), sha256: hash(body) };
  });
  await ledger.record(source, entries, integrity);
}

const install = (name, version, engines) =>
  put(
    at(name),
    { 'package.json': JSON.stringify({ name, version, engines }), 'index.js': `${name};\n` },
    pin(name, version)
  );

function forgetChanges() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction('tampered', 'readwrite');
      transaction.objectStore('tampered').clear();
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => {
        open.result.close();
        resolve();
      };
    };
  });
}

async function installed(pins = PINS) {
  files.clear();
  for (const name of [...Object.keys(PINS), 'new']) await ledger.forget(at(name));
  for (const [name, version] of Object.entries(pins)) await install(name, version);
  await put('os', PAGE);
  await forgetChanges();
  files.set(LOCKED, lockOf(pins));
  files.set(LOG, '');
}

async function worker(script) {
  const { fetchFile } = await start(script);
  const { origin } = new URL(script);
  const { fetch } = globalThis;
  return async (path, { answer, mode = 'navigate' } = {}) => {
    globalThis.fetch = async () => {
      if (answer) return answer;
      throw new TypeError('Failed to fetch');
    };
    try {
      const request = { url: `${origin}${path}`, method: 'GET', mode, destination: 'document' };
      const response = await fetchFile(path, { request });
      return {
        status: response.status,
        to: response.headers.get('location'),
        body: await response.text(),
      };
    } finally {
      globalThis.fetch = fetch;
    }
  };
}

const message = { status: 503, to: null, body: NEEDS_CONNECTION };

for (const { script, pages, bios } of MOUNTS) {
  const { origin } = new URL(script);

  test(`${origin}${bios}: when the network fails, the BIOS page opens the installed version unless a failed /os/ page sent it there, and an answer from the server passes as it is`, async () => {
    await installed();
    const open = await worker(script);
    for (const page of pages)
      assert.deepEqual(await open(page), { status: 302, to: `${origin}/os/`, body: '' }, page);
    assert.deepEqual(await open(`${bios}?restore`), message, 'an /os/ page that failed sent it');
    for (const status of [200, 404, 502]) {
      const answer = new Response('from the server', { status });
      const seen = await open(bios, { answer });
      assert.deepEqual(seen, { status, to: null, body: 'from the server' });
    }
    const fetched = await open(bios, { mode: 'cors' });
    assert.equal(fetched.status, 502);
    assert.equal((await open(`${bios}bios.js`)).status, 502);
  });

  test(`${origin}${bios}: with a changed /os/ page and no network, /os/ and the BIOS page both end on the message`, async () => {
    await installed();
    await ledger.bump('os');
    const open = await worker(script);
    files.set('/os/index.html', '<!doctype htm1>');
    assert.deepEqual(await open(bios), message);
    const refused = await open('/os/');
    assert.deepEqual(refused, { status: 302, to: `${origin}${bios}?restore`, body: '' });
    assert.deepEqual(await open(`${bios}?restore`), message);
    files.set('/os/index.html', PAGE['index.html']);
    assert.deepEqual(await open(bios), message, 'the BIOS has not restored it yet');
  });

  test(`${origin}${bios}: a running /os/ page whose code changed goes to the BIOS as a repair, so without a network it ends on the message`, async () => {
    await installed();
    await ledger.bump('os');
    const open = await worker(script);
    const visits = [];
    const client = { url: `${origin}/os/#keep=1`, navigate: async (url) => void visits.push(url) };
    globalThis.self.clients.matchAll = async () => [client];
    files.set('/os/start.js', 'other();');
    assert.equal((await open('/os/start.js', { mode: 'cors' })).status, 500);
    assert.deepEqual(visits, [`${origin}${bios}?restore#keep=1`]);
    assert.deepEqual(await open(`${bios}?restore`), message);
  });
}

test('the BIOS page says SLICC needs a connection when the network fails and the installed set isn’t complete', async (t) => {
  const open = await worker(MOUNTS[0].script);
  const says = async (what, change) =>
    t.test(what, async () => {
      await installed();
      assert.equal((await open('/')).status, 302);
      await change();
      assert.deepEqual(await open('/'), message);
    });
  await says('nothing is installed', () => files.clear());
  await says('no install ever finished', () => files.delete(LOCKED));
  await says('a package is missing', () => files.delete(`/${at('pako')}/index.js`));
  await says('a package was never recorded', () => ledger.forget(at('pako')));
  await says('a package is written halfway', () => files.set(`/${at(BASH)}/index.js`, 'half'));
  await says('an update replaced one package and stopped', () => install(BASH, '6.0.0'));
  await says('an update recorded its lockfile, but not a package', () =>
    files.set(LOCKED, lockOf({ ...PINS, new: '1.0.0' }))
  );
  await says('a file of the page changed', () => files.set('/os/start.js', 'other();'));
  await says('a file of the page is missing', () => files.delete('/os/start.js'));
  await says('the page itself isn’t installed', () => put('os', { 'start.js': 'start();' }));
  await says('SLICC has seen a file change', () => ledger.tamper(`/${at('pako')}/index.js`));
});

test('with no network, a package an update kept back until the kernel restarts still counts as installed if the new kernel accepts it', async () => {
  const open = await worker(MOUNTS[0].script);
  const next = { ...PINS, [BASH]: '6.0.0' };
  for (const [range, waiting, status] of [
    [undefined, [at(BASH)], 302],
    ['>=1.0.0', [at(BASH)], 302],
    ['<2.0.0', [at(BASH)], 503],
    ['>=1.0.0', [], 503],
    ['>=1.0.0', [at('pako')], 503],
  ]) {
    await installed();
    await install(BASH, '5.0.0', range && { 'slicc-kernel': range });
    files.set(LOCKED, lockOf(next, waiting));
    assert.equal((await open('/')).status, status, `${range}, waiting ${waiting}`);
  }
});

test('the packages a start without a network needs are the ones the BIOS installs from the shipped lockfiles', async () => {
  const url = new URL('../../src/packages/pnpm-lock.yaml', import.meta.url);
  const found = [...required(await readFile(url, 'utf8'))].flatMap(([name, pins]) =>
    pins.map(({ version, integrity }) => `${at(name)} ${version} ${integrity}`)
  );
  const wanted = Object.entries(LOCK.packages)
    .filter(
      ([path, { resolved, os, cpu, optional }]) => path && resolved && !os && !cpu && !optional
    )
    .map(([path, { version, integrity }]) => `${path} ${version} ${integrity}`);
  assert.deepEqual(found.sort(), wanted.sort());
});
