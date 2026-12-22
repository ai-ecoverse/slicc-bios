import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fetchReleaseBytes } from './extension-download.mjs';

const run = promisify(execFile);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function placed(file, body, options) {
  const part = `${file}.${randomUUID()}.part`;
  try {
    await writeFile(part, body, options);
    await rename(part, file);
  } finally {
    await rm(part, { force: true });
  }
}

export async function downloaded(url, sha256, file) {
  const kept = await readFile(file).catch(() => null);
  if (kept && digest(kept) === sha256) return file;
  const body = await fetchReleaseBytes(url, {
    init: { signal: AbortSignal.timeout(120000) },
  });
  const got = digest(body);
  if (got !== sha256) throw new Error(`${url}: sha256 ${got}, not the pinned ${sha256}`);
  await placed(file, body, { mode: 0o755 });
  return file;
}

export async function unpacked(tgz, dir, names) {
  const files = names.map((name) => join(dir, name));
  if (files.every((file) => existsSync(file))) return files;
  await mkdir(dir, { recursive: true });
  const scratch = await mkdtemp(`${dir}-`);
  try {
    await run('tar', ['-xzf', tgz, '-C', scratch, '--strip-components=1']);
    for (const name of names) await rename(join(scratch, name), join(dir, name));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return files;
}
