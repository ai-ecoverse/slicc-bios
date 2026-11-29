import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { env } from 'node:process';

const KERNEL = 'node_modules/@ai-ecoverse/slicc-kernel';
export const TARBALL = env.SLICC_KERNEL_TARBALL;
export const NEEDS_TARBALL =
  !TARBALL && 'needs SLICC_KERNEL_TARBALL (slicc-kernel spike/unkernel-rosetta)';

export function debug() {
  globalThis.sliccKernelDebug = true;
}

export async function patchedKernel(chrome) {
  if (!TARBALL) return;
  const tarball = await readFile(TARBALL);
  const lock = JSON.parse(
    await readFile(new URL('../../src/packages/package-lock.json', import.meta.url))
  );
  lock.packages[KERNEL].resolved = new URL('/test-packages/slicc-kernel.tgz', chrome.url).href;
  lock.packages[KERNEL].integrity =
    `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  chrome.overrides.set('/packages/package-lock.json', `${JSON.stringify(lock, null, 2)}\n`);
  chrome.overrides.set('/test-packages/slicc-kernel.tgz', tarball);
}

export function linuxOptions(page, options) {
  return page.init(
    `() => localStorage.setItem('slicc-os.linux', ${JSON.stringify(JSON.stringify(options))})`
  );
}

export function seed(page, files) {
  return page.evaluate(async (files) => {
    const out = [];
    for (const [url, path] of files) {
      const started = performance.now();
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${url}: ${response.status}`);
      const names = path.split('/').filter(Boolean);
      let dir = await navigator.storage.getDirectory();
      for (const part of names.slice(0, -1))
        dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (
        await dir.getFileHandle(names.at(-1), { create: true })
      ).createWritable();
      await response.body.pipeTo(writable);
      const size = (await (await dir.getFileHandle(names.at(-1))).getFile()).size;
      out.push({ path, size, ms: Math.round(performance.now() - started) });
    }
    return out;
  }, files);
}

export function sh(page, script, cwd = '/home') {
  return page.evaluate(
    async (script, cwd) => {
      globalThis.sliccTestClient ??= await globalThis.sliccKernelClient();
      const started = performance.now();
      const result = await globalThis.sliccTestClient.run(['bash', '-c', script], { cwd });
      return { ...result, ms: Math.round(performance.now() - started) };
    },
    script,
    cwd
  );
}
