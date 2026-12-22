import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { compare } from '../../src/seed/packages.js';

export const KERNEL = 'node_modules/@ai-ecoverse/slicc-kernel';
const PACKUMENT = 'https://registry.npmjs.org/@ai-ecoverse/slicc-kernel';

export const shipped = JSON.parse(
  await readFile(new URL('../../src/packages/package-lock.json', import.meta.url), 'utf8')
).packages[KERNEL];

export async function previous() {
  const { versions } = JSON.parse(await download(PACKUMENT));
  const below = Object.keys(versions)
    .filter((version) => /^\d+\.\d+\.\d+$/.test(version) && compare(version, shipped.version) < 0)
    .sort(compare);
  const version = below.at(-1);
  assert.ok(version, `npm lists no slicc-kernel release below the shipped ${shipped.version}`);
  const { tarball: resolved, integrity } = versions[version].dist;
  return { version, resolved, integrity };
}
