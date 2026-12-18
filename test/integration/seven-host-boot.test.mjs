import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createTarDecoder } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { PREFIX } from '../../src/seed/handoff.js';
import { LOCK_CACHE } from '../../src/sw/lock.js';
import { AGENT_REFUSED, MCP_CALLBACK } from '../../src/sw/seven-agent.js';
import {
  AGENT_CALLBACK,
  atStart,
  BOOT_MS,
  chrome,
  ENTRY_PAGES,
  failures,
  JOIN,
  listen,
  loadedOn,
  mark,
  NOTHING_ELSE,
  npmInstall,
  PILOT,
  plantAgent,
  REFUSED,
  ROUTES,
  SEAT,
  sent,
  sentinel,
  servedAgent,
  setCatalog,
  shownOn,
  storage,
  stored,
  traffic,
  UNAVAILABLE,
  visible,
  withoutHandOffs,
} from './seven-host-boot-fixture.mjs';
import { errorsOf } from './seven-host-observation.mjs';

async function staleCatalog() {
  const tarball = await download(
    'https://registry.npmjs.org/@ai-ecoverse/slicc-browsers/-/slicc-browsers-1.40.1.tgz'
  );
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  const tar = new Blob([new Uint8Array(tarball)])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
    .pipeThrough(createTarDecoder());
  for await (const { header, body } of tar) {
    if (header.name === 'package/catalog.json') {
      const bytes = Buffer.from(await new Response(body).arrayBuffer());
      assert.ok(!JSON.parse(bytes).seven.excludedLabels.includes('lease-pilot'));
      return {
        integrity,
        bytes: bytes.toString('base64'),
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    }
    await body.cancel();
  }
  assert.fail('slicc-browsers 1.40.1 did not contain catalog.json');
}

test('seven on lease-pilot.sliccy.ai: every os/ entry and the agent refuse, and nothing goes out but the BIOS’s own files and its npm package installs', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  t.afterEach(async () => assert.deepEqual(await failures(), []));
  await page.init(`() => {
    const set = Storage.prototype.setItem;
    window.sliccSet = [];
    Storage.prototype.setItem = function (key, value) {
      window.sliccSet.push(key);
      return set.call(this, key, value);
    };
    if (/^\\/(?:os\\/|auth\\/callback)/.test(location.pathname)) window.sliccStoredAtStart = (${stored})();
  }`);
  let before;

  await t.test('every HTML entry in os/ has a route in the rows below', () => {
    assert.deepEqual(
      ENTRY_PAGES.filter((name) => !ROUTES.some(([, entry]) => entry === name)),
      []
    );
  });

  await t.test(
    'os/index.html (seven’s ordinary boot): the BIOS installs its npm packages, then the refusal shows; no kernel, tray, agent, sign-in or vault starts and nothing is stored',
    async () => {
      const since = mark();
      await page.goto(`${PILOT}/`);
      await page.within(
        BOOT_MS,
        () =>
          location.pathname === '/os/' &&
          !!document.querySelector('[data-refused]')?.checkVisibility()
      );
      assert.deepEqual(await failures(), []);
      before = await storage(page);
      const window = sent.slice(since.sent);
      assert.deepEqual(
        {
          shown: await shownOn(page),
          loaded: loadedOn(since, 'index.html'),
          stored: (await atStart(page)) ?? 'no snapshot',
          empty: [before.session, before.caches, before.cookie],
          observed: {
            document: window.some(({ kind, path }) => kind === 'page' && path === '/os/'),
            installer: window.some(({ kind, url }) => kind === 'shared_worker' && npmInstall(url)),
            seed: window.some(
              ({ kind, path }) => kind === 'shared_worker' && path.startsWith('/seed/')
            ),
          },
          traffic: traffic(since, 'index.html', { bios: true }),
        },
        {
          shown: REFUSED,
          loaded: [],
          stored: before,
          empty: [[], [[LOCK_CACHE, 3]], ''],
          observed: { document: true, installer: true, seed: true },
          traffic: NOTHING_ELSE,
        }
      );
      assert.deepEqual(errorsOf(page), []);
    }
  );

  await t.test(
    'the installed page classifier has the BIOS source bytes and ledger digest',
    async () => {
      const seen = await page.evaluate(async () => {
        const { openIntegrity, sha256 } = await import('/sw/integrity.js');
        const response = await fetch('/sw/seven-rule.js');
        if (!response.ok) throw new Error('The BIOS classifier could not be read');
        const sourceHash = await sha256(await response.arrayBuffer());
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle('os');
        const installed = await (await dir.getFileHandle('seven-rule.js')).getFile();
        const record = await (await openIntegrity()).lookup('/os/seven-rule.js');
        return [
          (await sha256(await installed.arrayBuffer())) === sourceHash,
          record?.sha256 === sourceHash,
        ];
      });
      assert.deepEqual(
        seen,
        [true, true],
        '/os/seven-rule.js and its ledger digest match /sw/seven-rule.js'
      );
    }
  );

  await t.test(
    'a reload of the refused page refuses again with no npm request and nothing stored',
    async () => {
      const since = mark();
      await page.reload();
      await page.until(visible);
      assert.deepEqual(
        {
          shown: await shownOn(page),
          stored: await storage(page),
          document: sent
            .slice(since.sent)
            .some(({ kind, path }) => kind === 'page' && path === '/os/'),
          traffic: traffic(since, 'index.html'),
        },
        { shown: REFUSED, stored: before, document: true, traffic: NOTHING_ELSE }
      );
    }
  );

  await t.test(
    'the service worker: every route into every os/ entry ends on the refusal, loads only that entry’s check and stores nothing',
    async () => {
      for (const [route, entry, document] of ROUTES) {
        const since = mark();
        await page.goto(`${PILOT}${route}`);
        await page.until(visible);
        assert.deepEqual(
          {
            shown: await shownOn(page),
            loaded: loadedOn(since, entry),
            stored: await storage(page),
            document: sent
              .slice(since.sent)
              .some(({ kind, path }) => kind === 'page' && path === document),
            traffic: traffic(since, entry),
          },
          { shown: REFUSED, loaded: [], stored: before, document: true, traffic: NOTHING_ELSE },
          route
        );
      }
      assert.deepEqual(errorsOf(page), []);
    }
  );

  await t.test(
    'a kept follow on lease-pilot never loads the follower and never reaches the hub',
    async () => {
      const since = mark();
      await page.evaluate(
        (url) =>
          localStorage.setItem(
            'slicc-os.follow',
            JSON.stringify({ hub: new URL(url).origin, url })
          ),
        JOIN
      );
      await page.goto(`${PILOT}/os/`);
      await page.until(visible);
      const kept = await page.evaluate(
        (url) =>
          localStorage.getItem('slicc-os.follow') ===
          JSON.stringify({ hub: new URL(url).origin, url }),
        JOIN
      );
      await page.evaluate(() => localStorage.removeItem('slicc-os.follow'));
      assert.deepEqual(
        {
          shown: await shownOn(page),
          kept,
          stored: await storage(page),
          traffic: traffic(since, 'index.html'),
        },
        {
          shown: REFUSED,
          kept: true,
          stored: before,
          traffic: NOTHING_ELSE,
        }
      );
    }
  );

  await t.test(
    'the sign-in callback refused at /auth/callback and /os/callback.html hands no grant to a tab',
    async () => {
      const listener = await page.tab();
      await listener.goto(`${PILOT}/os/`);
      await listener.until(visible);
      await listen(listener, 'slicc-sign-in');
      for (const [route] of ROUTES.filter(([, entry]) => entry === 'callback.html')) {
        const since = mark();
        await page.goto(`${PILOT}${route}`);
        await page.until(visible);
        assert.deepEqual(
          {
            shown: await shownOn(page),
            heard: await sentinel(page, listener, 'slicc-sign-in', route),
            traffic: traffic(since, 'callback.html'),
          },
          { shown: REFUSED, heard: [{ sentinel: route }], traffic: NOTHING_ELSE },
          route
        );
      }
      await listener.close();
    }
  );

  await t.test(
    'the agent’s MCP sign-in callback, with an installed agent and a pending sign-in: the service worker refuses /oauth/mcp-callback and its own path with 403 and serves nothing, so nothing is read or broadcast',
    async () => {
      await plantAgent(page);
      const listener = await page.tab();
      await listener.goto(`${PILOT}/os/`);
      await listener.until(visible);
      await listen(listener, 'slicc-mcp-oauth');
      for (const route of [MCP_CALLBACK, AGENT_CALLBACK]) {
        const since = mark();
        await page.goto(`${PILOT}${route}?code=c1&state=s1`);
        await page.until(() => document.readyState === 'complete');
        assert.deepEqual(
          {
            status: await page.evaluate(
              () => performance.getEntriesByType('navigation')[0]?.responseStatus
            ),
            body: await page.evaluate(() => document.body.textContent.trim()),
            ran: await page.evaluate(() => localStorage.getItem('stand-in-ran')),
            pending: await page.evaluate(
              () => localStorage.getItem('slicc-mcp-oauth:s1') === 'Docs server'
            ),
            heard: await sentinel(page, listener, 'slicc-mcp-oauth', route),
            traffic: traffic(since, 'agent'),
          },
          {
            status: 403,
            body: AGENT_REFUSED,
            ran: null,
            pending: true,
            heard: [{ sentinel: route }],
            traffic: NOTHING_ELSE,
          },
          route
        );
      }
      await listener.close();
      await page.goto(`${PILOT}/os/`);
      await page.until(visible);
      await page.evaluate(() => localStorage.removeItem('slicc-mcp-oauth:s1'));
      assert.deepEqual((await storage(page)).local, before.local);
    }
  );

  await t.test(
    'hand-offs: a #slicc-pair or #tailscale link, kept by the BIOS page or by os/index.html before any check, is removed by the refusal',
    async () => {
      for (const [route, bios] of [
        ['/#slicc-pair=p1&tailscale=t1&exit=e1', true],
        ['/os/index.html#slicc-pair=p2', false],
      ]) {
        const since = mark();
        await page.goto(`${PILOT}${route}`);
        await page.within(
          bios ? BOOT_MS : 30000,
          () =>
            location.pathname.startsWith('/os/') &&
            !!document.querySelector('[data-refused]')?.checkVisibility()
        );
        const start = await atStart(page);
        const after = await storage(page);
        const set = await page.evaluate(() => window.sliccSet);
        assert.deepEqual(
          {
            kept: new Set(
              [...(start?.local ?? []).map(([key]) => key), ...set].filter((key) =>
                key.startsWith(PREFIX)
              )
            ).size,
            shown: await shownOn(page),
            hash: await page.evaluate(() => location.hash),
            stored: after,
            worker: bios
              ? sent
                  .slice(since.sent)
                  .some(({ kind, path }) => kind === 'service_worker' && path === '/bios.js')
              : true,
            traffic: traffic(since, 'index.html', { bios }),
          },
          {
            kept: 1,
            shown: REFUSED,
            hash: '',
            stored: withoutHandOffs(start),
            worker: true,
            traffic: NOTHING_ELSE,
          },
          route
        );
      }
    }
  );

  await t.test(
    'a guest link through the BIOS: the refusal shows, no seat is kept and the hub is never reached',
    async () => {
      const since = mark();
      await page.goto(`${PILOT}/#seat=${encodeURIComponent(SEAT)}`);
      await page.within(
        BOOT_MS,
        () =>
          location.pathname === '/os/join.html' &&
          !!document.querySelector('[data-refused]')?.checkVisibility()
      );
      assert.deepEqual(
        {
          shown: await shownOn(page),
          loaded: loadedOn(since, 'join.html'),
          stored: await storage(page),
          traffic: traffic(since, 'join.html', { bios: true }),
        },
        {
          shown: REFUSED,
          loaded: [],
          stored: (await atStart(page)) ?? 'no snapshot',
          traffic: NOTHING_ELSE,
        }
      );
      assert.deepEqual(errorsOf(page), []);
    }
  );

  await t.test(
    'an installed catalog from slicc-browsers 1.40.1 is refused until the BIOS refresh',
    async () => {
      await setCatalog(page, await staleCatalog());
      await servedAgent(page, 503, UNAVAILABLE);
      await page.goto(`${PILOT}/`);
      await page.within(BOOT_MS, visible);
      await servedAgent(page, 403, AGENT_REFUSED);
    }
  );
});
