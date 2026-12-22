import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { actPackage, ready, toolsSettled } from './bios.mjs';
import { launch } from './chrome.mjs';
import { front } from './real-extension.mjs';
import { runAs } from './run-as.mjs';

const HOST = 'registry.npmjs.org';
const REGISTRY = `https://${HOST}/`;
const XXD = '@ai-ecoverse/wasm-xxd';
const DIG = '@ai-ecoverse/wasi-dig';
const JQ = '@ai-ecoverse/wasm-jq';
const BEFORE = { [XXD]: '9.2.1172-1', [DIG]: '0.1.0-3', [JQ]: '1.8.2-5' };
const NOW = { [XXD]: '9.2.1192-1', [DIG]: '0.1.0-4', [JQ]: '1.8.2-6' };
const PROMPT = ['slicc:/home# '];
const WAIT = 5 * 60 * 1000;

let latest = BEFORE;
const preflights = [];

async function packument(name, version) {
  const doc = JSON.parse(await download(`${REGISTRY}${name}`));
  const until = Date.parse(doc.time[version]);
  for (const one of Object.keys(doc.versions))
    if (Date.parse(doc.time[one]) > until) {
      delete doc.versions[one];
      delete doc.time[one];
    }
  doc['dist-tags'] = { latest: version };
  doc.time.modified = doc.time[version];
  return JSON.stringify(doc);
}

async function answer(url) {
  const path = decodeURIComponent(url);
  for (const [name, version] of Object.entries(latest)) {
    if (path === `/${name}`) return packument(name, version);
    if (path === `/${name}/latest`) return download(`${REGISTRY}${name}/${version}`);
  }
  return download(`${REGISTRY}${url.slice(1)}`);
}

const npm = createServer(async (request, response) => {
  const { method, url, headers } = request;
  if (method !== 'GET') {
    preflights.push(`${method} ${url} for ${headers['access-control-request-headers']}`);
    return response.writeHead(404, { 'content-type': 'application/json' }).end('{}');
  }
  const cors = { 'access-control-allow-origin': '*' };
  try {
    const body = Buffer.from(await answer(url));
    const etag = `"${createHash('md5').update(body).digest('hex')}"`;
    const head = {
      ...cors,
      etag,
      'cache-control': 'public, max-age=300',
      'last-modified': new Date().toUTCString(),
    };
    if (headers['if-none-match'] === etag) return response.writeHead(304, head).end();
    const type = url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
    response.writeHead(200, { ...head, 'content-type': type, 'content-length': body.length });
    response.end(body);
  } catch (error) {
    response.writeHead(Number(/^(4\d\d) /.exec(error.message)?.[1] ?? 502), cors).end();
  }
});
await new Promise((resolve) => npm.listen(0, '127.0.0.1', resolve));
const tls = await front(
  { url: new URL(`http://127.0.0.1:${npm.address().port}`) },
  { onlyHost: HOST, record: false }
);
const chrome = await launch({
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
  npm.closeAllConnections();
  npm.close();
});

async function sh(page, line, user) {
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

const row = (page, id) =>
  page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .find((item) => item.id === id),
    id
  );

const reaches = (page, id, state) =>
  page.within(
    WAIT,
    ([id, state]) =>
      document
        .querySelector('slicc-app')
        .model.updates.packages()
        .some((item) => item.id === id && item.state === state && !item.registry),
    [id, state]
  );

const refused = (page) =>
  page.evaluate(
    (url) =>
      fetch(url, { headers: { 'if-none-match': '"old"' } }).then(
        ({ status }) => `npm answered ${status}`,
        (error) => error.message
      ),
    `${REGISTRY}${XXD}`
  );

test('without the extension, on an npm that refuses preflights, a release published after pnpm saved npm’s metadata still reaches SLICC’s own tools at start, an optional package and a cone’s own copy', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  latest = BEFORE;
  chrome.overrides.set(
    '/packages/optional/catalog.json',
    JSON.stringify({ [XXD]: { id: 'xxd', label: 'xxd' }, [DIG]: { id: 'dig', label: 'dig' } })
  );
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.goto('/#users=enforce');
  await ready(page, PROMPT);
  await toolsSettled(page);
  const jq = await row(page, 'tools:jq');
  assert.equal(jq.version, BEFORE[JQ], JSON.stringify(jq));
  await reaches(page, 'xxd', 'available');
  assert.equal(await actPackage(page, 'xxd'), 'ok');
  const added = await sh(page, `pnpm add -g ${DIG}@${BEFORE[DIG]} 2>&1`, 'cone');
  assert.match(added, /status=0$/, added);
  assert.equal(await refused(page), 'Failed to fetch');
  assert.equal(preflights.length, 1, preflights.join('\n'));
  preflights.length = 0;

  latest = NOW;
  await page.reload();
  await ready(page, PROMPT);
  await toolsSettled(page);
  const said = {};
  for (const id of ['xxd', 'dig']) {
    await reaches(page, id, 'outdated');
    said[id] = await actPackage(page, id, 'update');
  }
  const rows = {};
  for (const id of ['tools:jq', 'xxd', 'dig']) {
    const { version, installs, error } = await row(page, id);
    rows[id] = { version, users: installs?.map(({ user }) => user ?? 'root'), error };
  }
  assert.deepEqual(
    { said, rows, preflights },
    {
      said: { xxd: 'ok', dig: 'ok' },
      rows: {
        'tools:jq': { version: NOW[JQ], users: undefined, error: null },
        xxd: { version: NOW[XXD], users: ['root'], error: null },
        dig: { version: NOW[DIG], users: ['cone'], error: null },
      },
      preflights: [],
    }
  );
  assert.deepEqual(page.errors, []);
});
