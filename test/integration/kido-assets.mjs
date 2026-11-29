import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KIDO_RELEASE = 'v0.3.1';
export const KIDO_WASM_SHA256 = 'c9077ef973a31b92685c78106fd2714637465dd3d5043b642ceda517815e52a4';
export const KIDO_ASSETS = 'https://assets.play.kido.sh/r4/';
const WASM = `https://github.com/kido-sh/kido-wasm/releases/download/${KIDO_RELEASE}/kido_wasm_entry.wasm`;

export const kidoCache = fileURLToPath(
  new URL('../../node_modules/.cache/darwin/', import.meta.url)
);

async function have(path, bytes) {
  const info = await stat(path).catch(() => null);
  return Boolean(info?.isFile() && (bytes === undefined || info.size === bytes));
}

async function download(url, path, bytes) {
  if (await have(path, bytes)) return readFile(path);
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!response.ok) throw new Error(`${response.status} ${url}`);
      const body = Buffer.from(await response.arrayBuffer());
      if (bytes !== undefined && body.byteLength !== bytes)
        throw new Error(`${url}: ${body.byteLength} bytes, expected ${bytes}`);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.part`, body);
      await rename(`${path}.part`, path);
      return body;
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}

async function pool(items, size, work) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (queue.length) await work(queue.shift());
    })
  );
}

export async function kidoAssets({ chunks = true } = {}) {
  const wasm = await download(WASM, `${kidoCache}kido_wasm_entry.wasm`);
  const sha = createHash('sha256').update(wasm).digest('hex');
  if (sha !== KIDO_WASM_SHA256) throw new Error(`kido_wasm_entry.wasm is ${sha}`);
  const base = `${kidoCache}r4/`;
  const manifest = JSON.parse(
    await download(`${KIDO_ASSETS}manifest.json`, `${base}manifest.json`)
  );
  const disk = JSON.parse(
    await download(`${KIDO_ASSETS}disk.manifest.json`, `${base}disk.manifest.json`)
  );
  await download(
    `${KIDO_ASSETS}${manifest.snapshot.path}`,
    `${base}${manifest.snapshot.path}`,
    manifest.snapshot.bytes
  );
  await download(
    `${KIDO_ASSETS}${manifest.coldBoot.kernelPath}`,
    `${base}${manifest.coldBoot.kernelPath}`,
    manifest.coldBoot.kernelBytes
  );
  await download(
    `${KIDO_ASSETS}${manifest.coldBoot.initrdPath}`,
    `${base}${manifest.coldBoot.initrdPath}`,
    manifest.coldBoot.initrdBytes
  );
  if (chunks)
    await pool(disk.presentChunks, 16, async (index) => {
      const path = disk.chunkPathTemplate.replace('{idx}', String(index));
      await download(`${KIDO_ASSETS}${path}`, `${base}${path}`);
    });
  return { root: kidoCache, manifest, disk };
}
