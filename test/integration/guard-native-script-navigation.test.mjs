import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { findBrowser, installBrowser } from '@ai-ecoverse/slicc-cdp';
import { guest, nativeBrowser, nativeHome, nativeRoute } from './native-jerk-case.mjs';
import { requireWatcherAgent, watcherAgent } from './native-watcher-agent.mjs';
import { within } from './remote-cdp-waits.mjs';

async function catalog(cleanup) {
  const gets = new Map();
  let returns = 0;
  const html = { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' };
  const server = createServer((req, res) => {
    const url = `http://${req.headers.host}${req.url}`;
    if (req.headers.host === `localhost:${port}` && req.url.split('?')[0] === '/return') returns++;
    if (req.method !== 'GET' || ![start, relay, source, preview, final].includes(url))
      return res.writeHead(404).end();
    gets.set(url, (gets.get(url) ?? 0) + 1);
    if (url === start || url === relay)
      return res
        .writeHead(302, { location: url === start ? relay : source, 'Cache-Control': 'no-store' })
        .end();
    res.writeHead(200, html);
    if (url === preview)
      return res.end('<!doctype html><title>Preview</title><p>Library updates</p>');
    if (url === final) return res.end('<!doctype html><title>Reading list</title>');
    res.end(`<!doctype html><title>Library</title>
      <iframe title="Index"></iframe><iframe title="Notes"></iframe><iframe title="Preview"></iframe>
      <button id="show">Show preview</button><button id="hide">Hide preview</button><button id="next">Open reading list</button>
      <script>
        const preview = document.querySelector('iframe[title=Preview]');
        show.onclick = () => { preview.src = '/preview'; };
        hide.onclick = () => { preview.src = 'about:blank'; };
        next.onclick = event => { if (event.isTrusted && navigator.userActivation.isActive) location.assign(${JSON.stringify(final)}); };
      </script>`);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  cleanup(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const port = server.address().port;
  const start = `http://localhost:${port}/open`;
  const callback = `http://localhost:${port}/return`;
  const relay = `http://directory.test:${port}/entry`;
  const source = `http://library.test:${port}/browse`;
  const preview = `http://library.test:${port}/preview`;
  const final = `http://reading.test:${port}/list`;
  return { start, relay, source, preview, final, callback, gets, returns: () => returns };
}

async function observePlacement() {
  const { localLinks } = await import(new URL('link.js', location.href));
  const { linkWitness } = await import(new URL('link-placement.js', location.href));
  const links = [...localLinks().links.values()];
  if (links.length !== 1) throw new Error('expected one native link');
  const exit = links[0].exit;
  const original = exit.cdp;
  const opened = new Set();
  let plain = 0;
  exit.cdp = async (...args) => {
    const connection = await original.apply(exit, args);
    if (args[1] === true) {
      const wire = linkWitness(connection);
      if (!wire) plain++;
      else if (opened.size < 32) opened.add(wire);
    }
    return connection;
  };
  globalThis.fixturePlacement = () => ({
    negotiated: [...opened].filter((wire) => wire.epoch()).length,
    plain,
  });
}

const scheduling = [
  '--enable-features=ForceForegroundPriorityForAllTabs',
  '--disable-features=IntensiveWakeUpThrottling',
];

const build = '159.0.8154.59';

async function prepared(t, agent, cleanup) {
  if (!agent) {
    const executable = process.env.CHROME_PATH ?? (await findBrowser())?.executable;
    assert.ok(executable, 'hosted Chrome for Testing is required');
    return { executable };
  }
  const provisioned = await within(
    installBrowser({ version: build, withDeps: false }),
    300000,
    `setup-inconclusive: Chrome for Testing ${build} install`
  );
  assert.equal(provisioned.version, build, 'setup-inconclusive: provisioned CfT version');
  const installed = await findBrowser({ version: build });
  assert.equal(installed?.source, 'installed', 'setup-inconclusive: exact installed CfT required');
  assert.equal(installed.version, build);
  t.diagnostic(
    `CfT ${build} ${provisioned.installed ? 'downloaded and verified' : 'already installed'}`
  );
  return {
    executable: installed.executable,
    beforeAttach: async ({ page, vault, chromeVersion }) => {
      assert.equal(chromeVersion, build, 'setup-inconclusive: running browser version');
      await page.waitForFunction(
        (origin) =>
          URL.parse(document.querySelector('iframe[data-vault=core]')?.src)?.origin === origin &&
          document.querySelector('slicc-app')?.model?.vault?.availability() === 'ready',
        vault.origin,
        { timeout: 60000 }
      );
      await watcherAgent(page, cleanup, (line) => t.diagnostic(`before native attach: ${line}`));
    },
  };
}

for (const agent of [false, true])
  test(`native link 1.94.0, jerk 1.11.6, no watchers, ${agent ? `the real agent and fixture model, CfT ${build}` : 'no agent, hosted CfT'}: a create that redirects twice onto a page with child-frame activity, then navigates its root by a trusted script, lands on the ordinary destination`, {
    skip:
      process.env.GITHUB_ACTIONS !== 'true' ||
      process.platform !== 'linux' ||
      process.arch !== 'x64',
    timeout: (agent ? 40 : 10) * 60000,
  }, async (t) => {
    const { home, cleanup } = await nativeHome(t);
    const site = await catalog(cleanup);
    t.after(() => assert.equal(site.returns(), 0, 'no method reached the app-return listener'));
    const { executable, beforeAttach } = await prepared(t, agent, cleanup);
    const { page, context, options, chromeVersion } = await nativeBrowser(home, {
      executable,
      tools: false,
      cleanup,
      beforeAttach,
      diagnostic: (line) => t.diagnostic(line),
      args: [
        ...scheduling,
        '--host-resolver-rules=MAP directory.test 127.0.0.1, MAP library.test 127.0.0.1, MAP reading.test 127.0.0.1',
      ],
    });
    t.diagnostic(
      `Chrome ${chromeVersion}; agent=${agent}; options=${[...options, ...scheduling].join(',')}; three synthetic site mappings to loopback`
    );
    const config = `[providers.library]
name = "Library fixture"
env = ["LIBRARY_FIXTURE"]
cors_origins = ["${new URL(site.start).origin}"]
[providers.library.oauth]
mode = "loopback"
flow = "implicit"
authorize_url = "${site.start}"
client_id = "library-fixture"
redirect_uri = "${site.callback}"
capture = { at = "callback", from = "body", param = "unused" }
timeout = "4m"
`;
    const run = (command) =>
      page.evaluate(guest, { command, name: 'library', variable: 'LIBRARY_FIXTURE', config });
    assert.equal(await within(run('setup'), 180000, 'installed guest'), 'installed');
    assert.equal(await within(run('version'), 30000, 'guest image and version'), '1.11.6');
    if (agent) await requireWatcherAgent(page, (line) => t.diagnostic(line));
    await page.evaluate(observePlacement);
    assert.equal(await page.evaluate(nativeRoute, '1.94.0'), true, 'native route');
    await navigate(t, page, context, site, run, () => {});
  });

async function navigate(t, page, context, site, run, check) {
  let guestStatus = 'running';
  const opened = context.waitForEvent('page', { timeout: 60000 });
  void run('create').then(
    (status) => {
      guestStatus = status;
    },
    () => {
      guestStatus = 'unavailable';
    }
  );
  const tab = await opened;
  await tab.waitForURL(site.source, { waitUntil: 'load', timeout: 60000 });
  assert.deepEqual(
    [site.start, site.relay, site.source].map((url) => site.gets.get(url)),
    [1, 1, 1]
  );
  assert.equal(
    tab.frames().filter((f) => f.parentFrame() === tab.mainFrame() && f.url() === 'about:blank')
      .length,
    3
  );
  const child = (req) =>
    req.url() === site.preview &&
    req.isNavigationRequest() &&
    req.frame().parentFrame() === tab.mainFrame();
  let childAborted = false;
  tab.on('requestfailed', (req) => {
    if (child(req) && req.failure()?.errorText === 'net::ERR_ABORTED') childAborted = true;
  });
  const previewRequested = tab.waitForRequest(child, { timeout: 15000 });
  await Promise.all([
    previewRequested,
    tab.getByRole('button', { name: 'Show preview' }).click({ noWaitAfter: true, timeout: 15000 }),
  ]);
  await tab
    .getByRole('button', { name: 'Hide preview' })
    .click({ noWaitAfter: true, timeout: 15000 });
  assert.equal(tab.mainFrame().url(), site.source);
  assert.equal(guestStatus, 'running', 'consumer active before the gesture');
  const placement = await page.evaluate(() => globalThis.fixturePlacement());
  t.diagnostic(
    `native 1.94.0, jerk 1.11.6: two redirects, source loaded, preview GET=${site.gets.get(site.preview) ?? 0}, childAborted=${childAborted}, placement ${JSON.stringify(placement)}`
  );
  assert.ok(
    placement.negotiated > 0 && placement.plain === 0,
    'live negotiated guard OPEN during create'
  );
  const reader = await context.newCDPSession(tab);
  await reader.send('Page.enable');
  await reader.send('Network.enable', { maxPostDataSize: 0 });
  const root = (await reader.send('Page.getFrameTree')).frameTree.frame.id;
  const outcome = Promise.withResolvers();
  let requested = false,
    committed = false,
    loaded = false,
    failure = 'none',
    id;
  reader.on('Page.frameRequestedNavigation', (p) => {
    if (p.frameId === root && p.url === site.final && p.reason === 'scriptInitiated')
      requested = true;
  });
  reader.on('Network.requestWillBeSent', (p) => {
    if (p.frameId === root && p.type === 'Document' && p.request.url === site.final)
      id = p.requestId;
  });
  reader.on('Network.loadingFailed', (p) => {
    if (p.requestId !== id || p.type !== 'Document') return;
    failure =
      p.errorText === 'net::ERR_BLOCKED_BY_CLIENT' && p.blockedReason === 'inspector'
        ? 'inspector-block'
        : 'other';
    outcome.resolve();
  });
  tab.on('framenavigated', (frame) => {
    if (frame === tab.mainFrame()) committed = frame.url() === site.final;
  });
  tab.on('load', () => {
    if (committed && tab.url() === site.final) {
      loaded = true;
      outcome.resolve();
    }
  });
  const seen = () => ({
    requested,
    rootDocument: Boolean(id),
    finalGET: site.gets.get(site.final) ?? 0,
    committed,
    loaded,
    failure,
    returnReceipts: site.returns(),
  });
  try {
    check();
    await tab
      .getByRole('button', { name: 'Open reading list' })
      .click({ noWaitAfter: true, timeout: 15000 });
    await within(outcome.promise, 30000, () => `root navigation: ${JSON.stringify(seen())}`);
    assert.deepEqual(seen(), {
      requested: true,
      rootDocument: true,
      finalGET: 1,
      committed: true,
      loaded: true,
      failure: 'none',
      returnReceipts: 0,
    });
  } finally {
    t.diagnostic(
      `root script navigation: ${JSON.stringify(seen())}; childAborted=${childAborted}; guest=${guestStatus}`
    );
  }
}
