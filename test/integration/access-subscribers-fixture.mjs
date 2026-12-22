import assert from 'node:assert/strict';
import { createApprovals } from '../../src/seed/approvals.js';
import { createForwarder } from '../../src/seed/forward.js';
import { createVault, vaultButtons } from '../../src/seed/vault.js';

const ORIGIN = 'https://vault.example.test';

export const PLACEHOLDER = `fnox_proxy_${'c'.repeat(24)}`;

export const broke = () => {
  throw new TypeError('the panel broke');
};

export const warnings = (warned) => [
  ...new Set(warned.mock.calls.map(({ arguments: [line] }) => line)),
];

export const quiet = (t) => t.mock.method(console, 'warn', () => undefined);

export function watched(promise) {
  const seen = { state: 'pending' };
  promise.then(
    (value) => Object.assign(seen, { state: 'resolved', value }),
    (error) => Object.assign(seen, { state: 'rejected', error: error?.message ?? error })
  );
  return seen;
}

export function memory(entries = {}) {
  const kept = new Map(Object.entries(entries));
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}

export function lone() {
  const posted = [];
  return {
    posted,
    onmessage: null,
    postMessage(data) {
      posted.push(structuredClone(data));
    },
  };
}

export function manual() {
  const armed = [];
  return {
    armed,
    setTimeout(fn) {
      armed.push(fn);
      return armed.length;
    },
    clearTimeout(handle) {
      if (handle) armed[handle - 1] = null;
    },
    pending: () => armed.filter(Boolean).length,
    fire() {
      for (const [index, fn] of armed.entries()) {
        armed[index] = null;
        fn?.();
      }
    },
  };
}

export const ask = (id, fields = {}) => ({
  id,
  kind: 'sudo',
  path: '/usr/local/bin/job',
  argv: ['/usr/local/bin/job', '--long'],
  user: 'cone',
  uid: 1000,
  tag: JSON.stringify({ kind: 'agent', agentId: 'cone:cone' }),
  target: 'root',
  cwd: '/',
  createdAt: Date.now(),
  expiresAt: Date.now() + 60_000,
  always: false,
  stdin: 'none',
  rootOnly: { '/': true },
  userWritable: [],
  ...fields,
});

export function owner(kernel = null) {
  const channel = lone();
  const approvals = createApprovals({ channel, kernel: () => kernel, lick: async () => {} });
  approvals.own();
  return { approvals, channel };
}

export const row = (records, id) => records.find((entry) => entry.approval.id === id);

export const click = {
  kind: 'camera',
  detail: { what: 'the camera', program: 'cone' },
  asker: 'cone',
  title: 'Camera',
  body: 'cone wants to use the camera',
  action: 'Use the camera',
  stamp: { uid: 1000, tag: 'cone' },
};

export const AUTO = {
  list: () => ({ list: { secrets: [], mcp: [], refused: [], audit: [], auditMore: false } }),
  placeholders: () => ({ placeholders: [], scrub: null }),
  audit: () => ({ audit: [], more: false }),
};

export function vaultTab(t, answers = AUTO) {
  const loads = [];
  const sent = [];
  const ports = [];
  const frame = {
    dataset: {},
    style: {},
    hellos: 0,
    removed: false,
    port: null,
    setAttribute() {},
    remove() {
      frame.removed = true;
    },
    addEventListener(type, listener) {
      if (type === 'load') loads.push(listener);
    },
    contentWindow: {
      postMessage(message, _origin, [given] = []) {
        if (message.role !== 'page') return;
        frame.hellos += 1;
        frame.port = given;
        const hello = frame.hellos;
        ports.push(given);
        given.onmessage = ({ data }) => {
          sent.push({ hello, op: data.op, id: data.id });
          const answer = answers[data.op]?.(data);
          if (answer) given.postMessage({ v: 1, id: data.id, op: data.op, ...answer });
        };
      },
    },
  };
  const vault = createVault({
    origin: ORIGIN,
    document: {
      documentElement: { style: {} },
      body: { append() {} },
      createElement: () => frame,
    },
    storage: memory(),
    media: null,
    timers: manual(),
  });
  t.after(() => {
    try {
      vault.close();
    } finally {
      for (const port of ports) port.close();
    }
  });
  return {
    vault,
    frame,
    sent,
    ops: (op) => sent.filter((message) => message.op === op),
    load() {
      for (const listener of loads) listener();
    },
    post(message) {
      frame.port.postMessage(message);
    },
    welcome(status = { locked: false }) {
      frame.port.postMessage({ v: 1, op: 'welcome', status, placeholders: [] });
    },
  };
}

export const forwardable = { locked: false, capabilities: { forward: 1 } };

const credentialed = {
  v: 1,
  caller: { pid: 7, uid: 0, user: 'root', users: 'enforce', tag: 'cone' },
  method: 'GET',
  url: 'https://mcp.example.test/mcp',
  headers: [['Authorization', `Bearer ${PLACEHOLDER}`]],
};

export function forwarding(vault, options = {}) {
  const entered = Promise.withResolvers();
  const forward = createForwarder({
    vault: {
      forwardEpoch: vault.forwardEpoch,
      forwardBlocked: vault.forwardBlocked,
      port: vault.port,
      forward: () => {
        entered.resolve();
        return new Promise(() => {});
      },
    },
    select: () => ({
      exit: 'page',
      rawTraits: { manualRedirects: true, encodedBodies: false },
      maxRequestBody: 1024,
      active: () => true,
      fetch: async () => assert.fail('a stopped forward reached the carrier'),
    }),
    ready: () => true,
    ...options,
  });
  const running = watched(forward(credentialed, { signal: new AbortController().signal }));
  return { running, entered: entered.promise };
}

export function messages(t) {
  const handlers = [];
  globalThis.addEventListener = (type, listener) => type === 'message' && handlers.push(listener);
  globalThis.removeEventListener = () => {};
  t.after(() => {
    delete globalThis.addEventListener;
    delete globalThis.removeEventListener;
  });
  const element = { dataset: {}, style: {}, addEventListener() {}, contentWindow: {} };
  const buttons = vaultButtons({
    document: { documentElement: { style: {} }, createElement: () => element },
    origin: ORIGIN,
    media: null,
  });
  return {
    frame: buttons.valueFrame('request-1'),
    deliver(data) {
      for (const handler of handlers)
        handler({ source: element.contentWindow, origin: ORIGIN, data });
    },
  };
}

export const arriving = { ask: 'a secret ask', sudo: "bios's own sudo request" };

export const named = { ask: 'the ask', sudo: 'the sudo request' };

export const EXTRA = '/etc/slicc/secrets-policy.toml';

export const pausedFile = { path: EXTRA, sha256: null, accepted: true, absent: true, paused: true };
