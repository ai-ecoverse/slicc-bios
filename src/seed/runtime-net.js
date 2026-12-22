export const NET_COMMAND = 'slicc-runtime-net';
export const NET_TAG = 'slicc-runtime-net';
export const START_MS = 15000;
export const ADVISORY_HEADERS = [
  'referer',
  'cache-control',
  'pragma',
  'if-modified-since',
  'if-none-match',
];
export const ADVISORY_PREFIXES = ['npm-', 'pacote-', 'sec-fetch-'];
const LOOPBACK = /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function advisory(name) {
  const lower = String(name).toLowerCase();
  return ADVISORY_HEADERS.includes(lower) || ADVISORY_PREFIXES.some((p) => lower.startsWith(p));
}

export function upgraded(url) {
  const parsed = new URL(url);
  const host = parsed.hostname.replace(/\.$/, '');
  if (parsed.protocol !== 'http:' || parsed.port || LOOPBACK.test(host)) return url;
  parsed.protocol = 'https:';
  return parsed.href;
}

const tagsOf = (stamp) => stamp.tags ?? (stamp.tag ? [stamp.tag] : []);

export function guestTransport(transport, guest) {
  const fetch = (request, owner, stamp, caller) =>
    guest(owner, stamp)
      ? transport.fetch(
          {
            ...request,
            url: upgraded(request.url),
            headers: [...(request.headers ?? [])].filter(([name]) => !advisory(name)),
          },
          owner,
          stamp,
          caller
        )
      : transport.fetch(request, owner, stamp, caller);
  return new Proxy(transport, {
    get(target, key) {
      if (key === 'fetch') return fetch;
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export function createRelay({
  client,
  timeout = START_MS,
  random = () => crypto.getRandomValues(new Uint8Array(16)),
}) {
  let running = null;
  let starting = null;

  function closer(kernel) {
    let closed;
    return () => {
      closed ??= Promise.resolve()
        .then(() => kernel.close?.())
        .catch(() => {});
      return closed;
    };
  }

  async function spawn() {
    const token = hex(random());
    const kernel = await client();
    const close = closer(kernel);
    let out = '';
    let said;
    const port = new Promise((resolve, reject) => {
      said = { resolve, reject };
    });
    let proc;
    try {
      proc = await kernel.spawn([NET_COMMAND], {
        stdin: `${token}\n`,
        tag: NET_TAG,
        ...(kernel.users === 'off' ? {} : { user: 'nobody' }),
        onStdout: (bytes) => {
          out += decoder.decode(bytes);
          const at = out.indexOf('\n');
          if (at >= 0) said.resolve(JSON.parse(out.slice(0, at)).port);
        },
      });
    } catch (error) {
      await close();
      throw error;
    }
    const relay = { pid: proc.pid, token, kernel, port: null };
    let stopped = false;
    const gone = () => {
      stopped = true;
      if (running === relay) running = null;
      said.reject(new Error('the runtime network relay stopped'));
      return close();
    };
    void proc.ended.then(gone, gone);
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`the runtime network relay didn't start in ${timeout} ms`)),
        timeout
      );
    });
    try {
      relay.port = await Promise.race([port, late]);
      if (stopped) throw new Error('the runtime network relay stopped');
    } catch (error) {
      await proc.signal('SIGKILL').catch(() => {});
      await close();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    running = relay;
    return relay;
  }

  async function current() {
    if (running) return running;
    starting ??= spawn().finally(() => {
      starting = null;
    });
    return starting;
  }

  async function open() {
    const relay = await current();
    const conn = await relay.kernel.dial({ port: relay.port });
    const writer = conn.writable.getWriter();
    await writer.write(encoder.encode(`${relay.token}\n`));
    writer.releaseLock();
    return conn;
  }

  function guest(owner, stamp) {
    if (owner === undefined || running === null || owner !== running.pid) return false;
    return !stamp || tagsOf(stamp).includes(NET_TAG);
  }

  return { open, guest, pid: () => running?.pid ?? null };
}
