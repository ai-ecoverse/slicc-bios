import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { LOADER } from '../../src/seed/entry.js';
import { MCP_CALLBACK } from '../../src/sw/seven-agent.js';
import {
  BOOT_MS,
  booted,
  chrome,
  hits,
  listen,
  mark,
  moduleReleaseResult,
  PREVIEW,
  plantAgent,
  SEAT,
  SEVEN,
  SRC,
  sent,
  servedAgent,
  setCatalog,
  sevenLockReads,
  shownOn,
  UNAVAILABLE,
  versionsOn,
  visible,
  WWW,
} from './seven-host-boot-fixture.mjs';
import { serveUntilDisposed } from './seven-host-observation.mjs';

test('seven, www.sliccy.ai/7/ and a bb-* preview boot as before through the same entries, run the agent’s callback, and recover from a page whose code failed to load', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  await t.test(
    'seven.sliccy.ai boots to its terminal, and its service worker still serves the agent’s MCP callback',
    async (t) => {
      const page = await chrome.page(t);
      await page.goto(`${SEVEN}/`);
      await booted(page, SEVEN);
      await page.within(5 * 60 * 1000, () =>
        document.querySelector('slicc-app')?.model.updates.ready()
      );
      await plantAgent(page);
      const steady = hits.length;
      await servedAgent(page, 200);
      assert.equal(sevenLockReads(steady), 0, 'a booted agent fetches no lockfile in steady state');
      const listener = await page.tab();
      await listener.goto(`${SEVEN}/os/`);
      await listener.until(() => !!document.querySelector('slicc-app'));
      await listen(listener, 'slicc-mcp-oauth');
      await page.goto(`${SEVEN}${MCP_CALLBACK}?code=c1&state=s1`);
      await page.until(() => localStorage.getItem('stand-in-ran') === 'Docs server');
      await listener.until(() => window.heard.length > 0);
      assert.deepEqual(
        {
          heard: await listener.evaluate(() => window.heard),
        },
        { heard: [{ code: 'c1', state: 's1', named: 'Docs server' }] }
      );
      await listener.close();
      await setCatalog(page);
      await servedAgent(page, 503, UNAVAILABLE);
      await page.goto(`${SEVEN}/`);
      await booted(page, SEVEN);
      await page.within(5 * 60 * 1000, () =>
        document.querySelector('slicc-app')?.model.updates.ready()
      );
      await plantAgent(page);
      await servedAgent(page, 200);
    }
  );

  await t.test('a bb-* preview boots to its terminal', async (t) => {
    const page = await chrome.page(t);
    await page.goto(`${PREVIEW}/`);
    await booted(page, PREVIEW);
  });

  for (const registeredPath of ['/sw.js', '/sw.js?afresh']) {
    await t.test(
      'a first-module release updates seven in place at ' + registeredPath,
      async (t) => {
        const page = await chrome.page(t);
        await page.goto(SEVEN + '/');
        await booted(page, SEVEN);
        await page.within(BOOT_MS, () =>
          document.querySelector('slicc-app')?.model.updates.ready()
        );
        if (registeredPath.includes('?')) {
          await page.evaluate(async (path) => {
            await navigator.serviceWorker.register(path, { type: 'module', scope: '/' });
          }, registeredPath);
        }
        await page.until(async (path) => {
          const registration = await navigator.serviceWorker.getRegistration();
          const active = registration?.active;
          return (
            active?.state === 'activated' &&
            active.scriptURL === new URL(path, location.href).href &&
            navigator.serviceWorker.controller?.scriptURL === active.scriptURL
          );
        }, registeredPath);

        const integrity = readFileSync(new URL('sw/integrity.js', SRC), 'utf8');
        const stubs = readFileSync(new URL('sw/stubs.js', SRC), 'utf8');
        const probe = 'module-only release probe';
        const trace = await versionsOn(page, t);
        const since = trace.mark();
        serveUntilDisposed(t, chrome.overrides, {
          '/sw/integrity.js': integrity + '\nexport const PROBE = 1;\n',
          '/sw/stubs.js': stubs.replace('is not available in the browser', probe),
        });
        const served = await moduleReleaseResult(page, probe).catch((error) => {
          t.diagnostic(JSON.stringify(trace.evidence(since)));
          throw error;
        });
        const details = JSON.stringify(trace.evidence(since));
        assert.deepEqual(served, { probe: true, worker: registeredPath }, details);
        const alternate = registeredPath.includes('?') ? '/sw.js' : '/sw.js?afresh';
        assert.ok(!sent.slice(since.sent).some(({ url }) => url === SEVEN + alternate), details);
      }
    );
  }

  await t.test('www.sliccy.ai/7/ boots to its terminal', async (t) => {
    const page = await chrome.page(t);
    await page.goto(`${WWW}/7/`);
    await booted(page, WWW);
  });

  await t.test(
    'on seven, a guest page whose code was changed shows a refusal with Reload, not a loading page, and Reload through the BIOS puts the file back and opens it',
    async (t) => {
      const page = await chrome.page(t);
      await page.goto(`${SEVEN}/`);
      await booted(page, SEVEN);
      await page.evaluate(async () => {
        const os = await (await navigator.storage.getDirectory()).getDirectoryHandle('os');
        const handle = await os.getFileHandle('join.js');
        const writer = await handle.createWritable({ keepExistingData: true });
        await writer.seek((await handle.getFile()).size);
        await writer.write('\nglobalThis.changed = 1;\n');
        await writer.close();
      });
      const since = mark();
      await page.goto(`${SEVEN}/os/join.html#seat=${encodeURIComponent(SEAT)}`);
      await page.until(visible);
      const shown = await shownOn(page);
      await page.evaluate(() => document.querySelector('[data-refused] button').click());
      await page.within(
        BOOT_MS,
        () =>
          location.pathname === '/os/join.html' && customElements.get('slicc-chat') !== undefined
      );
      const restored = await page.evaluate(async () => {
        const os = await (await navigator.storage.getDirectory()).getDirectoryHandle('os');
        return (await (await os.getFileHandle('join.js')).getFile()).text();
      });
      assert.deepEqual(
        {
          shown,
          restored: restored.includes('globalThis.changed'),
          bios: sent
            .slice(since.sent)
            .some(({ kind, path }) => kind === 'page' && path === '/bios.js'),
        },
        {
          shown: {
            refused: 'loader',
            visible: true,
            text: ['h1: SLICC couldn’t open this page', `p: ${LOADER}`, 'button: Reload'],
            app: false,
            chat: false,
            frames: 0,
            booted: [],
          },
          restored: false,
          bios: true,
        }
      );
    }
  );
});
