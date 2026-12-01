import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CACHE = new URL('../../node_modules/.cache/polyglot/', import.meta.url);
const STATIC = 'https://github.com/stunnel/static-curl/releases/download/8.23.0-1';

export const BINARIES = {
  'curl-linux': {
    who: 'stunnel/static-curl 8.23.0-1, Linux aarch64 (musl, static)',
    archive: 'curl-linux.tar.xz',
    url: `${STATIC}/curl-linux-aarch64-musl-8.23.0-1.tar.xz`,
    sha256: 'e20f26e5b87c1883608f286f86bdabf39d3b8556e8a8e75dfe205e14bd206199',
    member: 'curl',
  },
  'curl.exe': {
    who: 'curl.se 8.15.0_5, the official win32 build (the Internet Archive keeps it)',
    archive: 'curl-8.15.0_5-win32-mingw.zip',
    url: 'https://web.archive.org/web/20260104161912id_/https://curl.se/windows/dl-8.15.0_5/curl-8.15.0_5-win32-mingw.zip',
    sha256: '54980467bfc32b8bca5c01a34fd1b383caa90918968c7d292c5f5c905ed02aa5',
    member: 'curl-8.15.0_5-win32-mingw/bin/curl.exe',
  },
  'curl64.exe': {
    who: 'curl.se 8.23.0_10, the official win64 build',
    archive: 'curl-8.23.0_10-win64-mingw.zip',
    url: 'https://curl.se/windows/dl-8.23.0_10/curl-8.23.0_10-win64-mingw.zip',
    sha256: '7157104332c15c80edba0359446584cb317c63f4c3cf5e569b76ecad5aa0e197',
    member: 'curl-8.23.0_10-win64-mingw/bin/curl.exe',
  },
  'curl-macos': {
    who: 'stunnel/static-curl 8.23.0-1, macOS arm64',
    archive: 'curl-macos.tar.xz',
    url: `${STATIC}/curl-macos-arm64-8.23.0-1.tar.xz`,
    sha256: 'dea0ecfa234f1c79f1473e19b73769a25ce517644cd1908eec7d530c419886d2',
    member: 'curl',
  },
};

export const WAITS = [2000, 5000, 10000, 20000, 40000];
const ATTEMPT_MS = 120000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function retryable(status) {
  return status === 408 || status === 429 || status >= 500;
}

export async function retried(url, { waits = WAITS, fetcher = fetch, sleep = pause } = {}) {
  const seen = [];
  for (let at = 0; ; at++) {
    const signal = AbortSignal.timeout(ATTEMPT_MS);
    const response = await fetcher(url, { signal })
      .then(async (answer) =>
        answer.ok ? { ok: true, body: Buffer.from(await answer.arrayBuffer()) } : answer
      )
      .catch((error) => ({ error }));
    if (response.ok) return response.body;
    const why = response.error
      ? (response.error.cause?.code ?? response.error.message)
      : String(response.status);
    seen.push(why);
    if ((!response.error && !retryable(response.status)) || at >= waits.length)
      throw new Error(
        `polyglot: couldn't download ${url} after ${seen.length} ${seen.length > 1 ? 'tries' : 'try'} (${seen.join(', ')})`
      );
    await sleep(waits[at]);
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function archiveOf(binary) {
  const path = new URL(binary.archive, CACHE);
  const cached = await readFile(path).catch(() => null);
  if (cached && sha256(cached) === binary.sha256) return cached;
  const fetched = await retried(binary.url);
  if (sha256(fetched) !== binary.sha256)
    throw new Error(`${binary.url}: sha256 ${sha256(fetched)}, not ${binary.sha256}`);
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
    return readFile(join(scratch, asked.member));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
