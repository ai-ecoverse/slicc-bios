import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createBetas, DEVELOPER } from '../../src/seed/beta.js';
import { createTailscale } from '../../src/seed/tailscale.js';
import { createTailscaleNpm, NO_BETAS } from '../../src/seed/tailscale-npm.js';
import { createUpdates } from '../../src/seed/updates.js';

const NAME = '@ai-ecoverse/wasm-tailscale';
const LATEST = `https://registry.npmjs.org/${NAME}/latest`;
const RECEIPT = 'var/lib/slicc/tailscale/pnpm-lock.yaml';
const INSTALLED = `opt/tailscale/node_modules/${NAME}/package.json`;
const WAIT_MS = 5000;
const shipped = (name) =>
  readFile(new URL(`../../src/packages/tailscale/${name}`, import.meta.url), 'utf8');
const MANIFEST = await shipped('package.json');
const LOCK = await shipped('pnpm-lock.yaml');
const PIN = JSON.parse(MANIFEST).dependencies[NAME];
const [UPSTREAM, BUILD] = PIN.split('-');
const NEWER = `${UPSTREAM}-${Number(BUILD) + 1}`;
const OLDER = `${UPSTREAM}-${Number(BUILD) - 2}`;
const UNCHANGED = 'nonsecret-node-state-sentinel';

function within(promise, what, ms = WAIT_MS) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} within ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function disk(seed) {
  const files = { ...seed };
  const calls = [];
  const missing = (path) => new DOMException(`${path} isn't there`, 'NotFoundError');
  const handle = (path) => ({
    async getDirectoryHandle(name, options) {
      const dir = path ? `${path}/${name}` : name;
      calls.push({ op: 'directory', path: dir, options });
      if (!Object.keys(files).some((file) => file.startsWith(`${dir}/`))) throw missing(dir);
      return handle(dir);
    },
    async getFileHandle(name, options) {
      const file = path ? `${path}/${name}` : name;
      calls.push({ op: 'file', path: file, options });
      if (!Object.hasOwn(files, file)) throw missing(file);
      return {
        getFile: async () => ({
          text: async () => {
            if (files[file] instanceof Error) throw files[file];
            return files[file];
          },
        }),
        async createWritable() {
          calls.push({ op: 'write', path: file });
          throw new Error('the fixture disk is read-only');
        },
      };
    },
    async removeEntry(name) {
      calls.push({ op: 'remove', path: path ? `${path}/${name}` : name });
      throw new Error('the fixture disk is read-only');
    },
  });
  const writes = () =>
    calls.filter(({ op, options }) => op === 'write' || op === 'remove' || options?.create);
  return { root: handle(''), files, calls, writes };
}

function memoryStorage() {
  const kept = new Map();
  const writes = [];
  return {
    writes,
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => {
      writes.push({ op: 'set', key });
      kept.set(key, String(value));
    },
    removeItem: (key) => {
      writes.push({ op: 'remove', key });
      kept.delete(key);
    },
  };
}

const answer = (body, status = 200) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function registry() {
  const asked = [];
  const signals = [];
  const held = [];
  let next = () => answer({ name: NAME, version: NEWER });
  const fetcher = (url, init) => {
    asked.push(String(url));
    signals.push(init.signal);
    const gate = held.shift();
    if (!gate) return Promise.resolve().then(() => next(init));
    gate.entered();
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      gate.answer.then((body) => resolve(answer(body)));
    });
  };
  return {
    asked,
    signals,
    fetcher,
    says(make) {
      next = typeof make === 'function' ? make : () => answer(make);
    },
    hold() {
      const gate = {};
      const entered = new Promise((resolve) => {
        gate.entered = resolve;
      });
      let release;
      gate.answer = new Promise((resolve) => {
        release = resolve;
      });
      held.push(gate);
      return { entered: within(entered, 'npm should have been asked'), release };
    },
  };
}

function world({ developer = true } = {}) {
  const { root, files, calls, writes } = disk({
    [RECEIPT]: LOCK,
    [INSTALLED]: JSON.stringify({ name: NAME, version: PIN }),
  });
  const storage = memoryStorage();
  if (developer) storage.setItem(DEVELOPER, 'on');
  storage.writes.length = 0;
  const updates = createUpdates({ developer: true });
  updates.set('tailscale', { from: PIN, to: PIN });
  const betas = createBetas({
    storage,
    root,
    kernel: async () => null,
    updates,
    notices: { show() {}, remove() {} },
    ask: async () => true,
    reinstall: async () => {},
    installed: async () => null,
    from: new URL('https://seven.invalid/packages/agent/'),
  });
  const reads = [];
  const deployed = { 'package.json': MANIFEST, 'pnpm-lock.yaml': LOCK };
  const read = async (name) => {
    reads.push(name);
    if (deployed[name] instanceof Error) throw deployed[name];
    return deployed[name];
  };
  const npm = registry();
  const status = createTailscaleNpm({
    updates,
    root,
    developer: betas,
    storage,
    read,
    fetcher: npm.fetcher,
    timeout: 50,
  });
  const row = () => updates.get('tailscale');
  return { files, calls, writes, storage, updates, status, npm, reads, deployed, row };
}

function settles(w, wanted, what) {
  let seen = w.row().npm ?? null;
  let stop = () => {};
  const done = new Promise((resolve) => {
    const look = (row) => {
      seen = row?.npm ?? null;
      if (!wanted(seen)) return;
      stop();
      resolve(seen);
    };
    stop = w.updates.on('items', (items) => look(items.find((item) => item.id === 'tailscale')));
    look(w.row());
  });
  return within(done, `${what} (the Tailscale row's npm stayed ${JSON.stringify(seen)})`).finally(
    stop
  );
}

const plain = (row) => ({ state: row.state, from: row.from, to: row.to, actions: row.actions });

test('with developer mode off, the owner check reads nothing and asks npm nothing, and the Tailscale row has no npm status', async () => {
  const w = world({ developer: false });
  await w.status.check();
  assert.deepEqual(w.npm.asked, [], 'npm was asked with developer mode off');
  assert.deepEqual(w.reads, [], 'the deployment was read with developer mode off');
  assert.deepEqual(w.calls, [], 'OPFS was read with developer mode off');
  assert.equal(w.row().npm ?? null, null);
  assert.equal(w.row().beta ?? null, null);
  assert.deepEqual(plain(w.row()), { state: 'current', from: PIN, to: PIN, actions: [] });
});

test('the owner turns developer mode on and off: npm’s latest at or below the pin is current, a newer one is not offered as a beta, and off removes the status at once', async () => {
  const w = world({ developer: false });
  w.npm.says({ name: NAME, version: PIN });
  await w.updates.setDeveloper(true);
  assert.equal(w.updates.developer(), true);
  assert.deepEqual(
    await settles(w, (npm) => npm?.state === 'current', 'the switch should look npm up'),
    { state: 'current', latest: PIN }
  );
  assert.deepEqual(w.npm.asked, [LATEST], 'only the latest document should be asked for');

  w.npm.says({ name: NAME, version: OLDER });
  await w.status.check();
  assert.deepEqual(w.row().npm, { state: 'current', latest: OLDER });

  w.npm.says({ name: NAME, version: NEWER });
  await w.status.check();
  assert.deepEqual(w.row().npm, { state: 'not-offered', latest: NEWER, reason: NO_BETAS });
  assert.equal(w.row().beta, null, 'a newer release on npm marked the row as a beta');
  assert.deepEqual(plain(w.row()), { state: 'current', from: PIN, to: PIN, actions: [] });
  assert.equal(w.updates.get('agent').npm, null, 'the agent row got an npm status');
  assert.deepEqual(w.npm.asked, [LATEST, LATEST, LATEST]);

  await w.updates.setDeveloper(false);
  assert.equal(w.updates.developer(), false);
  assert.equal(w.row().npm, null, 'turning developer mode off left the npm status');
  await w.status.check();
  assert.equal(w.npm.asked.length, 3, 'npm was asked again with developer mode off');
  assert.equal(w.row().npm, null);
});

test('a failed, malformed or slow npm answer is only an npm status, and the row’s own state and actions stay', async (t) => {
  const cases = [
    ['a 404', () => answer({ error: 'Not found' }, 404), 'Couldn’t check npm (npm answered 404)'],
    ['a 500', () => answer('busy', 500), 'Couldn’t check npm (npm answered 500)'],
    [
      'another package',
      () => answer({ name: '@ai-ecoverse/wasm-other', version: NEWER }),
      `Couldn’t check npm (npm didn’t answer for ${NAME})`,
    ],
    [
      'no exact version',
      () => answer({ name: NAME, version: `^${PIN}` }),
      'Couldn’t check npm (npm gave no version)',
    ],
    ['no version', () => answer({ name: NAME }), 'Couldn’t check npm (npm gave no version)'],
    ['no JSON', () => answer('<html>'), /^Couldn’t check npm \(.+\)$/],
    [
      'a network error',
      () => {
        throw new TypeError('fetch failed');
      },
      'Couldn’t check npm (fetch failed)',
    ],
    [
      'a rejection that isn’t an Error',
      () => Promise.reject('offline'),
      'Couldn’t check npm (offline)',
    ],
    [
      'no answer',
      (init) =>
        new Promise((_, reject) =>
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
        ),
      'Couldn’t check npm (no answer in 0.05 s)',
    ],
  ];
  for (const [what, make, reason] of cases) {
    await t.test(what, async () => {
      const w = world();
      w.updates.set('tailscale', { state: 'ready', actions: ['reload'] });
      w.npm.says(make);
      await w.status.check();
      const { npm } = w.row();
      assert.equal(npm.state, 'failed');
      assert.equal(npm.latest, null);
      if (typeof reason === 'string') assert.equal(npm.reason, reason);
      else assert.match(npm.reason, reason);
      assert.deepEqual(plain(w.row()), { state: 'ready', from: PIN, to: PIN, actions: ['reload'] });
      assert.deepEqual(w.writes(), []);
    });
  }
});

test('the status shows only while /opt/tailscale has what the deployment ships, and a mismatch removes an earlier one', async (t) => {
  const other = LOCK.replaceAll(PIN, OLDER);
  const cases = [
    ['no saved lockfile', { files: { [RECEIPT]: undefined } }],
    ['a saved lockfile from an earlier deployment', { files: { [RECEIPT]: other } }],
    ['an unreadable saved lockfile', { files: { [RECEIPT]: new Error('unreadable') } }],
    ['no installed package', { files: { [INSTALLED]: undefined } }],
    ['another installed version', { files: { [INSTALLED]: JSON.stringify({ version: OLDER }) } }],
    ['an installed manifest that doesn’t parse', { files: { [INSTALLED]: '{"version":' } }],
    ['an unreadable installed manifest', { files: { [INSTALLED]: new Error('unreadable') } }],
    ['a deployed lockfile without the pin', { deployed: { 'pnpm-lock.yaml': other } }],
    [
      'a deployed manifest without an exact pin',
      { deployed: { 'package.json': JSON.stringify({ dependencies: { [NAME]: `^${PIN}` } }) } },
    ],
    ['a deployment that can’t be read', { deployed: { 'package.json': new Error('502') } }],
    ['a row that shows another version', { row: { from: OLDER, to: OLDER } }],
    ['a row on its way to another version', { row: { to: NEWER } }],
    ['a failed row', { row: { state: 'failed', actions: ['retry'] } }],
    ['an installing row', { row: { state: 'downloading' } }],
  ];
  for (const [what, change] of cases) {
    await t.test(what, async () => {
      const w = world();
      await w.status.check();
      assert.equal(w.row().npm.state, 'not-offered', 'the matching setup should show a status');
      for (const [path, value] of Object.entries(change.files ?? {})) {
        if (value === undefined) delete w.files[path];
        else w.files[path] = value;
      }
      Object.assign(w.deployed, change.deployed);
      if (change.row) {
        w.updates.set('tailscale', change.row);
        await settles(w, (npm) => npm === null, 'a row that changed should drop its status');
      }
      const before = plain(w.row());
      await w.status.check();
      assert.equal(w.row().npm, null, 'a mismatch left an npm status');
      assert.equal(w.npm.asked.length, 1, 'npm was asked for a row that shows no status');
      assert.deepEqual(plain(w.row()), before, 'the row’s own state or actions changed');
      assert.deepEqual(w.writes(), []);
    });
  }
});

test('a late npm answer isn’t applied after developer mode goes off, the row changes or a newer check starts', async (t) => {
  await t.test('developer mode goes off while npm answers', async () => {
    const w = world();
    const { entered, release } = w.npm.hold();
    const checking = w.status.check();
    await entered;
    assert.deepEqual(w.row().npm, { state: 'checking' });
    await w.updates.setDeveloper(false);
    assert.equal(w.row().npm, null);
    assert.equal(w.npm.signals[0].aborted, true, 'the lookup should have been cancelled');
    release({ name: NAME, version: NEWER });
    await within(checking, 'the cancelled lookup should end');
    assert.equal(w.row().npm, null, 'the late answer was applied with developer mode off');
  });

  await t.test('the row changes while npm answers', async () => {
    const w = world();
    const { entered, release } = w.npm.hold();
    const checking = w.status.check();
    await entered;
    w.updates.set('tailscale', { state: 'checking' });
    w.updates.set('tailscale', { state: 'current' });
    release({ name: NAME, version: NEWER });
    await within(checking, 'the cancelled lookup should end');
    assert.equal(w.row().npm, null, 'the late answer was applied after the row changed');
    await w.status.check();
    assert.equal(w.row().npm.state, 'not-offered', 'the next check should show the status');
  });

  await t.test('a newer check answers first', async () => {
    const w = world();
    const { entered, release } = w.npm.hold();
    const first = w.status.check();
    await entered;
    w.npm.says({ name: NAME, version: PIN });
    await w.status.check();
    assert.deepEqual(w.row().npm, { state: 'current', latest: PIN });
    assert.equal(w.npm.signals[0].aborted, true, 'the older lookup should have been cancelled');
    release({ name: NAME, version: NEWER });
    await within(first, 'the older lookup should end');
    assert.deepEqual(w.row().npm, { state: 'current', latest: PIN }, 'the older answer won');
  });
});

test('the lookup writes nothing and leaves a running Tailscale node alone', async (t) => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    value: { documentElement: { dataset: {} } },
    configurable: true,
    writable: true,
  });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'document', before);
    else delete globalThis.document;
  });
  const records = new Map([
    ['tailscale', { enabled: true, hostname: 'npm-fixture' }],
    ['tailscale-state', { key: UNCHANGED }],
  ]);
  const stored = [];
  const store = async (_mode, act) =>
    act({
      get: (key) => structuredClone(records.get(key)),
      put: (value, key) => {
        stored.push(key);
        records.set(key, structuredClone(value));
      },
      delete: (key) => {
        stored.push(key);
        records.delete(key);
      },
    });
  const posted = [];
  const tailscale = createTailscale(records.get('tailscale'), {
    store,
    worker: () => ({
      postMessage: (message) => posted.push(Object.keys(message)[0]),
      addEventListener() {},
      terminate: () => posted.push('terminate'),
    }),
    attach: async () => ({
      fs: {
        readFile: async () => new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
        readText: async () => '',
      },
      run: async () => ({ status: 0, stdout: 'fixture\n' }),
    }),
  });
  await tailscale.start({
    kernel: { connect: async () => ({}) },
    ready: Promise.resolve(),
    traits: {},
    install: async () => {},
  });
  assert.deepEqual(posted, ['start'], 'the fixture node should have started once');

  const w = world();
  for (const version of [NEWER, PIN]) {
    w.npm.says({ name: NAME, version });
    await w.status.check();
  }
  w.npm.says(() => answer('busy', 503));
  await w.status.check();
  assert.equal(w.row().npm.state, 'failed');
  await w.updates.setDeveloper(false);

  assert.deepEqual(posted, ['start'], 'the lookup sent the Tailscale worker something');
  assert.deepEqual(stored, [], 'the lookup wrote the Tailscale setting or node state');
  assert.deepEqual(records.get('tailscale-state'), { key: UNCHANGED });
  assert.deepEqual(w.writes(), [], 'the lookup wrote to OPFS');
  assert.deepEqual(
    w.storage.writes,
    [{ op: 'remove', key: DEVELOPER }],
    'only the developer switch should change localStorage'
  );
  const outside = w.calls.filter(
    ({ path }) => ![RECEIPT, INSTALLED].some((file) => file === path || file.startsWith(`${path}/`))
  );
  assert.deepEqual(outside, [], 'the lookup read outside the saved lockfile and /opt/tailscale');
});
