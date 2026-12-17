import { IDBFactory } from 'fake-indexeddb';
import { MOCK, PROTOCOL } from '../../src/seed/cutover.js';
import { writers } from '../../src/seed/writers.js';

export function fakeLocks() {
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

export const flush = () => new Promise((resolve) => setImmediate(resolve));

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

export function fakeDocument() {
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

export const fixture = { location: { origin: 'http://127.0.0.1:38131', host: '127.0.0.1:38131' } };

export function localStore(data = new Map()) {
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

export function fakeHold(locks) {
  return writers(locks);
}

export function scopeWith(mock, page, locks) {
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
