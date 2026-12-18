import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { packTar, unpackTar } from 'modern-tar';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { BROWSERS } from '../../src/sw/lock.js';
import {
  AGENT_ROUTES,
  activateWorker,
  BOOT_MS,
  booted,
  chrome,
  failures,
  hits,
  installBrowsers,
  LOCK_PATH,
  lock,
  lockEntry,
  networkSince,
  plantAgent,
  readPointer,
  releaseUpdate,
  SEVEN,
  SEVEN_HOST,
  servedAgent,
  sevenLockReads,
  shared,
  UNAVAILABLE,
  versionsOn,
  workerSession,
  workerState,
} from './seven-host-boot-fixture.mjs';
import {
  assertWorkerProbeRecorded,
  checkOfflineObservation,
  frontRequestsSince,
  offlineRestart,
} from './seven-host-observation.mjs';

test('the service worker keeps its active release lock through updates and restarts', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  t.after(() => {
    shared.lockOffline = false;
    chrome.overrides.delete('/sw.js');
    chrome.overrides.delete('/packages/package-lock.json');
  });
  await page.goto(`${SEVEN}/`);
  await booted(page, SEVEN);
  await page.within(5 * 60 * 1000, () =>
    document.querySelector('slicc-app')?.model.updates.ready()
  );
  await plantAgent(page);
  await page.goto(`${SEVEN}/manifest.json`);
  const versions = await versionsOn(page, t);
  const { stop } = versions;
  const original = await readPointer(page, 'active');
  assert.ok(original?.id);

  await t.test(
    'an offline restart serves agent routes without network requests and the gate records and refuses a worker fetch',
    async (t) => {
      shared.sevenOffline = true;
      try {
        await page.send('Network.emulateNetworkConditions', {
          offline: true,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
        await page.until(() => !navigator.onLine);
        await servedAgent(page, 200);
        const { versionId, since } = await stop('activated', { fresh: true });
        const stopped = versions.evidence(since);
        const serving = versions.mark();
        await servedAgent(page, 200);
        const targetId = await versions.restartedTarget(versionId, since);
        const sessionId = await workerSession(targetId);
        const online = await page.evaluate(() => navigator.onLine);
        t.diagnostic(
          JSON.stringify({ stopped, served: versions.evidence(serving), targetId, sessionId })
        );
        offlineRestart({
          versionId,
          transitions: versions.transitions.slice(since.transitions),
          online,
          network: networkSince(since),
          routes: AGENT_ROUTES,
        });

        const path = '/offline-worker-probe';
        const probe = versions.mark();
        const { result, exceptionDetails } = await chrome.cdp.send(
          'Runtime.evaluate',
          {
            expression: `fetch(${JSON.stringify(SEVEN + path)}, { cache: 'no-store' }).then(
              (response) => ({ status: response.status }),
              (error) => ({ error: error.name })
            )`,
            awaitPromise: true,
            returnByValue: true,
          },
          sessionId
        );
        t.diagnostic(JSON.stringify({ probe: versions.evidence(probe) }));
        assert.equal(exceptionDetails, undefined);
        assert.deepEqual(result.value, { error: 'TypeError' });
        assertWorkerProbeRecorded(frontRequestsSince(hits, probe, SEVEN_HOST), path);
        await checkOfflineObservation(failures, SEVEN, (evidence) => t.diagnostic(evidence));
      } finally {
        shared.sevenOffline = false;
        await page.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
      }
    }
  );

  await t.test('a missing, foreign or tampered active lock produces the fixed 503', async () => {
    await lockEntry(page, 'active', 'delete');
    await servedAgent(page, 503, UNAVAILABLE);
    await lockEntry(page, 'active', 'save', { ...original, id: crypto.randomUUID() });
    await servedAgent(page, 503, UNAVAILABLE);
    await lockEntry(page, 'active', 'save', { ...original, digest: '0'.repeat(64) });
    await servedAgent(page, 503, UNAVAILABLE);
    await lockEntry(page, 'active', 'save', original);
    await servedAgent(page, 200);
  });

  await t.test(
    'a malformed release lock fails installation and leaves the active copy intact',
    async () => {
      chrome.overrides.set('/packages/package-lock.json', '{invalid');
      await releaseUpdate(page, 1);
      await workerState(page, 'redundant');
      assert.deepEqual(await readPointer(page, 'active'), original);
      assert.ok(await lockEntry(page, original.id, 'exists'));
      await servedAgent(page, 200);
    }
  );

  await t.test(
    'a waiting release stages its own lock and leaves the active policy in service',
    async () => {
      const packages = {
        ...lock.packages,
        [BROWSERS]: {
          ...lock.packages[BROWSERS],
          integrity: `sha512-${Buffer.alloc(64, 123).toString('base64')}`,
        },
      };
      chrome.overrides.set('/packages/package-lock.json', JSON.stringify({ ...lock, packages }));
      await releaseUpdate(page, 2);
      await workerState(page, 'installed');
      assert.notEqual((await readPointer(page, 'staged')).id, original.id);
      assert.deepEqual(await readPointer(page, 'active'), original);
      await servedAgent(page, 200);
    }
  );

  let active;
  await t.test(
    'a new waiting release replaces abandoned staging and activates its own lock after a restart',
    async () => {
      const abandoned = await readPointer(page, 'staged');
      await releaseUpdate(page, 3);
      await workerState(page, 'installed');
      const staged = await readPointer(page, 'staged');
      assert.notEqual(staged.id, abandoned.id);
      assert.deepEqual(await readPointer(page, 'active'), original);
      await servedAgent(page, 200);
      await stop('installed');
      await activateWorker(page);
      active = await readPointer(page, 'active');
      assert.deepEqual(active, staged);
      assert.equal(await lockEntry(page, original.id, 'exists'), false);
      await servedAgent(page, 503, UNAVAILABLE);
    }
  );

  await t.test(
    'activation after a restart rejects a tampered staged copy and preserves the previous pointer',
    async () => {
      assert.ok(active?.id);
      chrome.overrides.delete('/packages/package-lock.json');
      await releaseUpdate(page, 4);
      await workerState(page, 'installed');
      const staged = await readPointer(page, 'staged');
      await lockEntry(page, staged.id, 'save', { invalid: true });
      await stop('installed');
      await activateWorker(page);
      assert.deepEqual(await readPointer(page, 'active'), active);
      assert.ok(await lockEntry(page, active.id, 'exists'));
      await servedAgent(page, 503, UNAVAILABLE);
    }
  );
});

test('two background slicc-browsers installs keep serving both tabs on /sw.js', {
  timeout: BOOT_MS,
}, async (t) => {
  const page = await chrome.page(t);
  const files = [];
  t.after(() => {
    shared.lockOffline = false;
    for (const path of [LOCK_PATH, ...files]) chrome.overrides.delete(path);
  });
  await page.goto(`${SEVEN}/`);
  await booted(page, SEVEN);
  await page.within(BOOT_MS, () => document.querySelector('slicc-app')?.model.updates.ready());
  await plantAgent(page);
  await page.goto(`${SEVEN}/manifest.json`);
  const other = await page.tab();
  await other.goto(`${SEVEN}/manifest.json`);
  const both = () => Promise.all([servedAgent(page, 200), servedAgent(other, 200)]);
  const active = await readPointer(page, 'active');
  const last = (page) =>
    page.evaluate(async () => {
      const { releaseLock } = await import('/sw/lock.js');
      return releaseLock(navigator.serviceWorker.controller.scriptURL).pin();
    });
  const current = lock.packages[BROWSERS];
  const tar = await unpackTar(gunzipSync(await download(current.resolved)));
  let prior = current.integrity;
  const steady = hits.length;
  await both();
  assert.equal(
    sevenLockReads(steady),
    0,
    'steady-state agent requests do not fetch the release lock'
  );
  for (const number of [1, 2]) {
    const version = `0.0.${number}`;
    const path = `/packages/browsers-update-${number}.tgz`;
    const body = gzipSync(
      await packTar(
        tar.map(({ header, data }) => {
          if (header.name !== 'package/package.json') return { header, data };
          const manifest = Buffer.from(
            JSON.stringify({ ...JSON.parse(new TextDecoder().decode(data)), version })
          );
          return { header: { ...header, size: manifest.length }, data: manifest };
        })
      )
    );
    const integrity = `sha512-${createHash('sha512').update(body).digest('base64')}`;
    files.push(path);
    chrome.overrides.set(path, body);
    chrome.overrides.set(
      LOCK_PATH,
      JSON.stringify({
        ...lock,
        packages: {
          ...lock.packages,
          [BROWSERS]: { ...current, version, integrity, resolved: SEVEN + path },
        },
      })
    );
    const deployed = hits.length;
    await both();
    assert.equal(sevenLockReads(deployed), 0, 'a deployment alone does not fetch the lock');
    assert.equal(await last(page), prior, 'deployment alone does not move the pin');
    const installedAt = hits.length;
    const [installed] = await Promise.all([
      installBrowsers(page),
      number === 2 ? servedAgent(other, 200) : undefined,
    ]);
    assert.equal(installed.downloaded, 1, 'the background installer replaced slicc-browsers');
    if (number === 1) assert.equal(await last(page), prior);
    const registrations = await page.evaluate(async () => {
      const tried = [];
      const { intercept } = await import('/sw/register.js');
      const workers = navigator.serviceWorker;
      await intercept(
        {
          getRegistration: (scope) => workers.getRegistration(scope),
          register: (url, options) => {
            tried.push(new URL(url).pathname + new URL(url).search);
            return workers.register(url, options);
          },
        },
        new URL('/sw.js', location.href),
        '/'
      );
      return tried;
    });
    assert.deepEqual(registrations, ['/sw.js'], 'a pin mismatch does not re-register Seven');
    await both();
    assert.equal(
      sevenLockReads(installedAt),
      2,
      'one installer lockfile read and one shared policy revalidation per package bump'
    );
    for (const tab of [page, other]) {
      const controller = await tab.evaluate(() => navigator.serviceWorker.controller.scriptURL);
      assert.equal(controller, `${SEVEN}/sw.js`, 'the tab kept the same service-worker URL');
    }
    assert.equal(await last(other), integrity);
    assert.deepEqual(await readPointer(page, 'active'), active);
    prior = integrity;
  }
  shared.lockOffline = true;
  await both();
  const savedKey = `validated-${active.id}`;
  const saved = await readPointer(page, savedKey);
  await lockEntry(page, savedKey, 'save', { ...saved, digest: '0'.repeat(64) });
  await servedAgent(other, 503, UNAVAILABLE);
  await lockEntry(page, savedKey, 'save', { pin: [] });
  await servedAgent(other, 503, UNAVAILABLE);
  await lockEntry(page, savedKey, 'save', saved);
  await both();
});
