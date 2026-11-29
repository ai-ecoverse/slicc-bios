import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const cacheRoot = fileURLToPath(new URL('../../node_modules/.cache/', import.meta.url));

export const UNKERNEL_RELEASE = 'v0.2.0-261127-3b71fa5';
export const ALPINE = {
  url: `https://github.com/pithings/unkernel/releases/download/${UNKERNEL_RELEASE}/alpine.erofs`,
  bytes: 4046848,
  sha256: '2b4d5ce3a4eaec57d772bce26d15647b1fd9fd48d52eeb2563b3a1bd66735115',
  path: `unkernel/${UNKERNEL_RELEASE}/alpine.erofs`,
};

export const STATIC_CURL = '8.23.0-1';
export const CURL_LINUX = {
  url: `https://github.com/stunnel/static-curl/releases/download/${STATIC_CURL}/curl-linux-aarch64-musl-${STATIC_CURL}.tar.xz`,
  bytes: 4333584,
  sha256: 'e20f26e5b87c1883608f286f86bdabf39d3b8556e8a8e75dfe205e14bd206199',
  member: 'curl',
  path: 'linux/curl-linux',
};

async function have(path, bytes) {
  const info = await stat(path).catch(() => null);
  return Boolean(info?.isFile() && (bytes === undefined || info.size === bytes));
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function download({ url, bytes, sha256: want }, path) {
  if (await have(path, bytes)) return readFile(path);
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
      if (!response.ok) throw new Error(`${response.status} ${url}`);
      const body = Buffer.from(await response.arrayBuffer());
      if (bytes !== undefined && body.byteLength !== bytes)
        throw new Error(`${url}: ${body.byteLength} bytes, expected ${bytes}`);
      const got = sha256(body);
      if (want && got !== want) throw new Error(`${url}: sha256 ${got}, expected ${want}`);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.part`, body);
      await rename(`${path}.part`, path);
      return body;
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}

async function extracted(asset) {
  const out = join(cacheRoot, asset.path);
  if (await have(out)) return out;
  const archive = await download(asset, `${out}.tar.xz`);
  const scratch = await mkdtemp(join(tmpdir(), 'polyglot-'));
  try {
    await writeFile(join(scratch, 'a.tar.xz'), archive);
    await run('tar', ['-xJf', join(scratch, 'a.tar.xz'), '-C', scratch, asset.member]);
    await rename(join(scratch, asset.member), out);
    await chmod(out, 0o755);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return out;
}

export async function linuxAssets() {
  const alpine = join(cacheRoot, ALPINE.path);
  await download(ALPINE, alpine);
  const curl = await extracted(CURL_LINUX);
  const body = await readFile(curl);
  return {
    distro: `/opt/unkernel/${UNKERNEL_RELEASE}/alpine.erofs`,
    roots: [['/opt/unkernel/', join(cacheRoot, 'unkernel/')]],
    curl: { path: curl, bytes: body.byteLength, sha256: sha256(body) },
  };
}
