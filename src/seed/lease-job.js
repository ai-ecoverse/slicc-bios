import { requireLeaseBuild } from './lease-peer.js';
import { actionFor, fail, grantFor, id, proposal, retainedOffer, shape } from './lease-scope.js';
import { expect, holderKey, openLease, refusal } from './lease-wire.js';
import { createLeaseTray } from './tray.js';

function output(op, result) {
  if (op === 'snapshot' && shape(result, ['text']) && typeof result.text === 'string')
    return { result: { text: result.text } };
  if (op !== 'snapshot' && shape(result, [])) return { result: {} };
  fail('E_UNAVAILABLE');
}

function dataLane() {
  let channel, sequence, busy;
  return {
    clear() {
      channel?.close();
      channel = undefined;
    },
    async action(here, key, before, op, args, source, validate, failed) {
      if (busy || !here) fail('E_UNAVAILABLE');
      busy = true;
      const signal = AbortSignal.any([source, here.stop.signal, AbortSignal.timeout(30000)]);
      const check = () => {
        validate();
        signal.throwIfAborted();
      };
      let data = channel;
      const close = () => data?.close();
      signal.addEventListener('abort', close, { once: true });
      try {
        if (!data) {
          data = await openLease(here.session, key, { mode: 'data', jwt: before.jwt }, signal);
          check();
          expect(await data.read(), 'ready');
          check();
          channel = data;
          sequence = 0;
          data.settled.then((error) => {
            if (channel !== data) return;
            channel = undefined;
            if (error) failed(error);
          });
        }
        const n = ++sequence;
        await data.write({ type: 'action', id: n, op, args });
        const record = await data.read();
        check();
        const result = expect(record, 'result', n).result;
        return output(op, result);
      } catch (e) {
        const why = failed(e);
        if (channel !== data || why.reason !== 'E_SCOPE') {
          close();
          if (channel === data) channel = undefined;
        }
        throw why;
      } finally {
        signal.removeEventListener('abort', close);
        busy = false;
      }
    },
  };
}

function repeat(existing, offer, expansion) {
  if (JSON.stringify(offer) !== JSON.stringify(retainedOffer(existing.offer)))
    fail('E_UNSUPPORTED');
  if (expansion && !existing.broker) fail('E_PENDING');
  return { ...existing.local, ...(existing.broker ? { request: existing.broker } : {}) };
}

async function registered(request, source) {
  const { ack, local } = request;
  if (ack) {
    const signal = AbortSignal.any([source, AbortSignal.timeout(30000)]);
    const cancel = () => {
      request.stop.abort();
      ack.resolve(null);
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const remote = await ack.promise;
      if (!remote || signal.aborted) fail('E_UNAVAILABLE');
      return { ...local, request: remote };
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  return { ...local };
}

const UNPAIRED_MS = 5 * 60 * 1000;

const made = (parent, stored, jkt) => ({
  parent,
  local: { request: crypto.randomUUID(), lease: crypto.randomUUID(), jkt },
  offer: stored,
  ack: parent ? Promise.withResolvers() : null,
  stop: new AbortController(),
});

const unpaired = (timers, request, expired) => {
  request.waiting = timers.setTimeout(() => expired(request), UNPAIRED_MS);
};

const quit = (timers, request) => {
  timers.clearTimeout(request?.waiting);
  request?.ack?.resolve(null);
  request?.stop.abort();
};

const statusOf = ({ pending, active, denied, route, terminal }) => ({
  pending: pending?.broker ?? null,
  requested: pending?.local.lease ?? null,
  active: active?.local.lease ?? null,
  denied: denied?.lease ?? null,
  attached: Boolean(route),
  ended: terminal ?? (denied?.reason === 'E_EXPIRED' ? 'E_EXPIRED' : null),
});

const UNSAID = 'a subscriber failed without a message';

function notify(listeners) {
  let heard = true;
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch (error) {
      heard = false;
      let message = UNSAID;
      try {
        const read = error?.message;
        if (typeof read === 'string') message = read;
      } catch {}
      try {
        console.warn(`lease: ${message}`);
      } catch {}
    }
  }
  return heard;
}

export async function createLeaseJob(tag, { now = Date.now, timers = globalThis } = {}) {
  requireLeaseBuild();
  if (!id(tag)) fail('E_UNSUPPORTED');
  let key = await holderKey();
  let route, pending, active, denied, terminal, timer;
  const data = dataLane();
  const listeners = new Set();
  const changed = () => notify(listeners);
  function withdraw(request, reason) {
    denied = { lease: request.local.lease, reason };
    quit(timers, request);
    pending = undefined;
    changed();
  }
  const expired = (request) => {
    if (pending === request && !request.route) withdraw(request, 'E_UNAVAILABLE');
  };
  function discard() {
    if (active) delete active.jwt;
    active = undefined;
    quit(timers, pending);
    pending = undefined;
    clearTimeout(timer);
    data.clear();
  }
  function end(reason) {
    terminal = reason;
    discard();
    changed();
  }
  const authorize = (ctx) => {
    if (
      !key ||
      ctx?.stamp?.tag !== tag ||
      !(ctx.signal instanceof AbortSignal) ||
      ctx.signal.aborted
    )
      fail('E_REVOKED');
    if (active && now() / 1000 >= active.exp) end('E_EXPIRED');
    if (terminal) fail(terminal);
  };
  async function register(current, request) {
    if (!request || !current || request.route === current) return;
    request.route = current;
    timers.clearTimeout(request.waiting);
    let stream;
    const signal = AbortSignal.any([
      current.stop.signal,
      request.stop.signal,
      AbortSignal.timeout(5 * 60 * 1000),
    ]);
    const close = () => stream?.close();
    try {
      stream = await openLease(current.session, key, retainedOffer(request.offer), signal);
      signal.throwIfAborted();
      signal.addEventListener('abort', close, { once: true });
      const ack = expect(await stream.read(), 'pending');
      if (!id(ack.request)) fail('E_UNAVAILABLE');
      request.broker = ack.request;
      request.ack?.resolve(ack.request);
      if (!changed()) fail('E_UNAVAILABLE');
      const approved = expect(await stream.read(), 'grant');
      if (approved.request !== ack.request || signal.aborted || pending !== request)
        fail('E_UNAVAILABLE');
      const granted = grantFor(approved.jwt, key.jkt, request.offer, request.parent, now());
      stream.end();
      stream = undefined;
      data.clear();
      clearTimeout(timer);
      active = { ...granted, local: request.local, offer: request.offer };
      pending = undefined;
      denied = undefined;
      timer = setTimeout(() => end('E_EXPIRED'), granted.exp * 1000 - now());
      changed();
    } catch (e) {
      if (route === current && pending === request)
        withdraw(request, refusal(e?.reason ?? e?.code).reason);
    } finally {
      signal.removeEventListener('abort', close);
      close();
    }
  }
  function detach(session) {
    if (route?.session !== session) return;
    const old = route;
    route = undefined;
    old.stop.abort();
    discard();
    denied = undefined;
    changed();
  }
  const adapter = {
    async request(params, ctx) {
      authorize(ctx);
      const expansion = params?.lease !== undefined;
      if (expansion && (!active || params.lease !== active.local.lease)) fail('E_REVOKED');
      const parent = expansion ? active : undefined;
      const offer = proposal(params, parent);
      if (pending || (active && !expansion)) return repeat(pending ?? active, offer, expansion);
      if (expansion && !route) fail('E_UNAVAILABLE');
      const stored = retainedOffer(offer);
      const request = made(parent, stored, key.jkt);
      pending = request;
      if (!changed()) {
        withdraw(request, 'E_UNAVAILABLE');
        fail('E_UNAVAILABLE');
      }
      if (route) void register(route, request);
      else unpaired(timers, request, expired);
      return registered(request, ctx.signal);
    },
    async action(params, ctx) {
      authorize(ctx);
      if (!shape(params, ['lease', 'op', 'args']) || !id(params.lease)) fail('E_UNSUPPORTED');
      if (pending?.local.lease === params.lease) fail('E_PENDING');
      if (denied?.lease === params.lease) fail(denied.reason);
      if (!active || params.lease !== active.local.lease) fail('E_REVOKED');
      const args = actionFor(params.op, params.args, active);
      const before = active;
      return data.action(
        route,
        key,
        before,
        params.op,
        args,
        ctx.signal,
        () => {
          authorize(ctx);
          if (active !== before) fail('E_REVOKED');
        },
        (e) => {
          const why = refusal(terminal ?? e?.reason ?? e?.code);
          if (before === active && ['E_REVOKED', 'E_EXPIRED'].includes(why.reason)) {
            delete before.jwt;
            if (why.reason !== 'E_REVOKED' || pending?.parent !== before) discard();
            active = undefined;
            denied = { lease: before.local.lease, reason: why.reason };
            changed();
          }
          return why;
        }
      );
    },
  };
  return {
    adapter,
    status: () => statusOf({ pending, active, denied, route, terminal }),
    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    attach(session) {
      if (!key || route) return session.close('lease job unavailable');
      route = { session, stop: new AbortController() };
      if (!changed()) {
        detach(session);
        session.close('lease job unavailable');
        fail('E_UNAVAILABLE');
      }
      void register(route, pending);
    },
    detach,
    close() {
      end('E_REVOKED');
      key = undefined;
      const session = route?.session;
      if (session) {
        detach(session);
        session.close('lease job ended');
      }
      listeners.clear();
    },
  };
}

export async function bootLeaseJob(module, config) {
  requireLeaseBuild();
  const { origin, certificate, wasm, sha256 } = config;
  if (
    module?.CDP_LEASE_VERSION !== 1 ||
    typeof module.attachKernel !== 'function' ||
    !origin ||
    !certificate ||
    !(wasm instanceof Uint8Array) ||
    !/^[0-9a-f]{64}$/.test(sha256)
  )
    fail('E_UNSUPPORTED');
  const tag = crypto.randomUUID();
  const job = await createLeaseJob(tag);
  let kernel, client, tray;
  const close = () => {
    job.close();
    tray?.stop();
    void client?.close().catch(() => {});
    kernel?.terminate();
  };
  try {
    kernel = await module.createKernel({
      metadata: false,
      media: false,
      ca: false,
      cdpLease: { tag, adapter: job.adapter },
    });
    if (typeof kernel.installLeaseCli !== 'function') fail('E_UNSUPPORTED');
    await kernel.installLeaseCli({ wasm, sha256 });
    const attested = await kernel.attest(
      '/node_modules/@ai-ecoverse/slicc-cdp/bin/playwright-cli.wasm'
    );
    if (attested?.sha256 !== sha256) fail('E_UNSUPPORTED');
    client = await module.attachKernel(await kernel.connect({ tag }), { locks: null });
    return {
      client,
      pair(broker) {
        if (tray) fail('E_UNSUPPORTED');
        tray = createLeaseTray({ job, origin, broker, certificate });
        tray.start();
        return tray;
      },
      on: job.on,
      status: job.status,
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

export const LEASE_CLI =
  '/opt/slicc/tools/node_modules/@ai-ecoverse/slicc-cdp/bin/playwright-cli.wasm';
export const LEASE_KINDS = {
  'lease.start': {},
  'lease.pair': {},
  'lease.run': {},
  'lease.status': {},
  'lease.stop': {},
};
export const NO_JOB = 'no lease job is running; start one with lease start';
export const BUSY = 'a lease job is already running; lease stop ends it';
export const NO_HUB = 'seven has no tray hub here, so it cannot pair a lease broker';
export const NO_CLI = "playwright-cli isn't installed yet; wait for seven's tools to settle";
export const PAIRED = 'the lease job is already paired with a broker';
export const ENDED = {
  E_EXPIRED: 'The lease expired and its job ended.',
  E_REVOKED: "The owner's broker disconnected and the lease job ended.",
};
const PAIR_MS = 30_000;

const refuse = (message, name = 'NotAllowedError') => new DOMException(message, name);
const text = (value, limit = 2048) =>
  typeof value === 'string' && value.length > 0 && value.length <= limit && !/\p{Cc}/u.test(value);

function parsed(json) {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

async function digest(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex();
}

function fingerprint(certificate) {
  return certificate
    .getFingerprints()
    .find((f) => f.algorithm === 'sha-256')
    .value.replaceAll(':', '')
    .toLowerCase();
}

function joined(tray, signal) {
  const url = () => tray.pairing()?.joinUrl;
  if (url()) return Promise.resolve(url());
  return new Promise((resolve, reject) => {
    const stop = AbortSignal.any([signal, AbortSignal.timeout(PAIR_MS)]);
    const done = () => {
      off();
      stop.removeEventListener('abort', fail);
    };
    const fail = () => {
      done();
      reject(refuse("the tray hub didn't give a join URL within 30 s", 'NetworkError'));
    };
    const off = tray.on(() => {
      if (!url()) return;
      done();
      resolve(url());
    });
    stop.addEventListener('abort', fail, { once: true });
  });
}

function watch(job, end) {
  let attached = false;
  return job.on(() => {
    const { ended, attached: now } = job.status();
    if (ended === 'E_EXPIRED') end('E_EXPIRED');
    else if (attached && !now) end('E_REVOKED');
    attached ||= now;
  });
}

async function installed(module, kernel) {
  const client = await module.attachKernel(await kernel.connect());
  try {
    return await client.fs.readFile(LEASE_CLI);
  } finally {
    await client.close();
  }
}

export function leaseRequests({
  module,
  hub,
  kernel,
  boot = bootLeaseJob,
  wizard = false,
  makeCertificate = () =>
    RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' }),
}) {
  let job = null;
  let ended = null;
  const end = (reason) => {
    if (!job) return;
    const old = job;
    job = null;
    ended = reason;
    old.close();
  };
  const current = () => {
    if (job) return job;
    if (ended)
      throw refuse(JSON.stringify({ reason: ended, message: ENDED[ended] }), 'NotAllowedError');
    throw refuse(NO_JOB, 'NotFoundError');
  };
  async function start({ options, signal }) {
    const { allow, for: ttl } = options ?? {};
    if (!text(allow) || !text(ttl, 16)) throw new TypeError('lease start needs --allow and --for');
    if (job) throw refuse(BUSY, 'NoModificationAllowedError');
    const origin = hub();
    if (!origin) throw refuse(NO_HUB, 'NotSupportedError');
    const wasm = await installed(module, kernel()).catch(() => {
      throw refuse(NO_CLI, 'NotFoundError');
    });
    const certificate = await makeCertificate();
    const booted = await boot(module, { origin, certificate, wasm, sha256: await digest(wasm) });
    if (job || signal?.aborted) {
      booted.close();
      throw refuse(BUSY, 'NoModificationAllowedError');
    }
    job = { ...booted, certificate };
    ended = null;
    const off = watch(booted, end);
    const close = booted.close;
    job.close = () => {
      off();
      close();
    };
    const asked = await booted.client.run(
      ['playwright-cli', 'lease', 'request', '--allow', allow, '--for', ttl],
      { cwd: '/' }
    );
    if (asked.status !== 0) {
      end(null);
      ended = null;
      const why = parsed(asked.stderr);
      throw new Error(
        why?.reason
          ? `${why.reason}: ${why.message ?? ''}`.trim()
          : asked.stderr.trim() || `playwright-cli exited with ${asked.status}`
      );
    }
    return [
      asked.stdout.trimEnd(),
      '',
      `Seven's lease job fingerprint (the review asks for the requester's): ${fingerprint(certificate)}`,
      wizard
        ? 'Give the review command to the owner, then run slicc lease pair <broker fingerprint>.'
        : 'When the review prints the broker SHA-256 fingerprint, give it to seven: lease pair <fingerprint>',
      '',
    ].join('\n');
  }
  async function pair({ options, signal }) {
    const running = current();
    const broker = options?.broker;
    if (typeof broker !== 'string' || !/^[0-9a-f]{64}$/.test(broker))
      throw new TypeError('lease pair needs the broker SHA-256 fingerprint (64 hex digits)');
    if (running.tray) throw refuse(PAIRED, 'NoModificationAllowedError');
    running.tray = running.pair(broker);
    const url = await joined(running.tray, signal ?? new AbortController().signal);
    if (wizard) return `slicc-pair-v1:${fingerprint(running.certificate)}:${url}\n`;
    return `Join URL (paste it where the review asks for the requester's join URL): ${url}\n`;
  }
  async function run({ options }) {
    const args = options?.args;
    if (!Array.isArray(args) || args.length > 16 || !args.every((arg) => text(arg)))
      throw new TypeError('lease exec runs playwright-cli with up to 16 arguments');
    const reply = (status, stdout, stderr) => `${JSON.stringify({ status, stdout, stderr })}\n`;
    if (!job && ended)
      return reply(1, '', `${JSON.stringify({ reason: ended, message: ENDED[ended] })}\n`);
    if (!job) return reply(1, '', `lease: ${NO_JOB}\n`);
    const { status, stdout, stderr } = await job.client.run(['playwright-cli', ...args], {
      cwd: '/',
    });
    return reply(status, stdout, stderr);
  }
  function status() {
    const state = job?.status();
    return `${JSON.stringify(
      state
        ? {
            job: 'running',
            paired: Boolean(job.tray),
            linked: state.attached,
            pending: Boolean(state.requested ?? state.pending),
            active: state.active !== null,
          }
        : { job: ended ? 'ended' : 'none', ...(ended ? { reason: ended } : {}) }
    )}\n`;
  }
  return {
    kinds: LEASE_KINDS,
    handlers: {
      'lease.start': start,
      'lease.pair': pair,
      'lease.run': run,
      'lease.status': status,
      'lease.stop': () => {
        end(null);
        ended = null;
      },
    },
    close: () => end(null),
  };
}

export const LEASE_COMMAND = 'usr/local/bin/lease';

export const LEASE_SCRIPT = `#!/bin/bash
usage() {
  echo 'usage: lease start --allow <https origin or URL> --for <duration, such as 15m>'
  echo '       lease pair <broker SHA-256 fingerprint>'
  echo '       lease exec playwright-cli --lease <handle> goto <url> | snapshot'
  echo '       lease status | lease stop'
  echo "Runs a read-only browser lease job: the owner's slicc broker approves, scopes and revokes it."
}
ask() {
  exec 3<>/dev/embedder || exit 1
  printf '%s\\n' "$1" >&3
  cat <&3
}
case "$1" in
  start)
    shift
    allow='' ttl=''
    while [ $# -gt 0 ]; do
      case "$1" in
        --allow) allow=$2; shift 2 || { usage >&2; exit 2; } ;;
        --for) ttl=$2; shift 2 || { usage >&2; exit 2; } ;;
        *) usage >&2; exit 2 ;;
      esac
    done
    [ -n "$allow" ] && [ -n "$ttl" ] || { usage >&2; exit 2; }
    ask "$(jq -cn --arg allow "$allow" --arg ttl "$ttl" '{kind: "lease.start", allow: $allow, for: $ttl}')" ;;
  pair)
    [ $# -eq 2 ] || { usage >&2; exit 2; }
    ask "$(jq -cn --arg broker "$2" '{kind: "lease.pair", broker: $broker}')" ;;
  exec)
    shift
    [ "$1" = -- ] && shift
    [ "$1" = playwright-cli ] || { usage >&2; exit 2; }
    shift
    reply=$(ask "$(printf '%s\\n' "$@" | jq -cRn '{kind: "lease.run", args: [inputs]}')") || exit
    printf '%s' "$reply" | jq -j '.stdout'
    printf '%s' "$reply" | jq -j '.stderr' >&2
    exit "$(printf '%s' "$reply" | jq '.status')" ;;
  status|stop)
    [ $# -eq 1 ] || { usage >&2; exit 2; }
    ask "{\\"kind\\":\\"lease.$1\\"}" ;;
  -h|--help|help) usage ;;
  *) usage >&2; exit 2 ;;
esac
`;

export async function installLeaseCommand(root, kernel, write, warn = console.warn) {
  try {
    await write(root, LEASE_COMMAND, LEASE_SCRIPT);
    const { status, stderr } = await kernel.run(['chmod', '755', `/${LEASE_COMMAND}`], {
      cwd: '/',
    });
    if (status) throw new Error(stderr.trim() || `chmod exited with ${status}`);
  } catch (error) {
    warn(`lease: ${error.message}`);
  }
}
