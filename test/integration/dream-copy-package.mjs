import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const VERSION = '10.17.99';
const NAME = '@ai-ecoverse/slicc-agent';
const REGISTRY = `https://registry.npmjs.org/${NAME}`;
const TARBALL = `${REGISTRY}/-/slicc-agent-${VERSION}.tgz`;
const bytes = readFileSync(
  new URL(`fixtures/copy-7276229/slicc-agent-${VERSION}.tgz`, import.meta.url)
);
const digest = (name, format) => createHash(name).update(bytes).digest(format);
assert.equal(
  digest('sha256', 'hex'),
  'b3d50a63f957eb494d2942fc62e796545e1666f4e9925792738ed12b1d32c777'
);
const integrity = `sha512-${digest('sha512', 'base64')}`;
const project = (file) =>
  readFileSync(new URL(`../../src/packages/agent/${file}`, import.meta.url), 'utf8');
const manifest = JSON.parse(project('package.json'));
const base = manifest.dependencies[NAME];
manifest.dependencies[NAME] = VERSION;
const was = JSON.parse(project('package-lock.json')).packages[`node_modules/${NAME}`].integrity;

export function usePack(chrome) {
  assert.ok(project('pnpm-lock.yaml').includes(was));
  chrome.overrides.set('/packages/agent/package.json', JSON.stringify(manifest));
  chrome.overrides.set(
    '/packages/agent/pnpm-lock.yaml',
    project('pnpm-lock.yaml').replaceAll(base, VERSION).replace(was, integrity)
  );
}

export const packFetch =
  (send) =>
  async (request, ...options) => {
    const url = decodeURIComponent(String(request?.url ?? request));
    if (url === TARBALL) return new Response(bytes);
    const tag = (doc) => ({
      ...doc,
      version: VERSION,
      _id: `${NAME}@${VERSION}`,
      dist: { tarball: TARBALL, integrity, shasum: digest('sha1', 'hex') },
    });
    if (url === `${REGISTRY}/${VERSION}`)
      return Response.json(tag(await (await send(`${REGISTRY}/${base}`, ...options)).json()));
    if (url !== REGISTRY) return send(request, ...options);
    const doc = await (await send(request, ...options)).json();
    doc.versions[VERSION] = tag(doc.versions[base]);
    doc.time[VERSION] = doc.time[base];
    return Response.json(doc);
  };
