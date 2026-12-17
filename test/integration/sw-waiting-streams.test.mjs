import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { boot, ready, run, shows } from './bios.mjs';
import {
  bumpWorker,
  chrome,
  fixture,
  hold,
  SIZE,
  settled,
  update,
  waitingWorker,
  workers,
} from './sw-waiting-fixture.mjs';

const drainUpdate = (page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration.update();
  });

const UPDATE_WAIT = 5000;

const updateWaiting = (page, ms = UPDATE_WAIT) =>
  page.evaluate(async (ms) => {
    const registration = await navigator.serviceWorker.getRegistration();
    const appeared = new Promise((resolve) => {
      const dig = () => {
        const found = registration.installing ?? registration.waiting;
        if (found) resolve(found);
      };
      registration.addEventListener('updatefound', dig);
      dig();
    });
    await registration.update();
    let worker = registration.installing ?? registration.waiting;
    if (!worker) {
      const end = performance.now() + ms;
      worker = await Promise.race([
        appeared,
        new Promise((resolve) => {
          const tick = () => {
            const found = registration.installing ?? registration.waiting;
            if (found) return resolve(found);
            if (performance.now() >= end) return resolve(null);
            setTimeout(tick, 50);
          };
          tick();
        }),
      ]);
    }
    return worker?.state ?? null;
  }, ms);

const updateSight = (page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const notice = document
      .querySelector('slicc-app')
      ?.model?.notices?.list()
      ?.find((entry) => entry.id.startsWith('sw-waiting:'));
    return {
      active: registration.active?.state ?? null,
      waiting: registration.waiting?.state ?? null,
      installing: registration.installing?.state ?? null,
      notice: notice ? { title: notice.title, body: notice.body } : null,
      live: window.live
        ? {
            opens: window.live.opens,
            errors: window.live.errors,
            seen: window.live.seen?.length ?? 0,
            events: window.live.events,
            ticks: window.live.ticks,
          }
        : null,
      switched: window.switched ?? null,
    };
  });

async function sseServer(page) {
  const files = {};
  for (const name of ['package.json', 'index.mjs'])
    files[`node_modules/sse-fixture/${name}`] = (await readFile(new URL(name, fixture))).toString(
      'base64'
    );
  await page.evaluate(async (files) => {
    for (const [path, data] of Object.entries(files)) {
      const names = path.split('/');
      const name = names.pop();
      let dir = await navigator.storage.getDirectory();
      for (const part of names) dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
      await writable.close();
    }
  }, files);
  await page.reload();
  await ready(page);
  await settled(page);
  await run(page, 'sse-fixture 8480 &');
  await shows(page, 'listening 8480');
}

const tookOver = (page, ms) =>
  page.within(ms, async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return (
      registration.active?.state === 'activated' &&
      !registration.waiting &&
      !registration.installing &&
      window.switched !== null &&
      Math.round(window.switched - window.checked)
    );
  });

const checked = (page) =>
  page.evaluate(() => {
    window.switched = null;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      window.switched = performance.now();
    });
    window.checked = performance.now();
  });

test('a kernel server’s slow streams no longer hold an update: once the new worker has waited 5 s, the old one ends them, an event stream cleanly so an EventSource reconnects, and any other stream with an error (#710)', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await settled(page);
  await sseServer(page);
  await page.evaluate(() => {
    window.live = { opens: 0, errors: 0, seen: [], events: null, ticks: null };
    const source = new EventSource('http://8480.kernel.localhost/events');
    window.liveSource = source;
    source.onopen = () => {
      window.live.opens += 1;
    };
    source.onerror = () => {
      window.live.errors += 1;
    };
    source.onmessage = ({ data }) => {
      window.live.seen.push(data);
    };
    const pull = async (path) => {
      window.live[path] = { read: 0, end: null };
      try {
        const reader = (await fetch(`http://8480.kernel.localhost/${path}`)).body.getReader();
        for (;;) {
          const { done } = await reader.read();
          if (done) {
            window.live[path].end = 'done';
            return;
          }
          window.live[path].read += 1;
        }
      } catch (error) {
        window.live[path].end = error.name;
      }
    };
    void pull('events');
    void pull('ticks');
  });
  await page.within(
    15000,
    () =>
      window.live.seen.length >= 2 && window.live.events?.read >= 2 && window.live.ticks?.read >= 2
  );
  await drainUpdate(page);
  bumpWorker();
  await checked(page);
  {
    const state = await updateWaiting(page);
    if (!state)
      assert.fail(
        `no installing or waiting worker after update: ${JSON.stringify(await updateSight(page))}`
      );
  }
  const took = await tookOver(page, 15000);
  t.diagnostic(`the new worker took over ${took} ms after the update check`);
  const first = await page.evaluate(() => window.live.seen[0].split(' ')[0]);
  const live = await page.within(
    15000,
    (first) => {
      const { live } = window;
      const later = live.seen.filter((event) => event.split(' ')[0] !== first);
      return live.opens >= 2 && later.length >= 2 && live.events.end && live.ticks.end && live;
    },
    first
  );
  assert.ok(live.errors >= 1, JSON.stringify(live));
  assert.equal(await page.evaluate(() => window.liveSource.readyState), 1);
  assert.equal(
    live.events.end,
    'done',
    'a fetch of the event stream sees it end, as when its server closes it'
  );
  assert.equal(live.ticks.end, 'TypeError', 'any other stream fails instead of ending');
  assert.deepEqual(page.errors, []);
});

test('while a half-read download holds an update, the old worker cuts nothing, since only that tab can release it: an event stream opened meanwhile keeps its one connection (#1104)', {
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await settled(page);
  await sseServer(page);
  chrome.overrides.set('/os/held.bin', Buffer.alloc(SIZE, 7));
  await hold(page);
  await drainUpdate(page);
  bumpWorker();
  {
    const state = await updateWaiting(page);
    if (!state)
      assert.fail(
        `no installing or waiting worker after update: ${JSON.stringify(await updateSight(page))}`
      );
  }
  await page.within(30000, () =>
    document
      .querySelector('slicc-app')
      .model.notices.list()
      .some((notice) => notice.id.startsWith('sw-waiting:'))
  );
  await page.evaluate(() => {
    window.live = { opens: 0, errors: 0, seen: [] };
    const source = new EventSource('http://8480.kernel.localhost/events');
    source.onopen = () => {
      window.live.opens += 1;
    };
    source.onerror = () => {
      window.live.errors += 1;
    };
    source.onmessage = ({ data }) => {
      window.live.seen.push(data);
    };
  });
  const live = await page.within(30000, () => window.live.seen.length >= 12 && window.live);
  assert.deepEqual(
    {
      opens: live.opens,
      errors: live.errors,
      connections: new Set(live.seen.map((event) => event.split(' ')[0])).size,
    },
    { opens: 1, errors: 0, connections: 1 },
    JSON.stringify(live)
  );
  assert.deepEqual(await workers(page), {
    active: 'activated',
    waiting: 'installed',
    installing: null,
  });
  assert.deepEqual(page.errors, []);
});

test('a download the tab keeps pulling doesn’t hold an update, so the old worker leaves it alone: the update activates and the download ends whole (#710)', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await settled(page);
  chrome.overrides.set('/os/held.bin', Buffer.alloc(SIZE, 7));
  await page.evaluate(() => {
    window.pulled = { bytes: 0, end: null };
    void (async () => {
      try {
        const reader = (await fetch('/os/held.bin')).body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            window.pulled.end = 'done';
            return;
          }
          window.pulled.bytes += value.byteLength;
          await new Promise((resolve) => setTimeout(resolve, value.byteLength / 2048));
        }
      } catch (error) {
        window.pulled.end = error.name;
      }
    })();
  });
  await page.within(30000, (least) => window.pulled.bytes >= least, 12 * 1024 * 1024);
  bumpWorker();
  await checked(page);
  assert.ok(await update(page));
  const took = await tookOver(page, 15000);
  t.diagnostic(`the new worker took over ${took} ms after the update check`);
  const pulled = await page.within(60000, () => window.pulled.end && window.pulled);
  assert.deepEqual(pulled, { bytes: SIZE, end: 'done' });
  assert.deepEqual(page.errors, []);
});

test('an update that waits without skipping waiting on its own is activated by seven’s nudge before any notice could show (#959)', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await settled(page);
  await page.evaluate(() => {
    window.noticed = [];
    document
      .querySelector('slicc-app')
      .model.notices.on('notices', (list) => window.noticed.push(...list.map(({ id }) => id)));
  });
  waitingWorker();
  assert.ok(await update(page));
  await page.within(9000, async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return (
      registration.active?.state === 'activated' &&
      !registration.waiting &&
      !registration.installing
    );
  });
  assert.deepEqual(await workers(page), { active: 'activated', waiting: null, installing: null });
  assert.deepEqual(
    await page.evaluate(() => window.noticed.filter((id) => id.startsWith('sw-waiting:'))),
    []
  );
  assert.deepEqual(page.errors, []);
});

test('the BIOS nudges an update that waits without skipping waiting, and boots onto it instead of going on under the old worker (#959)', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  await settled(page);
  waitingWorker();
  await page.goto('/');
  await ready(page);
  assert.deepEqual(await workers(page), { active: 'activated', waiting: null, installing: null });
  assert.deepEqual(
    page.console.filter((line) => line.includes('going on under the active worker')),
    []
  );
  assert.deepEqual(page.errors, []);
});
