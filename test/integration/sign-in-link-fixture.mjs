import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { boot } from './bios.mjs';
import { debuggerUrl, devtools, launch } from './chrome.mjs';
import { linkNode } from './linked-node.mjs';

const RELAY = 'https://www.sliccy.ai/auth/callback';

export const MARK = 'LINK-SIGN-IN-BODY';

export const HELD_MARK = 'LINK-HELD-BODY';

export const hits = new Map();

const site = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const hit = `${url.hostname}${url.pathname}`;
  hits.set(hit, (hits.get(hit) ?? 0) + 1);
  res.writeHead(200, { 'content-type': 'text/html' });
  if (url.pathname === '/ims/authorize/v2')
    return res.end(`<!doctype html><title>${MARK}-title</title><h1>${MARK}</h1>`);
  if (url.pathname.startsWith('/held'))
    return res.end(`<!doctype html><title>${HELD_MARK}-title</title><h1>${HELD_MARK}</h1>`);
  res.end(`<!doctype html><title>plain ${url.pathname}</title><h1>plain</h1>`);
});

await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));

const port = site.address().port;

export const CALLBACK_ONLY = `http://idp.test:${port}/ims/authorize/v2?client_id=any&redirect_uri=${encodeURIComponent(RELAY)}&response_type=token`;

export const ORDINARY_ORIGIN = `http://ordinary.test:${port}`;

export const ORDINARY = `${ORDINARY_ORIGIN}/page`;

const certs = mkdtempSync(join(tmpdir(), 'slicc-sign-in-link-'));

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

const ims = createHttps(
  { key: readFileSync(join(certs, 'key.pem')), cert: readFileSync(join(certs, 'cert.pem')) },
  (req, res) => {
    const url = new URL(req.url, 'https://ims-na1.adobelogin.com');
    if (url.pathname === '/ims/authorize/v2') {
      res.writeHead(302, { location: `/landing?child=1#access_token=${HELD_MARK}-idp` });
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>${HELD_MARK} ${url.pathname}</title><h1>${HELD_MARK}</h1><script>
if (new URLSearchParams(location.search).get('child')) window.open('/idp-child#access_token=${HELD_MARK}-child', 'idp-child', 'popup');
</script>`);
  }
);

await new Promise((resolve) => ims.listen(0, '127.0.0.1', resolve));

export const chrome = await launch({
  tools: false,
  args: [
    `--host-resolver-rules=MAP idp.test 127.0.0.1, MAP ordinary.test 127.0.0.1, MAP ims-na1.adobelogin.com:443 127.0.0.1:${ims.address().port}`,
    '--ignore-certificate-errors',
    '--disable-popup-blocking',
    '--remote-allow-origins=*',
  ],
});

const { port: debugging } = await devtools(chrome);

export const browserUrl = await debuggerUrl(debugging);

const SEVEN_ORIGIN = new URL(chrome.url).origin;

after(() => {
  chrome.close();
  site.close();
  ims.close();
  rmSync(certs, { recursive: true, force: true });
});

export const listed = () => fetch(`http://127.0.0.1:${debugging}/json/list`).then((r) => r.json());

export async function waitFor(name, found, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await found();
    if (value) return value;
    if (Date.now() > end) throw new Error(`no ${name} in ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

export function debugSignIn() {
  globalThis.sliccKernelDebug = true;
  globalThis.sliccLoginDebug = true;
  localStorage.setItem('slicc-os.sign-in', 'relay');
}

export async function sevenOverLink(t) {
  const page = await chrome.page(t);
  await page.init(debugSignIn);
  await boot(page, undefined, { tools: false });
  await linkNode(t, page, debugging, 'seven-browser', { seven: true, origins: [SEVEN_ORIGIN] });
  const linked = await page.evaluate(() =>
    globalThis.sliccLinkedBrowsers().map(({ seven, local }) => ({ seven, local }))
  );
  assert.ok(
    linked.some((browser) => browser.seven && browser.local),
    `a local seven browser on the link: ${JSON.stringify(linked)}`
  );
  return page;
}

export async function guarded(page, name) {
  await page.evaluate(async (name) => {
    const connection = await globalThis.sliccBrowserHook({
      caller: { kind: 'device', id: name, name },
    });
    const pending = new Map();
    const messages = [];
    let next = 0;
    connection.onmessage = (text) => {
      messages.push(text);
      const message = JSON.parse(text);
      if (message.id === undefined) return;
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    };
    window.agents ??= {};
    window.agents[name] = {
      messages,
      close: () => connection.close(),
      send: (method, params = {}, sessionId) =>
        new Promise((resolve) => {
          next += 1;
          const id = next;
          const timer = setTimeout(() => {
            pending.delete(id);
            resolve({ error: { message: `${method} got no answer in 20 s` } });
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
  }, name);
  const send = (method, params, sessionId) =>
    page.evaluate(
      ([n, m, p, s]) => window.agents[n].send(m, p, s),
      [name, method, params, sessionId]
    );
  const seen = () => page.evaluate((n) => window.agents[n].messages.join('\n'), name);
  return { send, seen, close: () => page.evaluate((n) => window.agents[n].close(), name) };
}

export async function reach(agent, targetId) {
  const { result } = await agent.send('Target.getTargets');
  const attached = await agent.send('Target.attachToTarget', { targetId, flatten: true });
  const seen = {
    listed: (result?.targetInfos ?? []).some((info) => info.targetId === targetId),
    info: (await agent.send('Target.getTargetInfo', { targetId })).error?.message ?? 'answered',
    attach: attached.error?.message ?? 'attached',
  };
  const sessionId = attached.result?.sessionId;
  if (sessionId) {
    const read = await agent.send(
      'Runtime.evaluate',
      { expression: 'document.title + " " + document.body.innerText', returnByValue: true },
      sessionId
    );
    seen.read = read.error?.message ?? read.result?.result?.value;
    await agent.send('Target.detachFromTarget', { sessionId });
  }
  return seen;
}

export async function onRoute(agent, route) {
  const version = await agent.send('Browser.getVersion');
  assert.equal(version.result?.slicc?.route, route, JSON.stringify(version));
}

export async function diagnose(page, agent) {
  const { targetInfos } = await chrome.cdp.send('Target.getTargets').catch((error) => ({
    targetInfos: [{ error: error.message }],
  }));
  const seven = await page
    .evaluate(async () => {
      const read = (key) => localStorage.getItem(key);
      const devtools = globalThis.crestDevTools?.webSocketDebuggerUrl;
      const socket = devtools
        ? await new Promise((resolve) => {
            const ws = new WebSocket(devtools);
            const timer = setTimeout(() => resolve('no answer in 5 s'), 5000);
            ws.onopen = () => {
              clearTimeout(timer);
              ws.close();
              resolve('opens');
            };
            ws.onerror = () => {
              clearTimeout(timer);
              resolve('refused');
            };
          })
        : 'no DevTools port offered';
      return {
        held: JSON.parse(read('slicc-os.held-targets') ?? '[]'),
        inFlight: read('slicc-os.sign-in-flight'),
        extension: Boolean(globalThis.sliccExtension),
        devtools: socket,
        linked: (globalThis.sliccLinkedBrowsers?.() ?? []).map(({ runtime, seven, local }) => ({
          runtime,
          seven,
          local,
        })),
      };
    })
    .catch((error) => ({ error: error.message }));
  const guard = agent
    ? await agent
        .send('Target.getTargets')
        .then((answer) =>
          answer.error
            ? answer.error.message
            : answer.result.targetInfos.map(({ targetId, type, url, attached }) => ({
                targetId,
                type,
                url,
                attached,
              }))
        )
        .catch((error) => error.message)
    : 'no guarded client yet';
  return JSON.stringify({
    chrome: targetInfos.map(({ targetId, type, url, attached, openerId, error }) => ({
      targetId,
      type,
      url: url?.split('#')[0],
      attached,
      openerId,
      held: seven.held?.includes(targetId),
      error,
    })),
    seven,
    guard,
    idpHits: hits.get('idp.test/ims/authorize/v2') ?? 0,
  });
}

export async function unreachable(agent, ids, page) {
  for (const [name, targetId] of Object.entries(ids)) {
    const seen = await reach(agent, targetId);
    const kept =
      seen.listed === false &&
      /^slicc: refused:/.test(seen.info) &&
      /^slicc: refused:/.test(seen.attach);
    if (!kept)
      assert.fail(`${name} is reachable: ${JSON.stringify(seen)} ${await diagnose(page, agent)}`);
  }
  if ((await agent.seen()).includes(HELD_MARK))
    assert.fail(`a held page reached the client: ${await diagnose(page, agent)}`);
}
