import { attachKernel } from '@ai-ecoverse/slicc-kernel';
import { createExitRouter, loopback } from './exits.js';
import { take } from './handoff.js';
import { datagrams, fitsFamily, UDP_MAX, udpCode } from './link-udp.js';
import { cut, inbox, sendable, WS_MAX } from './link-ws.js';
import { checkRedirect, manualRedirects, redirectMode, withoutTarget } from './redirects.js';
import { BIOS } from './site.js';
import { stored } from './transport.js';
import { AGAIN, fetchText, pnpm, text, versions, write } from './update.js';

const CONFIG = 'tailscale';
const STATE = 'tailscale-state';
export const PACKAGE = '@ai-ecoverse/wasm-tailscale';
const FOLDER = 'opt/tailscale';
export const RECEIPT = 'var/lib/slicc/tailscale/pnpm-lock.yaml';
export const deployed = new URL('packages/tailscale/', BIOS);
const SOURCES = ['/mnt/tailscale', `/${FOLDER}/node_modules/${PACKAGE}/dist`, `/${FOLDER}`];
const IDLE_MS = 30000;
const HEAD_MS = 60000;
export const HANDSHAKE_MS = 30000;
const TAILNET = ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'];
const DOH = 'https://1.1.1.1/dns-query';
const NAME_TTL = 60;
const AUTH_KEY = /^(tskey|hskey)-/;

export function takeTailscale(location, history, storage) {
  const given = take(['tailscale', 'exit'], { location, history, storage, needs: 'tailscale' });
  if (!('tailscale' in given)) return null;
  const { tailscale: value, exit = null } = given;
  if (value === 'off') return { enabled: false };
  if (AUTH_KEY.test(value))
    console.warn(
      'tailscale: an auth key in the address was dropped; paste it in the Network panel'
    );
  return { enabled: true, ...(exit !== null ? { exitNode: exit } : {}) };
}

export function takeSessionKey(scope = globalThis) {
  const key = scope.sliccTailscaleAuthKey;
  delete scope.sliccTailscaleAuthKey;
  return typeof key === 'string' && AUTH_KEY.test(key) ? key : null;
}

export async function tailscaleConfig({
  store = stored,
  place = globalThis.location,
  past = globalThis.history,
  scope = globalThis,
} = {}) {
  const given = takeTailscale(place, past);
  const { authKey, ...saved } = (await store('readonly', (s) => s.get(CONFIG))) ?? {};
  const config = given ? { ...saved, ...given } : saved;
  if (given || authKey) await store('readwrite', (s) => s.put(config, CONFIG));
  const key = config.enabled ? takeSessionKey(scope) : null;
  return key ? { ...config, authKey: key } : config;
}

export function saveConfig(change, store = stored) {
  return store('readwrite', (s) => s.get(CONFIG)).then(({ authKey, ...saved } = {}) =>
    store('readwrite', (s) => s.put({ ...saved, ...change }, CONFIG))
  );
}

export function tailnetAddress(host) {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(bare);
  if (v4) return Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) < 128;
  return bare.startsWith('fd7a:115c:a1e0:');
}

export function claimsHost(host, status) {
  if (status?.state !== 'Running') return false;
  const bare = host
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  if (tailnetAddress(bare)) return true;
  const suffix = status.magicDNSSuffix?.replace(/\.$/, '').toLowerCase();
  if (suffix && bare.endsWith(`.${suffix}`)) return true;
  return (status.peers ?? []).some((peer) => peer.dnsName.toLowerCase().split('.')[0] === bare);
}

export function viaTailnet(url, status) {
  if (status?.state !== 'Running') return false;
  const host = new URL(url).hostname;
  if (loopback(host)) return false;
  return Boolean(status.exitNode) || claimsHost(host, status);
}

const short = (dnsName, name) => dnsName?.replace(/\.$/, '').split('.')[0] || name;

const STARTING = {
  NoState: 'Starting Tailscale…',
  Starting: 'Connecting to your tailnet…',
  Stopped: 'Tailscale is stopped.',
  NeedsMachineAuth: 'Waiting for this browser to be approved in the Tailscale admin console.',
  InUseOtherUser: 'Tailscale is in use by another user.',
};

export function panelStatus(view, enabled) {
  if (!enabled) return { state: 'off' };
  if (view.failed) return { state: 'failed', detail: view.failed };
  if (!view.backend) return { state: 'loading', detail: view.installing ?? 'Loading Tailscale…' };
  if (view.login || view.backend === 'NeedsLogin')
    return { state: 'needs-login', ...(view.login ? { loginUrl: view.login } : {}) };
  if (view.backend !== 'Running' || !view.status)
    return { state: 'starting', detail: STARTING[view.backend] ?? `Tailscale: ${view.backend}` };
  const { self, exitNode, peers = [] } = view.status;
  return {
    state: 'running',
    node: { name: short(self?.dnsName, self?.name), addresses: self?.addresses ?? [] },
    exitNode: exitNode ? short(exitNode.dnsName, exitNode.name) : null,
    exitNodes: peers
      .filter((peer) => peer.exitNodeOption)
      .map((peer) => ({ id: peer.id, name: short(peer.dnsName, peer.name), online: peer.online })),
    autoExitNode: Boolean(view.status.autoExitNode),
    shieldsUp: view.status.shieldsUp === true,
    peers: peers.length,
  };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const failed = (message, extra) => Object.assign(new Error(message), extra);

export function tailnetWebSocket(worker, request, { handshakeMs = HANDSHAKE_MS, sockets } = {}) {
  const { url, protocols = [], headers = [], signal } = request;
  if (signal?.aborted) return Promise.reject(signal.reason);
  const { port1: port, port2 } = new MessageChannel();
  return new Promise((resolve, reject) => {
    let state = 'opening';
    let inflight = 0;
    let written = 0;
    let broken = null;
    const sizes = [];
    let settle;
    const closed = new Promise((done) => {
      settle = done;
    });
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      sockets?.delete(stop);
      port.close();
    };
    const fail = (error) => {
      if (state !== 'opening') return;
      state = 'closed';
      port.postMessage({ abort: error.message ?? String(error) });
      end();
      reject(error);
    };
    const finish = (result) => {
      if (state === 'closed') return;
      state = 'closed';
      end();
      messages.end();
      settle(result);
    };
    const close = (code, reason) => {
      if (state !== 'open') return;
      state = 'closing';
      port.postMessage({
        close: { code: sendable(code), reason: decoder.decode(cut(reason, 123)) },
      });
    };
    const messages = inbox(() => close(1009, 'too many waiting messages'));
    const abort = () => {
      if (state === 'opening') return fail(signal.reason);
      if (state === 'closed') return;
      state = 'closing';
      port.postMessage({ abort: 'the request was aborted' });
    };
    const stop = () => {
      const error = failed('Tailscale was turned off', { code: 'ECANCELED' });
      if (state === 'opening') fail(error);
      else finish({ code: 1006, reason: error.message });
    };
    const timer = setTimeout(
      () =>
        fail(
          failed(`the WebSocket handshake got no answer in ${handshakeMs / 1000} s`, {
            code: 'ETIMEDOUT',
            status: 504,
          })
        ),
      handshakeMs
    );
    signal?.addEventListener('abort', abort, { once: true });
    sockets?.add(stop);
    const socket = {
      protocol: '',
      get buffered() {
        return inflight + written;
      },
      send(data) {
        if (broken) throw broken;
        if (state !== 'open') throw failed('the WebSocket is closed', { code: 'EPIPE' });
        const size = typeof data === 'string' ? encoder.encode(data).length : data.byteLength;
        if (size > WS_MAX) {
          close(1009, 'a message over 64 MiB');
          throw failed('a WebSocket message over 64 MiB', { code: 'EMSGSIZE' });
        }
        sizes.push(size);
        inflight += size;
        port.postMessage({ send: data });
      },
      messages,
      close,
      closed,
    };
    const replies = {
      open: ({ protocol }) => {
        if (state !== 'opening') return;
        state = 'open';
        clearTimeout(timer);
        socket.protocol = String(protocol ?? '');
        resolve(socket);
      },
      error: ({ message, code, status }) => fail(failed(message, { code, status: status ?? 502 })),
      message: (message) => messages.push(message),
      sent: (error, { buffered }) => {
        inflight -= sizes.shift() ?? 0;
        written = buffered;
        if (error) broken = failed(error.message, { code: error.code });
      },
      buffered: (buffered) => {
        written = buffered;
      },
      closed: ({ code, reason }) => finish({ code, reason }),
    };
    port.onmessage = ({ data }) => {
      const [kind] = Object.keys(data);
      if (Object.hasOwn(replies, kind)) replies[kind](data[kind], data);
    };
    worker.postMessage({ websocket: { port: port2, url, protocols, headers } }, [port2]);
  });
}

function tailnetHead(head) {
  return {
    status: head.status,
    statusText: head.statusText,
    headers: head.headers,
    ...(typeof head.url === 'string' ? { url: head.url } : {}),
    ...(head.redirected === true ? { redirected: true } : {}),
  };
}

export function createTailnet({
  worker,
  traits,
  idleMs = IDLE_MS,
  headMs = HEAD_MS,
  handshakeMs = HANDSHAKE_MS,
}) {
  const sockets = new Set();
  const waiting = new Map();
  const listeners = new Set();
  let nextId = 0;
  const view = { backend: null, status: null, login: null, failed: null };
  const changed = () => {
    for (const listener of listeners) listener({ ...view });
  };
  const ask = (id, message, transfer = []) =>
    new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      worker.postMessage(message, transfer);
    });
  const answer = (id, value, error) => {
    const waiter = waiting.get(id);
    if (!waiter) return;
    waiting.delete(id);
    if (error) waiter.reject(error);
    else waiter.resolve(value);
  };
  const replies = {
    head: (head) => answer(head.id, head),
    dialled: (conn) => answer(conn.id, conn),
    wrote: ({ id, n }) => answer(id, n),
    chunk: ({ id, bytes }) => answer(id, bytes),
    end: ({ id }) => answer(id, null),
    done: ({ id }) => answer(id, undefined),
    error: ({ id, message, code, status }) =>
      answer(id, null, Object.assign(new Error(message), { code, status: status ?? 502 })),
    backend: (backend) => {
      view.backend = backend;
      if (backend === 'Running') view.login = null;
      changed();
    },
    status: (status) => {
      view.status = status;
      changed();
    },
    login: (url) => {
      view.login = url;
      changed();
    },
    failed: ({ message }) => {
      view.failed = message;
      changed();
    },
    state: (entry) => tailnet.onState?.(entry),
    warning: ({ message }) => console.warn(`tailscale: ${message}`),
  };
  worker.addEventListener('message', ({ data }) => {
    const [kind] = Object.keys(data);
    if (Object.hasOwn(replies, kind)) replies[kind](data[kind]);
  });
  const within = (id, ms, message, transfer = []) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.postMessage({ cancel: id });
        waiting.delete(id);
        reject(
          Object.assign(new Error(`no answer from the tailnet in ${ms / 1000} s`), {
            code: 'ETIMEDOUT',
            status: 504,
          })
        );
      }, ms);
      ask(id, message, transfer)
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    });
  const read = (id) => within(id, idleMs, { read: id });
  const tailnet = {
    get view() {
      return { ...view };
    },
    on(listener) {
      listeners.add(listener);
      listener({ ...view });
      return () => listeners.delete(listener);
    },
    routes: (url) => viaTailnet(url, view.status),
    setExitNode(expr) {
      const id = ++nextId;
      return ask(id, { exitNode: { id, expr: expr ?? '' } });
    },
    logout() {
      const id = ++nextId;
      return ask(id, { logout: id });
    },
    login: (key) => worker.postMessage({ login: key ?? true }),
    stop() {
      worker.terminate?.();
      for (const socket of [...sockets]) socket();
      for (const id of [...waiting.keys()])
        answer(
          id,
          null,
          Object.assign(new Error('Tailscale was turned off'), { code: 'ECANCELED' })
        );
    },
    websocket: (request) => tailnetWebSocket(worker, request, { handshakeMs, sockets }),
    async dial(network, addr) {
      const id = ++nextId;
      const conn = await ask(id, { dial: { id, network, addr } });
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        worker.postMessage({ close: id });
      };
      return {
        localAddr: conn.localAddr,
        remoteAddr: conn.remoteAddr,
        read: () => (closed ? Promise.resolve(null) : ask(id, { read: id })),
        closeWrite: () => {
          if (!closed) worker.postMessage({ closeWrite: id });
        },
        write: (bytes) => {
          const copy = new Uint8Array(bytes);
          const op = ++nextId;
          return ask(op, { write: { id, op, bytes: copy } }, [copy.buffer]);
        },
        close,
      };
    },
    async fetch(request) {
      const mode = redirectMode(request, traits.manualRedirects ? 'manual' : 'follow');
      const id = ++nextId;
      const { signal } = request;
      signal?.throwIfAborted();
      const body = request.body
        ? new Uint8Array(await new Response(request.body).arrayBuffer())
        : undefined;
      const message = {
        fetch: {
          id,
          url: request.url,
          method: request.method,
          headers: request.headers,
          redirect: mode,
          manualRedirects: manualRedirects(request, traits.manualRedirects),
          encodedBodies: traits.encodedBodies,
          ...(body ? { body } : {}),
        },
      };
      let done = false;
      const cancel = async () => {
        if (done) return;
        done = true;
        answer(
          id,
          null,
          Object.assign(new Error('the request was cancelled'), { code: 'ECANCELED' })
        );
        worker.postMessage({ cancel: id });
      };
      signal?.addEventListener('abort', cancel, { once: true });
      const head = await within(id, headMs, message, body ? [body.buffer] : []).catch((error) => {
        throw withoutTarget(mode, error);
      });
      const response = {
        ...tailnetHead(head),
        cancel,
        body: {
          [Symbol.asyncIterator]: () => ({
            next: async () => {
              if (done) return { value: undefined, done: true };
              const bytes = await read(id);
              if (bytes === null) {
                done = true;
                return { value: undefined, done: true };
              }
              return { value: bytes, done: false };
            },
            return: async () => {
              await cancel();
              return { value: undefined, done: true };
            },
          }),
        },
      };
      return checkRedirect({ ...request, redirect: mode }, response);
    },
  };
  return tailnet;
}

export async function readModule(fs, sources = SOURCES) {
  const tried = [];
  for (const dir of sources) {
    try {
      const [wasm, exec] = await Promise.all([
        fs.readFile(`${dir}/main.wasm`),
        fs.readText(`${dir}/wasm_exec.js`),
      ]);
      return { wasm, exec, dir };
    } catch {
      tried.push(dir);
    }
  }
  throw new Error(`no main.wasm and wasm_exec.js in ${tried.join(' or ')}`);
}

export function tailnetNames(name, status) {
  const want = name.replace(/\.$/, '').toLowerCase();
  for (const node of status?.peers ?? []) {
    const dns = (node.dnsName ?? '').replace(/\.$/, '').toLowerCase();
    if (dns && (dns === want || dns.split('.')[0] === want)) return node.addresses ?? [];
  }
  return null;
}

const v6 = (address) => address.includes(':');

async function readAll(response) {
  const chunks = [];
  for await (const chunk of response.body) chunks.push(...chunk);
  return new TextDecoder().decode(new Uint8Array(chunks));
}

export async function resolveOverExit(tailnet, name, family, signal) {
  const types = family === 6 ? ['AAAA'] : family === 4 ? ['A'] : ['A', 'AAAA'];
  const addresses = [];
  let ttl = NAME_TTL;
  for (const type of types) {
    const url = `${DOH}?${new URLSearchParams({ name, type })}`;
    const response = await tailnet.fetch({
      url,
      method: 'GET',
      headers: [['accept', 'application/dns-json']],
      signal,
    });
    if (response.status !== 200) {
      await response.cancel();
      continue;
    }
    const answer = JSON.parse(await readAll(response));
    for (const record of answer.Answer ?? []) {
      if (record.type !== 1 && record.type !== 28) continue;
      addresses.push(record.data);
      ttl = Math.min(ttl, record.TTL ?? NAME_TTL);
    }
  }
  return { addresses, ttl };
}

export const TAILNET_UDP_PEERS = 256;

const udpRefused = (message, code) => Object.assign(new Error(message), { code });

export function tailnetUdp(tailnet, { family, signal }) {
  signal?.throwIfAborted();
  const messages = datagrams();
  const conns = new Map();
  let closed = false;
  const forget = (key, conn) => {
    if (conns.get(key) !== conn) return;
    conns.delete(key);
    conn.then((opened) => opened.close()).catch(() => {});
  };
  const close = () => {
    signal?.removeEventListener('abort', close);
    closed = true;
    messages.end();
    for (const [key, conn] of [...conns]) forget(key, conn);
  };
  signal?.addEventListener('abort', close, { once: true });
  const pump = async (key, conn, opened, host, port) => {
    try {
      for (let bytes = await opened.read(); bytes && !closed; bytes = await opened.read())
        messages.push({ bytes, host, port });
    } catch (error) {
      if (!closed && conns.get(key) === conn)
        messages.push({ error: udpCode(String(error.code ?? '')), host, port });
    }
    forget(key, conn);
  };
  const connect = (host, port) => {
    const key = `${host} ${port}`;
    const known = conns.get(key);
    if (known) return known;
    if (conns.size >= TAILNET_UDP_PEERS) {
      const [oldest, conn] = conns.entries().next().value;
      forget(oldest, conn);
    }
    const conn = tailnet.dial('udp', v6(host) ? `[${host}]:${port}` : `${host}:${port}`);
    conns.set(key, conn);
    conn.then(
      (opened) => (closed ? opened.close() : pump(key, conn, opened, host, port)),
      () => conns.get(key) === conn && conns.delete(key)
    );
    return conn;
  };
  return {
    localAddr: '',
    messages,
    close,
    async send(bytes, host, port) {
      if (closed) throw udpRefused('the UDP socket is closed', 'ENETUNREACH');
      if (!fitsFamily(host, family))
        throw udpRefused(`${host} is no IPv${family} address`, 'ENETUNREACH');
      if (bytes.length > UDP_MAX[family])
        throw udpRefused('a datagram over the UDP limit', 'EMSGSIZE');
      await (await connect(host, port)).write(bytes);
    },
  };
}

export function tailnetExit(slot) {
  const status = () => slot.current?.view.status;
  return {
    id: 'tailscale',
    kind: 'tailnet',
    redirectPolicy: true,
    exitName: () => 'tailscale',
    active: () => status()?.state === 'Running',
    offersDefault: () => Boolean(status()?.exitNode),
    claims: (host) => claimsHost(host, status()),
    prefixes: () => TAILNET,
    knows: (name) => tailnetNames(name, status()),
    resolve: (name, family, signal) => resolveOverExit(slot.current, name, family, signal),
    dial: ({ host, port }) =>
      slot.current.dial('tcp', v6(host) ? `[${host}]:${port}` : `${host}:${port}`),
    udp: (options) => tailnetUdp(slot.current, options),
    fetch: (request) => slot.current.fetch(request),
    websocket: (request) => slot.current.websocket(request),
  };
}

export async function learnNodeName(client, own) {
  const name = await client
    .run?.(['uname', '-n'])
    .then((result) => (result.status === 0 ? result.stdout.trim().toLowerCase() : ''))
    .catch(() => '');
  if (name) own.add(name);
}

export function installTailscale(start, options = {}) {
  const { from = deployed, report = () => {}, locks = navigator.locks, root } = options;
  return locks.request('slicc-tailscale', async () => {
    const dir = root ?? (await navigator.storage.getDirectory());
    const lock = await fetchText('pnpm-lock.yaml', from, AGAIN);
    if (lock === (await text(dir, RECEIPT))) return false;
    const manifest = await fetchText('package.json', from, AGAIN);
    await write(dir, `${FOLDER}/package.json`, manifest);
    await write(dir, `${FOLDER}/pnpm-lock.yaml`, lock);
    const kernel = await start();
    try {
      await pnpm(kernel, `/${FOLDER}`, report, JSON.parse(manifest).dependencies?.[PACKAGE]);
    } finally {
      if (!start.shared) kernel.terminate();
    }
    await write(dir, RECEIPT, lock);
    return true;
  });
}

export async function tailscaleVersion(root) {
  const dir = root ?? (await navigator.storage.getDirectory());
  return (await versions(dir, [PACKAGE], `${FOLDER}/`))[PACKAGE];
}

export function installing({ progress }) {
  if (!progress) return 'Installing Tailscale…';
  const verb = progress.phase === 'link' ? 'linking' : 'downloading';
  return `Installing Tailscale (${verb} ${progress.done} of ${progress.total})…`;
}

function spawn() {
  return new Worker(new URL('tailscale-worker.js', import.meta.url), {
    type: 'module',
    name: 'slicc-tailscale',
  });
}

const EXIT = { auto: 'auto:any' };

export function createTailscale(config, deps = {}) {
  const store = deps.store ?? stored;
  const slot = { current: null };
  const listeners = new Set();
  let enabled = config.enabled === true;
  let view = { backend: null, status: null, login: null, failed: null };
  let context = null;
  let starting = null;
  let authKey = config.authKey;
  const router = deps.router ?? createExitRouter();
  const exit = router.add(tailnetExit(slot));
  const changed = () => {
    router.sync();
    document.documentElement.dataset.tailscale = !enabled
      ? 'off'
      : view.failed
        ? 'failed'
        : (view.backend ?? 'loading');
    for (const listener of [...listeners]) listener();
  };
  const running = () => {
    if (!slot.current) throw new Error('Tailscale is not running.');
    return slot.current;
  };
  const boot = async () => {
    view = { backend: null, status: null, login: null, failed: null };
    changed();
    try {
      await context.ready;
      if (context.install) {
        await context.install((step) => {
          view = { ...view, installing: installing(step) };
          changed();
        });
        view = { ...view, installing: null };
      }
      const client = await (deps.attach ?? attachKernel)(await context.kernel.connect());
      await learnNodeName(client, router.own);
      const { wasm, exec } = await readModule(client.fs, config.from ? [config.from] : undefined);
      const worker = (deps.worker ?? spawn)();
      const tailnet = createTailnet({
        worker,
        traits: context.traits,
        ...(Number.isFinite(config.handshakeMs) ? { handshakeMs: config.handshakeMs } : {}),
      });
      const state = (await store('readonly', (s) => s.get(STATE))) ?? {};
      tailnet.onState = ({ key, value }) => {
        state[key] = value;
        void store('readwrite', (s) => s.put(state, STATE));
      };
      tailnet.on((next) => {
        view = next;
        changed();
      });
      const bytes = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
      worker.postMessage(
        {
          start: {
            wasm: bytes,
            exec,
            state,
            config: {
              hostname: config.hostname ?? `slicc-${location.hostname.split('.')[0]}`,
              ...(authKey ? { authKey } : {}),
              ...(config.controlURL ? { controlURL: config.controlURL } : {}),
              exitNode: config.exitNode ?? 'auto:any',
              ephemeral: config.ephemeral === true,
              ...(config.derpOverHttp === true ? { derpOverHttp: true } : {}),
            },
          },
        },
        [bytes]
      );
      authKey = undefined;
      slot.current = tailnet;
      if (globalThis.sliccTailscaleDebug === true) {
        globalThis.sliccTailscale = tailnet;
        globalThis.sliccTailscaleUplink = router.uplink;
      }
      return tailnet;
    } catch (error) {
      view = { ...view, failed: `Tailscale didn't start: ${error.message}.` };
      changed();
      return null;
    }
  };
  const stop = () => {
    slot.current?.stop();
    slot.current = null;
    starting = null;
    view = { backend: null, status: null, login: null, failed: null };
  };
  const panel = {
    status: () => panelStatus(view, enabled),
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async setTailnet(on) {
      enabled = on;
      config = { ...config, enabled: on };
      await saveConfig({ enabled: on }, store);
      if (!on) stop();
      else if (context && !starting) starting = boot();
      changed();
      await starting;
    },
    async setExitNode(choice) {
      const expr = choice === null ? '' : (EXIT[choice] ?? choice);
      await running().setExitNode(expr);
      config = { ...config, exitNode: expr };
      await saveConfig({ exitNode: expr }, store);
    },
    async submitAuthKey(key) {
      const trimmed = key.trim();
      if (!AUTH_KEY.test(trimmed)) throw new Error('That is not a Tailscale auth key.');
      running().login(trimmed);
    },
    async logoutTailnet() {
      await running().logout();
    },
    async check() {
      if (!enabled) return;
      stop();
      starting = boot();
      changed();
      await starting;
    },
  };
  return {
    panel,
    router,
    exit,
    start({ kernel, ready, traits, install }) {
      context = { kernel, ready, traits, install };
      changed();
      if (enabled && !starting) starting = boot();
      return starting;
    },
  };
}
