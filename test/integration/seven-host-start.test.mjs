import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PREFIX } from '../../src/seed/handoff.js';
import {
  APEX,
  at,
  boot,
  ELSEWHERE,
  EXCLUDED,
  fakeDocument,
  imported,
  memory,
  PILOT,
  PLAIN,
  refusal,
  requests,
  SEVEN,
  shown,
} from './seven-host-fixture.mjs';

test('start.js loaded on lease-pilot.sliccy.ai shows the refusal, imports only seven-host.js, and fetches nothing itself', () => {
  assert.deepEqual(shown(globalThis.document), refusal('https://lease-pilot.sliccy.ai'));
  assert.deepEqual(imported, ['./seven-host.js']);
  assert.deepEqual(requests, []);
});

test('start(): on lease-pilot.sliccy.ai, an excluded label or an http: sliccy.ai host the refusal shows, and it loads no os.js, follower or guest seat and fetches nothing', async () => {
  for (const href of [...PILOT, ...EXCLUDED, ...PLAIN, ...APEX]) {
    requests.length = 0;
    const { calls, shown: page } = await boot(href);
    assert.deepEqual(calls, ['host', 'storage'], href);
    assert.deepEqual(page, refusal(at(href).origin), href);
    assert.deepEqual(requests, [], href);
  }
});

test('start(): seven, www, previews and hosts off sliccy.ai still boot as before', async () => {
  for (const href of [...SEVEN, ...ELSEWHERE]) {
    const { calls, shown: page } = await boot(href);
    assert.deepEqual(
      calls,
      ['host', 'storage', 'handoff', 'dropped', 'seat', 'follow', 'os'],
      href
    );
    assert.equal(page, null, href);
  }
});

test('start(): the host check comes first, before any storage access, redirect or other import, on every host and when it can’t load', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const href of [...PILOT, ...EXCLUDED, ...PLAIN, ...APEX, ...SEVEN, ...ELSEWHERE]) {
    const { calls } = await boot(href);
    assert.equal(calls[0], 'host', href);
  }
  for (const worker of [true, false]) {
    const { calls } = await boot('https://lease-pilot.sliccy.ai/', {
      worker: () => worker,
      host: () => Promise.reject(new TypeError('no module')),
    });
    assert.equal(calls[0], 'host', `controlled: ${worker}`);
  }
});

test('start(): a refusal removes every hand-off key and the trip marker it finds, and the hand-off from the address', async () => {
  const href = 'https://lease-pilot.sliccy.ai/os/#handoff=a&keep=1';
  const now = Date.now();
  globalThis.location = new URL(href);
  const replaced = [];
  globalThis.history = { state: null, replaceState: (_state, _title, url) => replaced.push(url) };
  Object.defineProperty(globalThis, 'localStorage', {
    value: memory({
      [`${PREFIX}a`]: JSON.stringify({ at: now, values: { 'slicc-pair': 'p' } }),
      [`${PREFIX}b`]: JSON.stringify({ at: now, values: { tailscale: 't' } }),
      [`${PREFIX}c`]: 'not json',
      'slicc-os.kept': 'yes',
    }),
    configurable: true,
  });
  try {
    const trip = memory({ 'slicc-os.uncontrolled': '1' });
    const result = await boot(href, { storage: () => trip });
    assert.deepEqual(result.calls, ['host']);
    assert.deepEqual(result.shown, refusal('https://lease-pilot.sliccy.ai'));
    assert.deepEqual(localStorage.keys(), ['slicc-os.kept']);
    assert.deepEqual(trip.keys(), []);
    assert.deepEqual(replaced, ['/os/#keep=1']);
  } finally {
    globalThis.location = new URL('https://lease-pilot.sliccy.ai/os/');
    delete globalThis.history;
    Object.defineProperty(globalThis, 'localStorage', { value: memory(), configurable: true });
  }
});

test('start(): a controlled page returns through the BIOS once for a rejected host import, then refuses if the import still fails', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (error) => logged.push(error.message));
  const trip = memory();
  const options = {
    storage: () => trip,
    host: () => Promise.reject(new TypeError('Failed to resolve module specifier')),
  };
  const href = 'https://seven.sliccy.ai/';
  assert.deepEqual((await boot(href, options)).calls, ['host', 'target', 'go']);
  const { calls, shown: page } = await boot(href, options);
  assert.deepEqual(calls, ['host', 'handoff', 'forgetHandOffs', 'check', 'fail']);
  assert.deepEqual(logged, ['Failed to resolve module specifier']);
  assert.deepEqual(page.text, [
    'p: SLICC stopped while starting: TypeError: Failed to resolve module specifier',
  ]);
});

const missing = () => import('data:text/javascript,export {};');
const rejected = () => import('data:text/javascript,throw undefined;');

for (const [cause, host] of [
  ['missing-exports', missing],
  ['import-rejected', rejected],
]) {
  test(`start(): ${cause} gets one BIOS restore before the real host check decides whether to boot`, async (t) => {
    const seen = [];
    t.mock.method(console, 'warn', (line) => seen.push(line));
    const before = 'a'.repeat(64);
    const after = 'b'.repeat(64);
    let digest = before;
    t.mock.method(performance, 'getEntriesByName', (url, kind) => {
      assert.equal(new URL(url).pathname.endsWith('/seven-host.js'), true);
      assert.equal(kind, 'resource');
      return [{ initiatorType: 'script', serverTiming: [{ name: 'host', description: digest }] }];
    });
    const trip = memory();
    const visits = [];
    const options = { storage: () => trip, go: (url) => visits.push(url) };
    const href = 'https://lease-pilot.sliccy.ai/os/#keep=1';
    const first = await boot(href, { ...options, host });
    assert.deepEqual(visits, ['https://bios.test/?restore#keep=1']);
    assert.deepEqual(first.calls, ['host', 'target']);
    assert.equal(trip.getItem('slicc-os.uncontrolled'), `host:${before}`);
    digest = after;
    const second = await boot(href, options);
    assert.deepEqual(second.shown, refusal('https://lease-pilot.sliccy.ai'));
    assert.deepEqual(trip.keys(), []);
    const allowed = await boot('https://seven.sliccy.ai/os/', options);
    assert.equal(allowed.calls.at(-1), 'os');
    assert.deepEqual(seen, [
      `seed repair: ./seven-host.js served=${before} expected=unknown cause=${cause}`,
      `seed repair: ./seven-host.js served=${before} expected=${after}`,
    ]);
  });
}

test('start(): an import rejected with undefined after either kind of repair renders Reload; neither the OS nor a second restore starts', async (t) => {
  const { refused } = await import('../../src/seed/start.js');
  t.mock.method(console, 'error', () => {});
  const href = 'https://seven.sliccy.ai/os/';
  for (const host of [missing, rejected]) {
    const trip = memory();
    const doc = fakeDocument();
    const options = { storage: () => trip, fail: (_doc, _go, why) => refused(doc, undefined, why) };
    const first = await boot(href, { ...options, host });
    assert.deepEqual(first.calls, ['host', 'target', 'go']);
    const second = await boot(href, { ...options, host: rejected });
    assert.deepEqual(second.calls, ['host', 'handoff', 'forgetHandOffs', 'check']);
    assert.deepEqual(shown(doc), {
      refused: '',
      text: [
        'h1: SLICC couldn’t start',
        'p: SLICC stopped while starting: Error: seven-host.js import was rejected without a reason',
        'button: Reload',
      ],
    });
  }
});

test('start(): a host module still incomplete after repair fails closed without redirecting again', async (t) => {
  t.mock.method(console, 'error', () => {});
  const trip = memory();
  const options = { storage: () => trip, host: async () => ({}) };
  const href = 'https://seven.sliccy.ai/os/';
  await boot(href, options);
  const second = await boot(href, options);
  assert.deepEqual(second.calls, ['host', 'handoff', 'forgetHandOffs', 'check', 'fail']);
  assert.match(second.shown.text[0], /seven-host\.js.*host check/);
});

test('start(): on a page without seven’s service worker, where the check can’t load, it goes back through the BIOS once and then says why, as before', async (t) => {
  t.mock.method(console, 'error', () => {});
  const failing = async () => {
    throw new TypeError('Failed to resolve module specifier');
  };
  const trip = memory();
  const first = await boot('https://seven.sliccy.ai/', {
    worker: () => false,
    host: failing,
    storage: () => trip,
  });
  assert.deepEqual(first.calls, ['host', 'target', 'go']);
  assert.deepEqual(trip.keys(), ['slicc-os.uncontrolled']);
  const second = await boot('https://seven.sliccy.ai/', {
    worker: () => false,
    host: failing,
    storage: () => trip,
  });
  assert.deepEqual(second.calls, ['host', 'handoff', 'forgetHandOffs', 'check', 'fail']);
  assert.match(second.shown.text[0], /service worker isn’t running in this page/);
});

const unparsed = () => Promise.reject(new SyntaxError('missing ) after argument list'));

const fetchFailed =
  'Failed to fetch dynamically imported module: https://seven.sliccy.ai/os/follow.js';

for (const [entry, label, modules, failed, logged] of [
  [
    'os.js',
    'a SyntaxError',
    { os: unparsed },
    'SyntaxError: missing ) after argument list',
    'error=SyntaxError message=missing ) after argument list',
  ],
  [
    'follow.js',
    'a failed fetch',
    { follow: () => Promise.reject(new TypeError(fetchFailed)) },
    `TypeError: ${fetchFailed}`,
    'error=TypeError message=Failed to fetch dynamically imported module: …',
  ],
  [
    'follower.js',
    'a quoted token',
    {
      follow: async () => ({ takeFollow: () => true }),
      follower: () => Promise.reject(new SyntaxError("Unexpected identifier 'hunter2'")),
    },
    "SyntaxError: Unexpected identifier 'hunter2'",
    'error=SyntaxError message=Unexpected identifier …',
  ],
  ['os.js', 'no reason', { os: () => Promise.reject() }, 'undefined', 'error=unknown message='],
]) {
  test(`start(): ${entry} rejected with ${label} gets one BIOS restore that names it, then the refusal with Reload`, async (t) => {
    const warned = [];
    t.mock.method(console, 'warn', (line) => warned.push(line));
    t.mock.method(console, 'error', () => {});
    const trip = memory();
    const visits = [];
    const options = { storage: () => trip, go: (url) => visits.push(url), ...modules };
    const href = 'https://seven.sliccy.ai/os/#handoff=h1';
    const first = await boot(href, options);
    assert.deepEqual(visits, ['https://bios.test/?restore#handoff=h1']);
    assert.equal(first.calls.includes('forgetHandOffs'), false);
    assert.equal(first.calls.at(-1), 'target');
    assert.equal(trip.getItem('slicc-os.uncontrolled'), `os:${entry}`);
    assert.deepEqual(warned, [`seed repair: ./${entry} cause=os-import-rejected ${logged}`]);
    const second = await boot(href, options);
    assert.deepEqual(visits, ['https://bios.test/?restore#handoff=h1']);
    assert.deepEqual(second.calls.slice(-3), ['forgetHandOffs', 'check', 'fail']);
    assert.deepEqual(second.shown.text, [`p: SLICC stopped while starting: ${failed}`]);
    assert.equal(warned.length, 1);
  });
}

test('start(): when the browser’s storage is full, SLICC says so at once, without a trip through the BIOS, and starts again once there is room', async (t) => {
  t.mock.method(console, 'warn', assert.fail);
  t.mock.method(console, 'error', () => {});
  const href = 'https://seven.sliccy.ai/os/';
  const full =
    'p: This browser’s storage is full, so SLICC can’t start. Your files are still here. Make room outside SLICC, for example by deleting files on this device, then reload.';
  for (const error of [
    Object.assign(new Error('ENOSPC: tmp'), { code: 'ENOSPC' }),
    new DOMException('The operation failed.', 'QuotaExceededError'),
  ]) {
    const trip = memory();
    const options = { storage: () => trip, go: assert.fail };
    const { shown: page } = await boot(href, { ...options, os: () => Promise.reject(error) });
    assert.deepEqual(page.text, [full], error.name);
    assert.deepEqual(trip.keys(), []);
    assert.equal((await boot(href, options)).shown, null);
  }
  const { shown: page } = await boot(href, {
    storage: () => memory({ 'slicc-os.uncontrolled': 'os:os.js' }),
    os: () => Promise.reject(new DOMException('The operation failed.', 'QuotaExceededError')),
    full: () => Promise.reject(new TypeError('no module')),
  });
  assert.deepEqual(page.text, [
    'p: SLICC stopped while starting: QuotaExceededError: The operation failed.',
  ]);
});

test('start(): a follower that fails to import keeps its follow link for the restore, though the page already took it from the address', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const here = new URL(
    'https://seven.sliccy.ai/os/#follow=https%3A%2F%2Fwww.sliccy.ai%2Fjoin%2Fj1&keep=1'
  );
  const visits = [];
  const { calls } = await boot(here.href, {
    at: here,
    storage: () => memory(),
    go: (url) => visits.push(url),
    follow: async () => ({
      takeFollow: () => {
        here.hash = 'keep=1';
        return true;
      },
    }),
    follower: unparsed,
  });
  assert.deepEqual(calls.slice(-3), ['seat', 'clearHandOff', 'target']);
  assert.deepEqual(visits, [
    'https://bios.test/?restore#follow=https%3A%2F%2Fwww.sliccy.ai%2Fjoin%2Fj1&keep=1',
  ]);
});

test('start(): once the restored UI loads it clears the marker, so a later failure gets its own restore', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const trip = memory();
  const visits = [];
  const options = { storage: () => trip, go: (url) => visits.push(url) };
  const href = 'https://seven.sliccy.ai/os/';
  await boot(href, { ...options, os: unparsed });
  const restored = await boot(href, options);
  assert.equal(restored.calls.at(-1), 'os');
  assert.equal(restored.shown, null);
  assert.deepEqual(trip.keys(), []);
  await boot(href, { ...options, os: unparsed });
  assert.equal(visits.length, 2);
});

test('start(): a page back from a host-check or no-worker restore, or without a usable session store, refuses a failed UI import without another trip', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const full = memory();
  full.setItem = () => {
    throw new DOMException('the quota is exceeded', 'QuotaExceededError');
  };
  const stores = [
    () => memory({ 'slicc-os.uncontrolled': `host:${'a'.repeat(64)}` }),
    () => memory({ 'slicc-os.uncontrolled': '1' }),
    () => full,
    () => {
      throw new DOMException('storage is off', 'SecurityError');
    },
  ];
  for (const storage of stores) {
    const visits = [];
    const { calls, shown: page } = await boot('https://seven.sliccy.ai/os/', {
      storage,
      go: (url) => visits.push(url),
      os: unparsed,
    });
    assert.deepEqual(visits, []);
    assert.deepEqual(calls, [
      'host',
      'handoff',
      'dropped',
      'seat',
      'follow',
      'forgetHandOffs',
      'check',
      'fail',
    ]);
    assert.deepEqual(page.text, [
      'p: SLICC stopped while starting: SyntaxError: missing ) after argument list',
    ]);
  }
});
