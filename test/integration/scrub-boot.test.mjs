import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { STARTS_FROM, startable } from '../../src/seed/agent.js';
import { compare } from '../../src/seed/packages.js';
import { createVault, SCRUB_KEY } from '../../src/seed/vault.js';

const ORIGIN = 'https://vault.example.test';

class Port {
  onmessage = null;
  other = null;
  start() {}
  close() {}
  postMessage(data, transfer = []) {
    this.other.onmessage?.({ data, ports: transfer });
  }
}

class Channel {
  constructor() {
    this.port1 = new Port();
    this.port2 = new Port();
    this.port1.other = this.port2;
    this.port2.other = this.port1;
  }
}

Object.defineProperty(globalThis, 'MessageChannel', {
  value: Channel,
  configurable: true,
  writable: true,
});

function storage() {
  const kept = new Map();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}

async function bounded(promise, what, ms = 5000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} didn't come in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

function boot(t, kept) {
  const listeners = [];
  const hellos = { page: Promise.withResolvers(), agent: [] };
  const frame = {
    dataset: {},
    style: {},
    setAttribute() {},
    remove() {},
    addEventListener(type, listener) {
      if (type === 'load') listeners.push(listener);
    },
    load: () => {
      for (const listener of listeners) listener();
    },
    contentWindow: {
      postMessage(message, origin, [port]) {
        assert.equal(origin, ORIGIN);
        if (message.role === 'page') hellos.page.resolve(port);
        else hellos.agent.push(port);
      },
    },
  };
  const document = {
    documentElement: { style: {} },
    body: { append() {} },
    createElement: () => frame,
  };
  const vault = createVault({
    origin: ORIGIN,
    document,
    storage: kept,
    media: null,
    timers: { setTimeout: () => 0, clearTimeout() {} },
  });
  t.after(() => vault.close());
  return { vault, frame, page: hellos.page.promise, agents: hellos.agent };
}

const welcome = (scrub) => ({ v: 1, op: 'welcome', status: { locked: false, scrub } });
const posted = (message) => ({
  keys: Object.keys(message).sort(),
  scrub: message.scrub ?? null,
  port: message.vault instanceof Port,
});

const CASES = [
  { name: 'a first boot, with nothing cached', cached: null },
  {
    name: 'a second boot after the first cached needed: false',
    cached: { needed: false, version: 0, ready: true },
  },
  {
    name: 'a second boot after the first cached needed: true',
    cached: { needed: true, version: 3, ready: true },
  },
];

for (const { name, cached } of CASES) {
  test(`${name}: until the vault welcomes, seven's first and only message to a new agent worker is { vault, scrub } with exactly the cached pair, and the live pair follows as { scrub } once the page port is welcomed`, async (t) => {
    const kept = storage();
    if (cached) {
      const first = boot(t, kept);
      first.frame.load();
      (await bounded(first.page, "boot 1's page hello")).postMessage(welcome(cached));
      assert.deepEqual(JSON.parse(kept.getItem(SCRUB_KEY)), cached);
      first.vault.close();
    }
    const second = boot(t, kept);
    const seen = [];
    second.vault.attach({ postMessage: (message) => seen.push(posted(message)) });
    assert.deepEqual(seen, []);
    second.frame.load();
    const page = await bounded(second.page, "boot 2's page hello");
    assert.equal(second.agents.length, 1);
    assert.deepEqual(seen, [{ keys: ['scrub', 'vault'], scrub: cached, port: true }]);
    assert.deepEqual(second.vault.scrub(), cached);
    assert.equal(second.vault.port.availability(), 'connecting');
    const live = { needed: true, version: (cached?.version ?? 0) + 1, ready: true };
    page.postMessage(welcome(live));
    assert.deepEqual(seen, [
      { keys: ['scrub', 'vault'], scrub: cached, port: true },
      { keys: ['scrub'], scrub: live, port: false },
    ]);
    assert.deepEqual(JSON.parse(kept.getItem(SCRUB_KEY)), live);
  });
}

function directory(files) {
  const at = (path) => {
    const entries = Object.keys(files).filter((name) => name.startsWith(`${path}/`));
    if (!entries.length) throw new DOMException(`${path} isn't there`, 'NotFoundError');
    return handle(path);
  };
  const handle = (path) => ({
    getDirectoryHandle: async (name) => at(path ? `${path}/${name}` : name),
    getFileHandle: async (name) => {
      const file = path ? `${path}/${name}` : name;
      if (!Object.hasOwn(files, file))
        throw new DOMException(`${file} isn't there`, 'NotFoundError');
      return { getFile: async () => ({ text: async () => files[file] }) };
    },
  });
  return handle('');
}

const AGENT = 'opt/agent/node_modules/@ai-ecoverse/slicc-agent/package.json';
const RECEIPT = 'var/lib/slicc/agent/pnpm-lock.yaml';

async function startsAt(files) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { storage: { getDirectory: async () => directory(files) } },
    configurable: true,
    writable: true,
  });
  return startable();
}

const installed = (version) => ({
  [RECEIPT]: "lockfileVersion: '9.0'\n",
  [AGENT]: JSON.stringify({ name: '@ai-ecoverse/slicc-agent', version }),
});

test(`boot starts an installed agent only from slicc-agent ${STARTS_FROM} on, so a returning user's agent from before the scrub hold isn't started before the update check installs the pinned one`, async () => {
  const below = ['3.26.0', '5.0.3', '7.34.0', '8.3.6', '8.4.0', '8.4.1', '8.4.2'].filter(
    (version) => compare(version, STARTS_FROM) < 0
  );
  assert.ok(below.includes('8.4.2'), `${STARTS_FROM} must be above 8.4.2`);
  for (const version of below)
    assert.equal(await startsAt(installed(version)), false, `${version} started at boot`);
  for (const version of [STARTS_FROM, '8.99.0', '9.0.0'])
    assert.equal(await startsAt(installed(version)), true, `${version} didn't start at boot`);
  assert.equal(await startsAt({ [AGENT]: installed(STARTS_FROM)[AGENT] }), false);
  assert.equal(await startsAt({ [RECEIPT]: installed(STARTS_FROM)[RECEIPT] }), false);
});

test("the agent seven ships is at or above the oldest agent its boot starts, so the scrub hold's floor never holds back the pinned agent", async () => {
  const pinned = JSON.parse(
    await readFile(new URL('../../src/packages/agent/package.json', import.meta.url), 'utf8')
  ).dependencies['@ai-ecoverse/slicc-agent'];
  assert.ok(compare(pinned, STARTS_FROM) >= 0, `seven pins ${pinned}, below ${STARTS_FROM}`);
});
