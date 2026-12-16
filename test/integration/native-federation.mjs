import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '@ai-ecoverse/slicc-cdp';
import { nativeBrowser } from './native-jerk-case.mjs';
import { within } from './remote-cdp-waits.mjs';

export const hosted = {
  skip:
    process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'linux' || process.arch !== 'x64',
  timeout: 600000,
};

async function sites(cleanup) {
  const gets = new Map();
  const redirects = new Map();
  let callbackReceipts = 0;
  const server = createServer((req, res) => {
    const url = `http://${req.headers.host}${req.url}`;
    if (req.headers.host === new URL(callback).host) {
      callbackReceipts++;
      return res.writeHead(404).end();
    }
    if (req.method === 'GET') gets.set(url, (gets.get(url) ?? 0) + 1);
    const move = redirects.get(url);
    if (move) return res.writeHead(302, { location: move, 'cache-control': 'no-store' }).end();
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    res.end(
      `<!doctype html><title>Ordinary page</title><a href="${url === direct ? hop : callback}">Next</a>`
    );
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  cleanup(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const start = `http://start.test:${server.address().port}`;
  const end = `http://federated.test:${server.address().port}`;
  const callback = `http://app-return.test:${server.address().port}/complete`;
  const direct = `${start}/start`;
  const hop = `${start}/hop/1`;
  for (const n of [1, 2]) redirects.set(`${start}/hop/${n}`, `${end}/confirm/${n}`);
  return { direct, hop, callback, callbackReceipts: () => callbackReceipts, redirects, gets };
}

export async function nativeFederation(t, version) {
  const executable = process.env.CHROME_PATH ?? (await findBrowser())?.executable;
  assert.ok(executable, 'hosted Chrome for Testing is required');
  const home = await mkdtemp(join(tmpdir(), 'native-federated-'));
  const cleanups = [() => rm(home, { recursive: true, force: true })];
  const cleanup = (f) => cleanups.push(f);
  t.after(async () => {
    for (const close of cleanups.reverse()) await within(close(), 10000, 'native fixture shutdown');
  });
  const site = await sites(cleanup);
  const { page, context } = await nativeBrowser(home, {
    version,
    executable,
    cleanup,
    diagnostic: (line) => t.diagnostic(line),
    args: [
      '--host-resolver-rules=MAP start.test 127.0.0.1, MAP federated.test 127.0.0.1, MAP app-return.test 127.0.0.1',
    ],
  });
  const runtime = await page.evaluate(() => globalThis.sliccLinkedBrowsers()[0].runtime);
  return { ...site, page, context, runtime };
}
