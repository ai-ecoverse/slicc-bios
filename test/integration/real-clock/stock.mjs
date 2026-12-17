import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function stockLimits(page) {
  const shipped = await readFile(new URL('../../../src/seed/limits.js', import.meta.url), 'utf8');
  const installed = await page.evaluate(async () => {
    const os = await (await navigator.storage.getDirectory()).getDirectoryHandle('os');
    return (await (await os.getFileHandle('limits.js')).getFile()).text();
  });
  assert.equal(installed, shipped, 'seven installed the shipped limits.js, unchanged');
}
