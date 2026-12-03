export const WRITERS = 'slicc-storage-writers';

export const WAITING = 'waiting for another SLICC tab to finish updating seven’s storage';

function request(locks, options, granted) {
  return new Promise((resolve) => {
    locks
      .request(WRITERS, { mode: 'shared', ...options }, (lock) => {
        if (!lock) {
          resolve(null);
          return undefined;
        }
        return new Promise((release) => {
          granted(release);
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
      release?.();
      release = null;
      taken = null;
    },
  };
}

export function sharing(task, locks = globalThis.navigator?.locks) {
  if (typeof locks?.request !== 'function') return task();
  return locks.request(WRITERS, { mode: 'shared' }, () => task());
}
