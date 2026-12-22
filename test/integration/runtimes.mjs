import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { packTar, unpackTar } from 'modern-tar';
import { actPackage, boot } from './bios.mjs';
import { debug, patchedKernel, sh } from './boxes.mjs';
import { placed } from './download-cache.mjs';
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
    const { name } = await manifestOf(bytes);
    releases.push(await localRelease({ tarball: bytes, ...publisher(name) }));
  }
  return releases;
}

export function largeFiles() {
  const files = new Map();
  let base = null;
  let server = null;
  const start = () => {
    server = createServer((request, response) => {
      const body = files.get(new URL(request.url, 'http://localhost').pathname);
      const cors = { 'access-control-allow-origin': '*' };
      if (!body) return response.writeHead(404, cors).end();
      response
        .writeHead(200, {
          ...cors,
          'content-type': 'application/octet-stream',
          'content-length': body.length,
        })
        .end(body);
    });
    return new Promise((done) =>
      server.listen(0, '127.0.0.1', () => {
        server.unref();
        base = `http://127.0.0.1:${server.address().port}`;
        done(base);
      })
    );
  };
  return {
    async serve(url, bytes) {
      const at = base ?? (await start());
      const path = `/${files.size}${new URL(url).pathname}`;
      files.set(path, bytes);
      return `${at}${path}`;
    },
    close: () => new Promise((done) => (server ? server.close(() => done()) : done())),
  };
}

export async function runtimeRegistry(chrome, tarballs) {
  const releases = await releasesOf(tarballs);
  const large = largeFiles();
  const registry = await fakeRegistry(chrome.cdp, releases, REMOTES, { large: large.serve });
  return { releases, registry, large };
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

export async function manifestOf(tarball) {
  const entries = await unpackTar(gunzipSync(tarball));
  const manifest = entries.find(({ header }) => header.name === 'package/package.json');
  return JSON.parse(new TextDecoder().decode(manifest.data));
}

export async function withDependencies(tarball, dependencies, fields = {}) {
  const entries = await unpackTar(gunzipSync(tarball));
  const encoder = new TextEncoder();
  const out = entries.map(({ header, data }) => {
    if (header.name !== 'package/package.json') return { header, data };
    const manifest = JSON.parse(new TextDecoder().decode(data));
    Object.assign(manifest, fields);
    manifest.dependencies = { ...manifest.dependencies, ...dependencies };
    const body = encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`);
    return { header: { ...header, size: body.byteLength }, data: body };
  });
  return gzipSync(await packTar(out));
}

const CDN = new URL('../../node_modules/.cache/slicc-harness/cdn/', import.meta.url);
const SLOW = 10 * 60 * 1000;

export async function warmed(manifests, local, names = []) {
  const { mkdir, stat } = await import('node:fs/promises');
  const { fetched } = await import(
    '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs'
  );
  const have = new Set(local.map((manifest) => manifest.name));
  const wanted = [
    ...manifests.flatMap((manifest) => Object.entries(manifest.dependencies ?? {})),
    ...names.map((name) => [name, 'latest']),
  ].filter(([name]) => !have.has(name));
  const done = [];
  for (const [name, spec] of wanted) {
    const tag = /^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(spec) ? spec : 'latest';
    const doc = JSON.parse(
      (await fetched(`https://registry.npmjs.org/${name}/${encodeURIComponent(tag)}`)).toString()
    );
    const url = new URL(doc.dist.tarball);
    const file = new URL(`./${url.host}${url.pathname}`, CDN);
    if (await stat(file).catch(() => null)) continue;
    await mkdir(new URL('./', file), { recursive: true });
    await placed(fileURLToPath(file), await fetched(url.href, { ms: SLOW }));
    done.push(`${name}@${doc.version}`);
  }
  return done;
}
