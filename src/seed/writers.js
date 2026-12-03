export const WRITERS = 'slicc-storage-writers';

export const WAITING = 'waiting for another SLICC tab to finish updating seven’s storage';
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

export function unsettled(storage, why, now = Date.now()) {
  try {
    storage.setItem(UNSETTLED, JSON.stringify({ at: now, why }));
  } catch {}
}

function request(locks, options, granted) {
  return new Promise((resolve) => {
    const finished = locks
      .request(WRITERS, { mode: 'shared', ...options }, (lock) => {
        if (!lock) {
          resolve(null);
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
      .catch(() => resolve(false));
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
