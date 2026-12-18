import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { argv } from 'node:process';
import { pathToFileURL } from 'node:url';
import { retried } from './polyglot-binaries.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
const SLSA = 'https://slsa.dev/provenance/v1';
const CACHE = new URL('../../node_modules/.cache/polyglot/npm/', import.meta.url);
const PERSONAL = new Set(['_npmUser', 'maintainers', 'author', 'contributors']);
export const RECORD = new URL('fixtures/polyglot/npm.json', import.meta.url);
export const ROWS = [
  '@ai-ecoverse/slicc-linux',
  '@ai-ecoverse/slicc-alpine',
  '@ai-ecoverse/slicc-debian',
  '@ai-ecoverse/slicc-box64',
  '@ai-ecoverse/slicc-windows',
  '@ai-ecoverse/wine64-fs',
  '@ai-ecoverse/slicc-darwin',
];
const ROOTS = [...ROWS, 'unkernel'];

const sha512 = (bytes) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
const json = async (url) => JSON.parse((await retried(url)).toString());

function recordedRelease(name, { time, doc, attestation }) {
  const { version } = doc;
  const { pathname } = new URL(doc.dist.tarball);
  const tarball = decodeURIComponent(pathname);
  const file = new URL(pathname.split('/').at(-1), CACHE);
  const packument = JSON.stringify({
    name,
    'dist-tags': { latest: version },
    versions: { [version]: doc },
    time: { created: time, modified: time, [version]: time },
  });
  const fetchOnce = async () => {
    const cached = await readFile(file).catch(() => null);
    if (cached && sha512(cached) === doc.dist.integrity) return cached;
    const body = await retried(doc.dist.tarball);
    if (sha512(body) !== doc.dist.integrity)
      throw new Error(`polyglot: ${doc.dist.tarball} isn't the recorded ${doc.dist.integrity}`);
    await mkdir(CACHE, { recursive: true });
    await writeFile(file, body);
    return body;
  };
  let pending = null;
  const bytes = () => {
    pending ??= fetchOnce();
    pending.catch(() => {
      pending = null;
    });
    return pending;
  };
  const serve = async (address) => {
    const url = new URL(address);
    if (url.hostname !== 'registry.npmjs.org') return null;
    const path = decodeURIComponent(url.pathname);
    if (path === `/${name}`) return packument;
    if (path === `/${name}/latest` || path === `/${name}/${version}`) return JSON.stringify(doc);
    if (path === tarball) return bytes();
    if (attestation && path === `/-/npm/v1/attestations/${name}@${version}`)
      return JSON.stringify({ attestations: [attestation] });
    return null;
  };
  return { name, version, integrity: doc.dist.integrity, bytes, serve };
}

export async function recordedReleases(file = RECORD) {
  const { packages } = JSON.parse(await readFile(file, 'utf8'));
  return Object.entries(packages).map(([name, entry]) => recordedRelease(name, entry));
}

async function record() {
  const packages = {};
  const add = async (name, wanted) => {
    if (packages[name]) return;
    const packument = await json(`${REGISTRY}${name}`);
    const version = wanted ?? packument['dist-tags'].latest;
    const found = packument.versions[version];
    if (!found) throw new Error(`${name}@${version} is not a version on npm`);
    const doc = Object.fromEntries(Object.entries(found).filter(([key]) => !PERSONAL.has(key)));
    const signed =
      doc.dist.attestations &&
      (await json(doc.dist.attestations.url)).attestations.find(
        (one) => one.predicateType === SLSA
      );
    const { mediaType, dsseEnvelope } = signed?.bundle ?? {};
    packages[name] = {
      time: packument.time[version],
      doc,
      ...(signed
        ? { attestation: { predicateType: SLSA, bundle: { mediaType, dsseEnvelope } } }
        : {}),
    };
    for (const [dep, at] of Object.entries(doc.dependencies ?? {})) await add(dep, at);
  };
  for (const name of ROOTS) await add(name);
  const recorded = new Date().toISOString().slice(0, 10);
  await writeFile(RECORD, `${JSON.stringify({ recorded, packages }, null, 2)}\n`);
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href && argv.includes('--record'))
  await record();
