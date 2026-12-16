import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CACHE = new URL('../../node_modules/.cache/polyglot/', import.meta.url);
const STATIC = 'https://github.com/stunnel/static-curl/releases/download/8.23.0-1';
const FIXTURES = 'https://github.com/ai-ecoverse/slicc-bios/releases/download/fixtures-polyglot';

export const BINARIES = {
  'curl-linux': {
    who: 'stunnel/static-curl 8.23.0-1, Linux aarch64 (musl, static)',
    archive: 'curl-linux.tar.xz',
    urls: [
      `${FIXTURES}/curl-linux-aarch64-musl-8.23.0-1.tar.xz`,
      `${STATIC}/curl-linux-aarch64-musl-8.23.0-1.tar.xz`,
    ],
    sha256: 'e20f26e5b87c1883608f286f86bdabf39d3b8556e8a8e75dfe205e14bd206199',
    member: 'curl',
  },
  'curl.exe': {
    who: 'stunnel/static-curl 8.23.0-1, Windows i686',
    archive: 'curl-windows-i686-8.23.0-1.tar.xz',
    urls: [
      `${FIXTURES}/curl-windows-i686-8.23.0-1.tar.xz`,
      `${STATIC}/curl-windows-i686-8.23.0-1.tar.xz`,
    ],
    sha256: '5b736f8b1195d28d9f2d137d0ecdab6c2897bfccb80296b41255bbd745364934',
    member: 'curl.exe',
  },
  'curl64.exe': {
    who: 'curl.se 8.23.0_10, the official win64 build',
    archive: 'curl-8.23.0_10-win64-mingw.zip',
    urls: [
      `${FIXTURES}/curl-8.23.0_10-win64-mingw.zip`,
      'https://curl.se/windows/dl-8.23.0_10/curl-8.23.0_10-win64-mingw.zip',
    ],
    sha256: '7157104332c15c80edba0359446584cb317c63f4c3cf5e569b76ecad5aa0e197',
    member: 'curl-8.23.0_10-win64-mingw/bin/curl.exe',
  },
  'curl-macos': {
    who: 'stunnel/static-curl 8.23.0-1, macOS arm64',
    archive: 'curl-macos.tar.xz',
    urls: [
      `${FIXTURES}/curl-macos-arm64-8.23.0-1.tar.xz`,
      `${STATIC}/curl-macos-arm64-8.23.0-1.tar.xz`,
    ],
    sha256: 'dea0ecfa234f1c79f1473e19b73769a25ce517644cd1908eec7d530c419886d2',
    member: 'curl',
  },
};

export const WAITS = [2000, 5000, 10000, 20000, 40000];
const ATTEMPT_MS = 120000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function retryable(status) {
  return status === 408 || status === 429 || status >= 500;
}

async function attempt(url, fetcher) {
  const signal = AbortSignal.timeout(ATTEMPT_MS);
  const response = await fetcher(url, { signal })
    .then(async (answer) =>
      answer.ok ? { ok: true, body: Buffer.from(await answer.arrayBuffer()) } : answer
    )
    .catch((error) => ({ error }));
  if (response.ok) return { body: response.body };
  if (response.error)
    return { why: response.error.cause?.code ?? response.error.message, again: true };
  return { why: String(response.status), again: retryable(response.status) };
}

const tries = (url, seen) =>
  `${url} after ${seen.length} ${seen.length > 1 ? 'tries' : 'try'} (${seen.join(', ')})`;

export async function mirrored(
  urls,
  { sha256: wanted = null, waits = WAITS, fetcher = fetch, sleep = pause } = {}
) {
  const seen = new Map(urls.map((url) => [url, []]));
  let live = [...urls];
  for (let at = 0; ; at++) {
    const again = [];
    for (const url of live) {
      const got = await attempt(url, fetcher);
      if (got.body && (wanted === null || sha256(got.body) === wanted)) return got.body;
      seen.get(url).push(got.body ? `sha256 ${sha256(got.body)} instead of ${wanted}` : got.why);
      if (got.again) again.push(url);
    }
    live = again;
    if (!live.length || at >= waits.length)
      throw new Error(
        `polyglot: couldn't download ${[...seen].map(([url, list]) => tries(url, list)).join('; ')}`
      );
    await sleep(waits[at]);
  }
}

export const retried = (url, options) => mirrored([url], options);

async function archiveOf(binary) {
  const path = new URL(binary.archive, CACHE);
  const cached = await readFile(path).catch(() => null);
  if (cached && sha256(cached) === binary.sha256) return cached;
  const fetched = await mirrored(binary.urls, { sha256: binary.sha256 });
  await mkdir(CACHE, { recursive: true });
  await writeFile(path, fetched);
  return fetched;
}

export async function binary(name) {
  const asked = BINARIES[name];
  const archive = await archiveOf(asked);
  const scratch = await mkdtemp(join(tmpdir(), 'polyglot-'));
  try {
    const file = join(scratch, asked.archive);
    await writeFile(file, archive);
    if (asked.archive.endsWith('.zip')) {
      const { stdout } = await run('unzip', ['-p', file, asked.member], {
        encoding: 'buffer',
        maxBuffer: 64 * 1024 * 1024,
      });
      return stdout;
    }
    await run('tar', ['-xJf', file, '-C', scratch, asked.member]);
    return await readFile(join(scratch, asked.member));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
