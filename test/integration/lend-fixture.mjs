import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { memoryRoot } from '@ai-ecoverse/slicc-kernel/node';
import { LENT, PARTS } from '../../src/seed/lend.js';
import { installer } from '../../src/seed/update.js';
import { eventually } from './bios.mjs';
import { root, start } from './installer-release-fixture.mjs';

const HELD = 'NoModificationAllowedError';
const never = () => new Promise(() => {});
const within = new AsyncLocalStorage();

export const storage = {
  engine: 'chrome',
  aborted: [],
  streams: [],
  stores: [],
  handles: new Set(),
};
export const workers = [];
const interruptions = [];
const connections = [];
let session = 0;
let crashed = null;
let shared = installerProcess();

function installerProcess(ready = Promise.resolve()) {
  return { installer: true, stopped: false, over: Promise.withResolvers(), ready };
}

export function endInstaller() {
  const ended = shared;
  shared = installerProcess(new Promise(setImmediate).then(start));
  ended.stopped = true;
  ended.over.resolve();
}

export function loseInstaller() {
  const lost = shared;
  shared = installerProcess(new Promise(setImmediate).then(start));
  lost.deaf = true;
}

export function reset(engine = 'chrome', broken = {}) {
  Object.assign(
    storage,
    { engine, missing: false, lacks: null, aborted: [], streams: [], stores: [] },
    broken
  );
  storage.handles.clear();
  workers.length = 0;
  interruptions.length = 0;
  shared = installerProcess();
}

export function interrupts(text, how) {
  interruptions.push({ text, how });
}

export function crash({ worker }) {
  crashed = [];
  worker.terminate();
}

export async function closed() {
  await eventually(() => assert.equal(crashed?.length, 1, 'the installer stopped at one file'));
  crashed = null;
  session += 1;
  shared = installerProcess();
  for (const port of connections.splice(0)) port.close();
}

export function hold(path) {
  const names = path.split('/');
  const name = names.pop();
  return within.run(undefined, async () => {
    let dir = root;
    for (const part of names) dir = await dir.getDirectoryHandle(part);
    const handle = await (await dir.getFileHandle(name)).createSyncAccessHandle();
    return () => handle.close();
  });
}

const probe = memoryRoot();
const folder = Object.getPrototypeOf(probe);
const file = Object.getPrototypeOf(await probe.getFileHandle('probe', { create: true }));
const { createWritable, move } = file;
const { getFileHandle, removeEntry } = folder;

const pathOf = (node) => {
  const names = [];
  for (let at = node; at?.parent; at = at.parent) names.unshift(at.name);
  return names.join('/');
};
const open = (node) => [...storage.handles].some((handle) => handle.node === node);
const gone = () => within.getStore()?.stopped || within.getStore()?.frozen;

function refuse(node, name = storage.engine === 'webkit' ? 'InvalidStateError' : HELD) {
  if (open(node)) throw new DOMException(`${pathOf(node)} is open`, name);
}

folder.getFileHandle = async function (...args) {
  if (gone()) return never();
  if (crashed && !(within.getStore() && !within.getStore().installer)) {
    crashed.push(args[0]);
    return never();
  }
  return getFileHandle.apply(this, args);
};

folder.removeEntry = async function (name, ...rest) {
  if (gone()) return never();
  refuse(this.children.get(name), HELD);
  return removeEntry.call(this, name, ...rest);
};

file.createWritable = async function (...args) {
  refuse(this);
  storage.streams.push(pathOf(this));
  const writable = await createWritable.apply(this, args);
  const { abort, write } = writable;
  writable.abort = async () => {
    await abort();
    storage.aborted.push(pathOf(this));
  };
  writable.write = async (data) => {
    await write(data);
    const text = data instanceof Uint8Array && new TextDecoder().decode(data);
    if (text && interruptions[0]?.text === text) await interruptions.shift().how({});
  };
  return writable;
};

file.move = async function (dir, name) {
  if (gone()) return never();
  refuse(this);
  if (storage.engine === 'chrome') refuse(dir.children.get(name));
  await move.call(this, dir, name);
  storage.stores.push(pathOf(this));
};

file.createSyncAccessHandle = async function () {
  if (gone()) return never();
  refuse(this);
  const node = this;
  const worker = within.getStore();
  let bytes = new Uint8Array(await new Blob(node.data.blobs).arrayBuffer());
  let full = false;
  const handle = {
    node,
    worker,
    wrote: false,
    write(part, { at = 0 } = {}) {
      if (gone()) return part.length;
      if (full) return 0;
      const cut = interruptions[0]?.text === new TextDecoder().decode(part);
      const how = cut ? interruptions.shift().how : null;
      const taken = cut ? part.subarray(0, part.length >> 1) : part;
      const grown = new Uint8Array(Math.max(bytes.length, at + taken.length));
      grown.set(bytes);
      grown.set(taken, at);
      bytes = grown;
      node.data.blobs = [new Blob([bytes])];
      node.data.size = bytes.length;
      node.lastModified = Date.now();
      handle.wrote = true;
      if (how) full = how(handle);
      return taken.length;
    },
    close() {
      const path = pathOf(node);
      if (storage.handles.delete(handle) && handle.wrote && !path.startsWith(PARTS))
        storage.stores.push(path);
    },
  };
  storage.handles.add(handle);
  await new Promise(setImmediate);
  return handle;
};

globalThis.FileSystemFileHandle = {
  prototype: new Proxy(file, { has: (_, key) => key !== storage.lacks && key in file }),
};

const every = globalThis.setInterval;
globalThis.setInterval = (...args) => every(...args).unref();

const { locks } = navigator;
const owners = new Map();
let starting = null;

export function holdAs(client, name) {
  const { promise, resolve } = Promise.withResolvers();
  const taken = Promise.withResolvers();
  const at = `${session}:${name}`;
  const lost = locks
    .request(at, () => {
      owners.set(at, client);
      taken.resolve();
      return promise;
    })
    .then(
      () => 'released',
      () => 'taken away'
    );
  return taken.promise.then(() => ({ release: resolve, lost }));
}

navigator.locks = {
  async query() {
    const now = `${session}:`;
    const mine = (list) =>
      list
        .filter(({ name }) => name.startsWith(now))
        .map(({ name, mode }) => ({
          name: name.slice(now.length),
          mode,
          clientId: mode === 'exclusive' ? owners.get(name) : 'shared',
        }));
    const { held, pending } = await locks.query();
    return { held: mine(held), pending: mine(pending) };
  },
  request(name, ...rest) {
    const at = `${session}:${name}`;
    const worker = within.getStore() ?? (name.startsWith(LENT) && rest.length === 1 && starting);
    const held = rest.pop();
    return locks.request(at, ...rest, (lock) => {
      if (lock?.mode === 'exclusive') owners.set(at, worker || 'page');
      return worker ? Promise.race([held(lock), worker.over.promise]) : held(lock);
    });
  },
};

let imports = Promise.resolve();
let serial = 0;

globalThis.Worker = class {
  stopped = false;
  over = Promise.withResolvers();
  ports = [];

  constructor(url) {
    workers.push(this);
    const { missing } = storage;
    this.scope = Object.create(globalThis.self, {
      onmessage: { value: null, writable: true },
      postMessage: { value: (data) => this.stopped || this.onmessage({ data }) },
    });
    imports = within
      .run(undefined, () => imports)
      .then(async () => {
        if (missing) return this.onerror({ message: '' });
        const outer = globalThis.self;
        const at = new URL(url);
        at.searchParams.set('worker', String((serial += 1)));
        globalThis.self = this.scope;
        starting = this;
        await import(at.href);
        globalThis.self = outer;
      });
  }

  postMessage(data, ports) {
    this.ports.push(...ports);
    const wired = ports.map((port) => ({
      postMessage: (message) => port.postMessage(message),
      set onmessage(heard) {
        port.onmessage = (event) => within.run(this.worker, () => heard(event));
      },
      worker: this,
    }));
    within.run(this, () => this.scope.onmessage({ data, ports: wired }));
  }

  terminate() {
    if (this.stopped) return;
    this.stopped = true;
    for (const port of this.ports) port.close();
    for (const handle of storage.handles)
      if (handle.worker === this) storage.handles.delete(handle);
    this.over.resolve();
  }
};

async function connected(serving, port) {
  await serving.ready;
  const scope = globalThis.self;
  const { close } = scope;
  scope.close = () => {
    if (shared === serving) endInstaller();
    serving.stopped = true;
    serving.over.resolve();
    close();
  };
  const wired = {
    postMessage: (message) => serving.stopped || serving.deaf || port.postMessage(message),
    set onmessage(heard) {
      port.onmessage = (event) => serving.deaf || within.run(serving, () => heard(event));
    },
  };
  globalThis.self.onconnect({ ports: [wired] });
}

globalThis.SharedWorker = class {
  constructor() {
    const { port1, port2 } = new MessageChannel();
    connections.push(port1);
    void within.run(undefined, () => connected(shared, port2));
    this.port = port1;
  }
};

export function tab(op, args) {
  const mine = session;
  return installer(op, args, () =>
    mine === session ? new SharedWorker() : { port: new MessageChannel().port1 }
  ).then(
    (result) => ({ result }),
    ({ message }) => ({ error: message })
  );
}

export function freeze(text) {
  interrupts(text, ({ worker }) => {
    worker.frozen = true;
  });
}
