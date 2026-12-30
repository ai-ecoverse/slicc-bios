export const STOPPED = 'the installer stopped before it was done';

const PATIENCE = 30000;
const BEATS = 6;
const ANSWER = 3000;
const PAUSE = 300;
const ATTEMPTS = 10;

export class Gone extends Error {}

export function askInstaller(connect, { locks = navigator.locks, patience = PATIENCE } = {}) {
  const { port } = connect();
  const calls = new Map();
  const over = new AbortController();
  const { signal } = over;
  let serial = 0;
  let unheard = 0;
  const end = (why) => {
    if (signal.aborted) return;
    over.abort(new Gone(why));
    clearInterval(pulse);
    port.close();
    for (const { reject } of calls.values()) reject(signal.reason);
    calls.clear();
  };
  const pulse = setInterval(() => {
    if (!calls.size) return;
    if (unheard === BEATS) return end(`the installer didn't answer within ${patience / 1000} s`);
    if (!unheard) port.postMessage({ id: ++serial, op: 'alive', args: {} });
    unheard += 1;
  }, patience / BEATS);
  const post = (op, args, progress, ports) =>
    new Promise((resolve, reject) => {
      calls.set(++serial, { resolve, reject, progress });
      port.postMessage({ id: serial, op, args }, ports);
    });
  port.onmessage = ({ data }) => {
    unheard = 0;
    const call = calls.get(data.id);
    if (!call) return;
    if ('progress' in data) return call.progress?.(data.progress);
    calls.delete(data.id);
    if (!('error' in data)) return call.resolve(data.result);
    const { error, name = 'Error', holder = null } = data;
    call.reject(Object.assign(new Error(error), { name, holder }));
  };
  const watch = (life) => {
    if (typeof life !== 'string') return;
    locks.request(life, { mode: 'shared', signal }, () => end(STOPPED)).catch(() => {});
  };
  const answered = post('alive', {}, null, []).then(watch, ({ name, message }) => {
    if (name !== 'TypeError') end(message);
  });
  const ask = async (op, args, progress, ports = []) => {
    await answered;
    signal.throwIfAborted();
    return post(op, args, progress, ports);
  };
  ask.close = () => {
    if (!signal.aborted) port.postMessage({ id: ++serial, op: 'leave', args: {} });
    end(STOPPED);
  };
  ask.leave = async () => {
    if (!signal.aborted) await within(post('leave', {}, null, []), ANSWER);
    ask.close();
  };
  return ask;
}

function within(promise, ms) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, ms, null);
  });
  return Promise.race([promise.catch(() => null), late]).finally(() => clearTimeout(timer));
}

export async function startedAgain(open, { failed = STOPPED, born = null } = {}) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const next = open();
    const hello = await within(next('hello'), ANSWER);
    if (hello && hello.born !== born) return { next, hello };
    next.close();
    await new Promise((resolve) => setTimeout(resolve, PAUSE));
  }
  throw new Gone(failed);
}
