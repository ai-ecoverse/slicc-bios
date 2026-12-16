import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { findBrowser } from '@ai-ecoverse/slicc-cdp';
import { nativeBrowser } from './native-jerk-case.mjs';
import { exe, invoke, published, setup } from './published-playwright-goto.mjs';
import { within } from './remote-cdp-waits.mjs';

async function sites(cleanup) {
  const gets = new Map();
  const server = createServer((req, res) => {
    const url = `http://${req.headers.host}${req.url}`;
    if (req.method === 'GET') gets.set(url, (gets.get(url) ?? 0) + 1);
    const move = redirects.get(url);
    if (move) return res.writeHead(302, { location: move, 'cache-control': 'no-store' }).end();
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    res.end('<!doctype html><title>Ordinary page</title>');
  });
  const redirects = new Map();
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
  for (const n of [1, 2]) redirects.set(`${start}/hop/${n}`, `${end}/confirm/${n}`);
  return { direct: `${start}/start`, redirects, gets };
}

async function measure(t, tab, command, first, final, gets) {
  const loaded = Promise.withResolvers();
  let rootCommit = false;
  let rootLoad = false;
  const commit = (frame) => {
    if (frame === tab.mainFrame()) rootCommit = frame.url() === final;
  };
  const load = () => {
    if (rootCommit && tab.url() === final) {
      rootLoad = true;
      loaded.resolve();
    }
  };
  tab.on('framenavigated', commit);
  tab.on('load', load);
  const seen = () => ({
    firstGET: gets.get(first) ?? 0,
    finalGET: gets.get(final) ?? 0,
    rootCommit,
    rootLoad,
  });
  let exit = 'not-seen';
  try {
    exit = await within(
      command('goto', first),
      30000,
      () => `published goto exit: ${JSON.stringify(seen())}`
    );
    await within(
      loaded.promise,
      10000,
      () => `root load after goto: ${JSON.stringify(seen())}`
    ).catch(() => {});
    return { exit, ...seen() };
  } finally {
    tab.off('framenavigated', commit);
    tab.off('load', load);
    t.diagnostic(
      `published goto ${new URL(first).pathname}: ${JSON.stringify({ exit, ...seen() })}`
    );
  }
}

for (const version of ['1.92.2', '1.94.0'])
  test(`published playwright-cli 2.16.3: direct goto and two cross-site redirects on native link ${version}`, {
    skip:
      process.env.GITHUB_ACTIONS !== 'true' ||
      process.platform !== 'linux' ||
      process.arch !== 'x64',
    timeout: 600000,
  }, async (t) => {
    const executable = process.env.CHROME_PATH ?? (await findBrowser())?.executable;
    assert.ok(executable, 'hosted Chrome for Testing is required');
    const home = await mkdtemp(join(tmpdir(), 'native-federated-'));
    const cleanups = [() => rm(home, { recursive: true, force: true })];
    const cleanup = (f) => cleanups.push(f);
    try {
      const { direct, redirects, gets } = await sites(cleanup);
      const { page, context } = await nativeBrowser(home, {
        version,
        executable,
        cleanup,
        diagnostic: (line) => t.diagnostic(line),
        args: ['--host-resolver-rules=MAP start.test 127.0.0.1, MAP federated.test 127.0.0.1'],
      });
      const runtime = await page.evaluate(() => globalThis.sliccLinkedBrowsers()[0].runtime);
      const installed = await page.evaluate(setup, [exe, await published()]);
      assert.deepEqual(installed, {
        code: 0,
        exactVersion: true,
        route: 'link',
        extension: undefined,
      });
      const command = (...args) => page.evaluate(invoke, [exe, ['--runtime', runtime, ...args]]);
      const [tab, opened] = await Promise.all([
        context.waitForEvent('page', { timeout: 30000 }),
        within(command('open', 'about:blank'), 30000, 'published open on linked browser'),
      ]);
      assert.equal(opened, 0, 'published open exit');
      assert.equal(tab.url(), 'about:blank');
      const rows = [];
      for (const [first, final] of [[direct, direct], ...redirects])
        rows.push(await measure(t, tab, command, first, final, gets));
      for (const row of rows)
        assert.deepEqual(row, {
          exit: 0,
          firstGET: 1,
          finalGET: 1,
          rootCommit: true,
          rootLoad: true,
        });
    } finally {
      for (const close of cleanups.reverse())
        await within(close(), 10000, 'native fixture shutdown');
    }
  });
