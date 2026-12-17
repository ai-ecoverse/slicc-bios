import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttps } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { devtools as boundPort, debuggerUrl, launch } from './chrome.mjs';
import { extensionOver } from './fake-extension.mjs';

export const MARK = 'AGENT-MCP-MARK';

const certs = mkdtempSync(join(tmpdir(), 'slicc-agent-held-'));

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
    '/CN=ims-na1.adobelogin.com',
    '-keyout',
    join(certs, 'key.pem'),
    '-out',
    join(certs, 'cert.pem'),
  ],
  { stdio: 'ignore' }
);

export const authorized = [];

const idp = createHttps(
  { key: readFileSync(join(certs, 'key.pem')), cert: readFileSync(join(certs, 'cert.pem')) },
  (req, res) => {
    authorized.push(req.url);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>Authorize the MCP server</title><h1>Authorize</h1>');
  }
);

await new Promise((resolve) => idp.listen(0, '127.0.0.1', resolve));

export const chrome = await launch({
  tools: false,
  agent: true,
  timeout: 120000,
  args: [
    `--host-resolver-rules=MAP ims-na1.adobelogin.com:443 127.0.0.1:${idp.address().port}`,
    '--ignore-certificate-errors',
    '--disable-popup-blocking',
  ],
});

export const { port } = await boundPort(chrome);

after(() => {
  chrome.close();
  idp.close();
  rmSync(certs, { recursive: true, force: true });
});

export const fakeExtension = extensionOver(await debuggerUrl(port));

export function debug() {
  globalThis.sliccKernelDebug = true;
}

export async function agentLogin(page, path) {
  await page.evaluate(
    async ([path, MARK]) => {
      const at = new URL(
        '/opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist/spectrum/mcp-login.js',
        location.href
      );
      const { mcpLogin } = await import(at.href);
      window.mcpAbort = new AbortController();
      window.mcpAnswer = null;
      void mcpLogin()(
        'mcp:tracker',
        async () => ({
          url: `https://ims-na1.adobelogin.com/${path}?client_id=mcp#access_token=${MARK}-${path}`,
          state: `state-${path}`,
        }),
        { signal: window.mcpAbort.signal }
      ).then(
        () => {
          window.mcpAnswer = 'resolved';
        },
        (error) => {
          window.mcpAnswer = error.message ?? String(error);
        }
      );
    },
    [path, MARK]
  );
}
