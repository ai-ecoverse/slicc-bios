import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { devtools as boundPort, debuggerUrl, launch } from './chrome.mjs';
import { extensionOver } from './fake-extension.mjs';

export const MARK = 'FRAGMENT-MARK';

const certs = mkdtempSync(join(tmpdir(), 'slicc-held-'));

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

export const idp = { finish: false, authorized: 0 };

const ims = createHttps(
  { key: readFileSync(join(certs, 'key.pem')), cert: readFileSync(join(certs, 'cert.pem')) },
  (req, res) => {
    const url = new URL(req.url, 'https://ims-na1.adobelogin.com');
    if (url.pathname === '/ims/authorize/v2') {
      idp.authorized += 1;
      const state = JSON.parse(Buffer.from(url.searchParams.get('state'), 'base64').toString());
      const back = `${state.origin}/auth/callback?nonce=${state.nonce}#access_token=${MARK}-callback&token_type=bearer&expires_in=60`;
      const next = new URLSearchParams(idp.finish ? { back } : { child: '1' });
      res.writeHead(302, {
        location: `/landing?${next}#access_token=${MARK}-idp&token_type=bearer`,
      });
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    const frame =
      url.pathname === '/landing'
        ? `<iframe src="http://localhost:${plain.address().port}/frame#access_token=${MARK}-frame"></iframe>`
        : '';
    res.end(`<!doctype html><title>Sign in to Adobe</title><h1>Sign in</h1>${frame}<script>
const asked = new URLSearchParams(location.search);
if (asked.get('child')) window.open('/idp-child?grand=1#access_token=${MARK}-child', 'idp-child', 'popup');
if (asked.get('grand')) window.open('/idp-grandchild#access_token=${MARK}-grandchild', 'idp-grandchild', 'popup');
if (asked.get('back')) setTimeout(() => location.replace(asked.get('back')), 3000);
</script>`);
  }
);

await new Promise((resolve) => ims.listen(0, '127.0.0.1', resolve));

export const plain = createHttp((req, res) => {
  const url = new URL(req.url, 'http://x');
  const open = url.searchParams.get('open');
  const later = url.searchParams.get('later');
  const script = open
    ? `window.open(${JSON.stringify(`/${open}`)}, 'opened', 'popup');`
    : later
      ? `const w = window.open('about:blank', 'later', 'popup'); w.location = ${JSON.stringify(later)};`
      : '';
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(`<!doctype html><title>plain ${url.pathname}</title><script>${script}</script>`);
});

await new Promise((resolve) => plain.listen(0, '127.0.0.1', resolve));

export const ordinary = (path) => `http://localhost:${plain.address().port}${path}`;

export const chrome = await launch({
  args: [
    `--host-resolver-rules=MAP ims-na1.adobelogin.com:443 127.0.0.1:${ims.address().port}, MAP vault.sliccy.ai 127.0.0.1`,
    '--ignore-certificate-errors',
    '--disable-popup-blocking',
  ],
});

export const { port } = await boundPort(chrome);

after(() => {
  chrome.close();
  ims.close();
  plain.close();
  rmSync(certs, { recursive: true, force: true });
});

const browser = await debuggerUrl(port);

export const fakeExtension = extensionOver(browser);

export const devtools = (path) => fetch(`http://127.0.0.1:${port}${path}`).then((r) => r.json());

export function debugSignIn() {
  globalThis.sliccLoginDebug = true;
  globalThis.sliccKernelDebug = true;
  localStorage.setItem('slicc-os.sign-in', 'relay');
}

export async function navigate(targetId, url) {
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await chrome.cdp.send('Page.navigate', { url }, sessionId);
  await chrome.cdp.send('Target.detachFromTarget', { sessionId });
  for (let n = 0; n < 100; n += 1) {
    const tab = (await devtools('/json/list')).find((one) => one.id === targetId);
    if (tab?.url === url) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${targetId} never reached ${url}`);
}

export async function guarded(page, via, name) {
  await page.evaluate(
    async ([via, name]) => {
      const connection = await globalThis.sliccBrowserHook({
        runtime: via,
        stamp: { uid: 0, user: 'root' },
      });
      const pending = new Map();
      const events = [];
      let next = 0;
      connection.onmessage = (text) => {
        const message = JSON.parse(text);
        if (message.id !== undefined) {
          pending.get(message.id)?.(message);
          pending.delete(message.id);
          return;
        }
        events.push(text);
      };
      window.agents ??= {};
      window.agents[name] = {
        events,
        close: () => connection.close(),
        send: (method, params = {}, sessionId) =>
          new Promise((resolve) => {
            next += 1;
            const id = next;
            const timer = setTimeout(() => {
              pending.delete(id);
              resolve({ error: { message: `${method} got no answer` } });
            }, 20000);
            pending.set(id, (message) => {
              clearTimeout(timer);
              resolve(message);
            });
            connection.send(
              JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })
            );
          }),
      };
    },
    [via, name]
  );
  const send = (method, params, sessionId) =>
    page.evaluate(
      ([n, m, p, s]) => window.agents[n].send(m, p, s),
      [name, method, params, sessionId]
    );
  const seen = () => page.evaluate((n) => window.agents[n].events.join('\n'), name);
  return { send, seen, close: () => page.evaluate((n) => window.agents[n].close(), name) };
}

export async function tabWhere(match) {
  for (let n = 0; n < 150; n += 1) {
    const found = (await devtools('/json/list')).find(match);
    if (found) return found.id;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `no tab matched ${match}: ${(await devtools('/json/list')).map((tab) => tab.url).join(' ')}`
  );
}

export const close = (ids) =>
  Promise.all(ids.map((id) => fetch(`http://127.0.0.1:${port}/json/close/${id}`))).catch(() => {});

export async function unreachable(agent, ids) {
  const { result } = await agent.send('Target.getTargets');
  assert.ok(result, 'getTargets answered');
  const listed = result.targetInfos.map((info) => info.targetId);
  for (const [name, targetId] of Object.entries(ids)) {
    assert.ok(!listed.includes(targetId), `${name} is listed`);
    for (const method of [
      'Target.attachToTarget',
      'Target.getTargetInfo',
      'Target.activateTarget',
    ]) {
      const answer = await agent.send(method, { targetId, flatten: true });
      assert.ok(answer.error, `${method} on ${name} wasn't refused: ${JSON.stringify(answer)}`);
      assert.ok(!JSON.stringify(answer).includes(MARK));
    }
  }
  assert.ok(!JSON.stringify(result).includes(MARK));
  assert.ok(!(await agent.seen()).includes(MARK), 'an event carried the fragment');
}

export const UNHELD =
  "SLICC couldn't keep the sign-in window out of reach of browser automation, so it didn't open the sign-in. Try again.";

export async function ended(page, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const answer = await page.evaluate(() => window.signInAnswer);
    if (answer) return answer;
    if (Date.now() > end) throw new Error('the sign-in never ended');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

export function startSignIn(page) {
  return page.evaluate(() => {
    window.signInAnswer = null;
    void globalThis
      .sliccLogin('adobe', async () => ({ clientId: 'test-client', scopes: 'openid' }))
      .then(
        (token) => `resolved ${typeof token}`,
        (error) => error.message
      )
      .then((answer) => {
        window.signInAnswer = answer;
      });
  });
}
