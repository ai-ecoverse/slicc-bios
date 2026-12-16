import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser } from '@ai-ecoverse/slicc-cdp';
import { stableExtension } from './real-extension.mjs';
import { within } from './remote-cdp-waits.mjs';
import { sessionInteropPin } from './session-interop-artifacts.mjs';

const driver = fileURLToPath(new URL('extension-jerk-case.mjs', import.meta.url));
const phaseMs = 12 * 60000;
const stages =
  /^(?:zip-verified|chrome=\d+(?:\.\d+){3}|extension-route|vault-ready|setup-(?:env-not-clear|installed|install-failed|watchdog|unavailable)|jerk-(?:1\.11\.6|wrong-image|wrong-version|watchdog|unavailable)|baseline-(?:answered|watchdog|unavailable)|(?:before|after)-(?:absent|present|unavailable)|create-(?:submitted|exit-zero|exit-nonzero|exit-timeout|state-rejected|watchdog|unavailable)|authorize|confirm|post-(?:ok|other|failed)|callback-get|canary-hit|guest-(?:answered|watchdog|unavailable)|tab-(?:open|closed|unseen)|child-launch-error|done|failed)$/;

const setupFailure =
  /^failed-(?:pin|extension-archive|extension-manifest|extension-load|bios-site|vault-site|provider-site|chrome-profile|chrome-start|devtools-endpoint|devtools-port|chrome-connect|chrome-version|chrome-page|bios-boot|extension-route|vault-ready|route-recheck)$/;

function checkReceipt(seen, mode, t) {
  for (const prerequisite of ['zip-verified', 'extension-route', 'vault-ready', 'jerk-1.11.6'])
    assert.ok(seen.includes(prerequisite), prerequisite);
  assert.deepEqual(
    seen.filter((s) => /^(before-|create-|after-)/.test(s)),
    [
      'before-absent',
      'create-submitted',
      {
        valid: 'create-exit-zero',
        state: 'create-state-rejected',
        origin: 'create-exit-timeout',
      }[mode],
      mode === 'valid' ? 'after-present' : 'after-absent',
    ]
  );
  if (mode === 'valid')
    t.diagnostic('installed extension receipt: absent, one natural zero exit, present');
  if (mode === 'origin') {
    assert.ok(
      seen.includes('post-failed') && !seen.includes('post-ok'),
      'the page did not report a refused fetch'
    );
    t.diagnostic(
      'wrong-origin: page fetch failed, create timed out naturally, record absent; internal rejection reason not observed'
    );
  }
  assert.ok(
    seen.indexOf('authorize') > seen.indexOf('create-submitted') &&
      seen.indexOf('confirm') > seen.indexOf('authorize'),
    'fixture did not receive both navigations'
  );
  assert.ok(!seen.includes('canary-hit'), 'the callback reached the canary');
  t.diagnostic(
    `installed ${mode}: page POST 200 ${seen.includes('post-ok') ? 'observed' : 'not observed'}; preflight status not observed`
  );
}

async function row(t, mode, extension, comparison) {
  t.diagnostic(`installed ${mode}: ${extension.url} sha256=${extension.sha256}`);
  const executable = process.env.CHROME_PATH ?? (await findBrowser())?.executable;
  assert.ok(executable, 'hosted Chrome for Testing is required');
  const home = await mkdtemp(join(tmpdir(), 'installed-jerk-'));
  const seen = [];
  const args = [home, mode, extension.version, extension.sha256];
  if (comparison) args.push(comparison.label);
  const child = fork(driver, args, {
    detached: true,
    env: { PATH: process.env.PATH, HOME: home, CHROME_PATH: executable },
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exited = new Promise((resolve) => child.once('close', resolve));
  const stop = () => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };
  process.once('exit', stop);
  try {
    const submitted = Promise.withResolvers();
    const result = new Promise((resolve, reject) => {
      child.once('error', () => reject(new Error('installed case could not start')));
      child.once('exit', () => reject(new Error('installed case exited before its result')));
      child.on('message', (message) => {
        if (typeof message !== 'string' || !(stages.test(message) || setupFailure.test(message)))
          return reject(new Error('invalid installed case stage'));
        seen.push(message);
        t.diagnostic(`installed ${mode}: ${message}`);
        if (comparison && message.startsWith('chrome=') && !comparison.sameChrome(message.slice(7)))
          return reject(new Error('session interop Chrome build differs'));
        if (message === 'create-submitted') submitted.resolve();
        if (message === 'done' || message === 'failed' || setupFailure.test(message))
          resolve(message);
      });
    });
    const last = () => `installed ${mode}; last observed ${seen.at(-1) ?? 'nothing'}`;
    await within(Promise.race([submitted.promise, result]), phaseMs, () => `case setup: ${last()}`);
    assert.equal(
      await within(result, phaseMs, () => `create and probes: ${last()}`),
      'done',
      seen.join(' ')
    );
    checkReceipt(seen, mode, t);
  } finally {
    stop();
    try {
      await within(exited, 10000, 'owned installed case shutdown');
    } finally {
      process.off('exit', stop);
      await rm(home, { recursive: true, force: true });
    }
  }
}

export function installedJerk(version, digest, comparison) {
  const extension = comparison
    ? sessionInteropPin(comparison.label, version, digest)
    : stableExtension(version, digest);
  const label = comparison ? ` (${comparison.label} ${digest})` : '';
  return [
    `installed extension ${extension.version}${label}: one ordinary jerk create exits and changes the public list from absent to present; rejected inputs leave separate vaults empty`,
    {
      skip:
        process.env.GITHUB_ACTIONS !== 'true' ||
        process.platform !== 'linux' ||
        process.arch !== 'x64',
      timeout: 3 * (2 * phaseMs + 15000),
    },
    async (t) => {
      await row(t, 'valid', extension, comparison);
      await t.test(`wrong state: natural rejection and absent record${label}`, (sub) =>
        row(sub, 'state', extension, comparison)
      );
      await t.test(`wrong origin: page refusal, natural timeout and absent record${label}`, (sub) =>
        row(sub, 'origin', extension, comparison)
      );
    },
  ];
}
