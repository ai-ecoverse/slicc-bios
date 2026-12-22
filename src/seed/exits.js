import { datagrams } from './link-udp.js';
import { hasPlaceholder, SEALED } from './placeholders.js';
import { checkRedirect, redirectMode } from './redirects.js';
import { whyNot } from './rights.js';

export const KERNEL_NAMES = ['emscripten', 'slicc', 'wasmer.sh'];
const LOOPBACK = new Set(['localhost', '::1']);
const REMEMBER = 50;

export function bareHost(host) {
  return host.replace(/^\[|\]$/g, '').toLowerCase();
}

export function loopback(host) {
  const bare = bareHost(host);
  return LOOPBACK.has(bare) || bare.startsWith('127.');
}

export function reserved(host) {
  const bare = bareHost(host);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(bare);
  const words = hex?.slice(1).map((word) => Number.parseInt(word, 16));
  const dotted = words && [words[0] >> 8, words[0] & 255, words[1] >> 8, words[1] & 255].join('.');
  const mapped = dotted ?? /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare)?.[1];
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(mapped ?? bare);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    return (
      a === 0 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 10 && b === 0 && c === 2 && d === 2)
    );
  }
  return bare === '::' || bare === '::1' || /^(fe[89ab]|ff)/.test(bare) || !bare.includes(':');
}

export function ownName(name, own) {
  const bare = name.replace(/\.$/, '').toLowerCase();
  return own.has(bare) || own.has(bare.split('.')[0]);
}

const v6 = (address) => address.includes(':');

export function pick(addresses, family) {
  return addresses.filter((a) => (family === 4 ? !v6(a) : family === 6 ? v6(a) : true));
}

const unreachable = (message, code = 'ENETUNREACH') => Object.assign(new Error(message), { code });

export { SEALED };
export const NO_SEALED_WEBSOCKET = "secrets in WebSocket handshakes aren't supported yet";

const sealed = hasPlaceholder;

export const NO_WEBSOCKET =
  'WebSockets go out only through an exit: link a slicc CLI (npx sliccy@next), or use a Tailscale exit node';

export const DIRECT = 'direct';

const TAILNET_CAPS = ['net', 'http'];

export function describe(exit) {
  if (exit.kind === 'link')
    return { kind: exit.automatic ? 'local' : 'remote', caps: [...exit.caps()] };
  if (exit.kind === 'tailnet')
    return {
      kind: 'tailnet',
      caps: [...TAILNET_CAPS, ...(exit.websocket ? ['ws'] : []), ...(exit.udp ? ['udp'] : [])],
    };
  return { kind: String(exit.kind ?? 'exit'), caps: [...(exit.caps?.() ?? [])] };
}

export function routedUdp({ family, signal }, choose) {
  const messages = datagrams();
  let opening = null;
  let closed = false;
  const close = () => {
    signal?.removeEventListener('abort', close);
    closed = true;
    messages.end();
    opening?.then((socket) => socket.close()).catch(() => {});
  };
  signal?.addEventListener('abort', close, { once: true });
  const forward = async (socket) => {
    try {
      for await (const message of socket.messages) messages.push(message);
    } finally {
      close();
    }
  };
  const open = (host) => {
    const exit = choose(host);
    if (!exit) return Promise.reject(unreachable(`no exit carries ${host}`));
    if (!exit.udp) return Promise.reject(unreachable(`the exit ${exit.id} carries no UDP`));
    const socket = Promise.resolve().then(() => exit.udp({ family, signal }));
    socket.then(
      (opened) => (closed ? opened.close() : void forward(opened).catch(() => {})),
      () => {}
    );
    return socket;
  };
  return {
    localAddr: '',
    messages,
    close,
    async send(bytes, host, port) {
      if (closed) throw unreachable('the UDP socket is closed');
      const pending = (opening ??= open(host));
      const socket = await pending.catch((error) => {
        if (opening === pending) opening = null;
        throw error;
      });
      if (closed) throw unreachable('the UDP socket is closed');
      await socket.send(bytes, host, port);
    },
  };
}

const CARRIED = { link: 'exit-link', tailnet: 'exit-tailnet' };

function credentialedSelection(
  url,
  base,
  protectedUrl,
  { httpCarrier, own, exits, onChange, credentialHost = () => false },
  why
) {
  const host = bareHost(new URL(url).hostname).replace(/\.$/, '');
  const literal = /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':');
  const carrier = httpCarrier(host);
  const local = loopback(host) && carrier?.hostLoopback?.() === true;
  if (
    (!local && loopback(host)) ||
    ownName(host, own) ||
    (literal && reserved(host) && !local) ||
    carrier?.ownHost?.(host) === true ||
    /^(?:\d+\.)?kernel\.localhost$/.test(host) ||
    (protectedUrl(url) && credentialHost(url) !== true)
  ) {
    why('destination-protected');
    return null;
  }
  const sender = carrier ? carrier.credentialed : base;
  const exit = carrier ? carrier.exitName?.() : 'page';
  if (
    sender?.traits?.manualRedirects !== true ||
    sender.traits?.encodedBodies !== false ||
    typeof exit !== 'string'
  ) {
    why(
      carrier
        ? (CARRIED[carrier.kind] ?? 'exit-not-credentialed')
        : base
          ? 'exit-not-credentialed'
          : 'extension-outdated'
    );
    return null;
  }
  return {
    exit,
    rawTraits: { manualRedirects: true, encodedBodies: false },
    maxRequestBody: sender.traits.maxRequestBody,
    streamingBodies: sender.traits.streamingBodies === true,
    active: () =>
      httpCarrier(host) === carrier &&
      (carrier
        ? carrier.active() === true &&
          exits.includes(carrier) &&
          carrier.exitName?.() === exit &&
          sender.active?.() === true
        : sender.active() === true),
    onChange,
    fetch: (request) => sender.fetch({ ...request, redirect: 'manual' }),
  };
}

function scrubRoute(url, base, protectedUrl, context) {
  const carrier = context.httpCarrier(bareHost(new URL(url).hostname).replace(/\.$/, ''));
  const sender = carrier ? carrier.credentialed : base;
  let why = 'exit-not-credentialed';
  const selected = credentialedSelection(url, base, protectedUrl, context, (cause) => {
    why = cause;
  });
  return {
    exit: carrier ? (carrier.exitName?.() ?? null) : 'page',
    rawTraits: {
      manualRedirects: sender?.traits?.manualRedirects === true,
      encodedBodies: sender?.traits?.encodedBodies !== false,
    },
    selected,
    why,
  };
}

function honorsRedirect(traits, mode) {
  return (
    traits.redirectPolicy === true ||
    (mode === 'manual' &&
      traits.manualRedirects === true &&
      (traits.redirectHops === undefined || traits.redirectHops === false))
  );
}

const forbidden = (why) => Object.assign(new Error(why), { code: 'EACCES', status: 403 });

function permit(caller, right, refuse) {
  const why = caller && whyNot(caller, right);
  if (why) throw refuse(why);
}

async function routedFetch(request, stamp, context) {
  const { base, credentialed, protectedUrl, httpCarrier, scrubbing } = context;
  if (hasPlaceholder(request))
    throw Object.assign(new TypeError('the request carries an unfilled placeholder'), {
      status: 403,
      code: 'EACCES',
    });
  const mode = redirectMode(request);
  if (mode !== 'follow' && protectedUrl(request.url))
    throw Object.assign(new TypeError('the request names a protected origin'), {
      status: 403,
      code: 'EACCES',
    });
  const exit = httpCarrier(new URL(request.url).hostname);
  if (mode !== 'follow' && !honorsRedirect(exit ?? base.traits, mode))
    throw Object.assign(new TypeError('the selected exit cannot honor this redirect policy'), {
      status: 502,
      code: 'EACCES',
    });
  const send = () => (exit ? exit.fetch(request) : base.fetch(request));
  const response =
    scrubbing && stamp?.users === 'enforce'
      ? await scrubbing(
          request,
          stamp,
          scrubRoute(request.url, credentialed, protectedUrl, context),
          send
        )
      : await send();
  return checkRedirect(request, response);
}

export function createExitRouter({
  protectedUrl = () => false,
  credentialHost = () => false,
} = {}) {
  const exits = [];
  const listeners = new Set();
  const attaching = new Set();
  const own = new Set(KERNEL_NAMES);
  const asked = [];
  const forwarded = [];
  let kernel = null;
  let scrubbing = null;
  let pushed = JSON.stringify({ prefixes: [], exit: false });
  const remember = (list, name) => {
    list.push(name);
    if (list.length > REMEMBER) list.shift();
  };
  let chosen = null;
  const active = () => exits.filter((exit) => exit.active());
  const fallback = () => {
    const offering = active().filter((exit) => exit.offersDefault());
    const picked = offering.find((exit) => exit.id === chosen);
    if (picked) return picked;
    const own = offering.find((exit) => !exit.chosenOnly);
    if (own || chosen === DIRECT) return own ?? null;
    return offering.find((exit) => exit.automatic) ?? null;
  };
  const carrier = (host) => active().find((exit) => exit.claims(host)) ?? fallback();
  const httpCarrier = (host) => {
    const bare = bareHost(host).replace(/\.$/, '');
    const literal = /^\d+\.\d+\.\d+\.\d+$/.test(bare) || bare.includes(':');
    if (loopback(bare)) return active().find((exit) => exit.hostLoopback?.()) ?? null;
    if (literal ? reserved(bare) : ownName(bare, own)) return null;
    const claimant = active().find((exit) => exit.claims(bare));
    if (claimant) return claimant;
    return literal || bare.includes('.') ? fallback() : null;
  };

  const router = {
    own,
    exits,
    add(exit) {
      exits.push(exit);
      router.sync();
      return exit;
    },
    remove(exit) {
      const at = exits.indexOf(exit);
      if (at >= 0) exits.splice(at, 1);
      router.sync();
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onAttach(listener) {
      attaching.add(listener);
      return () => attaching.delete(listener);
    },
    selectCredentialed(url, base, protectedUrl = () => false, why = () => {}) {
      return credentialedSelection(
        url,
        base,
        protectedUrl,
        { httpCarrier, own, exits, onChange: router.onChange, credentialHost },
        why
      );
    },
    defaultExit: fallback,
    scrubWith(hook) {
      scrubbing = hook;
    },
    chosen: () => chosen,
    choose(id) {
      chosen = id ?? null;
      router.sync();
    },
    table() {
      return {
        prefixes: [...new Set(active().flatMap((exit) => exit.prefixes()))],
        exit: Boolean(fallback()),
      };
    },
    attach(attached) {
      kernel = attached;
      for (const listener of [...attaching]) listener();
      router.sync();
    },
    sync() {
      for (const listener of listeners) listener();
      kernel
        ?.updateTransportTraits?.()
        .catch((error) => console.warn(`exit traits: ${error.message}`));
      const table = router.table();
      const next = JSON.stringify(table);
      if (next === pushed || !kernel?.setRoutes) return;
      pushed = next;
      kernel.setRoutes(table).catch((error) => console.warn(`exit routes: ${error.message}`));
    },
    routes: (url) => {
      return Boolean(httpCarrier(new URL(url).hostname));
    },
    transport(base, credentialed = null) {
      return {
        get traits() {
          const exit = fallback();
          const about = exit ? describe(exit) : null;
          return {
            ...base.traits,
            redirectPolicy: base.traits.redirectPolicy === true,
            websocket: true,
            ...(about ? { exit: about } : {}),
          };
        },
        async fetch(request, owner, stamp, caller) {
          permit(caller ?? stamp, 'http', forbidden);
          return routedFetch(request, stamp, {
            base,
            credentialed,
            protectedUrl,
            httpCarrier,
            scrubbing,
            own,
            exits,
            onChange: router.onChange,
          });
        },
        async websocket(request, owner, caller) {
          permit(caller, 'websocket', forbidden);
          if (sealed(request))
            throw Object.assign(new Error(NO_SEALED_WEBSOCKET), { code: 'EACCES', status: 502 });
          const exit = httpCarrier(new URL(request.url).hostname);
          if (exit?.websocket) return exit.websocket(request);
          const why = exit ? `the exit ${exit.id} carries no WebSockets` : NO_WEBSOCKET;
          if (!exit && base.websocket) return base.websocket(request);
          throw Object.assign(new Error(why), { status: exit ? 502 : 501 });
        },
      };
    },
    uplink: {
      traits: { tcp: true, udp: true, ipv6: false },
      routes: { prefixes: [], exit: false },
      asked,
      forwarded,
      own,
      async resolve(name, family, signal) {
        remember(asked, name);
        if (ownName(name, own)) return [];
        for (const exit of active()) {
          const known = exit.knows(name);
          if (known) return { addresses: pick(known, family), ttl: 60 };
        }
        const exit = fallback();
        if (!exit || !name.replace(/\.$/, '').includes('.')) return [];
        remember(forwarded, name);
        return exit.resolve(name, family, signal);
      },
      async dial({ host, port, signal }, caller) {
        permit(caller, 'dial', unreachable);
        if (reserved(host)) throw unreachable(`no exit carries ${host}`);
        const exit = carrier(host);
        if (!exit) throw unreachable(`no exit carries ${host}`);
        signal?.throwIfAborted();
        const conn = await exit.dial({ host, port, signal });
        const named = exit.exitName?.() ?? null;
        return {
          ...(named ? { exit: named } : {}),
          localAddr: conn.localAddr,
          remoteAddr: conn.remoteAddr,
          read: () => conn.read(),
          write: (bytes) => conn.write(bytes),
          closeWrite: () => conn.closeWrite(),
          close: () => conn.close(),
        };
      },
      async udp({ family, signal }, caller) {
        permit(caller, 'udp', unreachable);
        signal?.throwIfAborted();
        return routedUdp({ family, signal }, (host) => (reserved(host) ? null : carrier(host)));
      },
    },
  };
  if (globalThis.sliccUplinkDebug === true) globalThis.sliccUplink = router.uplink;
  return router;
}
