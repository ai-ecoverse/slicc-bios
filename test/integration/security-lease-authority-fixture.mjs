export const { bootLeaseJob, createLeaseJob, leaseRequests } = await import(
  '../../src/seed/lease-job.js'
);

export const { leaseFollowers } = await import('../../src/seed/lease-peer.js');

export const { proposal } = await import('../../src/seed/lease-scope.js');

const { b64, records } = await import('../../src/seed/lease-wire.js');

export const { createLeaseTray } = await import('../../src/seed/tray.js');

export const origin = 'https://billing.example';

export const allow = [{ kind: 'origin', url: origin }];

export const initial = { allow, ttlSeconds: 60 };

export const ctx = { stamp: { tag: 'one' }, signal: new AbortController().signal };

export const unsupported = { reason: 'E_UNSUPPORTED' };

export const revoked = { reason: 'E_REVOKED' };

export async function issuer(jkt, now = Date.now) {
  const signer = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const pack = (v) => b64(new TextEncoder().encode(JSON.stringify(v)));
  const claims = {
    iss: 'fixture',
    aud: 'fixture-browser',
    browser_session: 'fixture-epoch',
    cnf: { jkt },
    allow,
  };
  return async () => {
    const input = `${pack({ typ: 'slicc-cdp-lease+jwt', alg: 'Ed25519' })}.${pack({ ...claims, jti: crypto.randomUUID(), exp: Math.floor(now() / 1000) + 60 })}`;
    return `${input}.${b64(await crypto.subtle.sign('Ed25519', signer.privateKey, new TextEncoder().encode(input)))}`;
  };
}

export function peer() {
  const modes = [],
    actions = [];
  let request, stream;
  return {
    modes,
    actions,
    approve: (jwt) => request.emit({ type: 'grant', request: 'R', jwt }),
    loseEpoch: (code = 'E_REVOKED') => stream.close(code),
    session: {
      close() {},
      async open({ mode }) {
        modes.push(mode);
        const queue = new TransformStream();
        const reader = queue.readable.getReader(),
          writer = queue.writable.getWriter();
        const inbox = records({
          write(bytes) {
            void writer.write(bytes).catch(() => {});
          },
        });
        const done = Promise.withResolvers();
        const wire = {
          info: { nonce: b64(crypto.getRandomValues(new Uint8Array(32))) },
          settled: done.promise,
          async read() {
            const { done, value } = await reader.read();
            return done ? null : value;
          },
          async write(frame) {
            const r = JSON.parse(new TextDecoder().decode(frame.subarray(4)));
            if (r.type === 'proof')
              return inbox.write(
                mode === 'request' ? { type: 'pending', request: 'R' } : { type: 'ready' }
              );
            actions.push(r.op);
            return inbox.write({
              type: 'result',
              id: r.id,
              result: r.op === 'snapshot' ? { text: 'invoice' } : {},
            });
          },
          emit: (r) => inbox.write(r),
          close(code) {
            done.resolve(code && { code });
            void reader.cancel().catch(() => {});
          },
          closeWrite() {
            wire.close();
          },
        };
        if (mode === 'request') request = wire;
        else stream = wire;
        return wire;
      },
    },
  };
}

export class Channel extends EventTarget {
  readyState = 'open';
  send() {}
  close() {
    this.readyState = 'closed';
  }
}

export const UNPAIRED_MS = 5 * 60 * 1000;
