import { readFile } from 'node:fs/promises';

export const {
  name: PACKAGE,
  version: CANDIDATE,
  published: PUBLISHED,
  integrity,
} = JSON.parse(
  await readFile(new URL('fixtures/candidate/candidate.json', import.meta.url), 'utf8')
);
const NAME = `${PACKAGE.split('/').pop()}-${CANDIDATE}.tgz`;
const LOCK = 'packages/package-lock.json';
const shipped = JSON.parse(await readFile(new URL(`../../src/${LOCK}`, import.meta.url), 'utf8'))
  .packages[`node_modules/${PACKAGE}`];

export const PINS = {
  [CANDIDATE]: [],
  [PUBLISHED]: [
    [CANDIDATE, PUBLISHED],
    [shipped.integrity, integrity],
  ],
};
export const FILE = new URL('fixtures/candidate/package.tgz', import.meta.url);
export const CACHED = new URL(
  `../../node_modules/.cache/slicc-harness/cdn/registry.npmjs.org/${PACKAGE}/-/${NAME}`,
  import.meta.url
);
export const TARBALL = `https://registry.npmjs.org/${PACKAGE}/-/${NAME}`;

export async function ownCandidate(site, origin) {
  const lock = await readFile(new URL(`../../src/${LOCK}`, import.meta.url), 'utf8');
  if (!lock.includes(TARBALL)) throw new Error(`the base set doesn't name ${TARBALL}`);
  site.overrides.set(`/${NAME}`, await readFile(FILE));
  site.overrides.set(`/${LOCK}`, lock.replace(TARBALL, `${origin}/${NAME}`));
  return site;
}
