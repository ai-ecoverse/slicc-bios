import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExitRouter } from '../../src/seed/exits.js';
import { createFollow } from '../../src/seed/follow.js';
import { createLinks } from '../../src/seed/link.js';
import { createNetwork } from '../../src/seed/network.js';
import { DEVICES_KEY, UNLINKED_KEY } from '../../src/seed/tray.js';
import { update } from '../../src/seed/update.js';
import { createUpdates } from '../../src/seed/updates.js';
import {
  bounded,
  brokenConsole,
  clock,
  JOIN,
  networkOf,
  ORIGIN,
  PAGE,
  storage,
  tray,
  UNLINK_UNSAVED,
  unreadable,
  warnings,
} from './full-storage-security-fixture.mjs';

async function followPage() {
  const page = {
    location: new URL('http://127.0.0.1:9/os/follow.html'),
    localStorage: storage({}),
    history: { state: null, replaceState() {} },
  };
  const kept = Object.keys(page).map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]);
  for (const [key, value] of Object.entries(page))
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try {
    return await import('../../src/seed/follower.js');
  } finally {
    for (const [key, descriptor] of kept) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test('the BIOS packages row keeps the reason, the install log and Retry of an update whose write the browser refuses, without pointing at the network, and still points there when the deployment was not reachable', async (t) => {
  const FROM = 'https://seven.invalid/packages/';
  const deployed = { 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n", 'package.json': '{}\n' };
  const refused = new DOMException(
    'the browser refused to write package.json',
    'QuotaExceededError'
  );
  const missing = (name) => new DOMException(`${name} isn't there`, 'NotFoundError');
  const root = {
    getDirectoryHandle: async (name) => {
      throw missing(name);
    },
    getFileHandle: async (name, { create = false } = {}) => {
      if (!create) throw missing(name);
      return {
        createWritable: async () => {
          throw refused;
        },
      };
    },
  };
  const was = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    fetch: globalThis.fetch,
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { locks: globalThis.navigator.locks, storage: { getDirectory: async () => root } },
    configurable: true,
    writable: true,
  });
  t.after(() => {
    globalThis.fetch = was.fetch;
    Object.defineProperty(globalThis, 'navigator', was.navigator);
  });
  const row = async (answer) => {
    globalThis.fetch = answer;
    const updates = createUpdates({ ready: true });
    await bounded(
      update(null, { from: FROM, report: updates.track('bios') }).then(
        () => assert.fail('the update resolved'),
        (error) => updates.fail('bios', error)
      ),
      'the BIOS packages update'
    );
    const { state, error, log, actions } = updates.get('bios');
    return { state, error, log, actions };
  };
  assert.deepEqual(
    await row(async (url) => new Response(deployed[String(url).slice(FROM.length)])),
    {
      state: 'failed',
      error:
        "Couldn't check the BIOS packages for updates (the browser refused to write package.json). Retry.",
      log: 'the browser refused to write package.json',
      actions: ['retry'],
    }
  );
  assert.deepEqual(
    await row(async () => {
      throw new TypeError('Failed to fetch');
    }),
    {
      state: 'failed',
      error:
        "Couldn't check the BIOS packages for updates: the network wasn't reachable. Retry, or check the network.",
      log: `Failed to fetch ${FROM}pnpm-lock.yaml`,
      actions: ['retry'],
    }
  );
});

test("links subscribers that throw, registered before the Network port's, still leaves the Network port's subscribers hearing the change", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const router = createExitRouter();
  const links = createLinks({ router, makePeer: () => ({}), timers: clock() });
  links.on(() => {
    throw new TypeError('the device record broke');
  });
  links.on(() => {
    throw { reason: 'an odd failure' };
  });
  const network = createNetwork(PAGE, { links, router, storage: storage() }).port;
  const heard = [];
  network.on('network', (current) => heard.push(current));
  links.changed();
  assert.equal(heard.length, 1);
  assert.deepEqual(warnings(warned), [
    'links: the device record broke',
    'links: a subscriber failed without a message',
  ]);
});

test("a links subscriber that throws a value whose message can't be read, while the console throws too, still leaves the Network port's subscribers hearing the change", async (t) => {
  const warned = brokenConsole(t);
  const router = createExitRouter();
  const links = createLinks({ router, makePeer: () => ({}), timers: clock() });
  links.on(() => {
    throw unreadable();
  });
  const network = createNetwork(PAGE, { links, router, storage: storage() }).port;
  const heard = [];
  network.on('network', (current) => heard.push(current));
  links.changed();
  assert.equal(heard.length, 1);
  assert.deepEqual(warnings(warned), ['links: a subscriber failed without a message']);
});

test('a follow subscriber that throws, registered before a healthy one, leaves the healthy one hearing why the follow is reconnecting', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const follow = createFollow({
    kept: { hub: ORIGIN, url: JOIN },
    storage: storage(),
    post: async () => {
      throw new TypeError('the tray hub is down');
    },
    makePeer: () => ({}),
    cert: async () => ({}),
    forget: async () => undefined,
    hello: () => ({ name: 'seven on test', mode: 'remote', kind: 'seven', caps: [] }),
    timers: clock(),
  });
  t.after(() => follow.leave());
  follow.on(() => {
    throw new TypeError('the follow panel broke');
  });
  const heard = Promise.withResolvers();
  follow.on(() => heard.resolve(follow.status()));
  follow.start();
  const status = await bounded(heard.promise, 'the healthy follow subscriber');
  assert.deepEqual([status.link, status.error], ['connecting', 'the tray hub is down']);
  assert.deepEqual(warnings(warned), ['follow: the follow panel broke']);
});

test("a Follow subscriber that throws on the follow page's refusal of another agent version, registered before a healthy one, still leaves the healthy one the refusal, sync() resolved and the notice shown", async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const { agentFollower, followPort, OTHER_VERSION, refusals } = await followPage();
  const session = {};
  const heard = new Set();
  const follow = {
    session: () => session,
    status: () => ({ owner: 'SLICC on Mac', link: 'connected', access: { view: true } }),
    on(listener) {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    open: async () => ({}),
  };
  const refusal = refusals();
  const shown = [];
  const version = Object.assign(
    new Error('SLICC on Mac runs agent 9.0.0, and this tab runs 8.4.0.'),
    {
      code: 'EVERSION',
    }
  );
  const follower = agentFollower({
    follow,
    show() {},
    connect: async () => {
      throw version;
    },
    notices: { show: (notice) => shown.push(notice.id), remove() {} },
    refusal,
    timers: clock(),
  });
  const port = followPort(follow, { refusal });
  port.on('follow', (current) => {
    if (current.refused) throw new TypeError('the follow panel broke');
  });
  const states = [];
  port.on('follow', (current) => states.push(current.refused ?? null));
  await follower.sync();
  assert.deepEqual(states, [version.message]);
  assert.equal(refusal.text(), version.message);
  assert.deepEqual(shown, [OTHER_VERSION]);
  assert.deepEqual(
    warned.mock.calls.map(({ arguments: [line] }) => line),
    [`following the agent: ${version.message}`, 'follow: the follow panel broke']
  );
});

test('an unlink localStorage refuses still says it was not saved when a Network subscriber throws on every update, and later subscribers still hear it', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined);
  const kept = storage({ [DEVICES_KEY]: { aabb: { name: 'Laptop' } } }, { set: [UNLINKED_KEY] });
  const leader = tray(kept);
  await leader.lead();
  const network = networkOf(leader);
  network.on('network', () => {
    throw { reason: 'an odd failure' };
  });
  const heard = [];
  network.on('network', (current) => heard.push(current.links.devices.length));
  await assert.rejects(network.unlink('aabb'), { message: UNLINK_UNSAVED });
  assert.ok(heard.length > 0);
  assert.equal(leader.tray.known('aabb'), false);
  assert.deepEqual(warnings(warned), ['network: a subscriber failed without a message']);
});
