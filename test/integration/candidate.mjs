import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import manifest from '../../package.json' with { type: 'json' };

const NAME = '@ai-ecoverse/slicc-agent';
const BASE = '10.16.18';
const VERSION = manifest.devDependencies[NAME];
const REGISTRY = `https://registry.npmjs.org/${NAME}`;
const FILE = new URL(`fixtures/candidate/slicc-agent-${VERSION}.tgz`, import.meta.url);

export const TARBALL = `${REGISTRY}/-/slicc-agent-${VERSION}.tgz`;

function released(doc, bytes) {
  const hash = (name, form) => createHash(name).update(bytes).digest(form);
  return {
    ...doc,
    version: VERSION,
    _id: `${NAME}@${VERSION}`,
    dist: {
      ...doc.dist,
      tarball: TARBALL,
      integrity: `sha512-${hash('sha512', 'base64')}`,
      shasum: hash('sha1', 'hex'),
    },
  };
}

export const withCandidate =
  (send) =>
  async (...args) => {
    const url = decodeURIComponent(String(args[0]?.url ?? args[0]));
    if (url === TARBALL) return new Response(await readFile(FILE));
    if (url === `${REGISTRY}/${VERSION}`) {
      const doc = await (await send(`${REGISTRY}/${BASE}`, args[1])).json();
      return Response.json(released(doc, await readFile(FILE)));
    }
    if (url !== REGISTRY) return send(...args);
    const doc = await (await send(...args)).json();
    doc.versions[VERSION] = released(doc.versions[BASE], await readFile(FILE));
    doc.time[VERSION] = doc.time[BASE];
    return Response.json(doc);
  };
