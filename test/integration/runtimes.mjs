import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { packTar } from 'modern-tar';
import { actPackage, boot } from './bios.mjs';
import { debug, patchedKernel, sh } from './boxes.mjs';
import { fakeRegistry, localRelease, REMOTES } from './fake-npm.mjs';

export { actPackage, sh };

const HOMESCOOP = 'https://github.com/ai-ecoverse/homescoop';
const OWN = new Set(['slicc-runtime', 'slicc-linux', 'slicc-windows', 'slicc-darwin']);

export async function pack(files) {
  const encoder = new TextEncoder();
  const entries = Object.entries(files).map(([name, body]) => {
    const data = typeof body === 'string' ? encoder.encode(body) : body;
    return { header: { name: `package/${name}`, size: data.byteLength, mode: 0o644 }, data };
  });
  return gzipSync(await packTar(entries));
}

export function publisher(name) {
  const short = name.replace(/^@ai-ecoverse\//, '');
  return OWN.has(short)
    ? {
        repository: `https://github.com/ai-ecoverse/${short}`,
        workflow: '.github/workflows/ci.yml',
      }
    : { repository: HOMESCOOP, workflow: '.github/workflows/ladder-build.yml' };
}

export async function releasesOf(tarballs) {
  const releases = [];
  for (const tarball of tarballs) {
    const bytes = typeof tarball === 'string' ? await readFile(tarball) : tarball;
    const probe = await localRelease({ tarball: bytes, ...publisher('x') });
    releases.push(await localRelease({ tarball: bytes, ...publisher(probe.name) }));
  }
  return releases;
}

export async function runtimeRegistry(chrome, tarballs) {
  const releases = await releasesOf(tarballs);
  const registry = await fakeRegistry(chrome.cdp, releases, REMOTES);
  return { releases, registry };
}

export async function catalogOf(chrome, names) {
  const shipped = JSON.parse(
    await readFile(new URL('../../src/packages/optional/catalog.json', import.meta.url), 'utf8')
  );
  const picked = Object.fromEntries(names.map((name) => [name, shipped[name]]));
  chrome.overrides.set('/packages/optional/catalog.json', JSON.stringify(picked));
  return picked;
}

export async function seven(chrome, t) {
  const page = await chrome.page(t);
  await page.init(debug);
  await patchedKernel(chrome);
  await boot(page);
  return page;
}

export function runtimesStatus(page) {
  return page.evaluate(() => globalThis.sliccRuntimes.status());
}

export function row(page, id) {
  return page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === id) ?? null,
    id
  );
}

export async function withDependencies(tarball, dependencies) {
  const { gunzipSync } = await import('node:zlib');
  const { unpackTar } = await import('modern-tar');
  const entries = await unpackTar(gunzipSync(tarball));
  const encoder = new TextEncoder();
  const out = entries.map(({ header, data }) => {
    if (header.name !== 'package/package.json') return { header, data };
    const manifest = JSON.parse(new TextDecoder().decode(data));
    manifest.dependencies = { ...manifest.dependencies, ...dependencies };
    const body = encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`);
    return { header: { ...header, size: body.byteLength }, data: body };
  });
  return gzipSync(await packTar(out));
}
