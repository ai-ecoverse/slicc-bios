import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { launch } from './chrome.mjs';
import { fakeLlm } from './fake-llm.mjs';
import { fakeOpspile } from './fake-opspile.mjs';

const ADOBE = 'https://presto.aem.new/';

export const SCOPES =
  'openid,AdobeID,additional_info.projectedProductContext,additional_info.ownerOrg';

export const MARA = 'dummy-support-token-mara-0000';

export const JONAS = 'dummy-support-token-jonas-0000';

export const SHORT = 'dummy-support-token-short-0000';

export const DECLINED = 'dummy-support-token-declined-0000';

export const PENDING = 'dummy-support-token-pending-0000';

export const REASON = 'Use your agency’s Adobe account for this project.';

export const SECRET = 'Builds fail since Monday.';

export const accounts = {
  [MARA]: {
    name: 'Mara Lind',
    user: 'MARA1234@AdobeID',
    org: 'PAPERMILL@AdobeOrg',
    enrolled: true,
    expires: 86399,
  },
  [JONAS]: {
    name: 'Jonas Berg',
    user: 'JONAS5678@AdobeID',
    org: 'QUAYLABS@AdobeOrg',
    enrolled: false,
    expires: 86399,
  },
  [DECLINED]: {
    name: 'Tove Dahl',
    user: 'TOVE2468@AdobeID',
    org: 'KILNWORKS@AdobeOrg',
    enrolled: false,
    request: 'declined',
    reason: REASON,
    expires: 86399,
  },
  [PENDING]: {
    name: 'Ines Moro',
    user: 'INES1357@AdobeID',
    org: 'HARBORLINE@AdobeOrg',
    enrolled: false,
    request: 'pending',
    expires: 86399,
  },
  [SHORT]: {
    name: 'Lea Hart',
    user: 'LEA9753@AdobeID',
    org: 'PAPERMILL@AdobeOrg',
    enrolled: false,
    auto: true,
    expires: 36,
  },
};

const certs = mkdtempSync(join(tmpdir(), 'support-ims-'));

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

const signIns = [MARA, JONAS, DECLINED, PENDING, SHORT];

export const authorized = [];

export const profiles = [];

const cors = (req) => ({
  'access-control-allow-origin': req.headers.origin ?? '*',
  'access-control-allow-headers': 'authorization, accept',
  'access-control-allow-methods': 'GET',
});

const ims = createServer(
  { key: readFileSync(join(certs, 'key.pem')), cert: readFileSync(join(certs, 'cert.pem')) },
  (req, res) => {
    const url = new URL(req.url, 'https://ims-na1.adobelogin.com');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors(req));
      return res.end();
    }
    if (url.pathname === '/ims/profile/v1') {
      const token = req.headers.authorization?.replace(/^Bearer /, '');
      profiles.push(token);
      const account = accounts[token];
      res.writeHead(account ? 200 : 401, { 'content-type': 'application/json', ...cors(req) });
      return res.end(
        JSON.stringify(
          account
            ? {
                displayName: account.name,
                email: 'someone@example.com',
                userId: account.user,
                ownerOrg: account.org,
              }
            : { error: 'invalid_token' }
        )
      );
    }
    if (url.pathname !== '/ims/authorize/v2') {
      res.writeHead(404);
      return res.end();
    }
    authorized.push(Object.fromEntries(url.searchParams));
    const state = JSON.parse(Buffer.from(url.searchParams.get('state'), 'base64').toString());
    const token = signIns.shift();
    const target = `${state.origin}/auth/callback?nonce=${state.nonce}#access_token=${token}&token_type=bearer&expires_in=${accounts[token].expires}`;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<script>location.replace(${JSON.stringify(target)});</script>`);
  }
);

await new Promise((resolve) => ims.listen(0, '127.0.0.1', resolve));

export const chrome = await launch({
  intercept: [],
  args: [
    `--host-resolver-rules=MAP ims-na1.adobelogin.com:443 127.0.0.1:${ims.address().port}`,
    '--ignore-certificate-errors',
  ],
});

export const origin = new URL(chrome.url).origin;

export const opspile = fakeOpspile({ accounts });

export const configs = [];

const network = await fakeLlm(chrome.cdp, {
  hosts: [ADOBE, `${origin}/api/support/`],
  answer: async (request, raw) => {
    if (request.url.startsWith(ADOBE)) {
      configs.push(request.url);
      return {
        status: 200,
        headers: [['content-type', 'application/json']],
        body: Buffer.from(
          JSON.stringify({
            clientId: 'experience-catalyst-prod',
            scopes: SCOPES,
            imsEnvironment: 'prod',
            models: [],
          })
        ),
      };
    }
    return opspile.answer(request, raw);
  },
});

after(async () => {
  ims.close();
  await network.close();
  await chrome.close();
  rmSync(certs, { recursive: true, force: true });
});

export const calls = () => opspile.state.calls;

export async function eventually(check, what, ms = 30000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`${what}: still false after ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export const changes = () => calls().filter((call) => call.path === 'changes');

export const lists = () =>
  calls().filter((call) => call.path === 'threads' && call.method === 'GET');
