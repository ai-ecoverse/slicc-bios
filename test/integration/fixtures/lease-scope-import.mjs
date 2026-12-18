import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const stats = { timer: 0, listener: 0, write: 0, network: 0 };
const reads = [];
const refuse = (kind) =>
  function () {
    stats[kind]++;
    throw new Error('unexpected ' + kind);
  };
const define = (target, key, value) =>
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
const expose = (key, value) => define(globalThis, key, value);
const storage = (area) => {
  const note = (method, key) => {
    const caller = new Error().stack
      .split('\n')
      .find((line) => !line.includes('lease-scope-import.mjs') && line.trim().startsWith('at '));
    reads.push({ area, method, key, caller });
    return null;
  };
  return new Proxy(
    {},
    {
      get(_t, field) {
        if (field === 'getItem' || field === 'key') return (k) => note(field, k);
        if (['clear', 'setItem', 'removeItem'].includes(field)) return refuse('write');
        return note('property', String(field));
      },
      ownKeys() {
        note('enumerate', null);
        return [];
      },
      has(_t, field) {
        note('has', String(field));
        return false;
      },
      getOwnPropertyDescriptor(_t, field) {
        note('descriptor', String(field));
      },
      set: refuse('write'),
      deleteProperty: refuse('write'),
      defineProperty: refuse('write'),
    }
  );
};
const settle = setImmediate;
const event = { addEventListener: refuse('listener') };
expose('self', globalThis);
expose('window', globalThis);
expose('document', {
  ...event,
  set cookie(_) {
    refuse('write')();
  },
});
expose('localStorage', storage('localStorage'));
expose('sessionStorage', storage('sessionStorage'));
expose('navigator', {
  ...event,
  sendBeacon: refuse('network'),
  storage: { getDirectory: refuse('write'), persist: refuse('write') },
});
for (const key of ['indexedDB', 'caches'])
  expose(key, new Proxy({}, { get: () => refuse('write') }));
for (const key of [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'RTCPeerConnection',
  'Worker',
  'SharedWorker',
  'WebTransport',
  'BroadcastChannel',
  'Image',
])
  expose(key, refuse('network'));
for (const key of [
  'setTimeout',
  'setInterval',
  'setImmediate',
  'requestAnimationFrame',
  'requestIdleCallback',
])
  expose(key, refuse('timer'));
expose('addEventListener', event.addEventListener);
define(EventTarget.prototype, 'addEventListener', event.addEventListener);
const scope = new URL('../../../src/seed/lease-scope.js', import.meta.url).href;
const guard = new URL('./guard.js', scope).href;
let edge = 0,
  loaded = 0;
registerHooks({
  resolve(spec, ctx, next) {
    const result = next(spec, ctx);
    if (ctx.parentURL === scope && result.url === guard) edge++;
    return result;
  },
  load(url, ctx, next) {
    const result = next(url, ctx);
    if (url === guard) loaded++;
    return result;
  },
});
const baseline = Object.getOwnPropertyDescriptors(globalThis);
if (process.argv[2] === 'calibrate') {
  for (const attempt of [
    () => setInterval(() => {}, 1),
    () => new EventTarget().addEventListener('probe', () => {}),
    () => localStorage.setItem('probe', ''),
    () => {
      localStorage.probe = '';
    },
    () => indexedDB.open('probe'),
    () => fetch('urn:calibration'),
  ]) {
    assert.throws(attempt, /unexpected/);
  }
  sessionStorage.getItem('probe');
  Object.keys(localStorage);
  assert.equal(reads.length, 2);
  assert.deepEqual(stats, { timer: 1, listener: 1, write: 3, network: 1 });
  expose(Symbol('probe'), 1);
  assert.notDeepEqual(Reflect.ownKeys(globalThis), Reflect.ownKeys(baseline));
} else {
  const compile = WebAssembly.compile;
  let compiled = 0;
  WebAssembly.compile = async (bytes) => {
    const result = await compile(bytes);
    compiled++;
    return result;
  };
  WebAssembly.Module = new Proxy(WebAssembly.Module, {
    construct() {
      throw new Error('synchronous WebAssembly compilation on the guard path');
    },
  });
  const { retainedOffer } = await import(scope);
  const url = 'https://ordinary.example';
  assert.equal(retainedOffer({ allow: [{ kind: 'origin', url }] }).allow[0].url, url);
  assert.equal(compiled, 1, 'the realm compiles the guard once, asynchronously');
  await new Promise((resolve) => settle(resolve));
  assert.deepEqual({ edge, loaded }, { edge: 1, loaded: 1 });
  assert.deepEqual(stats, { timer: 0, listener: 0, write: 0, network: 0 });
  assert.equal(reads.length, 1, JSON.stringify(reads));
  const [{ area, method, key, caller }] = reads;
  assert.deepEqual(
    { area, method, key },
    { area: 'localStorage', method: 'getItem', key: 'slicc-os.sign-in-clients' }
  );
  assert.match(caller, /at storedClients \(file:.*\/src\/seed\/adobe\.js:\d+:\d+\)/);
  const after = Object.getOwnPropertyDescriptors(globalThis);
  assert.deepEqual(Reflect.ownKeys(after), Reflect.ownKeys(baseline));
  for (const k of Reflect.ownKeys(after)) {
    const ref = baseline[k];
    for (const field of new Set([...Object.keys(ref), ...Object.keys(after[k])]))
      assert.ok(Object.is(after[k][field], ref[field]), 'global descriptor changed: ' + String(k));
  }
}
