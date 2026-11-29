import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { kidoAssets, kidoCache } from './kido-assets.mjs';

export const CURL = {
  version: '8.23.0-1',
  tarball:
    'https://github.com/stunnel/static-curl/releases/download/8.23.0-1/curl-macos-arm64-8.23.0-1.tar.xz',
  tarballSha256: 'dea0ecfa234f1c79f1473e19b73769a25ce517644cd1908eec7d530c419886d2',
  sha256: '86a92973fb5fab66f6ec3a9139c58459b56a030d0ff25e015665a83199c7beb2',
  bytes: 10827064,
};

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function curlMacos() {
  const path = join(kidoCache, 'curl-macos');
  const have = await stat(path).catch(() => null);
  if (have?.size === CURL.bytes && sha(await readFile(path)) === CURL.sha256) return path;
  const response = await fetch(CURL.tarball, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error(`${response.status} ${CURL.tarball}`);
  const tarball = Buffer.from(await response.arrayBuffer());
  if (sha(tarball) !== CURL.tarballSha256) throw new Error(`${CURL.tarball} is ${sha(tarball)}`);
  const scratch = await mkdtemp(join(kidoCache, 'curl-'));
  try {
    await writeFile(join(scratch, 'curl.tar.xz'), tarball);
    await promisify(execFile)('tar', ['xf', 'curl.tar.xz', 'curl'], { cwd: scratch });
    const binary = await readFile(join(scratch, 'curl'));
    if (sha(binary) !== CURL.sha256) throw new Error(`curl-macos is ${sha(binary)}`);
    await mkdir(kidoCache, { recursive: true });
    await rename(join(scratch, 'curl'), path);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return path;
}

export async function darwinAssets() {
  const kido = await kidoAssets();
  const path = await curlMacos();
  return {
    file: 'curl-macos',
    path,
    bytes: CURL.bytes,
    sha256: CURL.sha256,
    roots: [['/opt/darwin/', kido.root]],
    images: [],
    kido,
  };
}
