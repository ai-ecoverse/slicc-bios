import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '@ai-ecoverse/slicc-cdp';
import { chromium } from 'playwright-core';

export const STEP = 60000;

async function selfSigned() {
  const dir = await mkdtemp(join(tmpdir(), 'lease-site-'));
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-nodes',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-subj',
        '/CN=lease-site',
        '-days',
        '1',
        '-keyout',
        join(dir, 'key'),
        '-out',
        join(dir, 'cert'),
      ],
      { stdio: 'ignore' }
    );
    return { key: await readFile(join(dir, 'key')), cert: await readFile(join(dir, 'cert')) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function signedInSite() {
  const tls = await selfSigned();
  const spki = createHash('sha256')
    .update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64');
  const cookie = `__Host-session=${randomBytes(24).toString('hex')}`;
  const sockets = new Set();
  let submitted = 0;
  let sites;
  const html = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="en">${body}</html>`);
  };
  const server = createServer(tls, (req, res) => {
    const host = req.headers.host;
    if (host === new URL(sites.billing).host) {
      if (req.url === '/sign-in') {
        res.writeHead(302, {
          'set-cookie': `${cookie}; Secure; HttpOnly; SameSite=Strict; Path=/`,
          location: '/',
        });
        return res.end();
      }
      if (req.headers.cookie !== cookie)
        return html(res, 401, '<title>Sign in</title><p>Sign in to see your invoices</p>');
      if (req.method === 'POST' && req.url === '/notes') {
        submitted++;
        return html(res, 200, '<title>Saved</title><p>Note saved</p>');
      }
      if (req.url === '/')
        return html(
          res,
          200,
          `<title>Billing</title><h1>Invoices</h1><p>Signed in as the owner</p><p id="invoice">Invoice 1042 · paid</p><form method="post" action="/notes"><label>Note<input name="note"></label><button>Save</button></form><a href="${sites.receipt}/r/1042">View receipt</a>`
        );
    }
    if (host === new URL(sites.receipt).host && req.url === '/r/1042')
      return html(res, 200, '<title>Receipt</title><p>Receipt 1042</p>');
    res.writeHead(404);
    res.end();
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  sites = {
    billing: `https://billing.example.test:${port}`,
    receipt: `https://receipt.example.test:${port}`,
  };
  return {
    sites,
    spki,
    submitted: () => submitted,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        for (const socket of sockets) socket.destroy();
      }),
  };
}

export async function ownerBrowser(t, site, home) {
  const profile = join(home, 'owner');
  const owner = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH ?? (await findBrowser())?.executable,
    headless: true,
    args: [
      '--remote-debugging-port=0',
      '--use-mock-keychain',
      '--no-proxy-server',
      `--ignore-certificate-errors-spki-list=${site.spki}`,
      '--host-resolver-rules=MAP *.example.test 127.0.0.1',
    ],
  });
  t.after(() => owner.close());
  const page = owner.pages()[0];
  await page.goto(`${site.sites.billing}/sign-in`);
  await page.getByText('Invoice 1042').waitFor({ timeout: STEP });
  const session = (await owner.cookies(site.sites.billing)).map(
    ({ name, httpOnly, secure, sameSite }) => ({ name, httpOnly, secure, sameSite })
  );
  assert.deepEqual(session, [
    { name: '__Host-session', httpOnly: true, secure: true, sameSite: 'Strict' },
  ]);
  const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
  assert.ok(port > 1023 && (port < 9222 || port > 9229), `disposable owner port ${port}`);
  return { owner, page, endpoint: `http://127.0.0.1:${port}` };
}

export function terminal(t, argv, env) {
  const child = spawn('python3', ['-c', 'import pty,sys; pty.spawn(sys.argv[1:])', ...argv], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let screen = '';
  let seen = 0;
  const waiting = new Set();
  const look = (chunk) => {
    screen += chunk;
    for (const wait of [...waiting]) wait();
  };
  child.stdout.on('data', look);
  child.stderr.on('data', look);
  const exited = new Promise((resolve) => child.on('exit', resolve));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
  });
  return {
    wait(text, ms = STEP) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const at = screen.indexOf(text, seen);
          if (at === -1) return;
          waiting.delete(check);
          clearTimeout(timer);
          seen = at + text.length;
          resolve(screen.slice(0, seen));
        };
        const timer = setTimeout(() => {
          waiting.delete(check);
          reject(
            new Error(`the review never printed ${JSON.stringify(text)}; it showed:\n${screen}`)
          );
        }, ms);
        waiting.add(check);
        check();
      });
    },
    keys: (text) => child.stdin.write(text),
    exited,
  };
}

export function followers(endpoint) {
  return execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(
      ([, binary, stdin, command, flag, browser]) =>
        /\/slicc$/.test(binary ?? '') &&
        stdin === '-' &&
        command === 'follow' &&
        flag === '--lease-browser' &&
        browser === endpoint
    )
    .map(([pid]) => Number(pid));
}
