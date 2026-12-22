import { explained, FORWARD_CAUSES, scopedCause, scrubExplained, vaultCause } from './causes.js';
import { hasPlaceholder } from './placeholders.js';
import { checkRedirect } from './redirects.js';
import { denial } from './rights.js';

export const FORWARD_BODY_MAX = 64 * 1024 * 1024;
export const FORWARD_CHUNK_MAX = 32 * 1024;
export const FORWARD_QUEUE_MAX = 2 * 1024 * 1024;
export const FORWARD_WAIT_MS = 120000;
export const SCRUB_ASK_MS = 5000;

const CREDENTIALED = {
  request: 'the credentialed request',
  transport: 'the credentialed transport',
  redirected: 'credentialed request redirected; not followed',
  explain: explained,
};
const SCRUBBED = {
  request: 'the request',
  transport: 'the transport',
  redirected: 'request redirected; not followed',
  explain: scrubExplained,
};

const LOCAL = Symbol();
const UNANSWERED = Symbol();
const failure = (message, status = 502, cause) =>
  Object.assign(new Error(message), {
    status,
    code: status === 403 ? 'EACCES' : 'EIO',
    [LOCAL]: true,
    ...(Object.hasOwn(FORWARD_CAUSES, cause ?? '') ? { cause } : {}),
  });
const refused = (cause, status = 403, code, words = CREDENTIALED) =>
  failure(`${words.request} was refused (${cause}): ${words.explain(cause, code)}`, status, cause);
const tooLarge = (words) => refused('body-too-large', 413, undefined, words);
const byVault = (result) =>
  result?.refused
    ? refused(vaultCause(result.refused.cause) ?? 'vault-refused')
    : refused('vault-reply');

function sameHead(original, head) {
  return (
    head?.method === original.method &&
    head.url === original.url &&
    Array.isArray(head.headers) &&
    head.headers.length === original.headers.length &&
    head.headers.every(
      (pair, i) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        pair[0] === original.headers[i][0] &&
        typeof pair[1] === 'string' &&
        !/[\r\n\0]/.test(pair[1])
    )
  );
}

const approved = (original, head) => sameHead(original, head) && !hasPlaceholder(head);

async function within(work, signal, ms = FORWARD_WAIT_MS, words = CREDENTIALED) {
  signal.throwIfAborted();
  let timer;
  let abort;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(failure(`${words.request} timed out`)), ms);
        abort = () => reject(failure(`${words.request} was cancelled`));
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

async function collected(request, max, signal, words = CREDENTIALED) {
  if (request.body !== undefined) {
    if (!(request.body instanceof Uint8Array)) throw refused('body-framing', 403, undefined, words);
    if (request.body.byteLength > max) throw tooLarge(words);
    return request.body;
  }
  const chunks = [];
  let length = 0;
  const iterator = request.bodyStream[Symbol.asyncIterator]();
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await within(iterator.next(), signal, FORWARD_WAIT_MS, words);
      if (next.done) break;
      if (!(next.value instanceof Uint8Array)) throw refused('body-framing', 403, undefined, words);
      length += next.value.byteLength;
      if (length > max) throw tooLarge(words);
      chunks.push(next.value.slice());
    }
  } finally {
    void Promise.resolve(iterator.return?.()).catch(() => {});
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function validResponse(data) {
  return (
    Number.isInteger(data.status) &&
    data.status >= 100 &&
    data.status <= 599 &&
    typeof data.statusText === 'string' &&
    typeof data.url === 'string' &&
    Array.isArray(data.headers) &&
    data.headers.every(
      (pair) => Array.isArray(pair) && pair.length === 2 && pair.every((v) => typeof v === 'string')
    ) &&
    data.headers.flat().reduce((size, text) => size + text.length, 0) <= 256 * 1024
  );
}

function exchange(signal, onFailure, maxQueue = FORWARD_QUEUE_MAX, words = CREDENTIALED) {
  const { port1, port2 } = new MessageChannel();
  const chunks = [];
  let bytes = 0;
  let ended = false;
  let error;
  let wake;
  let room;
  let credit;
  let expected = 0;
  let headerResolve;
  let headerReject;
  let headerSeen = false;
  const head = new Promise((resolve, reject) => {
    headerResolve = resolve;
    headerReject = reject;
  });
  head.catch(() => {});
  const close = (reason) => {
    if (ended) return;
    ended = true;
    error = reason;
    if (reason) {
      chunks.length = 0;
      bytes = 0;
    }
    headerReject(reason ?? failure('the vault returned no response'));
    credit?.reject(reason ?? failure('the vault returned no credit'));
    wake?.();
    room?.();
    port1.close();
    port2.close();
    signal.removeEventListener('abort', abort);
    if (reason) onFailure();
  };
  const abort = () => close(failure(`${words.request} was cancelled`));
  signal.addEventListener('abort', abort, { once: true });
  const received = {
    response(data) {
      if (headerSeen || !validResponse(data))
        return close(failure('the vault returned an invalid response'));
      headerSeen = true;
      headerResolve(data);
    },
    body(data) {
      if (!headerSeen || !(data.chunk instanceof Uint8Array))
        return close(failure('the vault returned an invalid body'));
      bytes += data.chunk.byteLength;
      if (bytes > maxQueue) return close(failure('the response queue is full'));
      chunks.push(data.chunk);
      wake?.();
    },
    credit(data) {
      if (!credit || data.bytes !== expected)
        return close(failure('the vault returned invalid credit'));
      const waiting = credit;
      credit = null;
      waiting.resolve();
    },
    end: () => close(),
    error: () => close(failure(`${words.transport} failed`)),
  };
  port1.onmessage = ({ data }) => {
    if (ended) return;
    if (!Object.hasOwn(received, data?.op))
      return close(failure('the vault returned an invalid message'));
    received[data.op](data);
  };
  port1.start();
  return {
    port: port2,
    head,
    close,
    send: (data) => {
      if (ended) throw error ?? failure('the response stream is closed');
      port1.postMessage(data);
    },
    async push(chunk) {
      for (let offset = 0; offset < chunk.byteLength; offset += FORWARD_CHUNK_MAX) {
        while (!ended && bytes >= maxQueue / 2) {
          await within(
            new Promise((resolve) => {
              room = resolve;
            }),
            signal,
            FORWARD_WAIT_MS,
            words
          );
          room = null;
        }
        if (ended) throw error ?? failure('the response stream is closed');
        const part = chunk.slice(offset, offset + FORWARD_CHUNK_MAX);
        expected = part.byteLength;
        const acknowledged = new Promise((resolve, reject) => {
          credit = { resolve, reject };
        });
        port1.postMessage({ op: 'body', chunk: part }, [part.buffer]);
        await within(acknowledged, signal, FORWARD_WAIT_MS, words);
      }
    },
    body: (async function* () {
      for (;;) {
        const chunk = chunks.shift();
        if (chunk) {
          bytes -= chunk.byteLength;
          room?.();
          yield chunk;
          continue;
        }
        if (ended) {
          if (error) throw error;
          return;
        }
        await within(
          new Promise((resolve) => {
            wake = resolve;
          }),
          signal,
          FORWARD_WAIT_MS,
          words
        );
        wake = null;
      }
    })(),
  };
}

const carries = (selected) =>
  selected?.rawTraits?.manualRedirects === true &&
  selected.rawTraits.encodedBodies === false &&
  Number.isSafeInteger(selected.maxRequestBody) &&
  selected.maxRequestBody >= 0;

const routeCause = (why) =>
  Object.hasOwn(FORWARD_CAUSES, why ?? '') ? why : 'exit-not-credentialed';

function selectedFor(request, options) {
  if (request.v !== 1) throw refused('protocol-version');
  if (request.caller?.users !== 'enforce') throw refused('users-off');
  const denied = denial(request.caller, 'vault');
  if (denied) throw refused(denied);
  if (request.body !== undefined && request.bodyStream !== undefined) throw refused('body-framing');
  const epoch = options.vault.forwardEpoch();
  if (!Number.isSafeInteger(epoch) || epoch < 1)
    throw refused(
      options.vault.forwardBlocked?.() === 'vault-locked' ? 'vault-locked' : 'vault-unavailable'
    );
  if (options.ready() !== true && options.paused() !== true)
    throw refused(unready(options.unready));
  let why = 'exit-not-credentialed';
  const selected = options.select(request.url, (cause) => {
    why = cause;
  });
  if (!carries(selected)) throw refused(routeCause(why));
  if (selected.active() !== true) throw refused('route-inactive');
  return {
    selected,
    epoch,
    max: Math.min(FORWARD_BODY_MAX, selected.maxRequestBody),
    mcpOnly: options.ready() !== true,
  };
}

const UNREADY = new Set([
  'policy-syncing',
  'policy-missing',
  'policy-unaccepted',
  'policy-unavailable',
]);

function unready(why) {
  const cause = why?.();
  return UNREADY.has(cause) ? cause : 'policy-syncing';
}

function mcpBody(result, present, max, words = CREDENTIALED) {
  if (result.bodyComplete !== true || Object.hasOwn(result, 'body') !== present)
    throw refused('vault-reply', 403, undefined, words);
  if (present && !(result.body instanceof Uint8Array))
    throw refused('vault-reply', 403, undefined, words);
  if (present && result.body.byteLength > max) throw tooLarge(words);
  return result.body;
}

async function admittedBody(request, original, selected, max, signal, ask, discard) {
  const present = request.body !== undefined || request.bodyStream !== undefined;
  let result = await ask();
  let body;
  let bodyStream;
  if (result?.needsBody === true) {
    discard();
    if (!present) throw refused('vault-reply');
    body = await collected(request, max, signal);
    result = await ask(body);
    if (result?.mode !== 'mcp') throw byVault(result);
  }
  if (!approved(original, result?.head)) throw byVault(result);
  if (result.mode === 'secret') {
    if (Object.hasOwn(result, 'body') || Object.hasOwn(result, 'bodyComplete'))
      throw refused('vault-reply');
    if (request.bodyStream && selected.streamingBodies === true) bodyStream = request.bodyStream;
    else body = present ? await collected(request, max, signal) : undefined;
  } else if (result.mode === 'mcp') {
    body = mcpBody(result, present, max);
  } else throw refused('vault-reply');
  return { head: result.head, body, bodyStream, mode: result.mode };
}

function forwarding(signal, words) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  let cancelled = false;
  const flow = { controller, abort, relay: null, raw: null, offs: [] };
  const clean = () => {
    signal.removeEventListener('abort', abort);
    for (const off of flow.offs.splice(0)) off();
  };
  flow.cancel = async () => {
    if (cancelled) return;
    cancelled = true;
    abort();
    flow.relay?.close(failure(`${words.request} was cancelled`));
    clean();
    await Promise.resolve()
      .then(() => flow.raw?.cancel())
      .catch(() => {});
  };
  flow.open = () => {
    controller.signal.throwIfAborted();
    flow.relay = exchange(
      controller.signal,
      () => {
        void flow.cancel();
      },
      FORWARD_QUEUE_MAX,
      words
    );
    return flow.relay;
  };
  return flow;
}

async function dispatched(flow, selected, original, { head, body, bodyStream }, words) {
  const { controller, relay } = flow;
  const headers = head.headers.filter(
    ([name]) => !['content-length', 'transfer-encoding'].includes(name.toLowerCase())
  );
  controller.signal.throwIfAborted();
  let raw = await within(
    Promise.resolve(
      selected.fetch({
        ...head,
        headers,
        redirect: 'manual',
        ...(body === undefined ? {} : { body }),
        ...(bodyStream === undefined ? {} : { bodyStream }),
        signal: controller.signal,
      })
    ).then((response) => {
      flow.raw = response;
      if (controller.signal.aborted)
        void Promise.resolve()
          .then(() => response.cancel())
          .catch(() => {});
      return response;
    }),
    controller.signal,
    FORWARD_WAIT_MS,
    words
  );
  if (raw.opaqueRedirect === true || raw.type === 'opaqueredirect' || raw.status === 0) {
    await within(
      Promise.resolve()
        .then(() => raw.cancel())
        .catch(() => {}),
      controller.signal,
      FORWARD_WAIT_MS,
      words
    );
    raw = {
      status: 502,
      statusText: 'Bad Gateway',
      headers: [['content-type', 'text/plain; charset=utf-8']],
      url: original.url,
      body: (async function* () {
        yield new TextEncoder().encode(words.redirected);
      })(),
      cancel: async () => {},
    };
    flow.raw = raw;
  } else await checkRedirect({ url: original.url, redirect: 'manual' }, raw);
  relay.send({
    op: 'response',
    status: raw.status,
    statusText: raw.statusText,
    url: raw.url ?? original.url,
    redirected: false,
    headers: raw.headers,
  });
  const pumping = (async () => {
    for await (const chunk of raw.body) {
      if (!(chunk instanceof Uint8Array)) throw failure('the transport returned invalid bytes');
      await relay.push(chunk);
    }
    relay.send({ op: 'end' });
  })();
  pumping.catch((error) => {
    try {
      relay.send({ op: 'error', message: String(error?.message ?? error) });
    } catch {
      void flow.cancel();
    }
  });
  const scrubbed = await within(relay.head, controller.signal, FORWARD_WAIT_MS, words);
  return {
    status: scrubbed.status,
    statusText: scrubbed.statusText,
    url: scrubbed.url,
    redirected: false,
    headers: scrubbed.headers.filter(
      ([name]) =>
        !['content-length', 'content-encoding', 'transfer-encoding'].includes(name.toLowerCase())
    ),
    body: (async function* () {
      try {
        yield* relay.body;
      } finally {
        await flow.cancel();
      }
    })(),
    cancel: flow.cancel,
  };
}

export function createForwarder({
  vault,
  select,
  ready,
  unready,
  paused = () => false,
  policyEpoch = () => 0,
  onPolicyChange = () => () => {},
}) {
  return async (request, { signal }) => {
    signal.throwIfAborted();
    const { selected, epoch, max, mcpOnly } = selectedFor(request, {
      vault,
      select,
      ready,
      unready,
      paused,
    });
    const policy = policyEpoch();
    const present = request.body !== undefined || request.bodyStream !== undefined;
    const original = { method: request.method, url: request.url, headers: request.headers };
    const flow = forwarding(signal, CREDENTIALED);
    const current = () =>
      (ready() === true || paused() === true) &&
      policyEpoch() === policy &&
      vault.forwardEpoch() === epoch &&
      selected.active() === true;
    const changed = () => {
      if (!current()) flow.abort();
    };
    flow.offs.push(
      vault.port.on('status', changed),
      vault.port.on('availability', changed),
      selected.onChange?.(changed) ?? (() => {}),
      onPolicyChange(changed)
    );
    try {
      const ask = async (body) => {
        const relay = flow.open();
        return within(
          vault
            .forward(
              {
                head: original,
                owner: request.caller,
                exit: selected.exit,
                rawTraits: selected.rawTraits,
                bodyPresent: present,
                streamCredit: true,
                ...(body === undefined ? {} : { body }),
              },
              relay.port,
              { signal: flow.controller.signal }
            )
            .catch((error) => {
              throw error?.[LOCAL]
                ? error
                : refused(vaultCause(error?.cause) ?? 'vault-error', 403, error?.code);
            }),
          flow.controller.signal
        );
      };
      const admitted = await admittedBody(
        request,
        original,
        selected,
        max,
        flow.controller.signal,
        ask,
        () => flow.relay.close()
      );
      if (mcpOnly && admitted.mode !== 'mcp') throw refused('policy-paused');
      if (!current()) throw refused('changed');
      return await dispatched(flow, selected, original, admitted, CREDENTIALED);
    } catch (error) {
      await flow.cancel();
      throw error?.[LOCAL] ? error : failure('the credentialed transport failed');
    }
  };
}

const deny = (cause, code) =>
  refused(cause, cause === 'body-too-large' ? 413 : 403, code, SCRUBBED);
const reclassified = (reply) =>
  reply?.v === 1 &&
  reply.op === 'forward' &&
  ((keys(reply, 'v', 'id', 'op', 'unmatched') && reply.unmatched === true) ||
    reply.scope === 'conservative');
const SCRUB_REPLY = new Set(['mode', 'head', 'bodyComplete', 'body', 'scrubOnly', 'scope']);

function keys(fields, ...names) {
  const own = Object.keys(fields);
  return own.length === names.length && names.every((name) => Object.hasOwn(fields, name));
}

const refusalOf = (fields) =>
  typeof fields.refused?.cause === 'string' && Number.isInteger(fields.refused.status);

function registered(reply) {
  if (Object.hasOwn(reply, 'error')) return { deny: 'vault-error', code: reply.error?.code };
  const { v, id, op, ...fields } = reply;
  if (v !== 1 || op !== 'forward' || fields.scope !== 'registered') return { deny: 'vault-reply' };
  if (refusalOf(fields) && keys(fields, 'scope', 'refused'))
    return { deny: scopedCause(fields.refused.cause) ?? 'vault-refused' };
  if (fields.needsBody === true && keys(fields, 'scope', 'needsBody')) return { needsBody: true };
  if (
    fields.mode === 'mcp' &&
    fields.scrubOnly === true &&
    Object.keys(fields).every((name) => SCRUB_REPLY.has(name))
  )
    return { scrubbed: fields };
  return { deny: 'vault-reply' };
}

function verdict(reply) {
  if (Object.hasOwn(reply, 'error')) return { plain: true };
  if (reply.v !== 1 || reply.op !== 'forward' || reply.scope !== 'registered')
    return { plain: true };
  return registered(reply);
}

async function answered(ask, signal, wait) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(UNANSWERED), wait);
    signal.addEventListener('abort', () => resolve(UNANSWERED), { once: true });
  });
  const reply = await Promise.race([ask().catch(() => UNANSWERED), late]);
  clearTimeout(timer);
  return reply;
}

async function classified(ask, signal, wait) {
  const reply = await answered(ask, signal, wait);
  return reply === UNANSWERED ? { plain: true } : verdict(reply);
}

export function destinationOf(raw) {
  const cut = String(raw).split(/[?#]/, 1)[0];
  const parts = /^([a-z][a-z0-9+.-]*:[/\\]*)([^/\\]*)(.*)$/is.exec(cut);
  if (!parts) return cut;
  const [, scheme, authority, path] = parts;
  return `${scheme}${authority.slice(authority.lastIndexOf('@') + 1)}${path}`;
}

function destined(reply) {
  if (reply === UNANSWERED || Object.hasOwn(reply, 'error')) return { plain: true };
  const { v, id, op, ...fields } = reply;
  if (v !== 1 || op !== 'classify' || fields.scope !== 'registered') return { plain: true };
  return keys(fields, 'scope') ? { registered: true } : { deny: 'vault-reply' };
}

async function scrubbedFirst(context, wait) {
  const { vault, epoch, request, flow, ask } = context;
  if (vault.classifyEpoch?.() !== epoch) return classified(ask, flow.controller.signal, wait);
  const url = destinationOf(request.url);
  const destination = destined(
    await answered(
      () => vault.classifyDestination(url, { signal: flow.controller.signal }),
      flow.controller.signal,
      wait
    )
  );
  return destination.plain ? destination : { classified: destination };
}

async function afterClassify(first, { vault, epoch, route, flow, ask }) {
  if (!first.classified) return first;
  if (first.classified.deny) throw deny(first.classified.deny);
  scrubSelected(route);
  if (vault.scrubEpoch() !== epoch) throw deny('changed');
  return bound(ask, flow);
}

function scrubSelected(route) {
  const { selected } = route;
  if (!carries(selected)) throw deny(routeCause(route.why));
  if (selected.active() !== true) throw deny('route-inactive');
  return selected;
}

async function bound(ask, flow, body) {
  const reply = await within(
    ask(body).catch((error) => {
      throw deny('vault-error', error?.code);
    }),
    flow.controller.signal,
    FORWARD_WAIT_MS,
    SCRUBBED
  );
  if (reclassified(reply)) throw deny('changed');
  return registered(reply);
}

async function scrubbedBody(first, { request, present, max, flow, ask }) {
  if (!first.needsBody) return first.scrubbed;
  flow.relay.close();
  if (!present) throw deny('vault-reply');
  const body = await collected(request, max, flow.controller.signal, SCRUBBED);
  const again = await bound(ask, flow, body);
  if (again.deny) throw deny(again.deny, again.code);
  if (!again.scrubbed) throw deny('vault-reply');
  return again.scrubbed;
}

async function scrubbedSend(first, context) {
  const { vault, epoch, route, original, present, flow } = context;
  if (first.deny) throw deny(first.deny, first.code);
  const selected = scrubSelected(route);
  const current = () => vault.scrubEpoch() === epoch && selected.active() === true;
  const changed = () => {
    if (!current()) flow.abort();
  };
  flow.offs.push(
    vault.port.on('status', changed),
    vault.port.on('availability', changed),
    selected.onChange(changed)
  );
  const max = Math.min(FORWARD_BODY_MAX, selected.maxRequestBody);
  const scrubbed = await scrubbedBody(first, { ...context, max });
  if (scrubbed.scope !== 'registered' || !sameHead(original, scrubbed.head))
    throw deny('vault-reply');
  const body = mcpBody(scrubbed, present, max, SCRUBBED);
  if (!current()) throw deny('changed');
  return dispatched(flow, selected, original, { head: scrubbed.head, body }, SCRUBBED);
}

export function createScrubForwarder({ vault, wait = SCRUB_ASK_MS }) {
  return async (request, stamp, route, plain) => {
    const signal = request.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const epoch = vault.scrubEpoch();
    if (!Number.isSafeInteger(epoch)) return plain();
    if (typeof route.exit !== 'string') return plain();
    const headers = Array.isArray(request.headers) ? request.headers : [];
    const original = {
      method: request.method,
      url: request.url,
      headers: headers.map(([name, value]) => [name, value]),
    };
    const present = request.body !== undefined || request.bodyStream !== undefined;
    const fields = {
      head: original,
      owner: stamp,
      exit: route.exit,
      rawTraits: route.rawTraits,
      bodyPresent: present,
      streamCredit: true,
    };
    const flow = forwarding(signal, SCRUBBED);
    const ask = (body) =>
      vault.scrubForward(body === undefined ? fields : { ...fields, body }, flow.open().port, {
        signal: flow.controller.signal,
      });
    const context = { vault, epoch, route, request, original, present, flow, ask };
    const first = await scrubbedFirst(context, wait);
    if (first.plain) {
      await flow.cancel();
      signal.throwIfAborted();
      return plain();
    }
    try {
      const denied = denial(stamp, 'vault');
      if (denied) throw refused(denied, 403, undefined, SCRUBBED);
      return await scrubbedSend(await afterClassify(first, context), context);
    } catch (error) {
      await flow.cancel();
      throw error?.[LOCAL] ? error : failure(`${SCRUBBED.transport} failed`);
    }
  };
}
