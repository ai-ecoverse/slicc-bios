import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findBrowser } from '@ai-ecoverse/slicc-cdp';
import { driver } from './native-jerk-case.mjs';
import { within } from './remote-cdp-waits.mjs';

const phaseMs = 12 * 60000;
const stages =
  /^(?:cli-verified|chrome=\d+(?:\.\d+){3}|native-link|vault-ready|setup-(?:env-not-clear|installed|install-failed|watchdog|unavailable)|jerk-(?:1\.11\.6|wrong-image|wrong-version|watchdog|unavailable)|baseline-(?:answered|watchdog|unavailable)|(?:before|after)-(?:absent|present|unavailable)|create-(?:submitted|exit-zero|exit-nonzero|exit-timeout|state-rejected|watchdog|unavailable)|authorize|confirm|post-(?:ok|other|failed)|callback-get|canary-hit|guest-(?:answered|watchdog|unavailable)|tab-(?:open|closed|unseen)|child-launch-error|done|failed)$/;

const setupFailure =
  /^failed-(?:cli-download|cli-checksum-entry|cli-image-digest|cli-install|bios-site|vault-site|provider-site|chrome-profile|devtools-endpoint|devtools-port|chrome-connect|chrome-version|chrome-page|bios-boot|native-link|vault-ready|route-recheck)$/;

async function row(t, mode) {
  const executable = process.env.CHROME_PATH ?? (await findBrowser())?.executable;
  assert.ok(executable, 'hosted Chrome for Testing is required');
  const home = await mkdtemp(join(tmpdir(), 'native-jerk-'));
  const seen = [];
  const child = fork(driver, [home, mode], {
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
      child.once('error', () => reject(new Error('native case could not start')));
      child.once('exit', () => reject(new Error('native case exited before its result')));
      child.on('message', (message) => {
        if (typeof message !== 'string' || !(stages.test(message) || setupFailure.test(message)))
          return reject(new Error('invalid native case stage'));
        seen.push(message);
        t.diagnostic(`native ${mode}: ${message}`);
        if (message === 'create-submitted') submitted.resolve();
        if (message === 'done' || message === 'failed' || setupFailure.test(message))
          resolve(message);
      });
    });
    const last = () => `native ${mode}; last observed ${seen.at(-1) ?? 'nothing'}`;
    await within(Promise.race([submitted.promise, result]), phaseMs, () => `case setup: ${last()}`);
    assert.equal(
      await within(result, phaseMs, () => `create and probes: ${last()}`),
      'done',
      seen.join(' ')
    );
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
    if (mode === 'valid') t.diagnostic('native receipt: absent, one natural zero exit, present');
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
      seen.includes('authorize') && seen.includes('confirm'),
      'fixture did not receive both navigations'
    );
    assert.ok(!seen.includes('canary-hit'), 'the callback reached the canary');
    t.diagnostic(
      `native ${mode}: page POST 200 ${seen.includes('post-ok') ? 'observed' : 'not observed'}; preflight status not observed`
    );
  } finally {
    stop();
    await within(exited, 10000, 'owned native case shutdown');
    process.off('exit', stop);
    await rm(home, { recursive: true, force: true });
  }
}

test('native link 1.94.0: one fresh jerk 1.11.6 create exits and changes its dedicated provider from absent to present; wrong state and wrong origin leave separate vaults empty', {
  skip:
    process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'linux' || process.arch !== 'x64',
  timeout: 3 * (2 * phaseMs + 15000),
}, async (t) => {
  await row(t, 'valid');
  await t.test('wrong state: natural rejection with no record', (sub) => row(sub, 'state'));
  await t.test(
    'wrong origin: browser rejection and no record, not an internal decision receipt',
    (sub) => row(sub, 'origin')
  );
});
