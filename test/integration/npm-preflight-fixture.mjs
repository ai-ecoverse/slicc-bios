import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { after } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { launch } from './chrome.mjs';
import { front } from './real-extension.mjs';
import { runAs } from './run-as.mjs';

const HOST = 'registry.npmjs.org';
export const REGISTRY = `https://${HOST}/`;
export const XXD = '@ai-ecoverse/wasm-xxd';
const TODAY = new Date().toISOString();

export const npm = { latest: {}, today: false, preflights: [], sent: [], maxAge: 300 };

async function packument(name, version) {
  const doc = JSON.parse(await download(`${REGISTRY}${name}`));
  const until = Date.parse(doc.time[version]);
  for (const one of Object.keys(doc.versions))
    if (Date.parse(doc.time[one]) > until) {
      delete doc.versions[one];
      delete doc.time[one];
    }
  doc['dist-tags'] = { latest: version };
  if (npm.today) doc.time[version] = TODAY;
  doc.time.modified = doc.time[version];
  return JSON.stringify(doc);
}

async function answer(url) {
  const path = decodeURIComponent(url);
  for (const [name, version] of Object.entries(npm.latest)) {
    if (path === `/${name}`) return packument(name, version);
    if (path === `/${name}/latest`) return download(`${REGISTRY}${name}/${version}`);
  }
  return download(`${REGISTRY}${url.slice(1)}`);
}

const server = createServer(async (request, response) => {
  const { method, url, headers } = request;
  if (method !== 'GET') {
    npm.preflights.push(`${method} ${url} for ${headers['access-control-request-headers']}`);
    return response.writeHead(404, { 'content-type': 'application/json' }).end('{}');
  }
  const cors = { 'access-control-allow-origin': '*' };
  try {
    const body = Buffer.from(await answer(url));
    const short = String(/install-v1/.test(headers.accept));
    const etag = `"${createHash('md5').update(short).update(body).digest('hex')}"`;
    const head = {
      ...cors,
      etag,
      vary: 'accept-encoding, accept',
      'cache-control': `public, max-age=${npm.maxAge}`,
      'last-modified': new Date().toUTCString(),
    };
    const known = headers['if-none-match'] === etag;
    npm.sent.push([known ? 304 : 200, decodeURIComponent(url), known ? 0 : body.length]);
    if (known) return response.writeHead(304, head).end();
    const type = url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
    response.writeHead(200, { ...head, 'content-type': type, 'content-length': body.length });
    response.end(body);
  } catch (error) {
    response.writeHead(Number(/^(4\d\d) /.exec(error.message)?.[1] ?? 502), cors).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const tls = await front(
  { url: new URL(`http://127.0.0.1:${server.address().port}`) },
  { onlyHost: HOST, record: false }
);
export const chrome = await launch({
  timeout: 120000,
  intercept: ['https://cdn.jsdelivr.net/', 'https://raw.githubusercontent.com/'],
  args: [
    `--host-resolver-rules=MAP ${HOST}:443 127.0.0.1:${tls.port}`,
    `--ignore-certificate-errors-spki-list=${tls.spki}`,
  ],
});
after(async () => {
  await chrome.close();
  tls.close();
  server.closeAllConnections();
  server.close();
});

export async function sh(page, line, user) {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  return page.evaluate(
    async ([line, options]) => {
      const client = await globalThis.sliccKernelClient();
      const { status, stdout, stderr } = await client.run(['bash', '-c', line], options);
      return `${stdout ?? ''}${stderr ?? ''}status=${status}`;
    },
    [line, runAs(user)]
  );
}
