import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { actPackage, failedPackage, ready, run, screen } from './bios.mjs';
import { launch } from './chrome.mjs';
import { leader, model, startHub } from './fake-hub.mjs';

const STEP = 3 * 60 * 1000;
const chrome = await launch({ tools: false, timeout: 120000 });
const hub = await startHub();
after(async () => {
  hub.close();
  await chrome.close();
});

const tokenOf = (url) => /\/join\/j(\d+)$/.exec(url)[1];

async function boot(page, hubUrl) {
  await page.goto('/');
  await ready(page);
  await page.evaluate((url) => localStorage.setItem('slicc-os.tray-hub', url), hubUrl);
  await page.reload();
  await ready(page);
}

async function typed(page, command, label, ms = STEP) {
  await run(page, `clear; ${command}; echo "${label}-$((40 + 2)) $?"`);
  const code = await page
    .within(
      ms,
      (pattern) => {
        const { dock } = document.querySelector('slicc-app');
        const id = dock.api.panels
          .map((panel) => panel.id)
          .findLast((id) => id.startsWith('terminal:'));
        return new RegExp(pattern).exec(dock.content(id).screen.textContent)?.[1];
      },
      `${label}-42 (\\d+)`
    )
    .catch(async (error) => {
      throw new Error(
        `${label}: ${error.message}\nscreen:\n${await screen(page)}\nconsole:\n${page.console.slice(-15).join('\n')}`
      );
    });
  return { code: Number(code), text: await screen(page) };
}

const devices = (page) => model(page, (network) => network.status().links?.devices ?? []);

const certificates = (page, join, live = null) =>
  page.evaluate(
    async (join, live) => {
      const { CERTS, RETAIN_MS, RETIRED, RETIRED_CAP, hubOrigin } = await import('/os/follow.js');
      const { certificateKey } = await import('/os/leaders.js');
      const key = certificateKey(hubOrigin(join));
      const db = await new Promise((resolve, reject) => {
        const opening = indexedDB.open(CERTS, 1);
        opening.onupgradeneeded = () => opening.result.createObjectStore('certificates');
        opening.onsuccess = () => resolve(opening.result);
        opening.onerror = () => reject(opening.error);
      });
      try {
        const tx = db.transaction('certificates', live ? 'readwrite' : 'readonly');
        const done = new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
        });
        const store = tx.objectStore('certificates');
        const current = store.count(key);
        const record = store.get(`${RETIRED}${key}`);
        let seeded = null;
        if (live) {
          const print = () =>
            Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
              byte.toString(16).padStart(2, '0')
            ).join('');
          const at = Date.now();
          const until = at + RETAIN_MS / 2;
          seeded = {
            cap: RETIRED_CAP,
            stale: print(),
            unused: Array.from({ length: RETIRED_CAP }, print),
          };
          store.add(
            [
              [seeded.stale, at - 1000],
              [live, until],
              ...seeded.unused.map((each) => [each, until]),
            ],
            `${RETIRED}${key}`
          );
        }
        await done;
        const kept = Array.isArray(record.result) ? record.result : [];
        return { current: current.result, prints: kept.map(([print]) => print), seeded };
      } finally {
        db.close();
      }
    },
    join,
    live
  );

test('a live link’s retired fingerprint stays while seven’s own leaders mint and forget its hub certificate: the in-kernel slicc’s first link, a re-link’s forget and its new certificate prune only expired and unused fingerprints past 256', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await boot(page, hub.url);
  await page.within(5 * 60 * 1000, () =>
    document
      .querySelector('slicc-app')
      .model.updates.packages()
      .some((item) => item.id === 'slicc' && item.state === 'available')
  );
  const install = await actPackage(page, 'slicc');
  if (install !== 'ok')
    assert.fail(
      `setup: installing the slicc CLI failed before any link or certificate check: ${install}\nthe slicc row: ${await failedPackage(page, 'slicc')}`
    );
  const joinUrl = await page.within(
    60000,
    () => document.querySelector('slicc-app').model.network.status().links?.joinUrl
  );

  const carried = await page.evaluate(async () => {
    globalThis.retiredFixtureCert = await RTCPeerConnection.generateCertificate({
      name: 'ECDSA',
      namedCurve: 'P-256',
    });
    return globalThis.retiredFixtureCert
      .getFingerprints()
      .find((each) => each.algorithm === 'sha-256')
      .value.replaceAll(':', '')
      .toLowerCase();
  });
  const before = await certificates(page, joinUrl, carried);
  assert.deepEqual(
    { current: before.current, prints: before.prints },
    { current: 0, prints: [] },
    'seven has a link certificate or retired prints before its first link'
  );
  const { seeded } = before;

  const refused = await page.evaluate(
    async (join, hubUrl) => {
      const { createLeaders } = await import('/os/leaders.js');
      const { hubClient } = await import('/os/follow.js');
      const kept = new Map([['slicc-os.tray-hub', hubUrl]]);
      globalThis.retiredFixture = createLeaders({
        storage: {
          getItem: (key) => kept.get(key) ?? null,
          setItem: (key, value) => kept.set(key, String(value)),
          removeItem: (key) => kept.delete(key),
        },
        post: hubClient({ origin: null, fetch: (...args) => fetch(...args) }),
        name: 'a fixture device',
        cert: async () => globalThis.retiredFixtureCert,
      });
      return globalThis.retiredFixture.open(join, { kind: 'agent', op: 'abort' }).then(
        () => 'opened',
        (error) => error.message
      );
    },
    joinUrl,
    hub.url
  );
  assert.match(refused, /doesn't allow remote control from this one/);
  await page
    .within(
      60000,
      (id) =>
        document
          .querySelector('slicc-app')
          .model.network.status()
          .links?.devices.some((item) => item.id === id && item.state === 'connected'),
      carried
    )
    .catch(async (error) => {
      throw new Error(
        `seven never listed the fixture ${carried} as connected: ${error.message}\ndevices: ${JSON.stringify(await devices(page))}`
      );
    });

  const state = async () => {
    const { prints, current } = await certificates(page, joinUrl);
    return {
      size: prints.length,
      live: prints.includes(carried),
      stale: prints.includes(seeded.stale),
      pruned: seeded.unused.flatMap((print, i) => (prints.includes(print) ? [] : [i])),
      added: prints.filter(
        (print) => print !== carried && print !== seeded.stale && !seeded.unused.includes(print)
      ),
      current,
      linked: (await devices(page)).find((item) => item.id === carried)?.state ?? 'gone',
    };
  };

  const fake = await page.evaluate(leader, hub.url);
  const toFake = `sudo -u cone slicc '${fake}' abort`;
  const fingerprints = () => page.evaluate(() => globalThis.fakeLeader.fingerprints);
  const first = await typed(page, toFake, 'first');
  assert.equal(first.code, 0, first.text);
  assert.match(first.text, /nothing was running/);
  const seen = await fingerprints();
  assert.equal(seen.length, 1, JSON.stringify(seen));
  const [minted] = seen;
  assert.deepEqual(
    await state(),
    {
      size: seeded.cap,
      live: true,
      stale: false,
      pruned: [0],
      added: [],
      current: 1,
      linked: 'connected',
    },
    'the first link mints the hub certificate through seven’s leaders and prunes the expired print and the oldest unused one, never the live link’s'
  );

  await page.evaluate(() => globalThis.fakeLeader.unlink());
  await page
    .within(60000, () =>
      document
        .querySelector('slicc-app')
        .model.network.status()
        .leaders?.some((row) => row.state === 'unlinked')
    )
    .catch(async (error) => {
      throw new Error(
        `seven's leaders never saw the unlink: ${error.message}\nleaders: ${JSON.stringify(await model(page, (network) => network.status().leaders))}\nfingerprints: ${JSON.stringify(await fingerprints())}`
      );
    });
  const unlinked = await typed(page, toFake, 'unlinked');
  assert.equal(unlinked.code, 3, unlinked.text);
  assert.match(unlinked.text, /unlinked this one; run slicc again to link as a new device/);
  hub.expired.add(tokenOf(fake));
  const forgot = await typed(page, toFake, 'forgot');
  assert.equal(forgot.code, 3, forgot.text);
  assert.match(forgot.text, /that tray has expired/);
  assert.deepEqual(
    await state(),
    {
      size: seeded.cap,
      live: true,
      stale: false,
      pruned: [0, 1],
      added: [minted],
      current: 0,
      linked: 'connected',
    },
    'the re-link’s forget retires the certificate through seven’s leaders and prunes the next unused print, never the live link’s'
  );

  hub.expired.delete(tokenOf(fake));
  const relinked = await typed(page, toFake, 'relinked');
  assert.equal(relinked.code, 0, relinked.text);
  assert.match(relinked.text, /nothing was running/);
  const fresh = (await fingerprints()).at(-1);
  assert.notEqual(fresh, minted, 'the re-link is a new device');
  assert.deepEqual(
    await state(),
    {
      size: seeded.cap,
      live: true,
      stale: false,
      pruned: [0, 1],
      added: [minted],
      current: 1,
      linked: 'connected',
    },
    'the re-link’s new certificate keeps the store at the cap with the live link’s print'
  );
  assert.deepEqual(page.errors, []);
});
