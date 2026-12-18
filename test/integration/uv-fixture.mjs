import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';

const REGISTRY = 'https://registry.npmjs.org/';
export const UV = '@ai-ecoverse/wasi-uv';
export const PYTHON = '@ai-ecoverse/wasix-python';

export async function uvDoc(version) {
  return JSON.parse(await download(`${REGISTRY}${UV}/${encodeURIComponent(version)}`));
}

export const differs = (doc, offer) =>
  `wasi-uv ${doc.version}'s python pin ${doc.dependencies?.[PYTHON]} differs from the catalog's offer ${offer}, so uv would bring a second Python (expected after a wasix-python release until homescoop re-pins wasi-uv)`;
