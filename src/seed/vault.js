import { vaultCause } from './causes.js';
import { kernelOAuthOp, oauthError, oauthRelay } from './kernel-oauth.js';
import { policyDependent } from './policy.js';
import { ScrubWorkers } from './scrub-receipts.js';
import { askRelay } from './secrets.js';
import { production } from './site.js';
import { dreaming } from './tags.js';

export const VAULT = 'https://vault.sliccy.ai';
export const PREVIEW = 'https://vault-preview.sliccy.ai';
export const ORIGIN_KEY = 'slicc-os.vault-origin';
export const SCRUB_KEY = 'slicc-os.vault-scrub';
export const SUDO_KEY = 'slicc-os.vault-sudo-gid';
export const WELCOME_MS = 5000;
export const ANSWER_MS = 2000;
export const EGRESS_MS = 25000;
export const IMS_TOKEN = 'ADOBE_IMS_TOKEN';
export const FNOX_DIR = '/etc/fnox';
export const FNOX_CONFIG = 'default_provider = "seven"\n\n[providers.seven]\ntype = "sealed"\n';
export const NOT_CONNECTED = "SLICC's vault isn't connected";
export const RECONNECTED = "SLICC's vault reconnected before it answered";
export const TYPED_IN_FRAME = "values are typed in the vault's frame";
export const NO_DREAM = "a knowledge-base dream can't use SLICC's vault";
export const GRANT_MS = 30_000;
export const NO_VALUE_REQUESTS = 'ask with op ask instead';
export const HOLD_MS = 1000;
const TYPE = 'slicc-vault';
const SCRUBBING = new Set(['put', 'seal', 'import']);
const REFUSED = new Set(['QuotaExceededError', 'SecurityError']);
const refused = (error) => error instanceof DOMException && REFUSED.has(error.name);

export function vaultOrigin({
  origin = globalThis.location?.origin,
  storage = globalThis.localStorage,
  report = (message) => console.error(message),
} = {}) {
  const wanted = storage?.getItem(ORIGIN_KEY) ?? null;
  if (production(URL.parse(origin ?? '')?.host)) {
    if (wanted !== null) report(`vault: ${ORIGIN_KEY} is refused on ${origin}; using ${VAULT}`);
    return VAULT;
  }
  if (wanted === null) return PREVIEW;
  const parsed = URL.parse(wanted);
  if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.origin !== wanted) {
    report(`vault: ${ORIGIN_KEY} must be an http(s) origin; using ${PREVIEW}`);
    return PREVIEW;
  }
  return parsed.origin;
}

export function takesVault(version) {
  return Number(/^(\d+)\./.exec(version ?? '')?.[1] ?? 0) >= 4;
}

export function hide(text, value) {
  const message = String(text ?? '');
  return typeof value === 'string' && value && message.includes(value)
    ? message.replaceAll(value, '[hidden]')
    : message;
}

export function failure(error, value) {
  const code = typeof error?.code === 'string' ? error.code : 'EIO';
  return Object.assign(new Error(hide(error?.message ?? 'the vault refused', value)), {
    code,
    ...(vaultCause(error?.cause) ? { cause: error.cause } : {}),
  });
}

function pairOf(scrub) {
  if (typeof scrub?.needed !== 'boolean' || typeof scrub.version !== 'number') return null;
  return { needed: scrub.needed, version: scrub.version, ready: scrub.ready !== false };
}

function stored(storage) {
  try {
    return pairOf(JSON.parse(storage?.getItem(SCRUB_KEY) ?? 'null'));
  } catch {
    return null;
  }
}

function keepScrub(storage, pair, forward) {
  try {
    storage?.setItem(SCRUB_KEY, JSON.stringify(pair));
  } catch (error) {
    if (!refused(error)) throw error;
  } finally {
    forward();
  }
}

export function schemeOf(document, media) {
  const set = document?.documentElement?.style?.colorScheme;
  if (set === 'light' || set === 'dark') return set;
  return media?.matches ? 'dark' : 'light';
}

export function watchScheme(document, media, onChange) {
  let current = schemeOf(document, media);
  const check = () => {
    const next = schemeOf(document, media);
    if (next === current) return;
    current = next;
    onChange(next);
  };
  const Observer = globalThis.MutationObserver;
  const observer = Observer ? new Observer(check) : null;
  observer?.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  media?.addEventListener?.('change', check);
  return () => {
    observer?.disconnect();
    media?.removeEventListener?.('change', check);
  };
}

export async function sudoGidOf(kernel) {
  if (!kernel?.users || kernel.users.mode === 'off' || !kernel.groups?.list) return undefined;
  const sudo = (await kernel.groups.list()).find((group) => group.name === 'sudo');
  return Number.isInteger(sudo?.gid) ? sudo.gid : undefined;
}

async function bytesOf(body, signal) {
  if (!body) return new Uint8Array(0);
  const chunks = [];
  for await (const chunk of body) {
    signal?.throwIfAborted();
    chunks.push(chunk);
  }
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function pairs(headers) {
  if (!headers) return [];
  if (Array.isArray(headers)) return headers.map(([name, value]) => [String(name), String(value)]);
  if (typeof headers[Symbol.iterator] === 'function') return [...headers];
  return Object.entries(headers).map(([name, value]) => [name, String(value)]);
}

const BODYLESS = new Set(['GET', 'HEAD']);

export function answerEgress(transport, request, port, { timers = globalThis } = {}) {
  let done = false;
  const bodyless = BODYLESS.has(String(request.method).toUpperCase());
  const body = new TextEncoder().encode(bodyless ? '' : (request.body ?? ''));
  const controller = new AbortController();
  const reply = (message) => {
    if (done) return;
    done = true;
    timers.clearTimeout(deadline);
    body.fill(0);
    port.postMessage(message);
    port.close?.();
  };
  const deadline = timers.setTimeout(() => {
    reply({ error: 'ETIMEDOUT: the token request took too long' });
    controller.abort();
  }, EGRESS_MS);
  return (async () => {
    try {
      const response = await unfollowed(transport, {
        url: request.url,
        method: request.method,
        headers: request.headers,
        ...(bodyless ? {} : { body }),
        signal: controller.signal,
      });
      body.fill(0);
      const status = response.status;
      const moved = response.redirected || response.type === 'opaqueredirect';
      if (moved || status === 0 || (status >= 300 && status < 400)) {
        response.cancel?.();
        return reply({ error: 'EACCES: the token endpoint redirected' });
      }
      const read = await bytesOf(response.body, controller.signal);
      reply({ status: response.status, headers: pairs(response.headers), body: read });
    } catch (error) {
      const code = ['EACCES', 'ETIMEDOUT', 'ENOTCONN', 'ECANCELED', 'EIO'].includes(error?.code)
        ? error.code
        : 'EIO';
      reply({ error: `${code}: the token request failed` });
    }
  })();
}

export function unfollowed(transport, request) {
  const traits = transport?.traits;
  const honors =
    traits?.redirectPolicy === true ||
    (traits?.manualRedirects === true &&
      (traits.redirectHops === undefined || traits.redirectHops === false));
  if (!honors)
    return Promise.reject(
      new TypeError('the selected transport cannot honor this redirect policy')
    );
  return transport.fetch({ ...request, redirect: 'manual' });
}

const EVENT_FIELDS = [
  'event',
  'request',
  'state',
  'width',
  'height',
  'inset',
  'direction',
  'name',
  'placeholder',
  'record',
  'label',
  'intent',
  'code',
  'message',
];

export function frameEvent(data) {
  const known = { type: TYPE, v: 1 };
  for (const key of EVENT_FIELDS) if (Object.hasOwn(data, key)) known[key] = data[key];
  return known;
}

const UNSAID = 'a subscriber failed without a message';

function delivered(listener, value) {
  try {
    listener(value);
    return true;
  } catch (error) {
    let message = UNSAID;
    try {
      const read = error?.message;
      if (typeof read === 'string') message = read;
    } catch {}
    try {
      console.warn(`vault: ${message}`);
    } catch {}
    return false;
  }
}

export function vaultButtons({ document, origin, media, hold = async () => undefined }) {
  const buttons = new Set();
  let scheme = schemeOf(document, media);
  const stop = watchScheme(document, media, (next) => {
    scheme = next;
    for (const handle of buttons) handle.repaint();
  });
  function framed(file, kind, paint) {
    const element = document.createElement('iframe');
    element.title = 'Vault';
    element.dataset.vault = kind;
    element.style.border = '0';
    element.style.width = '0';
    element.style.height = '0';
    element.src = `${origin}/${file}`;
    const heard = new Set();
    const send = (message) => element.contentWindow?.postMessage(message, origin);
    const onMessage = (event) => {
      if (event.source !== element.contentWindow || event.origin !== origin) return;
      const data = event.data;
      if (data?.type !== TYPE || data.v !== 1 || typeof data.event !== 'string') return;
      const known = frameEvent(data);
      const deliver = () => {
        for (const listener of [...heard]) delivered(listener, known);
      };
      if (known.event === 'done' && typeof known.placeholder === 'string')
        void hold(known.placeholder).then(deliver);
      else deliver();
    };
    const handle = {
      repaint() {
        const message = paint(scheme);
        if (message) send(message);
      },
    };
    element.addEventListener('load', handle.repaint);
    buttons.add(handle);
    return {
      element,
      send,
      repaint: handle.repaint,
      listen(listener) {
        if (!heard.size) globalThis.addEventListener('message', onMessage);
        heard.add(listener);
        return () => {
          heard.delete(listener);
          if (heard.size) return;
          globalThis.removeEventListener('message', onMessage);
          buttons.delete(handle);
        };
      },
    };
  }
  function button() {
    let config = null;
    const frame = framed(
      'button.html',
      'button',
      (theme) => config && { type: TYPE, v: 1, op: 'button', button: { ...config, theme } }
    );
    return {
      element: frame.element,
      post(message) {
        if (message?.op !== 'button') return frame.send(message);
        config = message.button;
        frame.repaint();
      },
      listen: frame.listen,
    };
  }
  function valueFrame(request) {
    let config = {};
    const frame = framed('value.html', 'value', (theme) => ({
      type: TYPE,
      v: 1,
      op: 'value',
      request,
      config: { ...config, theme },
    }));
    return {
      element: frame.element,
      post(message) {
        if (message?.op !== 'value') return frame.send(message);
        config = { ...config, ...message.config };
        frame.repaint();
      },
      listen: frame.listen,
    };
  }
  return { button, valueFrame, close: stop };
}

const data = (reply) => {
  const { v, id, op, ...rest } = reply;
  return rest;
};

const maybe = (key, value) => (value === undefined || value === null ? {} : { [key]: value });

const QUERY = /(\b[a-z][\w+.-]*:\/\/[^\s?#'"`]*)[?#][^\s'"`]*/gi;

export function unqueried(text) {
  return String(text ?? '').replace(QUERY, '$1');
}

export const ENDPOINTS_PAGE_ONLY = "endpoints are set only by SLICC's own Settings on this device";

export const SETTINGS_PAGE_ONLY =
  "settings are changed only by SLICC's own Settings on this device";

async function named(call, op, fields) {
  try {
    return data(await call(op, fields));
  } catch (error) {
    throw Object.assign(new Error(unqueried(error.message)), { code: error.code });
  }
}

const ENTER = ['name', 'kind', 'provider', 'server', 'settings', 'replace'];

export function vaultPort({ call, state, button, valueFrame, framed = () => false }) {
  return {
    on: state.on,
    status: state.status,
    list: state.list,
    availability: state.availability,
    diagnostics: state.diagnostics,
    async audit(before, limit) {
      return data(await call('audit', { ...maybe('before', before), ...maybe('limit', limit) }));
    },
    async put(name, value, request, options = {}) {
      if (framed()) throw failure({ code: 'EACCES', message: TYPED_IN_FRAME });
      return data(
        await call('put', { ...options, name, value, ...maybe('request', request) }, { value })
      );
    },
    async enter(options = {}) {
      const { request } = await call('enter', picked(options, ENTER));
      return { request };
    },
    async cancel(request) {
      return (await call('cancel', { request })).state;
    },
    async remove(name, kind) {
      return data(await call('remove', { name, ...maybe('kind', kind) }));
    },
    async restore(name, kind) {
      return data(await call('restore', { name, ...maybe('kind', kind) }));
    },
    async import(kind, bytes, options = {}) {
      const fields = {
        kind,
        bytes,
        ...maybe('password', options.password),
        ...maybe('pick', options.pick),
      };
      return data(await call('import', fields, { value: options.password }));
    },
    async export(passphrase) {
      return (await call('export', { passphrase }, { value: passphrase })).bundle;
    },
    async lock() {
      await call('lock');
    },
    async dismissBackupReminder() {
      await call('dismissBackupReminder');
    },
    async endpoints(change = {}) {
      const add = change.add ?? {};
      return named(call, 'endpoints', {
        ...maybe('model', add.model),
        ...maybe('mcp', add.mcp),
        ...maybe('remove', change.remove),
      });
    },
    async unpin(names) {
      return named(call, 'endpoints', { unpin: names });
    },
    async settings(name, kind, settings) {
      return named(call, 'put', { name, kind, settings });
    },
    button,
    valueFrame,
  };
}

const CONSUME = ['ticket', 'stamp', 'path', 'resolved', 'argv', 'cwd', 'interpreters', 'trusted'];
const SESSION = [
  'stamp',
  'session',
  'host',
  'port',
  'protocol',
  'position',
  'verified',
  'verifiedBy',
  'anchor',
  'handshakeAt',
  'exit',
  'placeholders',
  'head',
  'scram',
];
const ANCHORS = ['stamp', 'session', 'host', 'port', 'protocol', 'exit'];
const KERNEL_OPS = {
  sessionMaterialize: { fields: SESSION, reply: ({ values }) => ({ values }) },
  sessionAnchors: { fields: ANCHORS, reply: ({ anchors, pins }) => ({ anchors, pins }) },
};

const refusal = (code, message) => ({ v: 1, error: { code, message } });
const picked = (req, keys) =>
  Object.fromEntries(keys.filter((key) => key in req).map((key) => [key, req[key]]));

async function kernelOp(call, req, { signal, away }) {
  const { fields, reply } = KERNEL_OPS[req.op];
  if (away()) return { v: 1, error: { code: 'ENOTCONN' } };
  try {
    return reply(await call(req.op, picked(req, fields), { signal, dropAway: true }));
  } catch (error) {
    return { v: 1, error: { code: typeof error?.code === 'string' ? error.code : 'EIO' } };
  }
}

function restrictedSealed(rest, policyReady, framed) {
  if (rest.op === 'endpoints') return refusal('EACCES', ENDPOINTS_PAGE_ONLY);
  if (rest.op === 'request' && rest.kind === 'value' && framed())
    return refusal('EINVAL', NO_VALUE_REQUESTS);
  if (rest.op === 'put' && !Object.hasOwn(rest, 'value'))
    return refusal('EACCES', SETTINGS_PAGE_ONLY);
  if (policyDependent(rest) && policyReady() !== true)
    return refusal('EACCES', 'the credential policy is unavailable');
  return null;
}

function dreamSealed({ op, names, shellGrants }) {
  if (kernelOAuthOp(op)) return oauthError('EACCES');
  if (op === 'materializeConsume') return { values: {}, placeholders: {} };
  if (op !== 'materialize' || shellGrants !== true || names !== undefined)
    return refusal('EACCES', NO_DREAM);
  const ticket = crypto.randomUUID().replaceAll('-', '');
  return { v: 1, ticket, expiresAt: Date.now() + GRANT_MS, real: {} };
}

export function sealedRelay({
  call,
  forward,
  users,
  onRequest,
  policyReady = () => true,
  away = () => false,
  ask = askRelay({ call }),
  framed = () => false,
  barrier,
  generation,
}) {
  const oauth = oauthRelay({ call, barrier, generation });
  return async (req, { signal } = {}) => {
    const { caller, ...rest } = req ?? {};
    if (kernelOAuthOp(rest.op)) return oauth(rest, caller, signal);
    const restricted = restrictedSealed(rest, policyReady, framed);
    if (restricted) return restricted;
    if (Object.hasOwn(KERNEL_OPS, rest.op ?? '')) return kernelOp(call, rest, { signal, away });
    if (away()) return refusal('ENOTCONN', NOT_CONNECTED);
    if (rest.op === 'ask') return ask(rest, caller, signal);
    const exec = rest.op === 'materialize' || rest.op === 'materializeConsume';
    if (exec && users() !== 'enforce')
      return refusal('EACCES', 'secrets reach programs only when kernel users are enforce');
    try {
      if (rest.op === 'materializeConsume') {
        const { values, placeholders } = await call('materializeConsume', picked(rest, CONSUME), {
          signal,
          dropAway: true,
        });
        return { values, placeholders };
      }
      const { reply } = await call(
        'sealed',
        { req: rest, stamp: caller },
        { signal, value: rest.value, dropAway: true }
      );
      if (rest.op === 'seal') forward();
      if (rest.op === 'request' && reply?.state === 'pending' && typeof reply.id === 'string')
        onRequest(rest, reply.id, caller);
      return reply;
    } catch (error) {
      return refusal(error.code, error.message);
    }
  };
}

function vaultState(now) {
  const createdAt = now();
  return {
    view: { welcomed: false, since: createdAt, status: null, list: null, placeholders: [] },
    timings: { createdAt, loads: 0, loadedAt: null, helloAt: null, welcomedAt: null },
  };
}

function vaultDiagnostics(view, timings) {
  return {
    welcomed: view.welcomed,
    locked: view.status?.locked ?? null,
    statusNull: view.status === null,
    capabilityKeys: Object.keys(view.status?.capabilities ?? {}).sort(),
    version: view.status?.version ?? null,
    ...timings,
  };
}

function snapshots({ now, timers, pending, view, timings }) {
  const listeners = {
    status: new Set(),
    list: new Set(),
    availability: new Set(),
    placeholders: new Set(),
    cancelled: new Set(),
  };
  let shown = 'connecting';
  let missed = 0;
  const emit = (type, value) => {
    for (const listener of [...listeners[type]]) if (!delivered(listener, value)) missed += 1;
  };
  const availability = () => {
    if (!view.welcomed) return now() - view.since >= WELCOME_MS ? 'waiting' : 'connecting';
    const late = [...pending.values()].some(
      (item) => item.sent && !item.held && now() - item.at >= ANSWER_MS
    );
    if (late) return 'waiting';
    return view.status?.locked ? 'locked' : 'ready';
  };
  const refresh = () => {
    const next = availability();
    if (next === shown) return;
    shown = next;
    emit('availability', next);
  };
  return {
    emit,
    heard(step) {
      const before = missed;
      step();
      return missed === before;
    },
    refresh,
    later: (ms) => timers.setTimeout(refresh, ms),
    on(type, listener) {
      if (!Object.hasOwn(listeners, type)) return () => undefined;
      listeners[type].add(listener);
      return () => listeners[type].delete(listener);
    },
    diagnostics: () => vaultDiagnostics(view, timings),
    status: () => view.status,
    list: () => view.list,
    availability,
  };
}

const away = (view, state) => !view.welcomed && state.availability() === 'waiting';

function dropAway(pending, view, state) {
  if (!away(view, state)) return;
  for (const [id, item] of pending) {
    if (!item.dropAway || item.sent) continue;
    pending.delete(id);
    item.reject(failure({ code: 'ENOTCONN', message: NOT_CONNECTED }));
  }
}

const READS = new Set(['list', 'audit']);

function dropSent(pending, asks) {
  for (const [id, item] of pending) {
    if (!item.sent) continue;
    if (READS.has(item.message.op) && !item.raw) {
      item.sent = null;
      continue;
    }
    pending.delete(id);
    asks.delete(id);
    item.reject(failure({ code: 'ENOTCONN', message: RECONNECTED }));
  }
}

function coreFrame(document) {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.tabIndex = -1;
  frame.title = 'SLICC vault';
  frame.setAttribute('aria-hidden', 'true');
  frame.dataset.vault = 'core';
  return frame;
}

export function vaultScrubber({ frame, origin, pair }) {
  let loaded = false;
  let open = null;
  frame.addEventListener('load', () => {
    loaded = true;
    if (!open) return;
    open.port.close();
    for (const item of open.pending.values())
      item.reject(failure({ code: 'ENOTCONN', message: RECONNECTED }));
    open = null;
  });
  const port = () => {
    if (open) return open;
    if (!loaded || !frame.contentWindow)
      throw failure({ code: 'ENOTCONN', message: NOT_CONNECTED });
    const { port1, port2 } = new MessageChannel();
    frame.contentWindow.postMessage({ type: TYPE, v: 1, op: 'hello', role: 'agent' }, origin, [
      port2,
    ]);
    const made = { port: port1, pending: new Map(), serial: 0 };
    port1.onmessage = ({ data: reply }) => {
      const item = made.pending.get(reply?.id);
      if (!item) return;
      made.pending.delete(reply.id);
      if (reply.error) item.reject(failure(reply.error, item.text));
      else if (typeof reply.texts?.[0] === 'string') item.resolve(reply.texts[0]);
      else item.reject(failure({ code: 'EIO', message: 'the vault answered no text' }));
    };
    port1.start?.();
    open = made;
    return made;
  };
  return async (text) => {
    const now = pair();
    if (!now?.needed) return text;
    if (!now.ready) throw failure({ code: 'EACCES', message: 'unlock the vault to continue' });
    const made = port();
    const id = ++made.serial;
    return new Promise((resolve, reject) => {
      made.pending.set(id, { resolve, reject, text });
      made.port.postMessage({ v: 1, id, op: 'redact', texts: [text] });
    });
  };
}

function vaultCaller({ pending, asks, view, post, state, next, now }) {
  return (
    op,
    fields = {},
    { value, signal, transfer = [], dropAway = false, held = false, asked, raw = false } = {}
  ) => {
    if (signal?.aborted)
      return Promise.reject(failure({ code: 'ECANCELED', message: 'cancelled' }));
    const id = next();
    const message = { ...fields, v: 1, id, op };
    if (asked) asks.set(id, asked);
    return new Promise((resolve, reject) => {
      const item = {
        message,
        transfer,
        value,
        resolve,
        reject,
        sent: null,
        at: now(),
        dropAway,
        held,
        raw,
      };
      pending.set(id, item);
      signal?.addEventListener?.(
        'abort',
        () => {
          if (pending.delete(id)) reject(failure({ code: 'ECANCELED', message: 'cancelled' }));
          state.refresh();
        },
        { once: true }
      );
      if (view.welcomed) post(item);
    });
  };
}

export function forwardState(view, epoch) {
  return {
    forwardEpoch: () =>
      view.welcomed && view.status?.capabilities?.forward === 1 && view.status.locked !== true
        ? epoch()
        : null,
    forwardBlocked: () =>
      view.welcomed && view.status?.locked === true ? 'vault-locked' : 'vault-unavailable',
    scrubEpoch: () => (view.welcomed && view.status?.capabilities?.mcpScrub === 2 ? epoch() : null),
    classifyEpoch: () =>
      view.welcomed &&
      view.status?.capabilities?.mcpScrub === 2 &&
      view.status.capabilities.mcpClassify === 1
        ? epoch()
        : null,
  };
}

function forwardingPort(call, view) {
  return {
    async seal(fields) {
      return data(await call('seal', fields, { value: fields.value }));
    },
    answer: (request, status, fields = {}) => call('answer', { ...fields, request, state: status }),
    async forward(
      { head, body, owner, exit, rawTraits, bodyPresent, streamCredit },
      port,
      { signal } = {}
    ) {
      const fields = {
        head,
        owner,
        exit,
        rawTraits,
        bodyPresent,
        streamCredit,
        ...maybe('body', body),
      };
      return data(await call('forward', fields, { signal, transfer: [port], dropAway: true }));
    },
    scrubForward(
      { head, body, owner, exit, rawTraits, bodyPresent, streamCredit },
      port,
      { signal } = {}
    ) {
      if (!view.welcomed)
        return Promise.reject(failure({ code: 'ENOTCONN', message: NOT_CONNECTED }));
      const fields = {
        head,
        owner,
        exit,
        rawTraits,
        bodyPresent,
        streamCredit,
        ...maybe('body', body),
      };
      return call('forward', fields, { signal, transfer: [port], raw: true });
    },
    classifyDestination(url, { signal } = {}) {
      if (!view.welcomed)
        return Promise.reject(failure({ code: 'ENOTCONN', message: NOT_CONNECTED }));
      return call('classify', { url }, { signal, raw: true });
    },
  };
}

function listedPlaceholders(view, state, list) {
  view.placeholders =
    Array.isArray(list) && list.every((item) => typeof item === 'string') ? [...list] : [];
  state.emit('placeholders', view.placeholders);
}

function vaultAnswerer(pending, asks, forward) {
  return (reply) => {
    asks.delete(reply.id);
    const item = pending.get(reply.id);
    if (!item) return;
    pending.delete(reply.id);
    if (item.raw) item.resolve(reply);
    else if (reply.error) item.reject(failure(reply.error, item.value));
    else {
      if (SCRUBBING.has(item.message.op)) forward();
      item.resolve(reply);
    }
  };
}

function rawAnswer(pending, answer, message) {
  if (!pending.get(message?.id)?.raw) return false;
  answer(message);
  return true;
}

function ended(message, { asks, state, onCancelled }) {
  if (message.event === 'asked') {
    const asked = asks.get(message.call);
    asks.delete(message.call);
    return asked?.(message.request);
  }
  onCancelled(message.request, message.kind);
  state.emit('cancelled', {
    request: message.request,
    kind: message.kind,
    state: message.state ?? 'cancelled',
  });
}

function relayOf(view, state, { ask, ...options }) {
  const asks = askRelay({ call: options.call, ...ask });
  const relay = sealedRelay({ ...options, away: () => away(view, state), ask: asks });
  return async (req, context) => (dreaming(req?.caller) ? dreamSealed(req) : relay(req, context));
}

function listing(state, timers) {
  return (placeholder) =>
    new Promise((resolve) => {
      const settle = () => {
        timers.clearTimeout(timer);
        stop();
        resolve();
      };
      const timer = timers.setTimeout(settle, HOLD_MS);
      const stop = state.on('placeholders', (list) => {
        if (list.includes(placeholder)) settle();
      });
    });
}

function vaultAgent({ frame, origin, pair, loads }) {
  return (worker) => {
    if (!loads() || !frame.contentWindow) return;
    const { port1, port2 } = new MessageChannel();
    frame.contentWindow.postMessage({ type: TYPE, v: 1, op: 'hello', role: 'agent' }, origin, [
      port2,
    ]);
    worker.postMessage({ vault: port1, scrub: pair() }, [port1]);
  };
}

async function vaultListing(call, view, state) {
  try {
    view.list = (await call('list')).list;
    state.emit('list', view.list);
  } catch {}
}

function scrubBarrier(view, state, pair, take, placeholders, forward, workers) {
  return ({ placeholders: listed, scrub: next }, options) => {
    if (!view.welcomed || next.version < (pair()?.version ?? 0))
      throw Object.assign(new Error(), { code: 'ENOTCONN' });
    take(next);
    const shown = state.heard(() => placeholders(listed));
    forward();
    if (!shown) throw Object.assign(new Error(), { code: 'ENOTCONN' });
    return workers.wait(next, options);
  };
}

export function createVault({
  origin,
  document = globalThis.document,
  storage = globalThis.localStorage,
  timers = globalThis,
  now = Date.now,
  media = globalThis.matchMedia?.('(prefers-color-scheme: dark)') ?? null,
  transport = null,
  users = () => 'off',
  policyReady = () => true,
  onRequest = () => {},
  onCancelled = () => {},
  onRefresh = () => {},
  ask = {},
  framed = () => false,
}) {
  const pending = new Map();
  const asks = new Map();
  const workers = new ScrubWorkers(timers);
  const { view, timings } = vaultState(now);
  const state = snapshots({ now, timers, pending, view, timings });
  const buttons = vaultButtons({ document, origin, media, hold: listing(state, timers) });
  const frame = coreFrame(document);
  let serial = 0;
  let epoch = 0;
  let page = null;
  let scrub = stored(storage);
  let namedGid;
  let sentGid;

  const pair = () => (scrub ? { ...scrub } : null);
  const placeholders = (list) => listedPlaceholders(view, state, list);
  const forward = () => {
    for (const worker of workers) worker.postMessage({ scrub: pair() }, []);
  };
  const take = (next) => {
    const taken = pairOf(next);
    if (!taken || JSON.stringify(taken) === JSON.stringify(scrub)) return;
    scrub = taken;
    keepScrub(storage, taken, forward);
  };
  const post = (item) => {
    item.sent = page;
    item.at = now();
    page.postMessage(item.message, item.transfer);
    state.later(ANSWER_MS);
  };

  const call = vaultCaller({ pending, asks, view, post, state, next: () => ++serial, now });

  const answer = vaultAnswerer(pending, asks, forward);

  function event(message, ports) {
    if (message.event === 'status') {
      const relock = Boolean(view.status?.locked) !== Boolean(message.status?.locked);
      view.status = message.status;
      take(view.status?.scrub);
      if (relock)
        for (const worker of workers)
          worker.postMessage({ locked: Boolean(view.status?.locked) }, []);
      state.emit('status', view.status);
    } else if (message.event === 'placeholders') {
      take(message.scrub);
      placeholders(message.placeholders);
    } else if (message.event === 'changed') void vaultListing(call, view, state);
    else if (message.event === 'egress' && ports[0] && transport)
      void answerEgress(transport, message.request, ports[0], { timers });
    else if (message.event === 'asked' || message.event === 'cancelled')
      ended(message, { asks, state, onCancelled });
    else if (message.event === 'refresh') onRefresh(message);
  }

  const welcomes = (port, generation) => port === page && generation === epoch && view.welcomed;

  function receive(port, message, ports, generation) {
    if (port !== page || generation !== epoch) return;
    if (rawAnswer(pending, answer, message)) return state.refresh();
    if (message?.v !== 1) return;
    if (message.op === 'welcome') {
      view.welcomed = true;
      timings.welcomedAt = now();
      view.status = message.status;
      take(view.status?.scrub);
      placeholders(message.placeholders);
      state.emit('status', view.status);
      if (!welcomes(port, generation)) return state.refresh();
      for (const item of pending.values()) if (!item.sent) post(item);
      void vaultListing(call, view, state);
      void call('placeholders')
        .then((reply) => placeholders(reply.placeholders))
        .catch(() => {});
    } else if (message.op === 'refused') view.welcomed = false;
    else if (typeof message.id === 'number') answer(message);
    else if (typeof message.event === 'string') event(message, ports);
    state.refresh();
  }

  const agent = vaultAgent({ frame, origin, pair, loads: () => timings.loads });

  async function hello() {
    workers.invalidate();
    const generation = ++epoch;
    view.welcomed = false;
    view.status = null;
    placeholders([]);
    state.emit('status', null);
    state.refresh();
    if (!frame.contentWindow) return;
    sentGid = namedGid;
    const { port1, port2 } = new MessageChannel();
    page?.close();
    dropSent(pending, asks);
    page = port1;
    view.welcomed = false;
    view.since = now();
    timings.helloAt = view.since;
    port1.onmessage = ({ data: message, ports }) =>
      receive(port1, message, ports ?? [], generation);
    port1.start?.();
    const sudo = Number.isInteger(sentGid) ? { sudoGid: sentGid } : {};
    frame.contentWindow.postMessage(
      { type: TYPE, v: 1, op: 'hello', role: 'page', ...sudo },
      origin,
      [port2]
    );
    timers.setTimeout(() => dropAway(pending, view, state), WELCOME_MS);
    state.later(WELCOME_MS);
    state.refresh();
  }

  frame.addEventListener('load', () => {
    timings.loads += 1;
    timings.loadedAt = now();
    void hello();
    for (const worker of workers) agent(worker);
  });
  frame.src = `${origin}/`;
  document.body.append(frame);
  timers.setTimeout(() => dropAway(pending, view, state), WELCOME_MS);
  state.later(WELCOME_MS);

  return {
    origin,
    frame,
    port: vaultPort({ call, state, ...buttons, framed }),
    call,
    sealed: relayOf(view, state, {
      call,
      forward,
      users,
      policyReady,
      onRequest,
      ask,
      framed,
      generation: () => workers.generation,
      barrier: scrubBarrier(view, state, pair, take, placeholders, forward, workers),
    }),
    ...forwardState(view, () => epoch),
    placeholders: () => [...view.placeholders],
    scrub: pair,
    scrubText: vaultScrubber({ frame, origin, pair }),
    ...forwardingPort(call, view),
    attach: (worker) => workers.attach(worker, agent),
    reconnect: () => (timings.loads ? hello() : Promise.resolve()),
    sudoGid(gid) {
      namedGid = Number.isInteger(gid) ? gid : undefined;
      return timings.loads && namedGid !== sentGid ? hello() : Promise.resolve();
    },
    close() {
      workers.invalidate();
      epoch += 1;
      view.welcomed = false;
      view.status = null;
      placeholders([]);
      state.emit('status', null);
      state.refresh();
      buttons.close();
      page?.close();
      frame.remove();
    },
  };
}

export async function nameSudoGid(vault, kernel, storage) {
  const gid = await sudoGidOf(kernel).catch(() => undefined);
  forgetSudoGid(storage);
  return vault.sudoGid(gid);
}

export function forgetSudoGid(storage) {
  try {
    storage.removeItem(SUDO_KEY);
  } catch (error) {
    if (!refused(error)) throw error;
  }
}

export function takesSealed(version) {
  const [major, minor] = (/^(\d+)\.(\d+)\./.exec(version ?? '') ?? []).slice(1).map(Number);
  return major > 1 || (major === 1 && minor >= 68);
}

export function sealedOption(version, vault, { forwardVersion, fetch } = {}) {
  if (!takesSealed(version)) return {};
  const request = (req, context) => vault.sealed(req, context);
  return {
    sealed: forwardVersion === 1 && typeof fetch === 'function' ? { request, fetch } : request,
  };
}

const FNOX_SEED = [
  'set -e',
  'mkdir -p "$1"',
  'chown 0:0 "$1"',
  'chmod 0755 "$1"',
  '[ -e "$1/config.toml" ] || printf "%s" "$2" > "$1/config.toml"',
  'chown 0:0 "$1/config.toml"',
  'chmod 0644 "$1/config.toml"',
].join('; ');

export const FNOX_FILE = `${FNOX_DIR}/config.toml`;

const rooted = (stat, kind, mode) =>
  stat?.[kind] === true &&
  stat.isSymbolicLink !== true &&
  stat.uid === 0 &&
  stat.gid === 0 &&
  (stat.mode & 0o7777) === mode;

export async function fnoxSeeded(client) {
  const [dir, file] = await Promise.all([
    client.fs.lstat(FNOX_DIR),
    client.fs.lstat(FNOX_FILE),
  ]).catch(() => []);
  return rooted(dir, 'isDirectory', 0o755) && rooted(file, 'isFile', 0o644) && file.size > 0;
}

async function fnoxChecked(kernel, attach) {
  let client;
  try {
    client = await attach(await kernel.connect());
    return await fnoxSeeded(client);
  } catch {
    return false;
  } finally {
    await client?.close().catch(() => undefined);
  }
}

export async function seedFnox(kernel, attach) {
  if (attach && (await fnoxChecked(kernel, attach))) return false;
  const { status, stderr } = await kernel.run(
    ['bash', '-c', FNOX_SEED, 'fnox', FNOX_DIR, FNOX_CONFIG],
    {
      cwd: '/',
    }
  );
  if (status) throw new Error(stderr.trim() || `the fnox config setup exited with ${status}`);
  return true;
}
