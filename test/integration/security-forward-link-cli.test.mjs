import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import manifest from '../../package.json' with { type: 'json' };
import { launch } from './chrome.mjs';
import { attach, CLI } from './cli.mjs';
import { forwardPage } from './forward-page.mjs';
import { realVault } from './real-vault.mjs';
import { TARBALL } from './wasi-pnpm-candidate.mjs';

const NAME = 'forward.link.test';
const HOST = `https://${NAME}/`;
const ADDRESS = '127.0.0.3';
const ORDINARY = 'synthetic-link-credential-00000000';
const QUERY = 'synthetic-link-query-00000000';

const dir = mkdtempSync(join(tmpdir(), 'slicc-forward-link-'));
after(() => rmSync(dir, { recursive: true, force: true }));
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    `/CN=${NAME}`,
    '-addext',
    `subjectAltName=DNS:${NAME}`,
    '-keyout',
    join(dir, 'key.pem'),
    '-out',
    join(dir, 'cert.pem'),
  ],
  { stdio: 'ignore' }
);
writeFileSync(join(dir, 'hosts'), `${ADDRESS} ${NAME}\n`);

const received = [];
const site = createServer(
  { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) },
  (req, res) => {
    const path = new URL(req.url, HOST).pathname;
    received.push({ path, authorization: req.headers.authorization ?? null });
    if (path === '/ordinary-302') {
      res.writeHead(302, { location: `${HOST}elsewhere` });
      return res.end();
    }
    const body = JSON.stringify({ echo: req.headers.authorization ?? null, path });
    if (!/\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) return res.end(body);
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
    res.end(gzipSync(body));
  }
);
const listening = await new Promise((resolve) => {
  site.once('error', (error) => resolve(error));
  site.listen(443, ADDRESS, () => resolve(null));
});
after(() => site.close());

const chrome = await launch({ vault: false, intercept: [TARBALL] });
const vault = await realVault(new URL(chrome.url).origin, {
  version: manifest.devDependencies['@ai-ecoverse/slicc-vault'],
});
const { opened, shell, record } = forwardPage(chrome, vault);

after(async () => {
  await chrome.close();
  await vault.close();
});

async function linked(t, page) {
  const node = attach(
    CLI,
    ['--signal', 'stdio', '--name', 'forward-node', '--no-kernel', '--hosts', join(dir, 'hosts')],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, SSL_CERT_FILE: join(dir, 'cert.pem') },
    }
  );
  t.after(() => node.kill());
  const log = [];
  node.stderr.on('data', (chunk) => log.push(chunk.toString()));
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  await page
    .within(60000, () =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .links?.devices.some(
          (device) =>
            device.name === 'forward-node' &&
            device.state === 'connected' &&
            device.offers.includes('http')
        )
    )
    .catch((error) => {
      throw new Error(`the slicc CLI never linked: ${error.message}\n${log.join('')}`);
    });
  return () => log.join('');
}

test('the released slicc CLI carries a vault-filled request: the credential reaches the server once, the decoded answer comes back scrubbed, a redirect comes back unfollowed, and the CLI logs none of it', {
  timeout: 900000,
}, async (t) => {
  assert.ok(CLI, 'the slicc CLI from devDependencies is installed');
  assert.equal(listening, null, `the upstream can listen on ${ADDRESS}:443: ${listening?.message}`);
  const page = await opened(t);
  const cliLog = await linked(t, page);
  const { placeholder } = await record(page, 'LINK_TOKEN', ORDINARY);
  const paths = ['/ordinary', '/ordinary-302'];
  const config = `default_provider = "seven"\n[providers.seven]\ntype = "sealed"\n[secrets]\nLINK_TOKEN = { provider = "seven", value = "${placeholder}" }\n[[proxy.rules]]\nsecret = "LINK_TOKEN"\ndomain = "${NAME}"\nheader = "authorization"\nmethods = ["GET"]\npaths = ${JSON.stringify(paths)}\n`;
  await page.evaluate(async (config) => {
    const client = await globalThis.sliccKernelClient();
    try {
      await client.fs.writeFile('/etc/fnox/config.toml', config);
    } finally {
      await client.close();
    }
  }, config);
  await page.within(60000, () =>
    document
      .querySelector('slicc-app')
      .model.vault.list()
      ?.secrets.some((item) => item.name === 'LINK_TOKEN' && item.rules?.length === 1)
  );
  const curl = (args) =>
    shell(page, `curl -sS --fail-with-body -H "Authorization: Bearer $LINK_TOKEN" ${args}`, {
      LINK_TOKEN: placeholder,
    });
  const result = await curl(`'${HOST}ordinary?q=${QUERY}'`);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}\n${cliLog()}`);
  assert.deepEqual(JSON.parse(result.stdout), {
    echo: `Bearer ${placeholder}`,
    path: '/ordinary',
  });
  assert.deepEqual(received, [{ path: '/ordinary', authorization: `Bearer ${ORDINARY}` }]);
  const redirect = await curl(
    `-o /dev/null -w '%{http_code} %{redirect_url}' '${HOST}ordinary-302'`
  );
  assert.equal(redirect.status, 0, `${redirect.stdout}${redirect.stderr}`);
  assert.equal(redirect.stdout, `302 ${HOST}elsewhere`);
  const followed = await curl(`-L '${HOST}ordinary-302'`);
  assert.notEqual(followed.status, 0);
  assert.deepEqual(
    received.map(({ path, authorization }) => [path, authorization]),
    [
      ['/ordinary', `Bearer ${ORDINARY}`],
      ['/ordinary-302', `Bearer ${ORDINARY}`],
      ['/ordinary-302', `Bearer ${ORDINARY}`],
    ]
  );
  const said = `${result.stdout}${result.stderr}${redirect.stdout}${followed.stdout}${followed.stderr}`;
  assert.equal(said.includes(ORDINARY), false);
  for (const secret of [ORDINARY, placeholder, QUERY, '/ordinary'])
    assert.equal(cliLog().includes(secret), false, `the CLI log shows ${secret}:\n${cliLog()}`);
});
