import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { packTar, unpackTar } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { type } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/server.mjs';

export const REMOTES = ['https://cdn.jsdelivr.net/', 'https://registry.npmjs.org/'];
const REGISTRY = 'https://registry.npmjs.org/';
const SLSA = 'https://slsa.dev/provenance/v1';
const LARGE = 32 * 1024 * 1024;

async function repack(tarball, version, dependencies) {
  const entries = await unpackTar(gunzipSync(tarball));
  const encoder = new TextEncoder();
  const out = entries.map(({ header, data }) => {
    if (header.name !== 'package/package.json') return { header, data };
    const manifest = JSON.parse(new TextDecoder().decode(data));
    const deps = { ...manifest.dependencies, ...dependencies };
    const body = encoder.encode(
      `${JSON.stringify({ ...manifest, version, dependencies: deps }, null, 2)}\n`
    );
    return { header: { ...header, size: body.byteLength }, data: body };
  });
  return gzipSync(await packTar(out));
}

const short = (name) => name.split('/').pop();

export async function fakeRelease({ name, from, version, repository, dependencies = {} }) {
  const base = `${REGISTRY}${name}`;
  const tarball = await repack(
    await download(`${base}/-/${short(name)}-${from}.tgz`),
    version,
    dependencies
  );
  const sha512 = createHash('sha512').update(tarball).digest();
  const integrity = `sha512-${sha512.toString('base64')}`;
  const url = `${REGISTRY}-/npm/v1/attestations/${name.replace('/', '%2f')}@${version}`;
  const release = {
    name,
    version,
    integrity,
    provenance: true,
    repository,
    workflow: { ref: 'refs/heads/main', path: '.github/workflows/ci.yml' },
  };
  const packument = async () => {
    const real = JSON.parse((await download(base)).toString());
    const doc = structuredClone(real.versions[from]);
    doc.version = version;
    doc.dependencies = { ...doc.dependencies, ...dependencies };
    doc._id = `${name}@${version}`;
    doc.dist = {
      ...doc.dist,
      tarball: `${base}/-/${short(name)}-${version}.tgz`,
      integrity,
      shasum: createHash('sha1').update(tarball).digest('hex'),
      attestations: release.provenance ? { url, provenance: { predicateType: SLSA } } : undefined,
    };
    delete doc.dist.signatures;
    return { real, doc };
  };
  const statement = () => ({
    _type: 'https://in-toto.io/Statement/v1',
    subject: [
      {
        name: `pkg:npm/${name.replace('@', '%40')}@${version}`,
        digest: { sha512: sha512.toString('hex') },
      },
    ],
    predicateType: SLSA,
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: { ...release.workflow, repository: release.repository },
        },
      },
    },
  });
  release.serve = async (address) => {
    const { pathname } = new URL(address);
    const path = decodeURIComponent(pathname);
    if (path === `/${name}`) {
      const { real, doc } = await packument();
      return JSON.stringify({
        ...real,
        'dist-tags': { ...real['dist-tags'], latest: version },
        versions: { ...real.versions, [version]: doc },
        time: { ...real.time, [version]: real.time?.[from] ?? new Date(0).toISOString() },
      });
    }
    if (path === `/${name}/latest` || path === `/${name}/${version}`)
      return JSON.stringify((await packument()).doc);
    if (path === `/${name}/-/${short(name)}-${version}.tgz`) return tarball;
    if (release.provenance && path === `/-/npm/v1/attestations/${name}@${version}`) {
      const payload = Buffer.from(JSON.stringify(statement())).toString('base64');
      return JSON.stringify({
        attestations: [
          {
            predicateType: SLSA,
            bundle: { dsseEnvelope: { payload, payloadType: 'application/vnd.in-toto+json' } },
          },
        ],
      });
    }
    return null;
  };
  return release;
}

export async function localRelease({ tarball, repository, workflow }) {
  const entries = await unpackTar(gunzipSync(tarball));
  const packed = entries.find(({ header }) => header.name === 'package/package.json');
  const manifest = JSON.parse(new TextDecoder().decode(packed.data));
  const { name, version } = manifest;
  const base = `${REGISTRY}${name}`;
  const sha512 = createHash('sha512').update(tarball).digest();
  const integrity = `sha512-${sha512.toString('base64')}`;
  const url = `${REGISTRY}-/npm/v1/attestations/${name.replace('/', '%2f')}@${version}`;
  const doc = {
    ...manifest,
    _id: `${name}@${version}`,
    dist: {
      tarball: `${base}/-/${short(name)}-${version}.tgz`,
      integrity,
      shasum: createHash('sha1').update(tarball).digest('hex'),
      attestations: { url, provenance: { predicateType: SLSA } },
    },
  };
  const statement = {
    _type: 'https://in-toto.io/Statement/v1',
    subject: [
      {
        name: `pkg:npm/${name.replace('@', '%40')}@${version}`,
        digest: { sha512: sha512.toString('hex') },
      },
    ],
    predicateType: SLSA,
    predicate: {
      buildDefinition: {
        externalParameters: { workflow: { ref: 'refs/heads/main', path: workflow, repository } },
      },
    },
  };
  const at = new Date(0).toISOString();
  const serve = async (address) => {
    const { hostname, pathname } = new URL(address);
    if (hostname !== 'registry.npmjs.org') return null;
    const path = decodeURIComponent(pathname);
    if (path === `/${name}`)
      return JSON.stringify({
        name,
        'dist-tags': { latest: version },
        versions: { [version]: doc },
        time: { created: at, modified: at, [version]: at },
      });
    if (path === `/${name}/latest` || path === `/${name}/${version}`) return JSON.stringify(doc);
    if (path === `/${name}/-/${short(name)}-${version}.tgz`) return tarball;
    if (path === `/-/npm/v1/attestations/${name}@${version}`) {
      const payload = Buffer.from(JSON.stringify(statement)).toString('base64');
      return JSON.stringify({
        attestations: [
          {
            predicateType: SLSA,
            bundle: { dsseEnvelope: { payload, payloadType: 'application/vnd.in-toto+json' } },
          },
        ],
      });
    }
    return null;
  };
  return { name, version, integrity, serve };
}

export async function fakeRegistry(cdp, releases, remotes = REMOTES, { large = null } = {}) {
  const asked = [];
  cdp.on(async ({ method, params }) => {
    if (method !== 'Fetch.requestPaused') return;
    const { requestId, request } = params;
    let body = null;
    for (const release of releases) body ??= await release.serve(request.url).catch(() => null);
    if (body !== null) asked.push(request.url);
    body ??= await download(request.url).catch(() => null);
    if (body === null || body === false)
      return cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
    const { status = 200, body: answer = body, headers = [] } = body.status ? body : {};
    const bytes = Buffer.from(answer);
    if (large && bytes.length > LARGE)
      return cdp
        .send('Fetch.continueRequest', { requestId, url: await large(request.url, bytes) })
        .catch(() => {});
    const json = typeof answer === 'string';
    await cdp
      .send('Fetch.fulfillRequest', {
        requestId,
        responseCode: status,
        responseHeaders: [
          { name: 'access-control-allow-origin', value: '*' },
          {
            name: 'content-type',
            value: json ? 'application/json' : type(new URL(request.url).pathname),
          },
          { name: 'content-length', value: String(bytes.length) },
          ...headers.map(([name, value]) => ({ name, value })),
        ],
        body: bytes.toString('base64'),
      })
      .catch(() => {});
  });
  await cdp.send('Fetch.enable', {
    patterns: remotes.map((remote) => ({ urlPattern: `${remote}*` })),
  });
  return { asked };
}
