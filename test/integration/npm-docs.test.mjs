import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { browser } from './browser-free.mjs';
import { withoutDeprecations } from './npm-docs.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
const OLD = { version: '1.0.0', dist: { integrity: 'sha512-old' } };
const NEW = { version: '1.1.0', dist: { integrity: 'sha512-new' } };
const why = { deprecated: 'Please update.' };
const versions = (extra) => ({ '1.0.0': { ...OLD, ...extra }, '1.1.0': NEW });
const DOCS = {
  '@ai-ecoverse%2Fdemo': { name: '@ai-ecoverse/demo', versions: versions(why) },
  '@ai-ecoverse/demo/1.0.0': { ...OLD, ...why },
  '@ai-ecoverse/demo/latest': NEW,
};
const TARBALL = `${REGISTRY}@ai-ecoverse/demo/-/demo-1.0.0.tgz`;
const bytes = Uint8Array.from([31, 139, 0, 255]);
const encoded = { 'content-encoding': 'gzip', 'content-length': '7', etag: '"one"' };

const npm = withoutDeprecations(async (url) => {
  if (url === TARBALL) return new Response(bytes);
  const doc = DOCS[url.slice(REGISTRY.length)];
  if (!url.startsWith(REGISTRY)) return Response.json(why);
  return doc ? Response.json(doc, { headers: encoded }) : Response.json(why, { status: 404 });
});
const asked = async (path) => (await npm(`${REGISTRY}${path}`)).json();

test('a test’s browser gets npm’s documents without what npm calls deprecated today, and everything else as npm sent it', async () => {
  assert.deepEqual(await asked('@ai-ecoverse%2Fdemo'), {
    name: '@ai-ecoverse/demo',
    versions: versions(),
  });
  assert.deepEqual(await asked('@ai-ecoverse/demo/1.0.0'), OLD);
  assert.deepEqual(await asked('@ai-ecoverse/demo/latest'), NEW);
  const { headers } = await npm(`${REGISTRY}@ai-ecoverse/demo/1.0.0`);
  assert.deepEqual(
    ['content-encoding', 'content-length', 'etag'].map((name) => headers.get(name)),
    [null, null, '"one"']
  );
  assert.deepEqual(await (await npm(TARBALL)).bytes(), bytes);
  assert.deepEqual(await (await npm('https://example.test/')).json(), why);
  assert.equal((await npm(`${REGISTRY}@ai-ecoverse/none`)).status, 404);
});

test('the pin check asks npm itself, so a deprecated pin still fails it', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  assert.equal(browser(root, 'test/integration/pins.test.mjs'), undefined);
});
