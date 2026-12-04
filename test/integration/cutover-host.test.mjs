import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import {
  adapter,
  busyLock,
  CLIENTS,
  CLOSE_OTHERS,
  census,
  chosen,
  describe,
  FACTS,
  hostCutover,
  INTERRUPTED,
  injected,
  interrupted,
  KEPT_BOTH,
  leftAlone,
  live,
  MOCK,
  managedWriters,
  OPT_IN,
  PROTOCOL,
  prompter,
  RUNS,
  recorded,
  STOPPED,
  serviceClients,
  settledBefore,
  storageCutover,
  storageLabel,
  UNTOUCHED,
  untouched,
} from '../../src/seed/cutover.js';
import { makeDir, remove, write } from '../../src/seed/update.js';
import {
  own,
  resetInstaller,
  sharing,
  tracker,
  UNSETTLED,
  untrackedReset,
  WAITING,
  WRITERS,
  writers,
} from '../../src/seed/writers.js';

const source = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');

function fakeLocks() {
  const held = [];
  const queue = [];
  let next = 0;
  const conflicts = (request) =>
    held.some(
      (lock) =>
        lock.name === request.name && (request.mode === 'exclusive' || lock.mode === 'exclusive')
    );
  const pump = () => {
    for (const name of new Set(queue.map((request) => request.name))) {
      for (const request of queue.filter((each) => each.name === name)) {
        if (conflicts(request)) break;
        queue.splice(queue.indexOf(request), 1);
        grant(request);
      }
    }
  };
  const grant = (request) => {
    const lock = { name: request.name, mode: request.mode, clientId: request.clientId };
    held.push(lock);
    Promise.resolve()
      .then(() => request.callback(lock))
      .then(request.resolve, request.reject)
      .finally(() => {
        held.splice(held.indexOf(lock), 1);
        pump();
      });
  };
  const client = (clientId) => ({
    request(name, options, callback) {
      const {
        mode = 'exclusive',
        ifAvailable = false,
        signal,
      } = typeof options === 'function' ? {} : options;
      const task = typeof options === 'function' ? options : callback;
      return new Promise((resolve, reject) => {
        const request = { id: ++next, name, mode, clientId, callback: task, resolve, reject };
        if (signal?.aborted) return reject(signal.reason);
        const blocked = conflicts(request) || queue.some((each) => each.name === name);
        if (ifAvailable && blocked) {
          Promise.resolve()
            .then(() => task(null))
            .then(resolve, reject);
          return;
        }
        queue.push(request);
        signal?.addEventListener('abort', () => {
          const at = queue.indexOf(request);
          if (at < 0) return;
          queue.splice(at, 1);
          reject(signal.reason);
        });
        pump();
      });
    },
    async query() {
      return {
        held: held.map(({ name, mode, clientId }) => ({ name, mode, clientId })),
        pending: queue.map(({ name, mode, clientId }) => ({ name, mode, clientId })),
      };
    },
  });
  return { client, held, queue };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

class FakeNode {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.localName = tag;
    this.children = [];
    this.parent = null;
    this.attributes = {};
    this.dataset = {};
    this.listeners = {};
    this.text = '';
    this.open = false;
    this.focused = false;
  }
  get isConnected() {
    for (let at = this; at; at = at.parent ?? at.host)
      if (at === this.ownerDocument.body) return true;
    return false;
  }
  set textContent(value) {
    this.children = [];
    this.text = value;
  }
  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join('');
  }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    for (const child of [...this.children]) child.remove();
    this.append(...nodes);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }
  addEventListener(type, listener) {
    (this.listeners[type] ??= []).push(listener);
  }
  dispatch(type) {
    const event = {
      type,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const listener of this.listeners[type] ?? []) listener(event);
    return event;
  }
  attachShadow() {
    this.shadowRoot = new FakeNode(this.ownerDocument, '#shadow');
    this.shadowRoot.host = this;
    return this.shadowRoot;
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
  focus() {
    this.focused = true;
  }
  click() {
    this.dispatch('click');
  }
  querySelector(tag) {
    return this.all((node) => node !== this && node.localName === tag)[0] ?? null;
  }
  all(match, into = []) {
    if (match(this)) into.push(this);
    for (const child of [...this.children, ...(this.shadowRoot ? [this.shadowRoot] : [])])
      child.all(match, into);
    return into;
  }
}

function fakeDocument() {
  const doc = {};
  doc.createElement = (tag) => new FakeNode(doc, tag);
  doc.body = new FakeNode(doc, 'body');
  const theme = new FakeNode(doc, 'sp-theme');
  const app = new FakeNode(doc, 'slicc-app');
  app.attachShadow().append(theme);
  doc.body.append(app);
  const find = (match) => doc.body.all(match);
  const dialogs = () => find((node) => node.localName === 'dialog');
  const buttons = () => find((node) => node.localName === 'swc-button');
  const button = (choice) => buttons().find((node) => node.dataset.choice === choice);
  return { doc, app, theme, find, dialogs, buttons, button };
}

const fixture = { location: { origin: 'http://127.0.0.1:38131', host: '127.0.0.1:38131' } };

function localStore(data = new Map()) {
  return {
    get length() {
      return data.size;
    },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
}

function fakeHold(locks) {
  return writers(locks);
}

test('each kernel state maps onto one prompt: its storage, its words, and only the actions it allows', () => {
  const scope = { key: 'opfs:root', label: 'seven’s files on seven.sliccy.ai' };
  const required = describe({ scope, reason: 'cutover-required', retryable: false }, 'x');
  assert.equal(required.reason, 'cutover-required');
  assert.equal(required.scope, 'Storage: seven’s files on seven.sliccy.ai');
  assert.match(required.steps[0], /close all other SLICC tabs and workers using this storage/);
  assert.deepEqual(required.facts, FACTS);
  assert.deepEqual(
    required.actions.map(({ choice }) => choice),
    ['cancel', 'confirm']
  );
  const close = describe({ scope, reason: 'close-other-tabs', retryable: true }, 'x');
  assert.equal(close.lead, CLOSE_OTHERS);
  assert.equal(
    CLOSE_OTHERS,
    'Close all other SLICC tabs and workers using this storage, then retry.'
  );
  assert.deepEqual(close.facts, FACTS);
  assert.deepEqual(
    close.actions.map(({ choice, label }) => [choice, label]),
    [
      ['cancel', 'Cancel'],
      ['retry', 'Retry'],
    ]
  );
  const unavailable = describe({ scope, reason: 'cutover-unavailable', retryable: false }, 'x');
  assert.match(unavailable.lead, /can’t make sure that nothing else is writing/);
  assert.match(unavailable.lead, /Retrying won’t change that/);
  assert.deepEqual(
    unavailable.actions.map(({ choice }) => choice),
    ['cancel']
  );
  const ambiguous = describe({ scope, reason: 'ambiguous-legacy-rename', retryable: false }, 'x');
  assert.match(ambiguous.lead, /won’t merge, delete, overwrite or hide either folder/);
  assert.match(ambiguous.lead, /Each may hold the only copy of some files/);
  assert.doesNotMatch(unavailable.steps.join(' '), /can still open/);
  assert.match(required.lead, /won’t convert this storage unless you choose Update storage/);
  assert.match(ambiguous.steps.join(' '), /export to separate storage, each verified on its own/);
  assert.deepEqual(
    ambiguous.actions.map(({ choice }) => choice),
    ['cancel']
  );
  assert.deepEqual(ambiguous.facts, []);
  const stale = describe({ scope, reason: 'close-other-tabs', retryable: false }, 'x');
  assert.equal(stale.reason, 'cutover-unavailable');
  assert.deepEqual(
    stale.actions.map(({ choice }) => choice),
    ['cancel']
  );
  for (const notice of [
    { scope, reason: 'force-it' },
    { scope, reason: 'toString' },
  ]) {
    const blocked = describe(notice, 'seven.sliccy.ai');
    assert.equal(blocked.reason, 'blocked');
    assert.deepEqual(
      blocked.actions.map(({ choice }) => choice),
      ['cancel']
    );
  }
  for (const notice of [
    null,
    { reason: 'cutover-required' },
    { scope: { key: '' }, reason: 'close-other-tabs', retryable: true },
    { scope: { label: 'a guess' }, reason: 'cutover-required' },
  ]) {
    const unscoped = describe(notice, 'seven.sliccy.ai');
    assert.equal(unscoped.reason, 'unscoped');
    assert.equal(unscoped.scope, '');
    assert.match(unscoped.lead, /didn’t say which storage/);
    assert.deepEqual(
      unscoped.actions.map(({ choice }) => choice),
      ['cancel']
    );
  }
  assert.equal(
    storageLabel({ key: 'k' }, 'seven.sliccy.ai'),
    'seven’s files in this browser (seven.sliccy.ai)'
  );
  assert.equal(storageLabel({ key: 'k', label: '  ' }, 'h'), 'seven’s files in this browser (h)');
  assert.equal(storageLabel(undefined), 'seven’s files in this browser ()');
  assert.equal(chosen(close, 'retry'), 'retry');
  assert.equal(chosen(close, 'confirm'), 'cancel');
  assert.equal(chosen(unavailable, 'retry'), 'cancel');
  assert.equal(chosen(required, 'force'), 'cancel');
});

test('the prompt is a modal in spectrum’s theme, focuses Cancel, and answers only on a click, Escape or the page going away', async () => {
  const page = fakeDocument();
  const prompt = prompter({ app: page.app });
  const view = describe({ scope: { key: 'k' }, reason: 'close-other-tabs', retryable: true }, 'h');
  let answered = null;
  const asked = prompt.ask(view).then((choice) => {
    answered = choice;
  });
  await flush();
  const [host] = page.find((node) => node.dataset.cutover !== undefined);
  assert.equal(host.parent, page.theme);
  assert.equal(host.dataset.cutover, 'close-other-tabs');
  const [dialog] = page.dialogs();
  assert.equal(dialog.open, true);
  assert.equal(dialog.getAttribute('role'), 'alertdialog');
  assert.match(
    dialog.textContent,
    /Close all other SLICC tabs and workers using this storage, then retry\./
  );
  assert.match(dialog.textContent, /Storage: seven’s files in this browser \(h\)/);
  for (const fact of FACTS) assert.ok(dialog.textContent.includes(fact));
  assert.equal(page.button('cancel').focused, true);
  assert.equal(page.button('retry').getAttribute('variant'), 'accent');
  assert.equal(answered, null);
  page.button('retry').click();
  await asked;
  assert.equal(answered, 'retry');
  assert.equal(host.dataset.cutover, 'working');
  assert.deepEqual(page.buttons(), []);
  assert.match(dialog.textContent, /Keep this tab open/);
  assert.equal(dialog.dispatch('cancel').defaultPrevented, true);
  assert.equal(dialog.open, true);
  const escaped = prompt.ask(view);
  assert.equal(dialog.dispatch('cancel').defaultPrevented, true);
  assert.equal(await escaped, 'cancel');
  assert.equal(page.dialogs().length, 0);
  const leaving = new AbortController();
  const left = prompt.ask(
    describe({ reason: 'cutover-required', scope: { key: 'k' } }, 'h'),
    leaving.signal
  );
  await flush();
  assert.equal(page.dialogs().length, 1);
  leaving.abort();
  assert.equal(await left, 'cancel');
  assert.equal(page.dialogs().length, 0);
  assert.equal(await prompt.ask(view, AbortSignal.abort()), 'cancel');
  const first = prompt.ask(view);
  const oldRetry = page.button('retry');
  const next = prompt.ask(view);
  assert.equal(await first, 'cancel');
  oldRetry.click();
  assert.equal(
    page.button('retry')?.isConnected,
    true,
    'a stale click did not answer the new prompt'
  );
  const second = prompt.ask(describe({ reason: 'ambiguous-legacy-rename' }, 'h'));
  assert.equal(await next, 'cancel');
  assert.deepEqual(
    page.buttons().map((button) => button.dataset.choice),
    ['cancel']
  );
  page.button('cancel').click();
  assert.equal(await second, 'cancel');
  prompt.close();
  assert.equal(page.dialogs().length, 0);
});

test('without the app the prompt mounts in the body', async () => {
  const page = fakeDocument();
  const prompt = prompter({ app: { ownerDocument: page.doc } });
  const asked = prompt.ask(describe({ reason: 'cutover-unavailable' }, 'h'));
  const [host] = page.find((node) => node.dataset.cutover !== undefined);
  assert.equal(host.parent, page.doc.body);
  page.button('cancel').click();
  assert.equal(await asked, 'cancel');
});

test('a lease gates new writers before this tab drops its own shared hold, is held only when no other seven writer runs, and goes back to sharing on release', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  assert.equal(await hold.take(), true);
  const drained = [];
  const acquire = managedWriters({
    locks: mine,
    hold,
    drain: async () => drained.push('drained'),
    census: async () => 'clear',
    wait: 200,
  });
  const leasing = acquire({ key: 'k' });
  assert.deepEqual(
    locks.queue.map(({ name, mode }) => [name, mode]),
    [[WRITERS, 'exclusive']]
  );
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['shared']
  );
  const lease = await leasing;
  assert.equal(lease.status, 'held');
  assert.deepEqual(drained, ['drained']);
  assert.deepEqual(
    locks.held.map(({ name, mode, clientId }) => [name, mode, clientId]),
    [[WRITERS, 'exclusive', 'mine']]
  );
  const other = writers(locks.client('late'));
  const waiting = [];
  const late = other.take((line) => waiting.push(line));
  await flush();
  assert.deepEqual(waiting, [WAITING]);
  assert.equal(locks.queue.length, 1);
  await lease.release();
  await lease.release();
  assert.equal(await late, true);
  assert.deepEqual(locks.held.map(({ mode, clientId }) => [mode, clientId]).sort(), [
    ['shared', 'late'],
    ['shared', 'mine'],
  ]);
});

test('the same deadline bounds an unresponsive drain or census; a late answer cannot grant a lease', {
  timeout: 2000,
}, async () => {
  for (const phase of ['drain', 'census']) {
    const locks = fakeLocks().client('mine');
    const hold = fakeHold(locks);
    await hold.take();
    const pause = Promise.withResolvers();
    let drains = 0;
    let counts = 0;
    const acquire = managedWriters({
      locks,
      hold,
      wait: 30,
      drain: () => {
        drains++;
        return phase === 'drain' ? pause.promise : undefined;
      },
      census: () => {
        counts++;
        return phase === 'census' ? pause.promise : 'clear';
      },
    });
    const status = phase === 'drain' ? 'busy' : 'unknown';
    assert.deepEqual(await acquire({ key: 'k' }), { status }, phase);
    await flush();
    assert.deepEqual(await acquire({ key: 'k' }), { status }, 'fresh request while still stalled');
    pause.resolve('clear');
    await flush();
    assert.equal(drains, phase === 'drain' ? 1 : 2);
    assert.equal(counts, phase === 'drain' ? 0 : 2);
    assert.deepEqual(
      (await locks.query()).held.map(({ mode }) => mode),
      ['shared']
    );
    const fresh = await acquire({ key: 'k' });
    assert.equal(fresh.status, 'held');
    await fresh.release();
  }
});

test('a late lock callback after timeout immediately gives the grant back; an uncertain profile never requests it', {
  timeout: 2000,
}, async () => {
  const mine = fakeLocks().client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  let grant;
  let uncertain = false;
  let drains = 0;
  const acquire = managedWriters({
    locks: {
      query: mine.query,
      request: (_name, _options, callback) =>
        new Promise((resolve) => {
          grant = () => {
            const kept = callback({ name: WRITERS, mode: 'exclusive' });
            resolve(kept);
            return kept;
          };
        }),
    },
    hold,
    wait: 30,
    drain: () => drains++,
    census: async () => 'clear',
    uncertain: () => uncertain,
  });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.equal(grant(), undefined, 'the late grant is given back at once');
  await flush();
  assert.equal(drains, 0, 'no work from the expired grant');
  uncertain = true;
  grant = null;
  assert.deepEqual(await acquire({ key: 'some other root' }), { status: 'unknown' });
  assert.equal(grant, null, 'an unscoped marker vetoes every root before acquisition');
});

test('a silent or refused shared restoration cannot delay the busy response or allow writes', {
  timeout: 1500,
}, async () => {
  const restore = Promise.withResolvers();
  const manager = fakeLocks();
  const other = writers(manager.client('other'));
  await other.take();
  const writes = tracker();
  let restores = 0;
  const acquire = managedWriters({
    locks: manager.client('mine'),
    writes,
    hold: {
      drop() {},
      take() {
        restores++;
        return restore.promise;
      },
    },
    census: async () => 'clear',
    wait: 30,
  });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.equal(restores, 1);
  let wrote = false;
  void writes.run(() => {
    wrote = true;
  });
  restore.reject(new Error('not granted'));
  await flush();
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'unknown' });
  assert.equal(wrote, false);
  await other.drop();
});

test('a late reset-history read and a missing exclusive release acknowledgement stay inside the deadline', {
  timeout: 2000,
}, async () => {
  const manager = fakeLocks();
  const mine = manager.client('mine');
  const hold = writers(mine);
  await hold.take();
  const late = Promise.withResolvers();
  const preflight = managedWriters({
    locks: mine,
    hold,
    history: () => late.promise,
    wait: 30,
    census: () => assert.fail('expired history must not count'),
  });
  assert.deepEqual(await preflight({ key: 'k' }), { status: 'unknown' });
  late.resolve(false);
  assert.deepEqual(
    manager.held.map((lock) => lock.mode),
    ['shared']
  );
  const ack = Promise.withResolvers();
  const observed = Promise.withResolvers();
  let calls = 0;
  let counted = 0;
  const acquire = managedWriters({
    locks: {
      query: mine.query,
      request: (...args) =>
        mine.request(...args).then(() => {
          observed.resolve();
          return ack.promise;
        }),
    },
    hold,
    history: async () => ++calls === 2,
    census: () => {
      counted += 1;
      return 'clear';
    },
    wait: 50,
  });
  const attempt = acquire({ key: 'k' });
  assert.equal(
    await Promise.race([
      observed.promise.then(() => 'released'),
      attempt.then((lease) => lease.status),
    ]),
    'released',
    'the marker recheck returns the exclusive hold instead of granting it'
  );
  assert.deepEqual(
    await attempt,
    { status: 'unknown' },
    'an unresponsive release acknowledgement cannot hang the answer'
  );
  ack.resolve();
  assert.equal(counted, 0, 'a fallback marker found under the exclusive hold vetoes before census');
  assert.equal(
    await untrackedReset({
      databases: async () => {
        throw new Error('unavailable');
      },
    }),
    true
  );
  const blocked = {
    open() {
      const request = {};
      queueMicrotask(() => request.onblocked());
      return request;
    },
  };
  await assert.rejects(
    resetInstaller(null, 'lost', () => assert.fail('no durable intent'), blocked),
    /could not record/
  );
});

test('a competing exclusive keeps page writes gated, not the busy answer or a new prompt', {
  timeout: 2000,
}, async () => {
  const manager = fakeLocks();
  const locks = manager.client('mine');
  const hold = fakeHold(locks);
  const writes = tracker();
  await hold.take();
  const release = Promise.withResolvers();
  const other = manager
    .client('other')
    .request(WRITERS, { mode: 'exclusive' }, () => release.promise);
  const acquire = managedWriters({ locks, hold, writes, census: async () => 'clear', wait: 30 });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  let wrote = false;
  const writing = writes.run(() => {
    wrote = true;
  });
  await flush();
  assert.equal(wrote, false);
  assert.equal(
    manager.queue.filter(({ name }) => name === WRITERS).length,
    1,
    'only one shared restoration is queued'
  );
  release.resolve();
  await other;
  await writing;
  assert.equal(wrote, true);
});

test('another writer that keeps its shared hold makes the lease busy within the bounded wait, and this tab keeps writing', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  await writers(locks.client('other tab')).take();
  const counted = [];
  const acquire = managedWriters({
    locks: mine,
    hold,
    census: async () => counted.push('census') && 'clear',
    wait: 50,
  });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.deepEqual(counted, []);
  assert.deepEqual(locks.queue, []);
  assert.deepEqual(locks.held.map(({ clientId }) => clientId).sort(), ['mine', 'other tab']);
});

test('a census that finds work, or can’t be taken, gives the lease back as busy or unknown', async () => {
  for (const [found, status] of [
    ['busy', 'busy'],
    ['unknown', 'unknown'],
    ['odd', 'unknown'],
  ]) {
    const locks = fakeLocks();
    const mine = locks.client('mine');
    const hold = fakeHold(mine);
    await hold.take();
    const acquire = managedWriters({ locks: mine, hold, census: async () => found, wait: 50 });
    assert.deepEqual(await acquire({ key: 'k' }), { status });
    await flush();
    assert.deepEqual(
      locks.held.map(({ mode }) => mode),
      ['shared']
    );
  }
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const failing = managedWriters({
    locks: mine,
    hold,
    drain: async () => {
      throw new Error('the kernel would not stop');
    },
    census: async () => 'clear',
  });
  assert.deepEqual(await failing({ key: 'k' }), { status: 'unknown' });
  assert.deepEqual(await managedWriters({ locks: {}, hold })({ key: 'k' }), { status: 'unknown' });
  assert.deepEqual(await managedWriters({ locks: null, hold })({ key: 'k' }), {
    status: 'unknown',
  });
});

test('an aborted acquire rejects with the kernel’s reason and leaves no exclusive request behind', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const acquire = managedWriters({ locks: mine, hold, census: async () => 'clear', wait: 50 });
  await assert.rejects(acquire({ key: 'k' }, AbortSignal.abort(new Error('gone'))), /gone/);
  await writers(locks.client('other')).take();
  const stop = new AbortController();
  const asking = acquire({ key: 'k' }, stop.signal);
  await flush();
  stop.abort(new Error('kernel aborted'));
  await assert.rejects(asking, /kernel aborted/);
  assert.deepEqual(locks.queue, []);
  const freed = fakeLocks();
  const alone = freed.client('alone');
  const late = new AbortController();
  const quiet = managedWriters({
    locks: alone,
    hold: fakeHold(alone),
    census: async () => {
      late.abort(new Error('aborted during the census'));
      return 'clear';
    },
  });
  await assert.rejects(quiet({ key: 'k' }, late.signal), /aborted during the census/);
  assert.deepEqual(
    freed.held.map(({ mode }) => mode),
    ['shared']
  );
});

test('the census counts other tabs, a waiting owner, bios’s runs and other clients, and leaves this tab and the kernel’s own locks alone', async () => {
  const mine = { name: 'slicc-tab:me' };
  assert.equal(busyLock(mine, 'me', true), false);
  assert.equal(busyLock({ name: 'slicc-tab:you' }, 'me', true), true);
  assert.equal(busyLock({ name: 'slicc-tab:you' }, 'me', false), true);
  assert.equal(busyLock({ name: 'slicc-agent' }, 'me', true), false);
  assert.equal(busyLock({ name: 'slicc-agent' }, 'me', false), true);
  assert.equal(busyLock({ name: WRITERS }, 'me', true), false);
  assert.equal(busyLock({ name: WRITERS }, 'me', false), true);
  for (const name of RUNS) assert.equal(busyLock({ name }, 'me', true), true, name);
  for (const name of ['slicc-kernel:1', 'slicc-kernel-meta:x', 'slicc-switchboard', 'other'])
    assert.equal(busyLock({ name }, 'me', true), false, name);
  assert.equal(busyLock({}, 'me', true), false);
  const complete = (list) =>
    list.map((entry) => ({ mode: 'shared', clientId: 'window-id', ...entry }));
  const query = (held, pending = []) => ({
    query: async () => ({ held: complete(held), pending: complete(pending) }),
  });
  const count = (options) => census({ storage: localStore(), ...options });
  const clear = async () => ({ windows: 0, shared: 0 });
  assert.equal(
    await count({
      locks: {
        query: async () => {
          throw new Error('unreadable');
        },
      },
      tab: 'me',
      clients: clear,
    })(),
    'unknown'
  );
  assert.equal(await count({ locks: query([mine]), tab: 'me', clients: clear })(), 'clear');
  for (const snapshot of [
    {},
    { held: [] },
    { pending: [] },
    { held: null, pending: [] },
    { held: [], pending: [{}] },
    { held: [{ name: 'n', mode: 'shared' }], pending: [] },
    { held: [], pending: [{ name: 'n', mode: 'other', clientId: 'c' }] },
  ]) {
    assert.equal(
      await count({ locks: { query: async () => snapshot }, tab: 'me', clients: clear })(),
      'unknown',
      JSON.stringify(snapshot)
    );
  }
  assert.equal(
    await count({ locks: query([mine, { name: 'slicc-tab:b' }]), tab: 'me', clients: clear })(),
    'busy'
  );
  assert.equal(
    await count({ locks: query([], [{ name: 'slicc-agent' }]), tab: 'me', clients: clear })(),
    'busy'
  );
  for (const seen of [
    { windows: 1, shared: 0 },
    { windows: 0, shared: 1 },
  ])
    assert.equal(await count({ locks: query([]), tab: 'me', clients: async () => seen })(), 'busy');
  assert.equal(
    await count({ locks: query([]), tab: 'me', clients: async () => null })(),
    'unknown'
  );
});

test('a lost reset request stays marked across restart; each verified reply retires only its own pending token', async () => {
  const data = new Map();
  const store = localStore(data);
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const launch = (reply) =>
    resetInstaller(store, 'restarting', () => {
      assert.equal(
        recorded(localStore(data)),
        true,
        'intent already visible to a new page before reset'
      );
      return reply.promise;
    });
  const a = launch(first);
  const b = launch(second);
  assert.equal(data.size, 2);
  second.resolve({ closed: true, unsettled: 0 });
  await b;
  assert.equal(data.size, 1);
  first.reject(new Error('page left'));
  await assert.rejects(a, /page left/);
  const restart = localStore(data);
  assert.equal(recorded(restart), true);
  assert.equal(
    await census({
      storage: restart,
      locks: { query: () => assert.fail('marker must veto another root') },
      tab: 'other',
    })(),
    'unknown'
  );
  store.setItem(UNSETTLED, 'old sticky record');
  await resetInstaller(store, 'clean', async () => ({ closed: true, unsettled: 0 }));
  assert.equal(data.size, 2);
  assert.equal(store.getItem(UNSETTLED), 'old sticky record');
  const denied = {
    ...store,
    setItem() {
      throw new DOMException('full', 'QuotaExceededError');
    },
  };
  const db = new IDBFactory();
  assert.equal(await untrackedReset(db), false);
  for (const noToken of [denied, { ...localStore(), setItem() {} }]) {
    let sent = false;
    await resetInstaller(
      noToken,
      'lost',
      async () => {
        assert.equal(await untrackedReset(db), true, 'fallback committed before sending reset');
        sent = true;
        return { closed: true, unsettled: 0 };
      },
      db
    );
    assert.equal(sent, true);
  }
  assert.equal(
    await untrackedReset(db),
    true,
    'a later clean reset cannot retire the sticky fallback'
  );
  const freshPage = managedWriters({
    locks: fakeLocks().client('elsewhere'),
    hold: { drop: () => assert.fail('fallback must veto before grant') },
    history: () => untrackedReset(db),
  });
  assert.deepEqual(await freshPage({ key: 'unrelated root' }), { status: 'unknown' });
  const clean = localStore();
  await resetInstaller(clean, 'incomplete reply', async () => ({ unsettled: 0 }));
  assert.equal(recorded(clean), true);
});

test('the service worker’s client count is believed only from the service worker, in its own shape', async () => {
  const answer =
    (body, { status = 200, from = 'sw' } = {}) =>
    async (url, init) => {
      assert.equal(url, CLIENTS);
      assert.deepEqual(init, { cache: 'no-store', credentials: 'omit', signal: undefined });
      return {
        ok: status === 200,
        headers: new Map([['x-served-from', from]]),
        json: async () => body,
      };
    };
  assert.deepEqual(await serviceClients(answer({ windows: 2, shared: 0 })), {
    windows: 2,
    shared: 0,
  });
  assert.equal(await serviceClients(answer({ windows: 0, shared: 0 }, { from: 'network' })), null);
  assert.equal(await serviceClients(answer({ windows: 0, shared: 0 }, { status: 404 })), null);
  assert.equal(await serviceClients(answer({ windows: '0', shared: 0 })), null);
  assert.equal(await serviceClients(answer({ windows: -1, shared: 0 })), null);
  assert.equal(await serviceClients(answer({ windows: 0 })), null);
  assert.equal(
    await serviceClients(async () => {
      throw new TypeError('offline');
    }),
    null
  );
});

test('the hooks speak the v0 protocol, remember a cancel, and release every lease still held when the kernel settles', async () => {
  const released = [];
  const asked = [];
  const host = hostCutover({
    ask: async (notice) => {
      asked.push(notice.reason);
      return notice.reason === 'close-other-tabs' ? 'retry' : 'cancel';
    },
    acquire: async (scope) =>
      scope.key === 'busy'
        ? { status: 'busy', release: () => released.push('never') }
        : { status: 'held', release: async () => released.push(scope.key) },
    signal: new AbortController().signal,
  });
  assert.equal(host.hooks.protocol, PROTOCOL);
  assert.equal(PROTOCOL, 'slicc7-cutover-v0');
  assert.equal(host.hooks.signal.aborted, false);
  assert.equal(host.confirmed(), false);
  assert.equal(
    await host.hooks.onBlocked({ reason: 'cutover-required' }, AbortSignal.abort()),
    'cancel'
  );
  assert.equal(
    host.cancelled(),
    false,
    'a cancel the kernel’s attempt signal caused is not the user’s'
  );
  assert.equal(await host.hooks.onBlocked({ reason: 'close-other-tabs' }), 'retry');
  assert.equal(host.cancelled(), false);
  assert.equal(host.confirmed(), true);
  assert.deepEqual(await host.hooks.acquireManagedWriters({ key: 'busy' }), { status: 'busy' });
  const kept = await host.hooks.acquireManagedWriters({ key: 'first' });
  const other = await host.hooks.acquireManagedWriters({ key: 'second' });
  assert.equal(kept.status, 'held');
  await kept.release();
  await kept.release();
  assert.deepEqual(released, ['first']);
  await host.settle();
  await other.release();
  assert.deepEqual(released, ['first', 'second']);
  assert.equal(await host.hooks.onBlocked({ reason: 'cutover-required' }), 'cancel');
  assert.equal(host.cancelled(), true);
  assert.deepEqual(host.notice(), { reason: 'cutover-required' });
  assert.deepEqual(asked, ['cutover-required', 'close-other-tabs', 'cutover-required']);
});

test('page exit or attempt cancellation during acquisition refuses a late grant and releases it exactly once', async () => {
  for (const why of ['page', 'kernel']) {
    const page = new AbortController();
    const kernel = new AbortController();
    const late = Promise.withResolvers();
    let seen;
    let releases = 0;
    const host = hostCutover({
      signal: page.signal,
      acquire: (_scope, signal) => {
        seen = signal;
        return late.promise;
      },
    });
    const asking = host.hooks.acquireManagedWriters({ key: 'k' }, kernel.signal);
    const reason = new DOMException(why, 'AbortError');
    (why === 'page' ? page : kernel).abort(reason);
    assert.equal(seen.reason, reason);
    late.resolve({ status: 'held', release: () => releases++ });
    await assert.rejects(asking, (error) => error === reason);
    await host.settle();
    assert.equal(releases, 1);
  }
});

test('after a cancel the page says the storage was left alone, and Reload goes back through the BIOS', () => {
  const page = fakeDocument();
  const went = [];
  const box = untouched(page.doc, leftAlone({ reason: 'cutover-required' }, true), () =>
    went.push('bios')
  );
  assert.equal(box.dataset.cutover, 'cancelled');
  assert.equal(box.dataset.refused, '');
  assert.deepEqual(page.doc.body.children, [box]);
  assert.match(box.textContent, /Seven didn’t open its storage/);
  assert.ok(box.textContent.includes(UNTOUCHED));
  box.all((node) => node.localName === 'button')[0].click();
  assert.deepEqual(went, ['bios']);
  assert.equal(leftAlone({ reason: 'ambiguous-legacy-rename' }, true), KEPT_BOTH);
  assert.equal(leftAlone({ reason: 'ambiguous-legacy-rename' }, false), KEPT_BOTH);
  assert.equal(leftAlone(null, true), UNTOUCHED);
  assert.equal(leftAlone({ reason: 'cutover-required' }, false), STOPPED);
  assert.equal(settledBefore(new DOMException('x', 'AbortError')), true);
  assert.equal(settledBefore(Object.assign(new Error('x'), { code: 'ECUTOVERUNAVAILABLE' })), true);
  assert.equal(settledBefore(new Error('commit state unknown')), false);
  assert.equal(settledBefore(undefined), false);
});

test('the cutover is off unless a test injects the mock kernel: createKernel gets exactly seven’s options and no cutover hook', async () => {
  assert.equal(injected({}), null);
  assert.equal(injected({ [MOCK]: () => {} }), null);
  assert.equal(injected({ ...fixture, sliccKernelDebug: 'yes', [MOCK]: () => {} }), null);
  assert.equal(injected({ ...fixture, sliccKernelDebug: true, [MOCK]: {} }), null);
  const mock = () => {};
  assert.equal(injected({ ...fixture, sliccKernelDebug: true, [MOCK]: mock }), null);
  mock.protocol = 'slicc7-cutover-v1';
  assert.equal(injected({ ...fixture, sliccKernelDebug: true, [MOCK]: mock }), null);
  mock.protocol = PROTOCOL;
  assert.equal(injected({ ...fixture, sliccKernelDebug: true, [MOCK]: mock }), mock);
  assert.equal(injected({ [MOCK]: mock }), null);
  const page = fakeDocument();
  const calls = [];
  const create = storageCutover({ app: page.app, hold: {}, tab: 'me', scope: {} });
  const options = { root: 'root', users: 'off' };
  const kernel = await create(async (given) => {
    calls.push(given);
    return 'kernel';
  }, options);
  assert.equal(kernel, 'kernel');
  assert.equal(calls.length, 1);
  assert.equal(calls[0], options);
  assert.equal('cutover' in calls[0], false);
});

function scopeWith(mock, page, locks) {
  mock.protocol = PROTOCOL;
  const listeners = {};
  return {
    sliccKernelDebug: true,
    [MOCK]: mock,
    document: page.doc,
    ...fixture,
    localStorage: localStore(),
    indexedDB: new IDBFactory(),
    navigator: { locks },
    fetch: async () => ({
      ok: true,
      headers: new Map([['x-served-from', 'sw']]),
      json: async () => ({ windows: 0, shared: 0 }),
    }),
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
    removeEventListener: (type) => {
      delete listeners[type];
    },
    listeners,
  };
}

test('even with both debug options and a capable library, a production origin calls only the real kernel without hooks', async () => {
  const library = { CUTOVER_PROTOCOL: PROTOCOL };
  const mock = Object.assign(() => assert.fail('stand-in ran outside the fixture'), {
    protocol: PROTOCOL,
  });
  const options = { root: 'real' };
  for (const origin of [
    'https://seven.sliccy.ai',
    'https://www.sliccy.ai',
    'https://preview.sliccy.ai',
    'http://localhost.invalid:3131',
    'https://127.0.0.1:3131',
  ]) {
    const scope = {
      location: { origin },
      sliccKernelDebug: true,
      [OPT_IN]: PROTOCOL,
      [MOCK]: mock,
    };
    for (const standin of [mock, undefined]) {
      scope[MOCK] = standin;
      assert.equal(
        await storageCutover({ scope, library })(async (actual) => {
          assert.equal(actual, options);
          assert.ok(!('cutover' in actual));
          return 'real';
        }, options),
        'real'
      );
    }
  }
});

test('the storageCutover adapter vetoes a confirmed attempt when only the reset fallback database exists', {
  timeout: 2000,
}, async () => {
  const page = fakeDocument();
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const seen = [];
  const where = { key: 'another root' };
  const scope = scopeWith(
    () =>
      async ({ cutover }) => {
        seen.push(await cutover.onBlocked({ scope: where, reason: 'cutover-required' }));
        seen.push((await cutover.acquireManagedWriters(where)).status);
        throw Object.assign(new Error('no admission'), { code: 'ECUTOVERUNAVAILABLE' });
      },
    page,
    mine
  );
  await new Promise((resolve, reject) => {
    const request = scope.indexedDB.open(UNSETTLED);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
  });
  assert.equal(scope.localStorage.length, 0);
  const create = storageCutover({
    app: page.app,
    hold,
    tab: 'mine',
    scope,
    drain: () => seen.push('drained'),
  });
  const opening = create(() => assert.fail('unexpected writable boot'), {});
  await flush();
  page.button('confirm').click();
  assert.equal(await opening, null);
  assert.deepEqual(seen, ['confirm', 'unknown']);
  assert.deepEqual(locks.queue, []);
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['shared']
  );
});

test('with the mock, a confirmed cutover gets a held lease, boots, and leaves no lease or prompt behind', async () => {
  const page = fakeDocument();
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const seen = [];
  const mock = (create) => async (options) => {
    const { cutover, ...rest } = options;
    seen.push(
      cutover.protocol,
      await cutover.onBlocked({ scope: { key: 'k' }, reason: 'cutover-required' })
    );
    const lease = await cutover.acquireManagedWriters({ key: 'k' }, new AbortController().signal);
    seen.push(lease.status, locks.held.map(({ mode }) => mode).join());
    return create(rest);
  };
  const scope = scopeWith(mock, page, mine);
  const create = storageCutover({ app: page.app, hold, tab: 'me', scope, wait: 50 });
  const booting = create(async (rest) => ({ kernel: rest }), { root: 'root' });
  await flush();
  assert.equal(typeof scope.listeners.pagehide, 'function');
  assert.match(page.dialogs()[0].textContent, /Update seven’s storage\?/);
  assert.match(
    page.dialogs()[0].textContent,
    /seven’s files in this browser \(127\.0\.0\.1:38131\)/
  );
  page.button('confirm').click();
  assert.deepEqual(await booting, { kernel: { root: 'root' } });
  assert.deepEqual(seen, [PROTOCOL, 'confirm', 'held', 'exclusive']);
  assert.equal(page.dialogs().length, 0);
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['shared']
  );
  assert.equal(scope.listeners.pagehide, undefined);
});

test('with the mock, Cancel shows the untouched page, and leaving the page cancels the prompt without claiming the user did', async () => {
  const page = fakeDocument();
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const went = [];
  const mock =
    () =>
    async ({ cutover }) => {
      await cutover.onBlocked({ scope: { key: 'k' }, reason: 'ambiguous-legacy-rename' });
      throw new DOMException('cancelled', 'AbortError');
    };
  const scope = scopeWith(mock, page, mine);
  const create = storageCutover({
    app: page.app,
    hold: fakeHold(mine),
    tab: 'me',
    scope,
    go: () => went.push('bios'),
  });
  const booting = create(async () => 'kernel', {});
  await flush();
  page.button('cancel').click();
  assert.equal(await booting, null);
  assert.ok(page.doc.body.textContent.includes(KEPT_BOTH));
  const again = fakeDocument();
  const leave = scopeWith(mock, again, mine);
  const left = storageCutover({ app: again.app, hold: fakeHold(mine), tab: 'me', scope: leave })(
    async () => 'kernel',
    {}
  );
  await flush();
  leave.listeners.pagehide();
  await assert.rejects(left, { name: 'AbortError' });
  assert.deepEqual(again.dialogs(), []);
  assert.ok(!again.doc.body.textContent.includes(UNTOUCHED));
  const failing = fakeDocument();
  const broken = scopeWith(
    () => async () => {
      throw new Error('the root is unreadable');
    },
    failing,
    mine
  );
  await assert.rejects(
    storageCutover({ app: failing.app, hold: fakeHold(mine), tab: 'me', scope: broken })(
      async () => 'kernel',
      {}
    ),
    /the root is unreadable/
  );
  assert.deepEqual(failing.dialogs(), []);
});

test('the page’s shared writer hold waits behind a cutover, and a browser without Web Locks writes as before', async () => {
  const locks = fakeLocks();
  const cutover = locks.client('cutover');
  let done;
  void cutover.request(
    WRITERS,
    { mode: 'exclusive' },
    () => new Promise((resolve) => (done = resolve))
  );
  await flush();
  const page = writers(locks.client('page'));
  const said = [];
  const taking = page.take((line) => said.push(line));
  assert.equal(page.take(), taking);
  await flush();
  assert.deepEqual(said, [WAITING]);
  done();
  assert.equal(await taking, true);
  page.drop();
  page.drop();
  await flush();
  assert.deepEqual(locks.held, []);
  assert.equal(await writers({}).take(), false);
  assert.equal(await writers(null).take(), false);
  const refusing = { request: () => Promise.reject(new DOMException('no', 'SecurityError')) };
  let wrote = false;
  await assert.rejects(
    async () => {
      await writers(refusing).take();
      wrote = true;
    },
    { name: 'SecurityError' }
  );
  assert.equal(wrote, false);
  const noGrant = { request: (_name, _options, callback) => Promise.resolve(callback(null)) };
  await assert.rejects(writers(noGrant).take(), /not granted/);
  const ran = [];
  assert.equal(
    await sharing(async () => {
      ran.push(locks.held.map(({ mode, name }) => `${name}:${mode}`));
      return 'written';
    }, locks.client('installer')),
    'written'
  );
  assert.deepEqual(ran, [[`${WRITERS}:shared`]]);
  assert.equal(await sharing(async () => 'direct', {}), 'direct');
});

test('the installer, the service worker and the pages name the same writer lock, and the service worker answers the census path', () => {
  assert.ok(source('installer.js').includes(`const WRITERS = '${WRITERS}';`));
  assert.ok(source('sw/integrity.js').includes(`export const WRITERS = '${WRITERS}';`));
  assert.ok(source('sw.js').includes(`const CLIENTS = '${CLIENTS}';`));
  assert.ok(
    source('installer.js').includes("const WRITES = new Set(['install', 'packages', 'retire']);")
  );
});

test('the kernel’s attempt signal closes the prompt, a late click changes nothing, and a failure after a confirm never claims the storage was left alone', async () => {
  const page = fakeDocument();
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const went = [];
  const attempt = new AbortController();
  const seen = [];
  const mock =
    () =>
    async ({ cutover }) => {
      const asking = cutover.onBlocked(
        { scope: { key: 'k' }, reason: 'close-other-tabs', retryable: true },
        attempt.signal
      );
      await flush();
      const stale = page.button('retry');
      attempt.abort(new Error('the kernel worker went away'));
      seen.push(await asking, page.dialogs().length);
      stale.click();
      seen.push(
        await cutover.onBlocked({ scope: { key: 'k' }, reason: 'cutover-required' }, undefined)
      );
      const lease = await cutover.acquireManagedWriters({ key: 'k' }, new AbortController().signal);
      seen.push(lease.status);
      throw Object.assign(new Error('the worker stopped during its commit'), {
        name: 'CommitStateUnknown',
      });
    };
  const scope = scopeWith(mock, page, mine);
  const create = storageCutover({
    app: page.app,
    hold,
    tab: 'me',
    scope,
    wait: 50,
    go: () => went.push('bios'),
  });
  const booting = create(async () => 'kernel', {});
  await flush();
  await flush();
  page.button('confirm').click();
  assert.equal(await booting, null);
  assert.deepEqual(seen, ['cancel', 0, 'confirm', 'held']);
  const [box] = page.find((node) => node.dataset.cutover === 'interrupted');
  assert.ok(box.textContent.includes(INTERRUPTED));
  assert.match(box.textContent, /CommitStateUnknown: the worker stopped during its commit/);
  assert.doesNotMatch(box.textContent, /left this storage as it was/);
  box.all((node) => node.localName === 'button')[0].click();
  assert.deepEqual(went, ['bios']);
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['exclusive'],
    'a failure with no known outcome keeps the lease, so no managed writer restarts'
  );
  assert.ok(interrupted(fakeDocument().doc, 'odd', () => {}).textContent.includes('Error: odd'));
});

test('a lease for a storage the kernel didn’t name is unknown, without touching any lock', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const acquire = managedWriters({ locks: mine, hold, census: async () => 'clear' });
  for (const scope of [undefined, {}, { key: '' }, { key: 3 }, { label: 'guess' }])
    assert.deepEqual(await acquire(scope), { status: 'unknown' });
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['shared']
  );
  assert.deepEqual(locks.queue, []);
});

test('Confirm then Cancel on a later notice cannot turn a lost worker into a known rollback', async () => {
  const page = fakeDocument();
  const manager = fakeLocks();
  const locks = manager.client('mine');
  const hold = writers(locks);
  await hold.take();
  const mock =
    () =>
    async ({ cutover }) => {
      const scope = { key: 'k' };
      assert.equal(await cutover.onBlocked({ scope, reason: 'cutover-required' }), 'confirm');
      assert.equal((await cutover.acquireManagedWriters(scope)).status, 'held');
      assert.equal(
        await cutover.onBlocked({ scope, reason: 'close-other-tabs', retryable: true }),
        'cancel'
      );
      throw new Error('worker lost at the commit boundary');
    };
  const opening = storageCutover({
    app: page.app,
    scope: scopeWith(mock, page, locks),
    hold,
    tab: 'mine',
  })(() => assert.fail('unexpected writable boot'), {});
  await flush();
  page.button('confirm').click();
  await flush();
  page.button('cancel').click();
  assert.equal(await opening, null);
  assert.ok(page.doc.body.textContent.includes(INTERRUPTED));
  assert.ok(!page.doc.body.textContent.includes(UNTOUCHED));
  assert.deepEqual(
    manager.held.map(({ mode }) => mode),
    ['exclusive']
  );
});

test('a known pre-commit failure after a confirm releases the lease and says nothing changed', async () => {
  for (const failure of [
    new DOMException('aborted before commit', 'AbortError'),
    Object.assign(new Error('no admission'), { code: 'ECUTOVERUNAVAILABLE' }),
  ]) {
    const page = fakeDocument();
    const locks = fakeLocks();
    const mine = locks.client('mine');
    const hold = fakeHold(mine);
    await hold.take();
    const mock =
      () =>
      async ({ cutover }) => {
        await cutover.onBlocked({ scope: { key: 'k' }, reason: 'cutover-required' });
        await cutover.acquireManagedWriters({ key: 'k' }, new AbortController().signal);
        throw failure;
      };
    const scope = scopeWith(mock, page, mine);
    const booting = storageCutover({ app: page.app, hold, tab: 'me', scope, wait: 50 })(
      async () => 'kernel',
      {}
    );
    await flush();
    page.button('confirm').click();
    assert.equal(await booting, null);
    assert.ok(page.doc.body.textContent.includes(STOPPED), failure.message);
    assert.deepEqual(
      locks.held.map(({ mode }) => mode),
      ['shared']
    );
  }
});

test('the live adapter passes the hooks to the page library itself, only with the debug flag, the opt-in and the library’s exact protocol', async () => {
  const library = { CUTOVER_PROTOCOL: PROTOCOL };
  assert.equal(live({ ...fixture, sliccKernelDebug: true, [OPT_IN]: PROTOCOL }, library), true);
  assert.equal(live({ ...fixture, [OPT_IN]: PROTOCOL }, library), false);
  assert.equal(live({ ...fixture, sliccKernelDebug: true }, library), false);
  assert.equal(live({ ...fixture, sliccKernelDebug: true, [OPT_IN]: 'v1' }, library), false);
  assert.equal(live({ ...fixture, sliccKernelDebug: true, [OPT_IN]: PROTOCOL }, {}), false);
  assert.equal(live({ ...fixture, sliccKernelDebug: true, [OPT_IN]: PROTOCOL }, null), false);
  assert.equal(live(), false);
  assert.equal(adapter({}, library), null);
  const direct = adapter({ ...fixture, sliccKernelDebug: true, [OPT_IN]: PROTOCOL }, library);
  const create = () => {};
  assert.equal(direct(create), create);
  const page = fakeDocument();
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const scope = { ...scopeWith(() => {}, page, mine), [MOCK]: undefined, [OPT_IN]: PROTOCOL };
  const passed = [];
  const kernel = await storageCutover({ app: page.app, hold, tab: 'me', scope, library })(
    async (options) => {
      passed.push(options.cutover.protocol, options.root);
      return 'candidate kernel';
    },
    { root: 'fixture' }
  );
  assert.equal(kernel, 'candidate kernel');
  assert.deepEqual(passed, [PROTOCOL, 'fixture']);
  const old = await storageCutover({ app: page.app, hold, tab: 'me', scope, library: {} })(
    async (options) => ('cutover' in options ? 'hooked' : 'plain'),
    { root: 'fixture' }
  );
  assert.equal(old, 'plain');
  const bare = fakeDocument();
  const unthemed = storageCutover({
    app: null,
    hold,
    tab: 'me',
    scope: { ...scope, document: bare.doc },
    library,
  })(
    async ({ cutover }) => cutover.onBlocked({ scope: { key: 'k' }, reason: 'cutover-required' }),
    {}
  );
  await flush();
  assert.equal(bare.find((node) => node.dataset.cutover !== undefined)[0].parent, bare.doc.body);
  bare.button('cancel').click();
  assert.equal(await unthemed, 'cancel');
});

function pendingClose() {
  const file = { data: 'before' };
  const closing = Promise.withResolvers();
  const closed = [];
  const write = async () => {
    await closing.promise;
    file.data = 'after';
    closed.push('closed');
  };
  return { file, closing, closed, write };
}

test('a lease waits for a write this tab already issued, with its close still pending, and only then counts the others', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const writes = tracker();
  const close = pendingClose();
  const issued = writes.run(close.write);
  const seen = [];
  const acquire = managedWriters({
    locks: mine,
    hold,
    writes,
    census: async () => {
      seen.push(`census ${close.file.data}`);
      return 'clear';
    },
    wait: 1000,
  });
  const leasing = acquire({ key: 'k' });
  await flush();
  await flush();
  assert.deepEqual(seen, [], 'no census while the close is pending');
  assert.equal(writes.pending(), 1);
  const late = writes.run(async () => seen.push('a write that started after the gate'));
  await flush();
  assert.deepEqual(seen, []);
  close.closing.resolve();
  await issued;
  const lease = await leasing;
  assert.equal(lease.status, 'held');
  assert.deepEqual(seen, ['census after']);
  assert.deepEqual(close.closed, ['closed']);
  await flush();
  assert.deepEqual(seen, ['census after'], 'a new write waits while the lease is held');
  await lease.release();
  await late;
  assert.deepEqual(seen, ['census after', 'a write that started after the gate']);
  assert.equal(writes.pending(), 0);
});

test('a write whose close doesn’t settle within the bound makes the lease busy, never held, and writing goes on afterwards', async () => {
  const locks = fakeLocks();
  const mine = locks.client('mine');
  const hold = fakeHold(mine);
  await hold.take();
  const writes = tracker();
  const close = pendingClose();
  const issued = writes.run(close.write);
  const counted = [];
  const acquire = managedWriters({
    locks: mine,
    hold,
    writes,
    census: async () => counted.push('census') && 'clear',
    wait: 50,
  });
  assert.deepEqual(await acquire({ key: 'k' }), { status: 'busy' });
  assert.deepEqual(counted, []);
  await flush();
  assert.deepEqual(
    locks.held.map(({ mode }) => mode),
    ['shared']
  );
  assert.equal(await writes.run(async () => 'next'), 'next', 'the gate opened again');
  close.closing.resolve();
  await issued;
  assert.equal(close.file.data, 'after');
  const stuck = pendingClose();
  const pending = tracker();
  void pending.run(stuck.write);
  const stop = new AbortController();
  const asking = managedWriters({
    locks: mine,
    hold,
    writes: pending,
    census: async () => 'clear',
  })({ key: 'k' }, stop.signal);
  await flush();
  await flush();
  stop.abort(new Error('the kernel gave up'));
  await assert.rejects(asking, /the kernel gave up/);
  stuck.closing.resolve();
});

test('seven’s own page writes go through the tracker, and a recorded unsettled installer reset makes the census unknown', async () => {
  const made = [];
  const dir = (path = '') => ({
    getDirectoryHandle: async (name) => dir(`${path}/${name}`),
    getFileHandle: async (name) => ({
      createWritable: async () => ({
        write: async (data) => made.push(`write ${path}/${name} ${data}`),
        close: async () => made.push(`close ${path}/${name}`),
      }),
    }),
    removeEntry: async (name) => made.push(`remove ${path}/${name}`),
  });
  own.close();
  const writing = write(dir(), 'var/x.txt', 'one');
  const removing = remove(dir(), 'var/y.txt');
  const making = makeDir(dir(), 'var/z');
  await flush();
  assert.deepEqual(made, []);
  own.open();
  await Promise.all([writing, removing, making]);
  assert.deepEqual(made.sort(), ['close /var/x.txt', 'remove /var/y.txt', 'write /var/x.txt one']);
  const stored = new Map();
  const storage = localStore(stored);
  assert.equal(recorded(storage), false);
  assert.equal(recorded(null), true);
  const clear = async () => ({ windows: 0, shared: 0 });
  const query = { query: async () => ({ held: [], pending: [] }) };
  assert.equal(await census({ locks: query, tab: 'me', clients: clear, storage })(), 'clear');
  await resetInstaller(storage, 'its packages run made no progress', async () => ({
    closed: true,
    unsettled: 1,
  }));
  assert.equal(stored.size, 1);
  assert.equal(JSON.parse([...stored.values()][0]).why, 'its packages run made no progress');
  assert.equal(recorded(storage), true);
  assert.equal(await census({ locks: query, tab: 'me', clients: clear, storage })(), 'unknown');
  const broken = {
    getItem() {
      throw new DOMException('denied', 'SecurityError');
    },
    setItem() {
      throw new DOMException('denied', 'SecurityError');
    },
  };
  assert.equal(recorded(broken), true, 'storage that can’t be read counts as recorded');
  await assert.rejects(
    resetInstaller(broken, 'not reset', () => assert.fail('reset without either durable record'), {
      open() {
        const request = { error: new Error('no durable reset journal') };
        queueMicrotask(() => request.onerror());
        return request;
      },
    }),
    /no durable reset journal/
  );
  assert.equal(await tracker().settle(AbortSignal.abort()), true);
  const failing = tracker();
  const rejected = failing.run(async () => {
    throw new Error('the disk is full');
  });
  await assert.rejects(rejected, /the disk is full/);
  assert.equal(failing.pending(), 0);
  assert.equal(await failing.settle(AbortSignal.timeout(1000)), true);
});
