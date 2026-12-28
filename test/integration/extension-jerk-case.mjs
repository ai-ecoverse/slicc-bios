import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, serve } from '@ai-ecoverse/slicc-shared-web/harness';
import { chromium } from 'playwright-core';
import { pipe } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdp.mjs';
import manifest from '../../package.json' with { type: 'json' };
import { devtools } from './chrome.mjs';
import { exerciseReceipt, requires, SetupFailure, setupStep } from './jerk-receipt-guest.mjs';
import { provider } from './native-jerk-provider.mjs';
import { display, front, stableExtension, unpacked } from './real-extension.mjs';
import { realVault } from './real-vault.mjs';
import { bounded } from './remote-cdp-waits.mjs';

const host = 'receipt-fixture.sliccy.ai';
const origin = `https://${host}`;
const mark = (value) => process.send(value);

function extensionRoute(version) {
  const peers = globalThis.sliccLinkedBrowsers?.();
  return (
    globalThis.sliccExtension?.version === version &&
    !globalThis.crestDevTools &&
    Array.isArray(peers) &&
    peers.length === 0 &&
    document.querySelector('slicc-app')?.model?.network?.status().browser?.via === 'extension'
  );
}

const plain = (value) =>
  String(value)
    .slice(0, 4000)
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .replace(/<[!?/a-z].*/i, '[markup]')
    .replace(/\/\/[^\s/@]*@/g, '//')
    .replace(/(\/[^\s?#"'`)]*)[?#][^\s"'`)]*/g, '$1')
    .replace(/\b(?:bearer|basic)\s+\S+/gi, '[redacted]')
    .replace(
      /((?:token|secret|password|api[-_]?key|authorization)\w*["']?\s*[:=]\s*)\S+/gi,
      '$1[redacted]'
    )
    .replace(/[\w+=-]{32,}/g, '[redacted]')
    .slice(0, 160);

function bootWatch(page) {
  const logs = [];
  const errors = [];
  const keep = (list, value) => {
    list.push(plain(value));
    if (list.length > 5) list.shift();
  };
  const onConsole = (message) => keep(logs, `${message.type()}: ${message.text()}`);
  const onError = (error) => keep(errors, error?.message ?? error);
  page.on('console', onConsole);
  page.on('pageerror', onError);
  return {
    stop() {
      page.off('console', onConsole);
      page.off('pageerror', onError);
    },
    async describe(check) {
      const state = await bounded(
        page.evaluate(() => ({
          client: typeof globalThis.sliccKernelClient === 'function',
          pathname: location.pathname,
        })),
        5000,
        'the page state'
      ).catch((error) => error.message);
      const seen = state?.pathname
        ? `sliccKernelClient function=${state.client}; pathname=${plain(state.pathname)}`
        : `sliccKernelClient and pathname unknown (${plain(state)})`;
      return `check=${check}; url=${plain(page.url())}; ${seen}; console=[${logs.join(' | ')}]; page errors=[${errors.join(' | ')}]`;
    },
  };
}

async function exercise(home, mode, version, digest) {
  const extension = await setupStep('pin', () => stableExtension(version, digest));
  const root = await setupStep('extension-archive', () => unpacked(extension, home));
  await setupStep('extension-manifest', async () => {
    const actual = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    requires(actual.version === version, 'extension-manifest');
  });
  mark('zip-verified');
  const site = await setupStep('bios-site', () => serve({ aliases: [['/os/', 'src/seed/']] }));
  const tls = await setupStep('bios-site', () =>
    front({ url: new URL(site.url) }, { onlyHost: host, record: false })
  );
  const vault = await setupStep('vault-site', () =>
    realVault(origin, { version: manifest.devDependencies['@ai-ecoverse/slicc-vault'] })
  );
  const fixture = await setupStep('provider-site', () => provider(mode, mark));
  const profile = join(home, 'profile');
  await setupStep('chrome-profile', () => mkdir(profile));
  const child = await setupStep('chrome-start', async () => {
    await display();
    const chrome = spawn(
      process.env.CHROME_PATH,
      [
        `--user-data-dir=${profile}`,
        '--remote-debugging-port=0',
        '--remote-debugging-pipe',
        '--enable-unsafe-extension-debugging',
        '--disable-component-extensions-with-background-pages',
        '--no-first-run',
        '--no-default-browser-check',
        '--no-sandbox',
        '--use-mock-keychain',
        '--password-store=basic',
        '--no-proxy-server',
        `--host-resolver-rules=${[`MAP ${host}:443 127.0.0.1:${tls.port}`, 'EXCLUDE localhost', 'EXCLUDE 127.0.0.1', 'EXCLUDE registry.npmjs.org', 'EXCLUDE cdn.jsdelivr.net', 'EXCLUDE raw.githubusercontent.com', 'MAP * ~NOTFOUND'].join(', ')}`,
        `--ignore-certificate-errors-spki-list=${tls.spki}`,
        'about:blank',
      ],
      {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          DISPLAY: process.env.DISPLAY,
          XDG_CONFIG_HOME: join(home, 'config'),
          XDG_CACHE_HOME: join(home, 'cache'),
        },
        stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      }
    );
    chrome.on('error', () => mark('child-launch-error'));
    return chrome;
  });
  const { port } = await setupStep('devtools-endpoint', () => devtools({ profile }));
  requires(port > 1023 && (port < 9222 || port > 9229) && port !== 51315, 'devtools-port');
  await setupStep('extension-load', async () => {
    const cdp = await connect(pipe(child.stdio[3], child.stdio[4]));
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: root });
    requires(typeof id === 'string' && /^[a-p]{32}$/.test(id), 'extension-load');
    const { targetInfos } = await cdp.send('Target.getTargets');
    requires(
      targetInfos.every(
        ({ url }) => !url.startsWith('chrome-extension://') || URL.parse(url)?.hostname === id
      ),
      'extension-load'
    );
  });
  const browser = await setupStep('chrome-connect', () =>
    chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 30000 })
  );
  requires(/^\d+(\.\d+){3}$/.test(browser.version()), 'chrome-version');
  mark(`chrome=${browser.version()}`);
  const [context] = browser.contexts();
  const [page] = context?.pages() ?? [];
  requires(page, 'chrome-page');
  const boot = bootWatch(page);
  let check = 'page setup';
  let cause;
  try {
    await setupStep('bios-boot', async () => {
      try {
        await page.addInitScript(
          ({ origin, vault }) => {
            if (location.origin !== origin) return;
            localStorage.setItem('slicc-os.vault-origin', vault);
            globalThis.sliccKernelDebug = true;
          },
          { origin, vault: vault.origin }
        );
        check = 'page load';
        await page.goto(origin, { waitUntil: 'domcontentloaded' });
        check = '180s wait';
        await page.waitForFunction(
          () => location.pathname === '/os/' && typeof globalThis.sliccKernelClient === 'function',
          null,
          { timeout: 180000 }
        );
      } catch (error) {
        cause = error;
        throw error;
      }
      const missing = ['/bios.js', '/seed/guard.js', '/seed/cdp.js'].filter(
        (path) => !site.requests.includes(path)
      );
      check = `missing from site.requests: ${missing.join(' ')}`;
      requires(missing.length === 0, 'bios-boot');
    });
  } catch (error) {
    error.detail = await boot.describe(cause ? `${check} (${plain(cause.message)})` : check);
    throw error;
  } finally {
    boot.stop();
  }
  await setupStep('extension-route', () =>
    page.waitForFunction(extensionRoute, version, { timeout: 90000 })
  );
  mark('extension-route');
  await setupStep('vault-ready', () =>
    page.waitForFunction(
      (expected) =>
        URL.parse(document.querySelector('iframe[data-vault=core]')?.src)?.origin === expected &&
        document.querySelector('slicc-app')?.model?.vault?.availability() === 'ready',
      vault.origin,
      { timeout: 60000 }
    )
  );
  mark('vault-ready');
  await exerciseReceipt(context, page, fixture, () => page.evaluate(extensionRoute, version), mark);
}

if (process.send && process.argv[1] === fileURLToPath(import.meta.url)) {
  exercise(...process.argv.slice(2)).then(
    () => mark('done'),
    (error) => {
      if (!(error instanceof SetupFailure)) return mark('failed');
      mark(`failed-${error.stage}${error.detail ? `: ${error.detail}` : ''}`);
    }
  );
}
