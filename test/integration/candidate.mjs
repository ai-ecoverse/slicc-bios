import { readFile } from 'node:fs/promises';
import { localRelease } from './fake-npm.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
const DAY = 24 * 60 * 60 * 1000;
export const PUBLISHED = '3.15.3-10';

const release = await localRelease({
  tarball: await readFile(new URL('fixtures/candidate/package.tgz', import.meta.url)),
  repository: 'https://github.com/ai-ecoverse/homescoop',
  workflow: '.github/workflows/ladder-build.yml',
});
export const { name: PACKAGE, version: CANDIDATE } = release;

const at = (url) => decodeURIComponent(new URL(url).pathname);

async function packument(response, url) {
  const real = await response.json();
  const own = JSON.parse(await release.serve(url));
  const published = new Date(Date.now() - 2 * DAY).toISOString();
  return Response.json({
    ...real,
    'dist-tags': { ...real['dist-tags'], latest: CANDIDATE },
    versions: { ...real.versions, ...own.versions },
    time: { ...real.time, modified: published, [CANDIDATE]: published },
  });
}

export const withCandidate =
  (send) =>
  async (...args) => {
    const url = String(args[0]?.url ?? args[0]);
    if (!url.startsWith(REGISTRY)) return send(...args);
    if (at(url) === `/${PACKAGE}`) return packument(await send(...args), url);
    const own = await release.serve(url);
    if (own === null) return send(...args);
    if (url.endsWith('.tgz')) console.log(`candidate: served ${PACKAGE} ${CANDIDATE}`);
    return new Response(own);
  };
