import { readFile } from 'node:fs/promises';

const VERSION = '12.29.0-1';
const NAME = `wasi-pnpm-${VERSION}.tgz`;
const LOCK = 'packages/package-lock.json';

export const FILE = new URL(`fixtures/wasi-pnpm/${VERSION}.tgz`, import.meta.url);
export const CACHED = new URL(
  `../../node_modules/.cache/slicc-harness/cdn/registry.npmjs.org/@ai-ecoverse/wasi-pnpm/-/${NAME}`,
  import.meta.url
);
export const TARBALL = `https://registry.npmjs.org/@ai-ecoverse/wasi-pnpm/-/${NAME}`;

export async function ownCandidate(site, origin) {
  const lock = await readFile(new URL(`../../src/${LOCK}`, import.meta.url), 'utf8');
  if (!lock.includes(TARBALL)) throw new Error(`the base set doesn't name ${TARBALL}`);
  site.overrides.set(`/${NAME}`, await readFile(FILE));
  site.overrides.set(`/${LOCK}`, lock.replace(TARBALL, `${origin}/${NAME}`));
  return site;
}
