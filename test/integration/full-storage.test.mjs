import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createVault,
  keepSudoGid,
  SCRUB_KEY,
  SUDO_KEY,
  storedSudoGid,
} from '../../src/seed/vault.js';
import { attach } from '../../src/sw/card.js';

const ORIGIN = 'https://vault.example.test';
const TIP = 'slicc-bios.tip';
const REFUSALS = ['QuotaExceededError', 'SecurityError'];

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

const define = (name, value) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

define('MessageChannel', Channel);

function storage(entries = {}) {
  const kept = new Map(Object.entries(entries));
  return {
    refuse: null,
    getItem: (key) => kept.get(key) ?? null,
    setItem(key, value) {
      if (this.refuse) throw this.refuse();
      kept.set(key, String(value));
    },
    removeItem: (key) => kept.delete(key),
  };
}

const refusing = (refuse, entries) => Object.assign(storage(entries), { refuse });
const refusal = (name) => () => new DOMException(`localStorage refused the write (${name})`, name);
const broken = () => new TypeError('storage broke');
const imposter = (name) => Object.assign(new Error(`a plain Error named ${name}`), { name });
const rethrown = [
  ['a TypeError', broken()],
  ...REFUSALS.map((name) => [`a plain Error named ${name}`, imposter(name)]),
];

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

function vaultFrame() {
  const listeners = [];
  const hello = Promise.withResolvers();
  const pages = [];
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
      postMessage(message, _origin, [port]) {
        if (message.role !== 'page') return;
        pages.push(message);
        hello.resolve(port);
      },
    },
  };
  const document = {
    documentElement: { style: {} },
    body: { append() {} },
    createElement: () => frame,
  };
  return { document, frame, hello: hello.promise, pages };
}

const gids = (pages) =>
  pages.map((message) => (Object.hasOwn(message, 'sudoGid') ? message.sudoGid : 'none'));

async function connected(t, kept, options = {}) {
  const { document, frame, hello, pages } = vaultFrame();
  const seen = [];
  const vault = createVault({
    origin: ORIGIN,
    document,
    storage: kept,
    media: null,
    timers: { setTimeout: () => 0, clearTimeout() {} },
    ...options,
  });
  t.after(() => vault.close());
  vault.attach({ postMessage: (message) => seen.push(message) });
  frame.load();
  const page = await bounded(hello, "the vault frame's page hello");
  const scrubs = () =>
    seen.filter((message) => !('vault' in message) && 'scrub' in message).map(({ scrub }) => scrub);
  return { vault, page, scrubs, pages };
}

const welcome = (scrub) => ({
  v: 1,
  op: 'welcome',
  status: { locked: false, scrub },
  placeholders: [],
});
const placeholders = (scrub) => ({ v: 1, event: 'placeholders', scrub, placeholders: [] });

for (const name of REFUSALS) {
  test(`a scrub pair localStorage refuses with ${name} still reaches the agent workers, the vault keeps it, and the next pair is stored once localStorage takes it`, async (t) => {
    const kept = refusing(refusal(name));
    const { vault, page, scrubs } = await connected(t, kept);
    const first = { needed: true, version: 3, ready: true };
    assert.doesNotThrow(() => page.postMessage(welcome(first)));
    assert.deepEqual(scrubs(), [first]);
    assert.deepEqual(vault.scrub(), first);
    assert.equal(kept.getItem(SCRUB_KEY), null);
    const second = { needed: true, version: 4, ready: true };
    assert.doesNotThrow(() => page.postMessage(placeholders(second)));
    assert.deepEqual(scrubs(), [first, second]);
    kept.refuse = null;
    const third = { needed: false, version: 5, ready: true };
    page.postMessage(placeholders(third));
    assert.deepEqual(scrubs(), [first, second, third]);
    assert.deepEqual(JSON.parse(kept.getItem(SCRUB_KEY)), third);
  });
}

for (const [what, error] of rethrown) {
  test(`a scrub pair whose write throws ${what} still reaches the agent workers, and then that same error is thrown`, async (t) => {
    const { vault, page, scrubs } = await connected(
      t,
      refusing(() => error)
    );
    const pair = { needed: true, version: 3, ready: true };
    assert.throws(
      () => page.postMessage(welcome(pair)),
      (thrown) => thrown === error
    );
    assert.deepEqual(scrubs(), [pair]);
    assert.deepEqual(vault.scrub(), pair);
  });
}

class Element {
  #text = '';

  constructor(tag, classes = '', children = []) {
    this.tag = tag;
    this.classes = new Set(classes.split(' ').filter(Boolean));
    this.classList = {
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name),
      contains: (name) => this.classes.has(name),
    };
    this.children = children;
    this.dataset = {};
    this.attributes = {};
    this.listeners = {};
    this.innerHTML = '';
  }

  get textContent() {
    return this.#text;
  }

  set textContent(value) {
    this.#text = String(value);
    this.children = [];
  }

  append(...nodes) {
    this.children.push(...nodes.filter((node) => node instanceof Element));
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  addEventListener(type, listener) {
    this.listeners[type] = [...(this.listeners[type] ?? []), listener];
  }

  querySelectorAll(selector) {
    return this.children.flatMap((child) => [
      ...(matches(child, selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matches(node, selector) {
  if (selector.startsWith('.')) return node.classes.has(selector.slice(1));
  const data = /^\[data-([a-z]+)="(.*)"\]$/.exec(selector);
  if (data) return node.dataset[data[1]] === data[2];
  return node.tag === selector;
}

const el = (tag, classes, ...children) => new Element(tag, classes, children);

define('navigator', {
  serviceWorker: { controller: { scriptURL: 'https://seven.example.test/sw.js' } },
  userAgent: 'test',
  hardwareConcurrency: 1,
});
define('location', { origin: 'https://seven.example.test' });
define('fetch', () => Promise.reject(new TypeError('no network in this test')));

function visit(kept) {
  const headline = el('p', 'headline');
  const dots = el('div', 'dots');
  const drawer = el(
    'aside',
    'diagnostics',
    el('button', 'close'),
    el('dl', 'env'),
    el('ol', 'log'),
    el('button', 'chip copy')
  );
  const toggle = el('button', 'chip details');
  const card = el(
    'main',
    'splash',
    el('canvas', 'scene'),
    el('section', 'story', el('div', 'slide', headline, el('p', 'body')), dots),
    el('footer', 'status', toggle, el('p', 'credits')),
    drawer
  );
  const root = el('html', '', el('canvas', 'ambient'), card);
  const listening = [];
  const keys = [];
  const idle = [];
  define('document', {
    createElement: (tag) => new Element(tag),
    querySelector: (selector) => root.querySelector(selector),
  });
  define('localStorage', kept);
  define('addEventListener', (type) => keys.push(type));
  define('requestIdleCallback', (callback) => idle.push(callback));
  const interval = globalThis.setInterval;
  globalThis.setInterval = () => 0;
  try {
    attach({
      card,
      drawer,
      toggle,
      entries: [],
      steps: [],
      model: { packages: { state: 'active' } },
      listen: (listener) => listening.push(listener),
      open() {},
      write() {},
    });
  } finally {
    globalThis.setInterval = interval;
  }
  return {
    headline: headline.innerHTML,
    dots: dots.children.length,
    selected: dots.children.findIndex((dot) => dot.attributes['aria-selected'] === 'true'),
    wired: {
      listen: listening.length,
      keys,
      toggle: toggle.listeners.click?.length ?? 0,
      idle: idle.length,
    },
  };
}

for (const name of REFUSALS) {
  test(`with localStorage refusing the tip with ${name}, a repeat visit's splash shows the tip it would have shown and is wired up, the tip just doesn't rotate, and any other error still throws`, () => {
    const rotating = storage({ [TIP]: '4' });
    const rotated = [visit(rotating), visit(rotating)];
    assert.notEqual(rotated[0].headline, rotated[1].headline);
    const stuck = refusing(refusal(name), { [TIP]: '4' });
    const shown = [visit(stuck), visit(stuck)];
    for (const splash of shown) {
      assert.equal(splash.headline, rotated[0].headline);
      assert.ok(splash.headline);
      assert.equal(splash.selected, 5);
      assert.equal(splash.dots, rotated[0].dots);
      assert.deepEqual(splash.wired, { listen: 1, keys: ['keydown'], toggle: 1, idle: 1 });
    }
    assert.equal(stuck.getItem(TIP), '4');
    assert.throws(() => visit(refusing(broken, { [TIP]: '4' })), {
      name: 'TypeError',
      message: 'storage broke',
    });
  });
}

for (const name of REFUSALS) {
  test(`a plain Error named ${name} from the tip write is rethrown unchanged, while a DOMException named ${name} only stops the tip rotating`, () => {
    const error = imposter(name);
    assert.throws(
      () => visit(refusing(() => error, { [TIP]: '4' })),
      (thrown) => thrown === error
    );
    const stuck = refusing(refusal(name), { [TIP]: '4' });
    assert.ok(visit(stuck).headline);
    assert.equal(stuck.getItem(TIP), '4');
  });
}

function gidStorage(stored, { write = null, remove = null } = {}) {
  const kept = new Map(stored === undefined ? [] : [[SUDO_KEY, stored]]);
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem(key, value) {
      if (write) throw write();
      kept.set(key, String(value));
    },
    removeItem(key) {
      if (remove) throw remove();
      kept.delete(key);
    },
  };
}

test('a sudo gid localStorage takes is kept for the other tabs, no sudo gid removes it, and the same answer again writes nothing', () => {
  const kept = gidStorage('27');
  assert.equal(keepSudoGid(kept, 30), true);
  assert.equal(storedSudoGid(kept), 30);
  assert.equal(keepSudoGid(kept, 30), false);
  assert.equal(keepSudoGid(kept, undefined), true);
  assert.equal(kept.getItem(SUDO_KEY), null);
  assert.equal(keepSudoGid(kept, undefined), false);
});

for (const name of REFUSALS) {
  test(`a sudo gid localStorage refuses with ${name} leaves no gid from an earlier owner when the removal goes through, and keepSudoGid returns without throwing even when it doesn't`, () => {
    const stale = gidStorage('27', { write: refusal(name) });
    assert.doesNotThrow(() => keepSudoGid(stale, 30));
    assert.equal(stale.getItem(SUDO_KEY), null);
    assert.equal(storedSudoGid(stale), undefined);
    const none = gidStorage(undefined, { write: refusal(name) });
    assert.doesNotThrow(() => keepSudoGid(none, 30));
    assert.equal(none.getItem(SUDO_KEY), null);
    const stuck = gidStorage('27', { write: refusal(name), remove: refusal(name) });
    assert.doesNotThrow(() => keepSudoGid(stuck, 30));
  });
}

for (const [what, error] of rethrown) {
  test(`a sudo gid write that throws ${what} is rethrown unchanged`, () => {
    const kept = gidStorage('27', { write: () => error });
    assert.throws(
      () => keepSudoGid(kept, 30),
      (thrown) => thrown === error
    );
  });

  test(`a refused sudo gid write whose removal throws ${what} rethrows that error unchanged`, () => {
    const kept = gidStorage('27', { write: refusal('QuotaExceededError'), remove: () => error });
    assert.throws(
      () => keepSudoGid(kept, 30),
      (thrown) => thrown === error
    );
  });

  test(`with no sudo group in the kernel, a removal of the stored gid that throws ${what} rethrows that error unchanged`, () => {
    const kept = gidStorage('27', { remove: () => error });
    assert.throws(
      () => keepSudoGid(kept, undefined),
      (thrown) => thrown === error
    );
  });
}

for (const name of REFUSALS) {
  test(`with no sudo group in the kernel, a removal of the stored gid refused with ${name} returns without throwing, so own() goes on to give the vault no gid`, async (t) => {
    const kept = gidStorage('27', { remove: refusal(name) });
    assert.equal(keepSudoGid(kept, undefined), true);
    const { vault, pages } = await connected(t, kept, { sudoGid: async () => storedSudoGid(kept) });
    await vault.sudoGid(undefined);
    assert.deepEqual(gids(pages), [27, 'none']);
  });
}

test('a follower, which never names a sudo gid, sends the gid in storage with every page hello, read again each time', async (t) => {
  let stored = 27;
  const { vault, pages } = await connected(t, storage(), { sudoGid: async () => stored });
  stored = undefined;
  await vault.reconnect();
  stored = 31;
  await vault.reconnect();
  assert.deepEqual(gids(pages), [27, 'none', 31]);
});

test("once the owner names its kernel's sudo gid, every page hello sends it, though storage has none", async (t) => {
  const { vault, pages } = await connected(t, storage(), { sudoGid: async () => undefined });
  await vault.sudoGid(30);
  await vault.reconnect();
  assert.deepEqual(gids(pages), ['none', 30, 30]);
});

test("once the owner's kernel has no sudo group, no page hello sends the gid storage still has", async (t) => {
  const { vault, pages } = await connected(t, storage(), { sudoGid: async () => 30 });
  await vault.sudoGid(undefined);
  await vault.reconnect();
  assert.deepEqual(gids(pages), [30, 'none', 'none']);
});

for (const [given, sent] of [
  [undefined, 'none'],
  [30, 30],
]) {
  test(`when the owner names ${given === undefined ? 'no sudo gid' : `sudo gid ${given}`} while a page hello still waits for the gid in storage, that hello sends ${sent === 'none' ? 'no gid' : sent}, not storage's 27`, async (t) => {
    const read = Promise.withResolvers();
    const { document, frame, hello, pages } = vaultFrame();
    const vault = createVault({
      origin: ORIGIN,
      document,
      storage: storage(),
      media: null,
      timers: { setTimeout: () => 0, clearTimeout() {} },
      sudoGid: () => read.promise,
    });
    t.after(() => vault.close());
    frame.load();
    const named = vault.sudoGid(given);
    read.resolve(27);
    await bounded(hello, "the vault frame's page hello");
    await named;
    await read.promise;
    assert.deepEqual(gids(pages), [sent]);
  });
}
