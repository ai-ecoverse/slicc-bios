import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { findBrowser } from '@ai-ecoverse/slicc-cdp';
import { guest, nativeBrowser, nativeHome, nativeRoute } from './native-jerk-case.mjs';
import { observeNavigationNotice } from './native-notice-observer.mjs';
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

const build = '159.0.8154.59';
const scheduling = [
  '--enable-features=ForceForegroundPriorityForAllTabs',
  '--disable-features=IntensiveWakeUpThrottling',
];

test('notice attribution for one ordinary root navigation with the released native consumer and no watchers', {
  skip:
    process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'linux' || process.arch !== 'x64',
  timeout: 600000,
}, async (t) => {
  const { home, cleanup } = await nativeHome(t);
  const site = await catalog(cleanup);
  t.after(() => assert.equal(site.returns(), 0, 'no method reached the app-return listener'));
  const installed = await findBrowser({ version: build });
  assert.equal(installed?.source, 'installed', 'setup-inconclusive: exact installed CfT required');
  assert.equal(installed.version, build);
  const { page, context, options, chromeVersion } = await nativeBrowser(home, {
    executable: installed.executable,
    tools: false,
    cleanup,
    beforeAttach: async ({ page, vault, chromeVersion }) => {
      assert.equal(chromeVersion, build, 'setup-inconclusive: running browser version');
      t.diagnostic(
        'before native attach: optional tools catalog off; pinned agent installation enabled'
      );
      await page.waitForFunction(
        (origin) =>
          URL.parse(document.querySelector('iframe[data-vault=core]')?.src)?.origin === origin &&
          document.querySelector('slicc-app')?.model?.vault?.availability() === 'ready',
        vault.origin,
        { timeout: 60000 }
      );
      await watcherAgent(page, cleanup, (line) => t.diagnostic(`before native attach: ${line}`));
      t.diagnostic(
        'before native attach: agent attached; fixture model listed and selected (keyless); no inference'
      );
    },
    diagnostic: (line) => t.diagnostic(line),
    args: [
      ...scheduling,
      '--host-resolver-rules=MAP directory.test 127.0.0.1, MAP library.test 127.0.0.1, MAP reading.test 127.0.0.1',
    ],
  });
  t.diagnostic(
    `CfT Linux ${chromeVersion}; disposable profile; options=${[...options, ...scheduling].join(',')}; three synthetic site mappings to loopback; no local-network feature overrides`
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
  await requireWatcherAgent(page, (line) => t.diagnostic(line));
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.evaluate(observePlacement);
  assert.equal(
    await page.evaluate(nativeRoute, '1.94.0'),
    true,
    'setup-inconclusive: native route changed'
  );
  await navigate(t, page, context, site, run);
});

async function navigate(t, page, context, site, run) {
  let guestStatus = 'running';
  const notice = await within(
    page.evaluateHandle(observeNavigationNotice),
    2000,
    'Seven notice observer setup'
  ).catch(() => null);
  t.after(async () => {
    if (notice) {
      await within(
        notice.evaluate((observer) => observer.close()),
        1000,
        'notice observer disconnect'
      ).catch(() => {});
      await within(notice.dispose(), 1000, 'notice observer handle disposal').catch(() => {});
    }
  });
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
  let gate;
  reader.on('Page.frameRequestedNavigation', (p) => {
    if (
      !requested &&
      p.frameId === root &&
      p.url === site.final &&
      p.reason === 'scriptInitiated'
    ) {
      requested = true;
      gate = notice?.evaluate((observer) => observer.begin()).catch(() => false);
    }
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
    await tab
      .getByRole('button', { name: 'Open reading list' })
      .click({ noWaitAfter: true, timeout: 15000 });
    await within(outcome.promise, 30000, () => `root navigation: ${JSON.stringify(seen())}`);
    const arrival = seen();
    const guestAtOutcome = guestStatus;
    t.diagnostic(
      `root outcome: ${JSON.stringify(arrival)}; childAborted=${childAborted}; guest=${guestAtOutcome}`
    );
    const opened = await within(Promise.resolve(gate), 1000, 'notice observation gate').catch(
      () => false
    );
    const card = opened
      ? await within(
          notice.evaluate((observer) => observer.result()),
          10000,
          'rendered Seven notice window'
        ).catch(() => ({ status: 'unavailable' }))
      : { status: 'unavailable' };
    t.diagnostic(`rendered Seven notice: ${JSON.stringify(card)}`);
    assert.ok(
      arrival.requested && arrival.rootDocument,
      'fixture script requested a root Document'
    );
    assert.equal(arrival.returnReceipts, 0);
    if (arrival.failure === 'none')
      assert.ok(
        arrival.finalGET === 1 && arrival.committed && arrival.loaded,
        'ordinary GET, root commit and load'
      );
    else
      assert.equal(
        arrival.failure,
        'inspector-block',
        'root outcome was neither load nor the observed block category'
      );
  } finally {
    t.diagnostic(
      `end of observation: ${JSON.stringify(seen())}; childAborted=${childAborted}; guest=${guestStatus}`
    );
  }
}
