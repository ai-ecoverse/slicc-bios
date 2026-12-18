import { createHash } from 'node:crypto';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { type } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/server.mjs';
import { REMOTES } from './fake-catalog.mjs';

export const PYPI = ['https://pypi.org/', 'https://files.pythonhosted.org/'];

const WHEEL =
  'https://files.pythonhosted.org/packages/b7/ce/149a00dd41f10bc29e5921b496af8b574d8413afcd5e30dfa0ed46c2cc5e/six-1.17.0-py2.py3-none-any.whl';

export const SIX = {
  version: '1.17.0',
  index: 'https://pypi.org/simple/six/',
  wheel: WHEEL,
  metadata: `${WHEEL}.metadata`,
};

const SHA256 = {
  [SIX.wheel]: '4721f391ed90541fddacab5acf947aa0d3dc7d27b2e1e8eda2be8970586c3274',
  [SIX.metadata]: '562042078c2752549f6d8a7c86dbc5dd708088a7be6d80672ec7b07100b72468',
};

const INDEX = JSON.stringify({
  meta: { 'api-version': '1.1' },
  name: 'six',
  versions: [SIX.version],
  files: [
    {
      filename: 'six-1.17.0-py2.py3-none-any.whl',
      url: SIX.wheel,
      hashes: { sha256: SHA256[SIX.wheel] },
      'requires-python': '!=3.0.*,!=3.1.*,!=3.2.*,>=2.7',
      'core-metadata': { sha256: SHA256[SIX.metadata] },
      'data-dist-info-metadata': { sha256: SHA256[SIX.metadata] },
      size: 11050,
      yanked: false,
    },
  ],
});

const cors = { name: 'access-control-allow-origin', value: '*' };

async function pinned(url) {
  const body = await download(url);
  const found = createHash('sha256').update(body).digest('hex');
  if (found !== SHA256[url]) throw new Error(`502 ${url} has sha256 ${found}, not ${SHA256[url]}`);
  return body;
}

function answer(url, docs) {
  if (docs.has(url)) return [async () => docs.get(url), 'application/json'];
  if (url === SIX.index) return [async () => INDEX, 'application/vnd.pypi.simple.v1+json'];
  if (Object.hasOwn(SHA256, url)) return [() => pinned(url), 'application/octet-stream'];
  if (PYPI.some((at) => url.startsWith(at))) return null;
  return [() => download(url), type(new URL(url).pathname)];
}

export async function fakePypi(cdp, docs = new Map()) {
  const asked = [];
  const fulfil = (requestId, responseCode, headers = [], body = null) =>
    cdp
      .send('Fetch.fulfillRequest', {
        requestId,
        responseCode,
        responseHeaders: [cors, ...headers],
        ...(body === null ? {} : { body: Buffer.from(body).toString('base64') }),
      })
      .catch(() => {});
  cdp.on(async ({ method, params }) => {
    if (method !== 'Fetch.requestPaused') return;
    const { requestId, request } = params;
    if (PYPI.some((at) => request.url.startsWith(at)))
      asked.push(`${request.method} ${request.url}`);
    const found = answer(request.url, docs);
    if (!found) return fulfil(requestId, 404);
    const [load, kind] = found;
    let refused = 0;
    const body = await load().catch((error) => {
      refused = Number(/^([45]\d\d) /.exec(error.message)?.[1] ?? 0);
      console.warn(`fake PyPI: could not serve ${request.url}: ${error.message}`);
      return null;
    });
    if (refused) return fulfil(requestId, refused);
    if (body === null)
      return cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
    return fulfil(requestId, 200, [{ name: 'content-type', value: kind }], body);
  });
  await cdp.send('Fetch.enable', {
    patterns: [...REMOTES, ...PYPI].map((at) => ({ urlPattern: `${at}*` })),
  });
  return { asked };
}
