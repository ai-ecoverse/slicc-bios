export const HELD = 'NoModificationAllowedError';
export const LENT = 'slicc-lent-worker:';
export const PARTS = 'var/lib/slicc/parts';
export const STORING = 'slicc-storing:';

const START = 30000;
const AGAIN = [20, 40, 80, 160, 320];
const GONE = Symbol('gone');

const lentWorker = () =>
  new Worker(new URL('lend-worker.js', import.meta.url), { type: 'module', name: 'slicc-lent' });

export function lend(start = lentWorker) {
  const ports = [];
  let worker = null;
  let up = null;
  const end = () => {
    globalThis.removeEventListener?.('pagehide', end);
    worker?.terminate();
    worker = null;
    up = null;
    for (const port of ports.splice(0)) port.close();
  };
  const begin = () => {
    up ??= new Promise((resolve, reject) => {
      worker = start();
      worker.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve());
      worker.onerror = ({ message }) => reject(new Error(message || 'its script did not load'));
    });
    return up;
  };
  return {
    port() {
      const { port1, port2 } = new MessageChannel();
      globalThis.addEventListener?.('pagehide', end);
      ports.push(port1);
      port1.onmessage = ({ data }) =>
        begin().then(
          () => worker?.postMessage(data, [port1]),
          ({ message }) => port1.postMessage({ gone: message })
        );
      return port2;
    },
    end,
  };
}

function borrowed(port, { life, locks, patience }) {
  const calls = new Map();
  const ready = Promise.withResolvers();
  const ended = new AbortController();
  let serial = 0;
  let timer = null;
  const end = (why) => {
    if (ended.signal.aborted) return;
    if (why) console.warn(`storing without the page's worker: ${why}`);
    clearTimeout(timer);
    ended.abort();
    ready.resolve();
    for (const { resolve } of calls.values()) resolve(GONE);
    calls.clear();
    port.close();
  };
  const watch = (name) =>
    locks.request(name, { signal: ended.signal }, () => end('it is gone')).catch(() => {});
  port.onmessage = ({ data }) => {
    if ('gone' in data) return end(data.gone);
    if ('ready' in data) {
      clearTimeout(timer);
      void watch(data.ready);
      return ready.resolve();
    }
    const call = calls.get(data.id);
    calls.delete(data.id);
    if (data.error) call?.reject(new DOMException(data.error.message, data.error.name));
    else call?.resolve();
  };
  port.addEventListener('close', () => end('its page is gone'));
  return {
    async store(path, bytes) {
      if (timer === null) {
        timer = setTimeout(() => end(`it didn't start within ${patience / 1000} s`), patience);
        port.postMessage({ life });
      }
      await ready.promise;
      if (ended.signal.aborted) return GONE;
      const call = Promise.withResolvers();
      calls.set(++serial, call);
      port.postMessage({ id: serial, path, bytes });
      return call.promise;
    },
    async release() {
      await Promise.allSettled([...calls.values()].map(({ promise }) => promise));
      end();
    },
  };
}

async function patiently(task, delays) {
  for (const delay of delays) {
    try {
      return await task();
    } catch (error) {
      if (error?.name !== HELD) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return task();
}

export async function clear(root, locks = navigator.locks) {
  let dir = await root;
  for (const part of PARTS.split('/')) dir = await dir.getDirectoryHandle(part);
  const left = Map.groupBy(await Array.fromAsync(dir.keys()), (part) => part.split('.')[0]);
  for (const [worker, parts] of left)
    await locks.request(`${LENT}${worker}`, { mode: 'shared', ifAvailable: true }, async (free) => {
      if (free) for (const part of parts) await dir.removeEntry(part);
    });
}

export async function stored(locks = navigator.locks, patience = START) {
  const { held = [] } = await locks.query();
  const names = new Set(held.map(({ name }) => name));
  const signal = AbortSignal.timeout(patience);
  for (const name of names)
    if (name.startsWith(STORING) && !names.has(name.slice(STORING.length)))
      await locks
        .request(name, { signal }, () => {})
        .catch(() => {
          throw new Error(
            'another SLICC window is still writing a file of an install that stopped'
          );
        });
}

export function borrow({ life = null, locks = navigator.locks, patience = START } = {}) {
  const workers = new Set();
  return {
    add(port) {
      const worker = borrowed(port, { life, locks, patience });
      workers.add(worker);
      return () => {
        workers.delete(worker);
        return worker.release();
      };
    },
    async store(path, bytes, otherwise) {
      let delays = [];
      for (const worker of workers) {
        const stored = await patiently(() => worker.store(path, bytes), delays);
        if (stored !== GONE) return;
        workers.delete(worker);
        delays = AGAIN;
      }
      await patiently(() => otherwise(path, bytes), delays);
    },
  };
}
