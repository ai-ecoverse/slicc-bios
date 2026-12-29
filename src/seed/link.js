import { bareHost, loopback } from './exits.js';
import { placementReceiver } from './link-placement.js';
import { linkUdp } from './link-udp.js';
import { linkWebSocket } from './link-ws.js';
import { checkRedirect, redirectMode } from './redirects.js';

export const OPEN = 1;
export const OPENED = 2;
export const DATA = 3;
export const END = 4;
export const RESET = 5;
export const CREDIT = 6;
export const WINDOW = 256 * 1024;
export const CHUNK = 64 * 1024;
export const HELLO_MS = 10_000;
export const EARLY = 64;
export const CONNECT_MS = 30_000;
export const CONTROL = 'slicc.link.v1';
export const STREAM = 'slicc.link.v1.stream';
export const SUBNET = '198.18.57';
export const CALLER_GONE = 'ECONNRESET: the caller went away before the stream opened';
export const FIRST = 11;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function frame(type, id, payload = new Uint8Array(0)) {
  const bytes = typeof payload === 'string' ? encoder.encode(payload) : payload;
  const out = new Uint8Array(5 + bytes.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, id);
  out.set(bytes, 5);
  return out;
}

export function parse(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 5 || bytes[0] < OPEN || bytes[0] > CREDIT) return null;
  const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
  return { type: bytes[0], id, payload: bytes.subarray(5) };
}

export const CDP_MIN = '1.47.3';

const semver = (version) =>
  /^(\d+)\.(\d+)\.(\d+)(?:-.*)?$/
    .exec(typeof version === 'string' ? version : '')
    ?.slice(1)
    .map(Number);

export function recentCli(version) {
  if (version === 'dev') return true;
  const have = semver(version);
  if (!have) return false;
  const want = semver(CDP_MIN);
  const at = have.findIndex((part, i) => part !== want[i]);
  return at < 0 || have[at] > want[at];
}

export function sharesBrowsers(peer) {
  return Array.isArray(peer?.caps) && peer.caps.includes('cdp') && recentCli(peer.version);
}

export const CDP_UPDATE = `Update slicc to ${CDP_MIN} or later to share this computer's browsers.`;

export function failure(text) {
  const at = text.indexOf(': ');
  const code = at < 0 ? text : text.slice(0, at);
  return Object.assign(new Error(at < 0 ? text : text.slice(at + 2)), { code });
}

const u32 = (n) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
};

const json = (bytes) => {
  try {
    return bytes.length ? JSON.parse(decoder.decode(bytes)) : {};
  } catch {
    return null;
  }
};

function stream(streams, id, channel, own, post) {
  const state = { opened: false, sentEnd: false, gotEnd: false, unacked: 0, held: 0 };
  const chunks = [];
  const waiting = new Set();
  let error = null;
  let info = null;
  let opened = null;
  let answer;
  const answered = new Promise((resolve, reject) => {
    answer = { resolve, reject };
  });
  answered.catch(() => {});
  let finish;
  const settled = new Promise((resolve) => {
    finish = resolve;
  });
  const wake = () => {
    for (const resume of [...waiting]) resume();
  };
  const wait = () =>
    new Promise((resolve) => {
      const resume = () => {
        waiting.delete(resume);
        resolve();
      };
      waiting.add(resume);
    });
  const send = (type, payload) => {
    if (channel.readyState === 'open') post(channel, frame(type, id, payload));
  };
  const done = () => {
    streams.delete(id);
    if (own) channel.close();
    finish(error);
  };
  const fail = (reason) => {
    error = reason;
    answer.reject(reason);
    wake();
    done();
  };
  const violate = () => {
    send(RESET, 'EPROTO');
    fail(failure('EPROTO: the node broke the link protocol'));
  };
  const over = () => {
    if (state.sentEnd && state.gotEnd) done();
  };
  const handlers = {
    [OPENED]: (payload) => {
      if (state.opened) return violate();
      state.opened = true;
      opened = payload.slice();
      info = json(payload) ?? {};
      answer.resolve(api);
    },
    [DATA]: (payload) => {
      if (!state.opened || state.gotEnd || payload.length === 0) return violate();
      if (state.held + payload.length > WINDOW) return violate();
      state.held += payload.length;
      chunks.push(payload.slice());
      wake();
    },
    [END]: () => {
      if (!state.opened || state.gotEnd) return violate();
      state.gotEnd = true;
      wake();
      over();
    },
    [RESET]: (payload) => fail(failure(decoder.decode(payload) || 'ECONNRESET')),
    [CREDIT]: (payload) => {
      const n =
        payload.length === 4 ? new DataView(payload.buffer, payload.byteOffset).getUint32(0) : 0;
      if (n < 1 || n > state.unacked) return violate();
      state.unacked -= n;
      wake();
    },
  };
  const api = {
    id,
    channel,
    get info() {
      return info;
    },
    get opened() {
      return opened;
    },
    answered,
    settled,
    get room() {
      return WINDOW - state.unacked;
    },
    receive: (type, payload) => handlers[type](payload),
    fail,
    accepted(info = {}) {
      if (!streams.has(id)) return;
      state.opened = true;
      send(OPENED, JSON.stringify(info));
    },
    async read() {
      while (!chunks.length && !error && !state.gotEnd) await wait();
      if (chunks.length) {
        const chunk = chunks.shift();
        state.held -= chunk.length;
        send(CREDIT, u32(chunk.length));
        return chunk;
      }
      if (error) throw error;
      return null;
    },
    async write(bytes) {
      for (let at = 0; at < bytes.length; ) {
        if (error) throw error;
        if (state.sentEnd) throw failure('EPIPE: the stream was closed for writing');
        const room = WINDOW - state.unacked;
        if (room <= 0) {
          await wait();
          continue;
        }
        const piece = bytes.subarray(at, at + Math.min(CHUNK, room));
        state.unacked += piece.length;
        send(DATA, piece);
        at += piece.length;
      }
      return bytes.length;
    },
    closeWrite() {
      if (error || state.sentEnd) return;
      state.sentEnd = true;
      send(END);
      wake();
      over();
    },
    close() {
      api.reset('ECONNRESET');
    },
    reset(code) {
      if (!streams.has(id)) return;
      send(RESET, code);
      fail(failure(code.includes(':') ? code : `${code}: closed`));
    },
  };
  return api;
}

export async function pipe(stream, socket) {
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const abort = () => {
    stream.close();
    reader.cancel().catch(() => {});
  };
  const outbound = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return stream.closeWrite();
      await stream.write(value);
    }
  })().catch(abort);
  const inbound = (async () => {
    for (let chunk = await stream.read(); chunk; chunk = await stream.read())
      await writer.write(chunk);
    await writer.close();
  })().catch(abort);
  await Promise.all([outbound, inbound]);
  socket.close();
}

function openGates(fail) {
  const unopened = new WeakMap();
  const opens = new WeakMap();
  const flush = (channel) => {
    const queue = unopened.get(channel) ?? [];
    unopened.delete(channel);
    try {
      for (const data of queue) channel.send(data);
    } catch (error) {
      fail(`a send on ${channel.label} failed once it opened: ${error.message}`);
    }
  };
  return {
    post(channel, data) {
      const queue = unopened.get(channel);
      if (queue) queue.push(data);
      else channel.send(data);
    },
    watch(channel) {
      unopened.set(channel, []);
      const open = new Promise((resolve, reject) => {
        channel.addEventListener(
          'open',
          () => {
            flush(channel);
            resolve(channel);
          },
          { once: true }
        );
        channel.addEventListener(
          'close',
          () => {
            unopened.delete(channel);
            reject(failure('ECONNRESET: the channel closed'));
          },
          { once: true }
        );
      });
      open.catch(() => {});
      opens.set(channel, open);
    },
    opened: (channel) => opens.get(channel),
  };
}

export function createSession({
  control,
  createChannel,
  hello,
  timers = globalThis,
  onClose,
  accept,
  role = 'page',
}) {
  const other = role === 'page' ? 'node' : 'page';
  const parity = role === 'page' ? 1 : 0;
  const streams = new Map();
  const peerIds = new Set();
  const channels = new Set();
  const gates = openGates((reason) => close(reason));
  const post = gates.post;
  const early = [];
  let held = 0;
  let next = 2 - parity;
  let peer = null;
  let closed = null;
  let timer = null;
  let settle;
  const ready = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  ready.catch(() => {});

  function close(reason) {
    if (closed) return;
    closed = reason;
    timers.clearTimeout(timer);
    settle.reject(failure(`ECONNRESET: ${reason}`));
    for (const stream of [...streams.values()]) stream.fail(failure(`ECONNRESET: ${reason}`));
    for (const channel of [...channels]) channel.close();
    onClose?.(reason);
  }

  function incoming(channel, id, payload) {
    if (id % 2 === parity || peerIds.has(id)) return close('an OPEN with a bad stream id');
    peerIds.add(id);
    const meta = json(payload);
    if (typeof meta?.kind !== 'string') return post(channel, frame(RESET, id, 'EPROTO'));
    if (!accept) return post(channel, frame(RESET, id, 'EOPNOTSUPP'));
    const s = stream(streams, id, channel, false, post);
    streams.set(id, s);
    Promise.resolve()
      .then(() => (closed ? Promise.reject(failure(`ECONNRESET: ${closed}`)) : accept(meta)))
      .then(
        (socket) => {
          if (closed) return socket?.close?.();
          if (typeof socket?.handle === 'function') return socket.handle(s);
          if (!streams.has(id)) return socket?.close();
          s.accepted();
          if (!socket) return s.closeWrite();
          return pipe(s, socket);
        },
        (error) => {
          streams.delete(id);
          if (channel.readyState === 'open') post(channel, frame(RESET, id, error.code ?? 'EIO'));
        }
      );
  }

  function heard(channel, data) {
    if (channel !== control || peer) return close('a text message after HELLO');
    const parsed = json(encoder.encode(data));
    if (parsed?.role !== other) return close('a malformed HELLO');
    peer = parsed;
    timers.clearTimeout(timer);
    if (role === 'node' && !say()) return;
    settle.resolve(peer);
    for (const [from, bytes] of early.splice(0)) if (channels.has(from)) framed(from, bytes);
  }

  function hold(channel, data) {
    if (channel === control) return close('a frame before HELLO');
    if (early.length >= EARLY) return close('too many frames before HELLO');
    held += data.byteLength;
    if (held > WINDOW) return close('too many bytes before HELLO');
    early.push([channel, data]);
  }

  function receive(channel, data) {
    if (closed) return;
    if (typeof data === 'string') return heard(channel, data);
    if (peer) return framed(channel, data);
    hold(channel, data);
  }

  function framed(channel, data) {
    if (closed) return;
    const parsed = parse(data);
    if (!parsed || parsed.id === 0) return close('a malformed frame');
    const { type, id, payload } = parsed;
    if (type === OPEN) return incoming(channel, id, payload);
    const receiver = streams.get(id);
    if (receiver?.channel === channel) receiver.receive(type, payload);
  }

  function say() {
    try {
      post(control, JSON.stringify({ v: 1, role, ...hello() }));
      return true;
    } catch (error) {
      close(`the HELLO could not be sent: ${error.message}`);
      return false;
    }
  }

  function greet() {
    if (closed) return;
    if (role === 'page' && !say()) return;
    if (!peer)
      timer = timers.setTimeout(() => close(`no HELLO from the ${other} within 10 s`), HELLO_MS);
  }

  function adopt(channel) {
    channels.add(channel);
    gates.watch(channel);
    channel.binaryType = 'arraybuffer';
    channel.addEventListener('message', (event) => receive(channel, event.data));
    channel.addEventListener('close', () => {
      channels.delete(channel);
      if (channel === control) return close('the control channel closed');
      for (const s of [...streams.values()]) {
        if (s.channel === channel) s.fail(failure('ECONNRESET: the stream channel closed'));
      }
    });
    return channel;
  }

  adopt(control);
  gates.opened(control).then(greet, () => {});

  return {
    ready,
    adopt,
    close,
    peer: () => peer,
    closed: () => closed,
    caps: () => (Array.isArray(peer?.caps) ? peer.caps : []),
    async open(meta, { shared = false, signal, sent } = {}) {
      await ready;
      const id = next;
      next += 2;
      const channel = shared ? control : adopt(createChannel(STREAM));
      if (!shared) await gates.opened(channel);
      if (closed) throw failure(`ECONNRESET: ${closed}`);
      if (signal?.aborted) {
        if (!shared) channel.close();
        throw failure(CALLER_GONE);
      }
      const s = stream(streams, id, channel, !shared, post);
      streams.set(id, s);
      post(channel, frame(OPEN, id, JSON.stringify(meta)));
      sent?.();
      return s.answered;
    },
  };
}

export function bufferedReader(stream) {
  let buffer = new Uint8Array(0);
  const fill = async (n) => {
    while (buffer.length < n) {
      const chunk = await stream.read();
      if (chunk === null) throw failure('EPROTO: the response ended early');
      const merged = new Uint8Array(buffer.length + chunk.length);
      merged.set(buffer);
      merged.set(chunk, buffer.length);
      buffer = merged;
    }
  };
  return {
    async take(n) {
      await fill(n);
      const out = buffer.slice(0, n);
      buffer = buffer.subarray(n);
      return out;
    },
    async next() {
      if (buffer.length) {
        const out = buffer;
        buffer = new Uint8Array(0);
        return out;
      }
      return stream.read();
    },
  };
}

function bodySource(body) {
  if (body == null) return { next: async () => ({ done: true }), stop() {} };
  const stream =
    typeof body.getReader === 'function'
      ? body
      : body[Symbol.asyncIterator]
        ? null
        : new Response(body).body;
  if (stream) {
    const reader = stream.getReader();
    return { next: () => reader.read(), stop: () => reader.cancel().catch(() => {}) };
  }
  const it = body[Symbol.asyncIterator]();
  return {
    next: () => it.next(),
    stop: () => Promise.resolve(it.return?.()).catch(() => {}),
  };
}

const mapped = (error) =>
  error.code === 'ENOTFOUND' ? Object.assign(error, { code: 'EHOSTUNREACH' }) : error;

const DEVICE_ID = /^[A-Za-z0-9._:-]+$/;

function encodedResponse(request, response) {
  return (
    request.credentialed === true &&
    request.method !== 'HEAD' &&
    response.status >= 200 &&
    ![204, 205, 304].includes(response.status) &&
    response.headers.some(
      ([name, value]) =>
        name.toLowerCase() === 'content-encoding' && value.trim().toLowerCase() !== 'identity'
    )
  );
}

async function linkHttp(session, mine, request) {
  const mode = redirectMode(request);
  const credentialed = request.credentialed === true;
  if (credentialed && !session.caps().includes('credentialed'))
    throw Object.assign(new TypeError('the selected exit cannot carry this request'), {
      status: 502,
      code: 'EACCES',
    });
  const { signal } = request;
  signal?.throwIfAborted();
  const url = new URL(request.url);
  if (mine(url.hostname)) url.hostname = '127.0.0.1';
  const s = await session.open({
    kind: 'http',
    ...(credentialed ? { credentialed: true } : {}),
  });
  const cancel = async () => s.close();
  signal?.addEventListener('abort', cancel, { once: true });
  const source = bodySource(request.bodyStream ?? request.body);
  let halt;
  const halted = new Promise((resolve) => {
    halt = () => resolve({ done: true });
  });
  const stop = () => {
    halt();
    source.stop();
    s.closeWrite();
  };
  const reader = bufferedReader(s);
  let answer;
  try {
    signal?.throwIfAborted();
    const head = encoder.encode(
      JSON.stringify({ url: url.href, method: request.method, headers: request.headers })
    );
    await s.write(u32(head.length));
    await s.write(head);
    const sending = (async () => {
      for (;;) {
        const { done, value } = await Promise.race([source.next(), halted]);
        if (done) return s.closeWrite();
        await s.write(value);
      }
    })();
    const answering = (async () => {
      const size = new DataView((await reader.take(4)).buffer).getUint32(0);
      return json(await reader.take(size));
    })();
    sending.catch(() => {});
    answering.catch(() => {});
    answer = await Promise.race([answering, sending.then(() => answering)]);
    stop();
  } catch (error) {
    s.close();
    stop();
    throw signal?.aborted ? signal.reason : error;
  }
  if (!answer) {
    s.close();
    throw failure('EPROTO: a malformed response head');
  }
  const response = {
    status: answer.status,
    statusText: answer.statusText ?? '',
    headers: answer.headers ?? [],
    ...(typeof answer.url === 'string'
      ? { url: answer.url === url.href ? request.url : answer.url }
      : {}),
    ...(answer.redirected === true ? { redirected: true } : {}),
    cancel,
    body: {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          const value = await reader.next();
          return value === null ? { value: undefined, done: true } : { value, done: false };
        },
        return: async () => {
          await cancel();
          return { value: undefined, done: true };
        },
      }),
    },
  };
  if (encodedResponse(request, response)) {
    await cancel();
    throw Object.assign(new TypeError('the selected exit returned an encoded body'), {
      status: 502,
      code: 'EACCES',
    });
  }
  return checkRedirect({ ...request, redirect: mode }, response);
}

const CREDENTIALED_BODY_MAX = 64 * 1024 * 1024;

const linkRefusal = (message) =>
  Object.assign(new TypeError(message), { status: 502, code: 'EACCES' });

function credentialedSender(session, mine) {
  const peer = session.peer();
  const caps = session.caps();
  if (!peer || !caps.includes('http') || !caps.includes('credentialed')) return null;
  const active = () => session.peer() === peer && !session.closed();
  return {
    active,
    traits: {
      manualRedirects: true,
      encodedBodies: false,
      maxRequestBody: CREDENTIALED_BODY_MAX,
      streamingBodies: true,
    },
    fetch: async (request) => {
      if (!active()) throw linkRefusal('the selected exit changed');
      const url = new URL(request.url);
      if (url.protocol !== 'https:' || url.port !== '' || mine(url.hostname))
        throw linkRefusal('a linked device carries credentials only to https on port 443');
      return linkHttp(session, mine, { ...request, credentialed: true, redirect: 'manual' });
    },
  };
}

export function linkExit(
  session,
  { id, device = () => null, address, label, browsers = () => [], automatic = false }
) {
  const name = () => `${label()}.slicc.internal`;
  const mine = (host) => {
    const bare = bareHost(host).replace(/\.$/, '');
    return bare === address() || bare === name();
  };
  const hello = () => session.peer();
  const exit = {
    id,
    kind: 'link',
    redirectPolicy: true,
    get credentialed() {
      return credentialedSender(session, mine);
    },
    ownHost: mine,
    exitName: () => {
      const named = device();
      return typeof named === 'string' && DEVICE_ID.test(named) ? `device:${named}` : null;
    },
    chosenOnly: true,
    automatic,
    hostLoopback: () => automatic && session.caps().includes('http'),
    caps: () => session.caps(),
    name,
    active: () => Boolean(hello()) && !session.closed(),
    offersDefault: () => Boolean(hello()?.routes?.exit) && session.caps().includes('net'),
    claims: mine,
    prefixes: () => [`${address()}/32`],
    knows: (query) => (query.replace(/\.$/, '').toLowerCase() === name() ? [address()] : null),
    async resolve(query, family) {
      if (!session.caps().includes('net')) return [];
      const s = await session.open({ kind: 'resolve', name: query, family }, { shared: true });
      s.closeWrite();
      const addresses = Array.isArray(s.info.addresses) ? s.info.addresses : [];
      return addresses.length ? { addresses, ttl: s.info.ttl ?? 30 } : [];
    },
    async dial({ host, port }) {
      const local = mine(host);
      if (local && port === 22 && !session.caps().includes('ssh')) {
        throw failure(`ECONNREFUSED: ${label()} offers no ssh`);
      }
      const meta = !local
        ? { kind: 'tcp', host: bareHost(host), port }
        : port === 22
          ? { kind: 'ssh' }
          : { kind: 'tcp', host: '127.0.0.1', port };
      const s = await session.open(meta).catch((error) => Promise.reject(mapped(error)));
      return {
        localAddr: s.info.localAddr ?? '',
        remoteAddr: s.info.remoteAddr ?? `${host}:${port}`,
        read: () => s.read(),
        write: (bytes) => s.write(bytes),
        closeWrite: () => s.closeWrite(),
        close: () => s.close(),
      };
    },
    browsers: () => (sharesBrowsers(session.peer()) ? browsers() : []),
    async cdp(browser, placement = false) {
      if (!sharesBrowsers(session.peer()))
        throw failure(
          `EACCES: ${label()} runs a slicc older than ${CDP_MIN}; update it to share its browsers`
        );
      const s = await session.open({
        kind: 'cdp',
        browser,
        ...(placement ? { placement: 1 } : {}),
      });
      return cdpConnection(s, placement);
    },
    async websocket(request) {
      if (!session.caps().includes('ws'))
        throw Object.assign(new Error(`${label()} carries no WebSockets; update its slicc CLI`), {
          status: 502,
        });
      const url = new URL(request.url);
      if (mine(url.hostname)) url.hostname = '127.0.0.1';
      return linkWebSocket(session, { ...request, url: url.href }, bufferedReader).catch((error) =>
        Promise.reject(Object.assign(mapped(error), { status: 502 }))
      );
    },
    async udp({ family, signal }) {
      if (!session.caps().includes('udp'))
        throw failure(`ENETUNREACH: ${label()} carries no UDP; update its slicc CLI`);
      return linkUdp(
        session,
        {
          family,
          signal,
          remote: (host) => (family === 4 && mine(host) ? '127.0.0.1' : host),
          local: (host) => (family === 4 && loopback(host) ? address() : host),
        },
        bufferedReader
      ).catch((error) => Promise.reject(mapped(error)));
    },
    fetch: (request) => linkHttp(session, mine, request),
  };
  return exit;
}

export function dnsLabel(hint, taken) {
  const base =
    String(hint ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'node';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export const LABELS = 'slicc-os.link-labels';
export const SOURCES = 'slicc-os.link-sources';
export const LABELS_KEPT = 64;

export function labelStore(storage = null) {
  const load = (key) => {
    try {
      const read = JSON.parse(storage?.getItem(key) ?? '[]');
      return Array.isArray(read)
        ? read.filter((entry) => Array.isArray(entry) && entry.length === 2)
        : [];
    } catch {
      return [];
    }
  };
  const lists = { [LABELS]: load(LABELS), [SOURCES]: load(SOURCES) };
  const get = (key, who) => lists[key].find(([k]) => k === who)?.[1];
  const put = (key, who, value) => {
    lists[key] = [...lists[key].filter(([k]) => k !== who), [who, value]].slice(-LABELS_KEPT);
    try {
      storage?.setItem(key, JSON.stringify(lists[key]));
    } catch {}
  };
  const wanted = (identity, hint) => {
    const base = dnsLabel(hint, new Set());
    const kept = get(LABELS, identity);
    const fits =
      typeof kept === 'string' &&
      (kept === base || (kept.startsWith(`${base}-`) && /^\d+$/.test(kept.slice(base.length + 1))));
    return fits ? kept : base;
  };
  return {
    wanted,
    pick(identity, hint, taken) {
      const want = wanted(identity, hint);
      const label = taken.has(want) ? dnsLabel(hint, taken) : want;
      put(LABELS, identity, label);
      return label;
    },
    keep: (identity, label) => put(LABELS, identity, label),
    bind: (source, identity) => put(SOURCES, source, identity),
    bound: (source) => get(SOURCES, source),
  };
}

export function offerLink({ pc, send, hello, timers, onClose, accept }) {
  const control = pc.createDataChannel(CONTROL, { ordered: true });
  const session = createSession({
    control,
    createChannel: (label) => pc.createDataChannel(label, { ordered: true }),
    hello,
    timers,
    accept,
    onClose: (reason) => {
      pc.close();
      onClose?.(reason);
    },
  });
  const early = [];
  const pending = [];
  let offered = false;
  let described = false;
  pc.addEventListener('datachannel', (event) => session.adopt(event.channel));
  pc.addEventListener('icecandidate', (event) => {
    const message = {
      t: 'candidate',
      candidate: event.candidate ? event.candidate.toJSON() : null,
    };
    if (offered) send(message);
    else pending.push(message);
  });
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'failed') session.close('the connection failed');
  });
  const clock = timers ?? globalThis;
  const expiry = clock.setTimeout(() => {
    if (!session.peer() && !session.closed()) session.close('no link within 30 s');
  }, CONNECT_MS);
  const settled = () => clock.clearTimeout(expiry);
  session.ready.then(settled, settled);
  const started = (async () => {
    await pc.setLocalDescription(await pc.createOffer());
    send({ t: 'offer', sdp: pc.localDescription.sdp });
    offered = true;
    for (const message of pending.splice(0)) send(message);
  })();
  return {
    session,
    started,
    async receive(message) {
      if (message.t === 'answer') {
        await pc.setRemoteDescription({ type: 'answer', sdp: message.sdp });
        described = true;
        for (const candidate of early.splice(0)) await pc.addIceCandidate(candidate);
      } else if (message.t === 'candidate' && message.candidate) {
        if (described) await pc.addIceCandidate(message.candidate);
        else early.push(message.candidate);
      } else if (message.t === 'bye') {
        session.close(message.reason ?? 'the node said bye');
      }
    },
  };
}

export function answerLink({ pc, send, hello, timers, onClose, accept }) {
  let session = null;
  let settle;
  const linked = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  linked.catch(() => undefined);
  const early = [];
  const pending = [];
  let offered = false;
  let described = false;
  let answered = false;
  let ended = null;
  const finish = (reason) => {
    if (ended) return;
    ended = reason;
    settle.reject(failure(`ECONNRESET: ${reason}`));
    pc.close();
    onClose?.(reason);
  };
  const close = (reason) => (session ? session.close(reason) : finish(reason));
  pc.addEventListener('datachannel', ({ channel }) => {
    if (session) return session.adopt(channel);
    if (channel.label !== CONTROL) return channel.close();
    session = createSession({
      control: channel,
      createChannel: (label) => pc.createDataChannel(label, { ordered: true }),
      hello,
      timers,
      accept,
      role: 'node',
      onClose: finish,
    });
    settle.resolve(session);
  });
  pc.addEventListener('icecandidate', ({ candidate }) => {
    if (!candidate) return;
    const message = { t: 'candidate', candidate: candidate.toJSON() };
    if (answered) send(message);
    else pending.push(message);
  });
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'failed') close('the connection failed');
  });
  return {
    linked,
    close,
    closed: () => ended,
    remote: () => pc.remoteDescription.sdp,
    async receive(message) {
      if (message.t === 'offer') {
        if (offered) return;
        offered = true;
        await pc.setRemoteDescription({ type: 'offer', sdp: message.sdp });
        described = true;
        await pc.setLocalDescription(await pc.createAnswer());
        for (const candidate of early.splice(0)) await pc.addIceCandidate(candidate);
        await send({ t: 'answer', sdp: pc.localDescription.sdp });
        answered = true;
        for (const queued of pending.splice(0)) send(queued);
      } else if (message.t === 'candidate' && message.candidate) {
        if (described) await pc.addIceCandidate(message.candidate);
        else early.push(message.candidate);
      }
    },
  };
}

const RANK = { connected: 2, offline: 1 };

const row = (link, describe) => ({ ...device(link), ...(link.peer ? describe(link) : {}) });

export function mergeDevices(entries) {
  const byId = new Map();
  for (const entry of entries) {
    const seen = byId.get(entry.id);
    if (!seen) {
      byId.set(entry.id, entry);
      continue;
    }
    const up = (item) => RANK[item.state] ?? 0;
    const first =
      up(seen) !== up(entry) ? up(seen) > up(entry) : seen.offers.length >= entry.offers.length;
    const [main, other] = first ? [seen, entry] : [entry, seen];
    const prompting = main.controlling === 'prompt' || other.controlling === 'prompt';
    const controlling = prompting ? 'prompt' : (main.controlling ?? other.controlling);
    byId.set(entry.id, { ...main, ...(controlling ? { controlling } : {}) });
  }
  return [...byId.values()];
}

function localFolder(live, name) {
  const here = live.filter((entry) => entry.link.mode === 'local' && entry.mount.name === name);
  return here.length === 1 ? here[0] : undefined;
}

function linkedFolder(live, source, owner) {
  const name = source.slice(source.indexOf('/') + 1);
  const mine = live.find((entry) => entry.link.identity === owner && entry.mount.name === name);
  if (mine) return mine;
  if (!source.includes('/')) return localFolder(live, source);
  const here = live.find((entry) => entry.source === source);
  if (!here || !owner) return here;
  const rivals = live.filter(
    (entry) => entry.mount.name === name && entry.link.base === here.link.base
  );
  return rivals.length > 1 ? undefined : here;
}

function greeting(link, { name, kernel, agent, sevens, cdpIn }) {
  const { mode } = link;
  if (link.kind === 'seven') return { name, mode, ...sevens.hello(link) };
  return {
    name,
    mode,
    caps: [
      ...(kernel && mode === 'local' ? ['kernel-in'] : []),
      'browsers',
      'mounts',
      ...(agent?.allowed(link) ? ['agent'] : []),
      ...(cdpIn ? ['cdp-in'] : []),
    ],
  };
}

function acceptOpen(link, meta, { seven, sevens, agent, kernel, cdpIn, changed }) {
  if (meta.kind === 'cdp' && cdpIn) return cdpIn.accept(link, meta);
  if (seven) return sevens.accept(link, meta);
  if (meta.kind === 'agent') {
    if (!agent?.allowed(link)) {
      const text = agent?.refusal?.(link);
      return text ? { handle: (s) => s.reset(text) } : Promise.reject(failure('EACCES'));
    }
    return { handle: (s) => agent.handle(link, meta, s) };
  }
  if (meta.kind === 'mounts') {
    link.mounts = mountList(meta.mounts);
    for (const folder of link.folders)
      if (!link.mounts.some((mount) => mount.name === folder.name && folder.keeps(mount)))
        folder.retire();
    changed();
    return null;
  }
  if (meta.kind !== 'browsers') {
    if (meta.kind === 'kernel' && link.mode !== 'local') return Promise.reject(failure('EACCES'));
    return kernel ? kernelIn(kernel, meta) : Promise.reject(failure('EOPNOTSUPP'));
  }
  link.browsers = sharedBrowsers(link.offer.session.peer(), meta.browsers);
  changed();
  return null;
}

function reclaim(links, labels, onLink, label, key) {
  const live = [...links.values()];
  if (!label || links.has(key) || live.some((item) => item.label === label)) return;
  const heir = live
    .filter((item) => item.peer && item.wanted === label && item.label !== label)
    .at(-1);
  if (heir?.served.length) return;
  if (!heir) return;
  heir.label = label;
  labels.keep(heir.identity, heir.label);
  onLink(heir, heir.peer);
}

const takenLabels = (links, self) =>
  new Set(
    [...links.values()]
      .filter((link) => link !== self)
      .map((link) => link.label ?? link.held)
      .filter(Boolean)
  );

function nameLink(link, peer, node, { links, labels, onLink, router }) {
  if (Array.isArray(peer.caps) && peer.caps.length) {
    const hint = peer.host ?? peer.name;
    link.identity = `${link.id ?? link.key}|${node ?? ''}`;
    link.base = dnsLabel(hint, new Set());
    link.wanted = labels.wanted(link.identity, hint);
    link.label = labels.pick(link.identity, hint, takenLabels(links, link));
    router.add(link.exit);
  }
  const { held } = link;
  link.held = null;
  if (held !== link.label) reclaim(links, labels, onLink, held);
}

export function createLinks({
  router,
  makePeer,
  onLink = () => {},
  timers,
  name = 'SLICC',
  kernel = null,
  serveFs = null,
  agent = null,
  sevens = null,
  cdpIn = null,
  describe = () => ({}),
  labels = labelStore(),
}) {
  const links = new Map();
  let serial = 0;
  const free = (wanted) => {
    const used = new Set([...links.values()].map((link) => link.address));
    if (wanted?.startsWith(`${SUBNET}.`) && !used.has(wanted)) return wanted;
    for (let n = FIRST; n < 255; n += 1) if (!used.has(`${SUBNET}.${n}`)) return `${SUBNET}.${n}`;
    throw failure('ENOSPC: no free link address');
  };
  const local = new Map();
  const listeners = new Set();
  const supersede = (link) => {
    if (!link.id || !link.peer) return;
    const node = typeof link.peer.node === 'string' ? link.peer.node : null;
    for (const [other, item] of [...links]) {
      const same = other !== link.key && item.id === link.id;
      if (same && (node === null || item.peer?.node === node)) manager.drop(other, 'reconnected');
    }
  };
  const changed = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        let message = 'a subscriber failed without a message';
        try {
          const read = error?.message;
          if (typeof read === 'string') message = read;
        } catch {}
        try {
          console.warn(`links: ${message}`);
        } catch {}
      }
    }
  };
  const manager = {
    links,
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    changed,
    devices: () => mergeDevices([...links.values()].map((link) => row(link, describe))),
    mounts: () =>
      [...links.values()].flatMap((link) =>
        link.peer && link.offer.session.caps().includes('fs')
          ? link.mounts.map((mount) => ({ source: `${link.label}/${mount.name}`, link, mount }))
          : []
      ),
    claims: (source) =>
      manager.mounts().some((entry) => entry.source === source) ||
      Boolean(labels.bound(source)) ||
      (!source.includes('/') && Boolean(localFolder(manager.mounts(), source))),
    async fsGrant(source, { readonly }) {
      const found = linkedFolder(manager.mounts(), source, labels.bound(source));
      if (!found || !serveFs) throw failure(`ENOENT: no linked folder ${source}`);
      const { link, mount } = found;
      labels.bind(source, link.identity);
      const token = `${link.id ?? link.key}#${link.serial}`;
      const { port1, port2 } = new MessageChannel();
      const transport = linkFs(link.offer.session, {
        mount,
        readonly: readonly || mount.readonly,
        token,
      });
      link.folders.push(transport);
      link.served.push(serveFs(port2, transport));
      return { port: port1, token, capabilities: transport.capabilities };
    },
    start({ key, send, mode, kind = 'cli', iceServers, address, certificates }) {
      const old = links.get(key);
      if (old) old.replaced = true;
      manager.drop(key, 'replaced');
      serial += 1;
      const seven = kind === 'seven';
      const link = {
        key,
        mode,
        kind,
        address: free(address),
        label: null,
        held: old ? (old.label ?? old.held) : null,
        peer: null,
        serial,
        served: [],
        folders: [],
      };
      const pc = makePeer(certificates ? { iceServers, certificates } : { iceServers });
      link.pc = pc;
      link.offer = offerLink({
        pc,
        send,
        hello: () => greeting(link, { name, kernel, agent, sevens, cdpIn }),
        accept: (meta) => acceptOpen(link, meta, { seven, sevens, agent, kernel, cdpIn, changed }),
        timers,
        onClose: () => {
          if (links.get(key) === link) links.delete(key);
          router.remove(link.exit);
          for (const stop of link.served.splice(0)) stop();
          if (!link.replaced) reclaim(links, labels, onLink, link.label ?? link.held, key);
          changed();
        },
      });
      link.exit = linkExit(link.offer.session, {
        id: `link:${key}`,
        device: () => link.id ?? key,
        address: () => link.address,
        label: () => link.label,
        browsers: () => link.browsers,
        automatic: mode === 'local',
      });
      links.set(key, link);
      link.offer.session.ready.then(
        (peer) => {
          if (seven !== (peer.kind === 'seven')) {
            manager.drop(key, 'a HELLO that does not match the runtime');
            return;
          }
          const node = typeof peer.node === 'string' ? peer.node : null;
          for (const [other, item] of [...links]) {
            const same = other !== key && link.id && item.id === link.id;
            if (same && (node === null || item.peer?.node === node))
              manager.drop(other, 'reconnected');
          }
          link.peer = peer;
          link.browsers = sharedBrowsers(peer, peer.browsers);
          link.mounts = mountList(peer.mounts);
          if (!seven) nameLink(link, peer, node, { links, labels, onLink, router });
          onLink(link, peer);
          changed();
        },
        () => {}
      );
      changed();
      return link;
    },
    identify(key, id, wanted) {
      const link = links.get(key);
      supersede(Object.assign(link, { id }));
      agent?.identified?.(link);
      link.exit.id = `link:${id}`;
      if (wanted && free(wanted) === wanted) link.address = wanted;
      router.sync();
      changed();
    },
    drop(key, reason) {
      const link = links.get(key);
      if (!link) return;
      links.delete(key);
      link.offer.session.close(reason);
    },
    receiveLocal(text, sendLocal) {
      const message = typeof text === 'string' ? JSON.parse(text) : text;
      if (message.t === 'hello') {
        const { nonce } = message;
        const key =
          typeof message.node === 'string' && message.node ? `local:${message.node}` : 'local';
        for (const [old, owner] of local) if (owner === key) local.delete(old);
        local.set(nonce, key);
        manager.start({
          key,
          mode: 'local',
          send: (out) => {
            if (local.get(nonce) === key) sendLocal(JSON.stringify({ ...out, nonce }));
          },
        });
        return;
      }
      const key = local.get(message.nonce);
      if (key) void links.get(key)?.offer.receive(message);
    },
  };
  return manager;
}

export const FACADE_PORT = 9222;
export const SHARED_READ = 64 * 1024;

export const plainName = (name) =>
  typeof name === 'string' && /^[A-Za-z0-9._-]+$/.test(name) && name !== '.' && name !== '..';

export function mountList(list) {
  return (Array.isArray(list) ? list : [])
    .filter((mount) => plainName(mount?.name))
    .map(({ name, readonly, capabilities }) => ({
      name,
      readonly: readonly === true,
      capabilities: capabilities && typeof capabilities === 'object' ? capabilities : {},
    }));
}

const notConnected = (error) =>
  error.code === 'ECONNRESET' ? Object.assign(error, { code: 'ENOTCONN' }) : error;

async function drain(stream) {
  const chunks = [];
  for (let chunk = await stream.read(); chunk; chunk = await stream.read()) chunks.push(chunk);
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const DIRECTORY_KEYS = 4096;
const DIRECTORY_KEY_MAX = 1024;

const CHECKED = { checkedMkdir: 'mkdir', checkedCreate: 'create' };

const checkedNames = (capabilities) =>
  Object.keys(CHECKED).filter((name) => capabilities[name] === true);

function grantCapabilities(capabilities) {
  const { checkedMkdir: _, checkedCreate: __, ...rest } = capabilities;
  return {
    ...rest,
    ...Object.fromEntries(checkedNames(capabilities).map((name) => [name, true])),
  };
}

const CREATE_FIELDS = new Set([
  'path',
  'write',
  'create',
  'exclusive',
  'truncate',
  'owner',
  'parent',
  'mode',
  'nofollow',
]);

const MODE_MAX = 0o7777;

const createMode = (mode) =>
  mode === undefined || (Number.isInteger(mode) && mode >= 0 && mode <= MODE_MAX);

const checkedCreate = (body) =>
  body.write === true &&
  body.create === true &&
  body.exclusive === true &&
  body.truncate === false &&
  Object.keys(body).every((field) => CREATE_FIELDS.has(field));

function checkOf(op, body) {
  if (op === 'mkdir') return 'checkedMkdir';
  const creates = op === 'open' && (body.parent !== undefined || (body.create && body.exclusive));
  return creates ? 'checkedCreate' : null;
}

const parentPath = (path) => path.slice(0, Math.max(path.lastIndexOf('/'), 0));

const pathComponent = (name) =>
  typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !/[/\0]/.test(name);

const childPath = (dir, name) =>
  typeof dir === 'string' && pathComponent(name) ? (dir ? `${dir}/${name}` : name) : null;

function unkeyed(attr) {
  if (!attr || typeof attr !== 'object' || !('directoryKey' in attr)) return attr;
  const { directoryKey: _, ...rest } = attr;
  return rest;
}

const keyOf = (attr) =>
  attr?.kind === 'directory' &&
  typeof attr.directoryKey === 'string' &&
  attr.directoryKey.length > 0 &&
  attr.directoryKey.length <= DIRECTORY_KEY_MAX
    ? attr.directoryKey
    : undefined;

const GONE = new Set(['ENOENT', 'ENOTDIR']);

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function listing(text) {
  let entries;
  try {
    entries = text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    throw failure('EPROTO: the folder sent a listing that is not NDJSON');
  }
  const shaped = entries.every(
    (entry) => record(entry) && typeof entry.name === 'string' && record(entry.attr)
  );
  if (!shaped) throw failure('EPROTO: the folder sent a malformed listing');
  if (new Set(entries.map((entry) => entry.name)).size !== entries.length)
    throw failure('EPROTO: the folder listed a name twice');
  return entries;
}

function statOf(bytes) {
  let attr = null;
  try {
    attr = JSON.parse(decoder.decode(bytes));
  } catch {}
  if (!record(attr)) throw failure('EPROTO: the folder sent a malformed stat');
  return attr;
}

const ancestors = (path) => {
  const chain = [];
  for (let at = path; at !== ''; ) {
    at = parentPath(at);
    chain.push(at);
  }
  return chain;
};

const within = (path, dir) => (dir === '' ? path !== '' : path.startsWith(`${dir}/`));

const childOf = (dir, path) => {
  const name = (dir === '' ? path : path.slice(dir.length + 1)).split('/')[0];
  return dir === '' ? name : `${dir}/${name}`;
};

function directoryKeys() {
  const bound = new Map();
  const paths = new Map();
  const drop = (key) => {
    const binding = bound.get(key);
    if (!binding) return;
    bound.delete(key);
    if (paths.get(binding.path) === key) paths.delete(binding.path);
  };
  const remember = (path, key) => {
    drop(paths.get(path));
    drop(key);
    const ancestry = new Map(ancestors(path).map((at) => [at, paths.get(at) ?? null]));
    bound.set(key, { path, ancestry });
    paths.set(path, key);
    if (bound.size > DIRECTORY_KEYS) drop(bound.keys().next().value);
  };
  const differs = ({ seen, keyed }, at, key) =>
    (seen.has(at) && (key === null || seen.get(at) !== key)) ||
    (key !== null && keyed.has(key) && keyed.get(key) !== at);
  const stale = (key, { path, ancestry }, reply) =>
    (reply.gone !== undefined && (path === reply.gone || within(path, reply.gone))) ||
    (reply.dir !== undefined &&
      within(path, reply.dir) &&
      !reply.seen.has(childOf(reply.dir, path))) ||
    differs(reply, path, key) ||
    [...ancestry].some(([at, above]) => differs(reply, at, above));
  const observe = (entries, { dir, gone } = {}) => {
    const seen = new Map(entries);
    const keyed = new Map(entries.filter(([, key]) => key !== null).map(([at, key]) => [key, at]));
    const reply = { seen, keyed, dir, gone };
    for (const [key, binding] of [...bound]) if (stale(key, binding, reply)) drop(key);
    for (const [at, key] of entries) if (key !== null) remember(at, key);
  };
  const answer = (path, attr) =>
    path !== null && keyOf(attr) !== undefined ? attr : unkeyed(attr);
  return {
    stat(path, attr) {
      if (typeof path !== 'string') return unkeyed(attr);
      observe([[path, keyOf(attr) ?? null]]);
      return answer(path, attr);
    },
    gone(path) {
      if (typeof path === 'string') observe([], { gone: path });
    },
    list(dir, entries) {
      const named = entries.map((entry) => [childPath(dir, entry.name), entry]);
      if (typeof dir === 'string')
        observe(
          named
            .filter(([path]) => path !== null)
            .map(([path, entry]) => [path, keyOf(entry.attr) ?? null]),
          { dir }
        );
      return named.map(([path, entry]) => ({ ...entry, attr: answer(path, entry.attr) }));
    },
    parent: (path, key) =>
      typeof path === 'string' &&
      typeof key === 'string' &&
      bound.get(key)?.path === parentPath(path),
  };
}

export function linkFs(session, { mount, readonly, token }) {
  let capabilities = grantCapabilities(mount.capabilities);
  let keys = checkedNames(capabilities).length > 0 ? directoryKeys() : null;
  let withdrawn = [];
  const checkNofollow = ({ path, from, nofollow }) => {
    if (nofollow === undefined || (nofollow === true && capabilities.nofollow === true)) return;
    throw failure(`ENOTSUP: ${path ?? from}: this folder does not support that nofollow`);
  };
  const checkParent = (op, body) => {
    const check = checkOf(op, body);
    if (check === null) return;
    const what = `checked ${CHECKED[check]}`;
    if (withdrawn.includes(check))
      throw failure(`ENOTSUP: ${body.path}: this folder's ${what} was withdrawn`);
    if (body.parent === undefined) return;
    if (capabilities[check] !== true)
      throw failure(`ENOTSUP: ${body.path}: this folder has no ${what}`);
    if (op === 'open' && !checkedCreate(body))
      throw failure(`ENOTSUP: ${body.path}: only an exclusive create can name its parent`);
    if (op === 'open' && !createMode(body.mode))
      throw failure(`ENOTSUP: ${body.path}: a checked create takes a mode from 0 to 0o7777`);
    if (!keys.parent(body.path, body.parent))
      throw failure(`ESTALE: ${body.path}: its parent was not looked up on this grant`);
  };
  const open = (op, { parent, ...args }, shared = true) =>
    session
      .open(
        {
          ...args,
          ...((op === 'mkdir' || op === 'open') && parent !== undefined ? { parent } : {}),
          kind: 'fs',
          mount: mount.name,
          op,
          ...(readonly ? { readonly: true } : {}),
        },
        { shared }
      )
      .catch((error) => Promise.reject(notConnected(error)));
  const finish = async (stream) => {
    const bytes = await drain(stream).catch((error) => Promise.reject(notConnected(error)));
    stream.closeWrite();
    return bytes;
  };
  return {
    name: mount.name,
    get capabilities() {
      return capabilities;
    },
    token,
    maxIo: capabilities.maxIo ?? 16 * 1024 * 1024,
    get gone() {
      return session.closed() !== null;
    },
    keeps: (mount) => checkedNames(capabilities).every((name) => mount.capabilities[name] === true),
    retire() {
      const had = checkedNames(capabilities);
      if (had.length === 0) return;
      capabilities = grantCapabilities({
        ...capabilities,
        checkedMkdir: false,
        checkedCreate: false,
      });
      keys = null;
      withdrawn = had;
    },
    async call(op, body = {}) {
      checkNofollow(body);
      checkParent(op, body);
      const answered = async () => {
        const stream = await open(op, body);
        return { stream, extra: await finish(stream) };
      };
      const { stream, extra } = await answered().catch((error) => {
        if ((op === 'stat' || op === 'list') && GONE.has(error.code)) keys?.gone(body.path);
        throw error;
      });
      if (op === 'stat') {
        const attr = statOf(stream.opened);
        return keys ? keys.stat(body.path, attr) : unkeyed(attr);
      }
      if (op !== 'list') return stream.info;
      const entries = listing(decoder.decode(extra));
      if (keys) return { entries: keys.list(body.path, entries) };
      return { entries: entries.map((entry) => ({ ...entry, attr: unkeyed(entry.attr) })) };
    },
    async read(fh, offset, size, ifMatch) {
      const stream = await open(
        'read',
        { fh, offset, size, ...(ifMatch ? { ifMatch } : {}) },
        size <= SHARED_READ
      );
      return finish(stream);
    },
    async write(fh, offset, bytes) {
      const stream = await open('write', { fh, offset }, false);
      await stream.write(bytes).catch((error) => Promise.reject(notConnected(error)));
      stream.closeWrite();
      await drain(stream).catch((error) => Promise.reject(notConnected(error)));
    },
    async watch(signal, onEvent, onOpen = () => {}) {
      if (signal.aborted) return;
      const stream = await session
        .open({ kind: 'fs', op: 'watch', mounts: [mount.name] })
        .catch((error) => Promise.reject(notConnected(error)));
      const stop = () => stream.close();
      signal.addEventListener('abort', stop, { once: true });
      onOpen();
      let buffered = '';
      try {
        for (let chunk = await stream.read(); chunk; chunk = await stream.read()) {
          buffered += decoder.decode(chunk, { stream: true });
          const parts = buffered.split('\n');
          buffered = parts.pop();
          for (const part of parts.filter(Boolean)) {
            const { paths, all, ping } = JSON.parse(part);
            onEvent({
              ...(paths ? { paths } : {}),
              ...(all ? { all: true } : {}),
              ...(ping ? { ping } : {}),
            });
          }
        }
      } catch (error) {
        if (!signal.aborted) throw notConnected(error);
      } finally {
        signal.removeEventListener('abort', stop);
      }
    },
  };
}
export const MAX_CDP_MESSAGE = 64 * 1024 * 1024;

export function browserList(list) {
  return (Array.isArray(list) ? list : [])
    .filter((browser) => typeof browser?.id === 'string' && /^[A-Za-z0-9._-]+$/.test(browser.id))
    .map(({ id, name, version, seven }) => ({
      id,
      name: String(name ?? id),
      version: String(version ?? ''),
      seven: seven === true,
    }));
}

const sharedBrowsers = (peer, list) => (sharesBrowsers(peer) ? browserList(list) : []);

export function cdpConnection(stream, requested = false) {
  let ended = false;
  let writes = Promise.resolve();
  const connection = {
    onmessage: null,
    onclose: null,
    send(text) {
      if (ended) return;
      const body = encoder.encode(text);
      const framed = new Uint8Array(4 + body.length);
      new DataView(framed.buffer).setUint32(0, body.length);
      framed.set(body, 4);
      writes = writes.then(() => stream.write(framed)).catch(() => {});
    },
    close() {
      if (ended) return;
      ended = true;
      placement?.end();
      writes.then(() => stream.closeWrite());
    },
  };
  let placement;
  if (stream.info?.placement !== undefined) {
    try {
      if (!requested || stream.info.placement !== 1)
        throw new Error('EPROTO: unexpected CDP placement version');
      const transport = stream.channel;
      if (
        transport?.ordered !== true ||
        transport.maxRetransmits !== null ||
        transport.maxPacketLifeTime !== null
      )
        throw new Error('EPROTO: CDP placement requires an ordered, reliable channel');
      placement = placementReceiver(connection, stream.info.nonce);
    } catch (error) {
      stream.close();
      throw error;
    }
  }
  const finish = (why) => {
    ended = true;
    placement?.end();
    connection.onclose?.(why);
  };
  const maxLength = MAX_CDP_MESSAGE + (placement ? 35 : 0);
  const receive = placement?.receive ?? ((body) => connection.onmessage?.(decoder.decode(body)));
  (async () => {
    let buffer = new Uint8Array(0);
    const size = () => new DataView(buffer.buffer, buffer.byteOffset).getUint32(0);
    for (;;) {
      while (buffer.length < 4 || buffer.length < 4 + size()) {
        if (buffer.length >= 4 && size() > maxLength) {
          stream.close();
          return finish('EMSGSIZE: a CDP message over 64 MiB');
        }
        const chunk = await stream.read();
        if (chunk === null)
          return finish(
            buffer.length ? 'EPROTO: the browser ended inside a message' : 'the browser closed'
          );
        const merged = new Uint8Array(buffer.length + chunk.length);
        merged.set(buffer);
        merged.set(chunk, buffer.length);
        buffer = merged;
      }
      const length = size();
      receive(buffer.subarray(4, 4 + length));
      buffer = buffer.slice(4 + length);
    }
  })().catch((error) => {
    if (placement) stream.close();
    finish(error.message);
  });
  return connection;
}

export const KERNEL_PORT = 80;

export function kernelPortOf(peer) {
  const port = peer?.kernel?.port;
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : KERNEL_PORT;
}

export function pageLoopback(port = KERNEL_PORT) {
  const host = port === KERNEL_PORT ? 'kernel.localhost' : `kernel.localhost:${port}`;
  return { SLICC_PAGE_LOOPBACK: host, SLICC_PAGE_LOOPBACK_URL: `http://{port}.${host}` };
}

export async function kernelIn(kernel, meta) {
  if (meta.kind !== 'kernel') throw failure('EOPNOTSUPP');
  const { port } = meta;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw failure('EINVAL');
  if (port === FACADE_PORT) throw failure('EACCES');
  return (await kernel()).dial({ port });
}

const OFFERS = ['net', 'http', 'ssh'];

export function device(link) {
  const { peer } = link;
  const caps = Array.isArray(peer?.caps) ? peer.caps : [];
  const fallback = link.kind === 'seven' ? 'SLICC' : 'slicc';
  return {
    id: link.id ?? link.key,
    name: String(peer?.name ?? (link.mode === 'local' ? 'slicc on this computer' : fallback)),
    ...(link.kind === 'seven' ? { kind: 'seven' } : {}),
    host: link.label ? `${link.label}.slicc.internal` : '',
    address: link.kind === 'seven' ? '' : link.address,
    mode: link.mode,
    offers: OFFERS.filter((offer) => caps.includes(offer)),
    ...(typeof peer?.policy?.summary === 'string' ? { policy: peer.policy.summary } : {}),
    exit: Boolean(peer?.routes?.exit) && caps.includes('net'),
    state: peer ? 'connected' : 'connecting',
    ...(caps.includes('cdp') && !sharesBrowsers(peer) ? { note: CDP_UPDATE } : {}),
    ...(sharesBrowsers(peer) && link.browsers?.length
      ? {
          browsers: link.browsers.map(({ id, name }) => ({ runtime: `${link.label}/${id}`, name })),
        }
      : {}),
  };
}

const KNOWN_HOSTS = [
  'f="$4"; d="${f%/*}"; [ -d "$d" ] || mkdir -p "$d"; out=""',
  'if [ -f "$f" ]; then while IFS= read -r line || [ -n "$line" ]; do',
  'case "${line%% *}" in "$1,"*|*",$2") ;; *) out+="$line"$\'\\n\' ;; esac',
  'done < "$f"; fi',
  'printf \'%s%s,%s %s\\n\' "$out" "$1" "$2" "$3" > "$f.new" && mv -f "$f.new" "$f"',
].join('\n');

export const SSH_KNOWN_HOSTS = '/etc/ssh/ssh_known_hosts';

export async function trustHostKey(kernel, link, peer, file = SSH_KNOWN_HOSTS) {
  const key = String(peer.sshHostKey ?? '');
  if (!/^ssh-[a-z0-9-]+ [A-Za-z0-9+/]+=*$/.test(key)) return false;
  const name = `${link.label}.slicc.internal`;
  const { status } = await kernel.run([
    'bash',
    '-c',
    KNOWN_HOSTS,
    'known-hosts',
    name,
    link.address,
    key,
    file,
  ]);
  return status === 0;
}

let local = null;

export const localLinks = () => local;

export function installLocal(links, scope = globalThis) {
  local = links;
  scope.sliccLinkReceive = (text) =>
    links.receiveLocal(text, (out) => {
      if (typeof scope.sliccLinkSend === 'function') scope.sliccLinkSend(out);
    });
}
