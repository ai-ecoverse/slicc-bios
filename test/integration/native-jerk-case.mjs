import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@ai-ecoverse/slicc-shared-web/harness';
import { chromium } from 'playwright-core';
import manifest from '../../package.json' with { type: 'json' };
import { TARBALL } from './candidate.mjs';
import { devtools } from './chrome.mjs';
import { fetchReleaseBytes } from './extension-download.mjs';
import { provider } from './native-jerk-provider.mjs';
import { watcherState } from './native-watcher.mjs';
import { realVault } from './real-vault.mjs';
import { within } from './remote-cdp-waits.mjs';

export const driver = fileURLToPath(import.meta.url);
const releases = {
  '1.92.2': [27529376, '4b010a7918611c0842924b8168568e6b81d88c11f5c437bba82e54adf527f55f'],
  '1.94.0': [27672736, '45ce6fe504e27112d2bc58e2f6b474df87c44f56eb64f3c911506cd518e4ee29'],
};
const mark = (stage) => process.send(stage);

class SetupFailure extends Error {
  constructor(stage) {
    super(stage);
    this.stage = stage;
  }
}

function requires(condition, stage) {
  if (!condition) throw new SetupFailure(stage);
}

async function setupStep(stage, work) {
  try {
    return await work();
  } catch {
    throw new SetupFailure(stage);
  }
}

async function nativeCli(home, version) {
  const [size, cliSha] = releases[version];
  const release = `https://github.com/ai-ecoverse/slicc-cli/releases/download/v${version}`;
  const name = 'slicc-linux-amd64';
  const asset = (file) =>
    fetchReleaseBytes(`${release}/${file}`, { init: { signal: AbortSignal.timeout(60000) } });
  const [bin, sums] = await setupStep('cli-download', () =>
    Promise.all([asset(name), asset('SHA256SUMS')])
  );
  requires(
    sums
      .toString()
      .split('\n')
      .some((line) => line.trim().split(/\s+/).join(' ') === `${cliSha} ${name}`),
    'cli-checksum-entry'
  );
  requires(
    bin.length === size && createHash('sha256').update(bin).digest('hex') === cliSha,
    'cli-image-digest'
  );
  const path = join(home, name);
  await setupStep('cli-install', () => writeFile(path, bin, { mode: 0o700, flag: 'wx' }));
  return path;
}

async function timed(work, ms) {
  let timer;
  try {
    return await Promise.race([
      work.catch(() => 'unavailable'),
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms, 'watchdog');
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function guest({ command, config, name, variable }) {
  const client = await globalThis.sliccKernelClient();
  try {
    const run = (argv) => client.run(argv, { cwd: '/home' });
    const file = '/tmp/native-provider.toml';
    const jerk = (args) => run(['/usr/bin/jerk', ...args]);
    if (command === 'setup') {
      await client.fs.writeFile(file, new TextEncoder().encode(config));
      const clean = await run(['bash', '-c', `test -z "\${${variable}+set}"`]);
      if (clean.status !== 0) return 'env-not-clear';
      const install = await run(['pnpm', 'add', '-g', '@ai-ecoverse/slicc-jerk@1.11.6']);
      return install.status === 0 ? 'installed' : 'install-failed';
    }
    if (command === 'version') {
      const bytes = await client.fs.readFile('/usr/bin/jerk');
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex();
      if (digest !== '53620d804282aee79331477c37a5f02d36566fa5dfdc8da1fd747634c5cfa03e')
        return 'wrong-image';
      const result = await jerk(['--version']);
      return result.status === 0 && result.stdout.trim() === 'jerk 1.11.6'
        ? '1.11.6'
        : 'wrong-version';
    }
    if (command === 'alive')
      return (await run(['bash', '-c', 'exit 17'])).status === 17 ? 'answered' : 'unavailable';
    if (command === 'list') {
      const result = await jerk(['--config', file, name, 'list', '--json']);
      if (result.status !== 0) return 'unavailable';
      const { items } = JSON.parse(result.stdout);
      if (!Array.isArray(items)) return 'unavailable';
      if (!items.length) return 'absent';
      return items.length === 1 &&
        items[0]?.source === 'sealed' &&
        items[0].name === variable &&
        typeof items[0].state === 'string' &&
        items[0].state !== 'removed'
        ? 'present'
        : 'unavailable';
    }
    if (command !== 'create') return 'unavailable';
    const result = await jerk(['--config', file, name, 'create']);
    if (result.status === 0) return 'exit-zero';
    if (!Number.isInteger(result.status)) return 'unavailable';
    if (result.status === 1 && /\bstate mismatch\b/.test(result.stderr)) return 'state-rejected';
    if (result.status === 1 && /\btimed out waiting for sign-in\b/.test(result.stderr))
      return 'exit-timeout';
    return 'exit-nonzero';
  } catch {
    return 'unavailable';
  } finally {
    void Promise.resolve(client.close()).catch(() => {});
  }
}

export function nativeRoute(version) {
  const peers = globalThis.sliccLinkedBrowsers?.();
  return (
    !globalThis.sliccExtension &&
    document.querySelector('slicc-app')?.model?.network?.status().browser?.via === 'link' &&
    peers?.length === 1 &&
    peers[0].seven &&
    peers[0].local &&
    peers[0].route.version === version
  );
}

export async function nativeHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'native-browser-'));
  const resources = new AsyncDisposableStack();
  const cleanup = (close) =>
    resources.defer(() => within(close(), 15000, 'native fixture shutdown'));
  cleanup(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  t.after(() => resources.disposeAsync());
  return { home, cleanup };
}

export async function nativeBrowser(
  home,
  {
    version = '1.94.0',
    executable = process.env.CHROME_PATH,
    tools = true,
    beforeAttach,
    args = [],
    diagnostic = mark,
    cleanup,
  } = {}
) {
  const cli = await nativeCli(home, version);
  diagnostic('cli-verified');
  const site = await setupStep('bios-site', () => serve({ aliases: [['/os/', 'src/seed/']] }));
  cleanup?.(site.close);
  const origin = new URL(site.url).origin;
  const vault = await setupStep('vault-site', () =>
    realVault(origin, {
      version: manifest.devDependencies['@ai-ecoverse/slicc-vault'],
    })
  );
  cleanup?.(vault.close);
  const profile = join(home, 'profile');
  await setupStep('chrome-profile', () => mkdir(profile));
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_CACHE_HOME: join(home, 'cache'),
    SLICC_DISCOVERY: 'isolated',
    SLICC_CDP_PORTS: '9300-9309',
    SLICC_NO_UPDATE_CHECK: '1',
    SLICC_NO_TELEMETRY: '1',
  };
  const owned = (exe, args, event) => {
    const child = spawn(exe, args, {
      env,
      stdio: event ? ['ignore', 'pipe', 'ignore'] : 'ignore',
      detached: Boolean(cleanup),
    });
    const watcher = event && watcherState(child, event);
    const exited = new Promise((resolve) =>
      child.once('close', (code, signal) => resolve({ code, signal }))
    );
    cleanup?.(async () => {
      if (!child.pid) return;
      await using group = new AsyncDisposableStack();
      group.defer(async () => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
        await within(exited, 3000, 'owned process exit after group shutdown');
      });
      watcher?.stop();
      child.kill(watcher ? 'SIGINT' : 'SIGTERM');
      const { code, signal } = await within(
        exited,
        6000,
        watcher ? `teardown: ${event} watcher exit` : 'owned process exit after SIGTERM'
      );
      if (watcher) {
        const normal = code === 0 || code === 130 || signal === 'SIGINT';
        diagnostic(
          `${event} watcher teardown=${normal ? 'stopped' : 'unexpected-exit'} last=${watcher.state()}`
        );
        assert.ok(normal, `teardown: ${event} watcher did not stop normally`);
      }
    });
    child.on('error', () => diagnostic('child-launch-error'));
    return watcher ?? child;
  };
  const options = [
    '--remote-debugging-port=0',
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--no-sandbox',
    '--no-proxy-server',
  ];
  const chrome = owned(executable, [
    `--user-data-dir=${profile}`,
    ...options,
    ...args,
    'about:blank',
  ]);
  const { port } = await setupStep('devtools-endpoint', () => devtools({ profile }));
  requires(port > 1023 && (port < 9222 || port > 9229) && port !== 51315, 'devtools-port');
  const endpoint = `http://127.0.0.1:${port}`;
  const browser = await setupStep('chrome-connect', () =>
    chromium.connectOverCDP(endpoint, { timeout: 30000 })
  );
  requires(/^\d+(\.\d+){3}$/.test(browser.version()), 'chrome-version');
  diagnostic(`chrome=${browser.version()}`);
  const [context] = browser.contexts();
  const [page] = context?.pages() ?? [];
  requires(page, 'chrome-page');
  await context.route(TARBALL, async (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      contentType: 'application/octet-stream',
      body: Buffer.from(await (await fetch(TARBALL)).arrayBuffer()),
    })
  );
  await setupStep('bios-boot', async () => {
    await page.addInitScript(
      ({ origin, vault, tools }) => {
        if (location.origin !== origin) return;
        localStorage.setItem('slicc-os.vault-origin', vault);
        if (!tools) globalThis.sliccTools = false;
        globalThis.sliccKernelDebug = true;
      },
      { origin, vault: vault.origin, tools }
    );
    await page.goto(site.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => location.pathname === '/os/' && typeof globalThis.sliccKernelClient === 'function',
      null,
      { timeout: 180000 }
    );
  });
  await beforeAttach?.({ page, vault, chromeVersion: browser.version() });
  const native = owned(cli, [
    'attach',
    '--cdp',
    endpoint,
    '--origin',
    origin,
    '--no-jerk',
    '--no-kernel',
    '--name',
    'native-receipt',
  ]);
  await setupStep('native-link', () =>
    page.waitForFunction(nativeRoute, version, { timeout: 90000 })
  );
  diagnostic('native-link');
  const watch = () =>
    [
      ['agents', 'inventory'],
      ['approvals', 'approvals'],
    ].map(([verb, event]) =>
      owned(cli, [verb, '--cdp', endpoint, '--origin', origin, '--watch', '--json'], event)
    );
  return { page, context, vault, chrome, native, watch, options, chromeVersion: browser.version() };
}

async function exercise(home, mode) {
  const { page, context, vault, chrome, native } = await nativeBrowser(home);
  const fixture = await setupStep('provider-site', () => provider(mode, mark));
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
  const command = (name, ms) =>
    timed(
      page.evaluate(guest, {
        command: name,
        config: fixture.config,
        name: fixture.name,
        variable: fixture.variable,
      }),
      ms
    );
  const setup = await command('setup', 180000);
  mark(`setup-${setup}`);
  assert.equal(setup, 'installed');
  const version = await command('version', 30000);
  mark(`jerk-${version}`);
  assert.equal(version, '1.11.6');
  const baseline = await command('alive', 20000);
  mark(`baseline-${baseline}`);
  assert.equal(baseline, 'answered');
  const list = async (when) => {
    const outcome = await command('list', 20000);
    const presence = ['present', 'absent'].includes(outcome) ? outcome : 'unavailable';
    mark(`${when}-${presence}`);
    return presence;
  };
  assert.equal(await list('before'), 'absent');
  let tab = 'unseen';
  context.on('page', (opened) => {
    let matched = false;
    const track = () => {
      if (URL.parse(opened.url())?.origin !== fixture.confirmOrigin) return;
      matched = true;
      tab = 'open';
    };
    track();
    opened.on('framenavigated', track);
    opened.on('close', () => {
      if (matched) tab = 'closed';
    });
  });
  await setupStep('route-recheck', async () =>
    assert.equal(await page.evaluate(nativeRoute, '1.94.0'), true)
  );
  mark('create-submitted');
  const exit = await command('create', fixture.timeoutMs + 60000);
  mark(`create-${exit}`);
  const [, alive] = await Promise.all([list('after'), command('alive', 20000)]);
  mark(`guest-${alive}`);
  mark(`tab-${tab}`);
  assert.ok(
    [chrome, native].every((child) => child.exitCode === null && child.signalCode === null)
  );
}

if (typeof process.send === 'function' && process.argv[1] === driver) {
  exercise(process.argv[2], process.argv[3]).then(
    () => mark('done'),
    (error) => mark(error instanceof SetupFailure ? `failed-${error.stage}` : 'failed')
  );
}
