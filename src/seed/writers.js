export const WRITERS = 'slicc-storage-writers';
export const INSTALLER_NAME = 'slicc-installer-2';

export const WAITING = 'waiting for another SLICC tab to finish updating SLICC’s storage';
export const UNSETTLED = 'slicc-bios.unsettled';

function aborted(signal) {
  return new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
}

export function tracker() {
  const pending = new Set();
  let gate = null;
  return {
    async run(task) {
      while (gate) await gate.promise;
      const work = Promise.resolve().then(task);
      const settled = work.then(
        () => undefined,
        () => undefined
      );
      pending.add(settled);
      try {
        return await work;
      } finally {
        pending.delete(settled);
      }
    },
    close() {
      gate ??= Promise.withResolvers();
    },
    open() {
      const was = gate;
      gate = null;
      was?.resolve();
    },
    async settle(signal) {
      for (;;) {
        if (!pending.size) return true;
        if (signal.aborted) return false;
        await Promise.race([Promise.all(pending), aborted(signal)]);
      }
    },
    pending: () => pending.size,
  };
}

export const own = tracker();

export async function untrackedReset(factory = globalThis.indexedDB) {
  try {
    const list = await factory.databases();
    return !Array.isArray(list) || list.some((db) => !db?.name || db.name === UNSETTLED);
  } catch {
    return true;
  }
}

async function markUntracked(factory) {
  return new Promise((resolve, reject) => {
    const request = factory.open(UNSETTLED);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('could not record installer reset uncertainty'));
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
  });
}

export async function resetInstaller(storage, why, send, factory = globalThis.indexedDB) {
  const key = `${UNSETTLED}.${crypto.randomUUID()}`;
  const token = JSON.stringify({ at: Date.now(), why });
  try {
    storage.setItem(key, token);
    if (storage.getItem(key) !== token) throw new Error('reset token was not persisted');
  } catch {
    await markUntracked(factory);
    return send();
  }
  const ended = await send();
  if (ended?.closed === true && ended.unsettled === 0) storage.removeItem(key);
}

function request(locks, options, granted) {
  return new Promise((resolve, reject) => {
    const finished = locks
      .request(WRITERS, { mode: 'shared', ...options }, (lock) => {
        if (!lock) {
          if (options.ifAvailable) resolve(null);
          else reject(new Error('SLICC was not granted its storage-writer lock'));
          return undefined;
        }
        return new Promise((release) => {
          granted(() => {
            release();
            return finished;
          });
          resolve(true);
        });
      })
      .catch(reject);
  });
}

export function writers(locks = globalThis.navigator?.locks) {
  let release = null;
  let taken = null;
  const keep = (done) => {
    release = done;
  };
  return {
    take(waiting = () => {}) {
      if (typeof locks?.request !== 'function') return Promise.resolve(false);
      taken ??= request(locks, { ifAvailable: true }, keep).then((now) => {
        if (now !== null) return now;
        waiting(WAITING);
        return request(locks, {}, keep);
      });
      return taken;
    },
    drop() {
      const dropped = release?.();
      release = null;
      taken = null;
      return dropped;
    },
  };
}

export function sharing(task, locks = globalThis.navigator?.locks) {
  if (typeof locks?.request !== 'function') return task();
  return locks.request(WRITERS, { mode: 'shared' }, () => task());
}

export function asker(load, signal) {
  let request;
  const without = (error) => {
    request = Promise.resolve(null);
    console.warn(`replacing files without asking the open tabs: ${error.message}`);
    return null;
  };
  const ready = () => {
    request ??= Promise.resolve().then(load).catch(without);
    return request;
  };
  const ask = async (path, reason, write) => {
    signal?.throwIfAborted();
    const requestRelease = await ready();
    if (!requestRelease) return write();
    let writing = false;
    try {
      return await requestRelease(path, { reason, signal }, () => {
        writing = true;
        return write();
      });
    } catch (error) {
      if (writing || error?.name === 'AbortError') throw error;
      without(error);
      return write();
    }
  };
  ask.ready = ready;
  return ask;
}
