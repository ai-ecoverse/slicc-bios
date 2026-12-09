import './lease-enabled-seed.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually } from './bios.mjs';

const { bootLeaseJob, createLeaseJob, leaseRequests } = await import('../../src/seed/lease-job.js');
const { leaseFollowers } = await import('../../src/seed/lease-peer.js');
const { proposal } = await import('../../src/seed/lease-scope.js');
const { b64, records } = await import('../../src/seed/lease-wire.js');
const { createLeaseTray } = await import('../../src/seed/tray.js');

const origin = 'https://billing.example';
const allow = [{ kind: 'origin', url: origin }];
const initial = { allow, ttlSeconds: 60 };
const ctx = { stamp: { tag: 'one' }, signal: new AbortController().signal };
const unsupported = { reason: 'E_UNSUPPORTED' };
const revoked = { reason: 'E_REVOKED' };

function wait(job, key, value) {
  return new Promise((resolve) => {
    const check = () => {
      if (job.status()[key] === value) {
        off();
        resolve();
      }
    };
    const off = job.on(check);
    check();
  });
}

async function issuer(jkt, now = Date.now) {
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

function peer() {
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

async function active(t) {
  const job = await createLeaseJob('one');
  t.after(() => job.close());
  const request = await job.adapter.request(initial, ctx);
  const sign = await issuer(request.jkt),
    broker = peer();
  job.attach(broker.session);
  await wait(job, 'pending', 'R');
  broker.approve(await sign());
  await wait(job, 'active', request.lease);
  const run = (op, args = {}, lease = request.lease) =>
    job.adapter.action({ op, args, lease }, ctx);
  return { job, broker, run, lease: request.lease, sign };
}

test('a gated-on build still requires a lease kernel, protected hub and the job stamp', async (t) => {
  await assert.rejects(
    bootLeaseJob({ createKernel: assert.fail }, { root: {}, origin }),
    unsupported
  );
  assert.throws(
    () => createLeaseTray({ origin: 'http://untrusted.example' }),
    /protected tray hub/
  );
  const { job, lease } = await active(t);
  const foreign = await createLeaseJob('two');
  t.after(() => foreign.close());
  const other = { ...ctx, stamp: { tag: 'two' } };
  await assert.rejects(job.adapter.request(initial, other), revoked);
  await assert.rejects(job.adapter.action({ lease, op: 'snapshot', args: {} }, other), revoked);
  const req = await foreign.adapter.request(initial, other);
  assert.notEqual(req.lease, lease);
  await assert.rejects(foreign.adapter.action({ lease, op: 'snapshot', args: {} }, other), revoked);
});

test('a signed grant whose cnf.jkt names a different holder is refused before data OPEN', async (t) => {
  const job = await createLeaseJob('one');
  const other = await createLeaseJob('two');
  t.after(() => job.close());
  t.after(() => other.close());
  const otherCtx = { ...ctx, stamp: { tag: 'two' } };
  const request = await job.adapter.request(initial, ctx);
  const intended = await other.adapter.request(initial, otherCtx);
  assert.notEqual(request.jkt, intended.jkt);
  const jwt = await (await issuer(intended.jkt))();

  const wrong = peer();
  job.attach(wrong.session);
  await wait(job, 'pending', 'R');
  wrong.approve(jwt);
  await wait(job, 'pending', null);
  assert.equal(job.status().active, null, 'a grant bound to the other holder must not activate');
  assert.equal(job.status().denied, request.lease);
  await assert.rejects(
    job.adapter.action({ lease: request.lease, op: 'snapshot', args: {} }, ctx),
    {
      reason: 'E_UNAVAILABLE',
    }
  );
  assert.deepEqual(wrong.modes, ['request']);

  const right = peer();
  other.attach(right.session);
  await wait(other, 'pending', 'R');
  right.approve(jwt);
  await wait(other, 'active', intended.lease);
  assert.deepEqual(
    await other.adapter.action({ lease: intended.lease, op: 'snapshot', args: {} }, otherCtx),
    {
      result: { text: 'invoice' },
    }
  );
  assert.deepEqual(right.modes, ['request', 'data']);
});

test('only goto and snapshot reach the wire; URL bounds apply before and after serialization', async (t) => {
  const { run, broker } = await active(t);
  const limit = `${origin}/${'a'.repeat(2048 - origin.length - 1)}`;
  await assert.rejects(run('click', { ref: 'e1' }), unsupported);
  await assert.rejects(run('fill', { ref: 'e1', value: 'note' }), unsupported);
  await assert.rejects(run('goto', { url: limit + 'a' }), unsupported);
  await assert.rejects(run('goto', { url: limit.slice(0, -1) + 'é' }), unsupported);
  await assert.rejects(run('goto', { url: limit.slice(0, -2) + 'é' }), unsupported);
  assert.deepEqual(broker.modes, ['request']);
  assert.deepEqual(await run('goto', { url: limit }), { result: {} });
  assert.deepEqual(await run('snapshot'), { result: { text: 'invoice' } });
  assert.deepEqual(broker.actions, ['goto', 'snapshot']);
  const parent = { jti: 'L1', allow: [] };
  const delta = (url) => proposal({ lease: 'L1', allow: [{ kind: 'exact', url }] }, parent);
  assert.equal(delta(limit).allow[0].url, limit);
  assert.throws(() => delta(limit + 'a'), unsupported);
  assert.throws(() => proposal({ ...initial, allow: [...allow, ...allow] }), unsupported);
  assert.throws(
    () => proposal({ ...initial, allow: [{ kind: 'path-prefix', url: origin + '/' }] }),
    unsupported
  );
});

test('detachment retires the JWT and handle; even the same broker must approve a fresh request', async (t) => {
  const { job, run, broker, lease, sign } = await active(t);
  assert.deepEqual(await run('snapshot'), { result: { text: 'invoice' } });
  job.detach(broker.session);
  assert.equal(job.status().active, null);
  const again = peer();
  job.attach(again.session);
  await assert.rejects(run('snapshot'), revoked);
  assert.deepEqual(again.modes, []);
  const next = await job.adapter.request(initial, ctx);
  assert.notEqual(next.lease, lease);
  await wait(job, 'pending', 'R');
  await assert.rejects(run('snapshot', {}, next.lease), { reason: 'E_PENDING' });
  assert.deepEqual(again.modes, ['request']);
  again.approve(await sign());
  await wait(job, 'active', next.lease);
  await run('snapshot', {}, next.lease);
  assert.deepEqual(again.modes, ['request', 'data']);
});

test('an idle broker retirement signal clears local authority before another action', async (t) => {
  const { job, run, broker } = await active(t);
  await run('snapshot');
  broker.loseEpoch();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(job.status().active, null);
  await assert.rejects(run('snapshot'), revoked);
  assert.deepEqual(broker.modes, ['request', 'data']);
});

class Channel extends EventTarget {
  readyState = 'open';
  send() {}
  close() {
    this.readyState = 'closed';
  }
}

test('matching signaled SDP but a different actual leaf cannot deliver a grant', async (t) => {
  const job = await createLeaseJob('one');
  t.after(() => job.close());
  const local = await job.adapter.request(initial, ctx);
  const cert = new Uint8Array([7]);
  const expected = new Uint8Array(await crypto.subtle.digest('SHA-256', cert)).toHex();
  const jwt = await (await issuer(local.jkt))();
  const ch = new Channel(),
    pc = new EventTarget(),
    closed = Promise.withResolvers(),
    sent = Promise.withResolvers();
  let opened = 0;
  Object.assign(pc, {
    createDataChannel(label) {
      if (label === 'slicc.link.v1') return ch;
      opened++;
      throw new Error('unexpected request for a grant');
    },
    async createOffer() {
      return { sdp: 'offer' };
    },
    async setLocalDescription(d) {
      this.localDescription = d;
    },
    async setRemoteDescription() {},
    sctp: { transport: { getRemoteCertificates: () => [new Uint8Array([8])] } },
    close: () => closed.resolve(),
  });
  const attached = Promise.withResolvers();
  const peers = leaseFollowers({
    job: {
      ...job,
      attach(s) {
        job.attach(s);
        attached.resolve();
      },
    },
    broker: expected,
    certificate: {},
    makePeer: () => pc,
    refuse: assert.fail,
    relay: () => () => sent.resolve(),
    runtime: 'slicc-link/1',
  });
  t.after(() => peers.close());
  const m = { controllerId: 'C', bootstrapId: 'B', runtime: 'slicc-link/1', trust: 'full' };
  peers.join(m);
  await sent.promise;
  peers.answer({
    ...m,
    answer: { sdp: `a=fingerprint:sha-256 ${expected.match(/../g).join(':')}` },
  });
  ch.dispatchEvent(new Event('open'));
  ch.dispatchEvent(
    new MessageEvent('message', {
      data: JSON.stringify({ v: 1, role: 'node', caps: ['cdp-lease-v1'] }),
    })
  );
  assert.equal(
    await Promise.race([closed.promise.then(() => false), attached.promise.then(() => true)]),
    false
  );
  ch.dispatchEvent(
    new MessageEvent('message', { data: JSON.stringify({ type: 'grant', request: 'R', jwt }) })
  );
  assert.equal(opened, 0);
  assert.equal(job.status().active, null);
  await assert.rejects(job.adapter.action({ lease: local.lease, op: 'snapshot', args: {} }, ctx), {
    reason: 'E_PENDING',
  });
});

const UNPAIRED_MS = 5 * 60 * 1000;
const broke = () => {
  throw new TypeError('the panel broke');
};
const warnings = (warned) => [...new Set(warned.mock.calls.map(({ arguments: [line] }) => line))];
const quiet = (t) => t.mock.method(console, 'warn', () => undefined);

function manual() {
  const armed = [];
  return {
    armed,
    setTimeout(fn, ms) {
      armed.push({ fn, ms });
      return armed.length;
    },
    clearTimeout(handle) {
      if (handle) armed[handle - 1] = null;
    },
    fire(ms) {
      for (const [index, entry] of armed.entries()) {
        if (entry?.ms !== ms) continue;
        armed[index] = null;
        entry.fn();
      }
    },
  };
}

test('a job subscriber that throws when the broker acknowledges a request, registered before a healthy one, leaves the healthy one hearing it pending at the broker, and the request is denied, as it was when the error reached it', async (t) => {
  const warned = quiet(t);
  const job = await createLeaseJob('one');
  t.after(() => job.close());
  job.on(() => {
    if (job.status().pending === 'R') broke();
  });
  const seen = [];
  job.on(() => seen.push([job.status().pending, job.status().denied]));
  const request = await job.adapter.request(initial, ctx);
  const broker = peer();
  job.attach(broker.session);
  await eventually(() => assert.equal(job.status().denied, request.lease));
  assert.deepEqual(seen.slice(-2), [
    ['R', null],
    [null, request.lease],
  ]);
  assert.equal(job.status().active, null);
  assert.deepEqual(broker.modes, ['request']);
  await assert.rejects(
    job.adapter.action({ lease: request.lease, op: 'snapshot', args: {} }, ctx),
    { reason: 'E_UNAVAILABLE' }
  );
  assert.deepEqual(warnings(warned), ['lease: the panel broke']);
});

test('a job subscriber that throws when a request is made, registered before a healthy one, refuses the request with E_UNAVAILABLE: nothing is pending and nothing reaches the broker, and through lease start the job ends', async (t) => {
  const warned = quiet(t);
  const job = await createLeaseJob('one');
  t.after(() => job.close());
  let breaking = true;
  job.on(() => {
    if (breaking && job.status().requested) broke();
  });
  const seen = [];
  job.on(() => seen.push(job.status().requested));
  await assert.rejects(job.adapter.request(initial, ctx), { reason: 'E_UNAVAILABLE' });
  assert.equal(job.status().requested, null);
  const broker = peer();
  job.attach(broker.session);
  assert.deepEqual(broker.modes, []);
  assert.equal(typeof seen[0], 'string');
  breaking = false;
  const again = await job.adapter.request(initial, ctx);
  assert.equal(job.status().requested, again.lease);
  const requests = leaseRequests({
    hub: () => 'https://tray.example.test',
    module: { attachKernel: () => ({ fs: { readFile: () => new Uint8Array(1) }, close() {} }) },
    kernel: () => ({ connect() {} }),
    makeCertificate: () => ({ getFingerprints: () => [{ algorithm: 'sha-256', value: 'cd' }] }),
    boot: async () => {
      const fresh = await createLeaseJob('one');
      fresh.on(broke);
      return {
        client: {
          run: () =>
            fresh.adapter.request(initial, ctx).then(
              () => ({ status: 0, stdout: 'Lease: h\n', stderr: '' }),
              (e) => ({ status: 1, stdout: '', stderr: JSON.stringify({ reason: e.reason }) })
            ),
        },
        on: fresh.on,
        status: fresh.status,
        close: fresh.close,
      };
    },
  });
  const signal = new AbortController().signal;
  await assert.rejects(
    requests.handlers['lease.start']({ options: { allow: origin, for: '1m' }, signal }),
    { message: 'E_UNAVAILABLE:' }
  );
  assert.equal(requests.handlers['lease.status'](), '{"job":"none"}\n');
  assert.deepEqual(warnings(warned), ['lease: the panel broke']);
});

test('a request made before the job is paired shows as pending in lease status, and is refused with E_UNAVAILABLE once it has waited five minutes for a broker, so a later link reaches nothing', async (t) => {
  const timers = manual();
  const job = await createLeaseJob('one', { timers });
  t.after(() => job.close());
  const requests = leaseRequests({
    hub: () => 'https://tray.example.test',
    module: { attachKernel: () => ({ fs: { readFile: () => new Uint8Array(1) }, close() {} }) },
    kernel: () => ({ connect() {} }),
    makeCertificate: () => ({ getFingerprints: () => [{ algorithm: 'sha-256', value: 'cd' }] }),
    boot: async () => ({
      client: {
        run: () =>
          job.adapter
            .request(initial, ctx)
            .then(() => ({ status: 0, stdout: 'Lease: h\n', stderr: '' })),
      },
      on: job.on,
      status: job.status,
      close() {},
    }),
  });
  const signal = new AbortController().signal;
  await requests.handlers['lease.start']({ options: { allow: origin, for: '1m' }, signal });
  const lease = job.status().requested;
  assert.equal(typeof lease, 'string');
  assert.equal(job.status().pending, null);
  assert.match(requests.handlers['lease.status'](), /"pending":true/);
  timers.fire(UNPAIRED_MS);
  assert.equal(job.status().requested, null);
  assert.equal(job.status().denied, lease);
  assert.match(requests.handlers['lease.status'](), /"pending":false/);
  await assert.rejects(job.adapter.action({ lease, op: 'snapshot', args: {} }, ctx), {
    reason: 'E_UNAVAILABLE',
  });
  const broker = peer();
  job.attach(broker.session);
  assert.deepEqual(broker.modes, []);
});

test('a request that is linked before its five minutes are up goes on to the broker, and the wait no longer refuses it', async (t) => {
  const timers = manual();
  const job = await createLeaseJob('one', { timers });
  t.after(() => job.close());
  const request = await job.adapter.request(initial, ctx);
  const broker = peer();
  job.attach(broker.session);
  await eventually(() => assert.equal(job.status().pending, 'R'));
  timers.fire(UNPAIRED_MS);
  assert.equal(job.status().requested, request.lease);
  assert.equal(job.status().denied, null);
});

test('a job subscriber that throws when the job expires its lease refuses the next action with E_EXPIRED, not with the subscriber error', async (t) => {
  const warned = quiet(t);
  let clock = Date.now();
  const job = await createLeaseJob('one', { now: () => clock });
  t.after(() => job.close());
  const request = await job.adapter.request(initial, ctx);
  const sign = await issuer(request.jkt, () => clock);
  const broker = peer();
  job.attach(broker.session);
  await eventually(() => assert.equal(job.status().pending, 'R'));
  broker.approve(await sign());
  await eventually(() => assert.equal(job.status().active, request.lease));
  assert.equal(job.status().ended, null);
  const seen = [];
  job.on(broke);
  job.on(() => seen.push(job.status().ended));
  clock += 120_000;
  await assert.rejects(
    job.adapter.action({ lease: request.lease, op: 'snapshot', args: {} }, ctx),
    { reason: 'E_EXPIRED' }
  );
  assert.deepEqual(seen, ['E_EXPIRED']);
  assert.equal(job.status().active, null);
  assert.deepEqual(broker.modes, ['request']);
  assert.deepEqual(broker.actions, []);
  assert.deepEqual(warnings(warned), ['lease: the panel broke']);
});

test("a job subscriber that throws when the job closes still drops the job's key, closes the broker's session and tells the healthy subscriber", async (t) => {
  const warned = quiet(t);
  const job = await createLeaseJob('one');
  let closed = 0;
  const broker = peer();
  job.attach({
    ...broker.session,
    close() {
      closed += 1;
    },
  });
  const seen = [];
  job.on(broke);
  job.on(() => seen.push([job.status().ended, job.status().attached]));
  job.close();
  assert.equal(closed, 1);
  assert.deepEqual(seen, [
    ['E_REVOKED', true],
    ['E_REVOKED', false],
  ]);
  await assert.rejects(job.adapter.request(initial, ctx), revoked);
  assert.deepEqual(warnings(warned), ['lease: the panel broke']);
});

test('a job subscriber that throws a value whose message cannot be read, while the console throws too, is logged as failing without a message, and the job still closes', async (t) => {
  const warned = t.mock.method(console, 'warn', () => {
    throw new Error('the console is gone');
  });
  const job = await createLeaseJob('one');
  const seen = [];
  job.on(() => {
    throw {
      get message() {
        throw new Error('this message cannot be read');
      },
    };
  });
  job.on(() => seen.push(job.status().ended));
  let closed = true;
  try {
    job.close();
  } catch {
    closed = false;
  }
  assert.equal(closed, true);
  assert.deepEqual(seen, ['E_REVOKED']);
  await assert.rejects(job.adapter.request(initial, ctx), revoked);
  assert.deepEqual(warnings(warned), ['lease: a subscriber failed without a message']);
});

test("a job subscriber that throws when the paired broker's link attaches drops that link at the lease peer: its session closes, no lease stream is opened on it, and the job is left unattached with the pending request withdrawn", async (t) => {
  const warned = quiet(t);
  const job = await createLeaseJob('one');
  t.after(() => job.close());
  job.on(() => {
    if (job.status().attached) broke();
  });
  await job.adapter.request(initial, ctx);
  const cert = new Uint8Array([7]);
  const expected = new Uint8Array(await crypto.subtle.digest('SHA-256', cert)).toHex();
  const ch = new Channel(),
    pc = new EventTarget(),
    closed = Promise.withResolvers();
  let opened = 0;
  let relayed = false;
  Object.assign(pc, {
    createDataChannel(label) {
      if (label === 'slicc.link.v1') return ch;
      opened++;
      throw new Error('a lease stream was opened on a refused link');
    },
    async createOffer() {
      return { sdp: 'offer' };
    },
    async setLocalDescription(d) {
      this.localDescription = d;
    },
    async setRemoteDescription() {},
    sctp: { transport: { getRemoteCertificates: () => [cert] } },
    close: () => closed.resolve(),
  });
  let attaching = 0;
  const peers = leaseFollowers({
    job: {
      ...job,
      attach(s) {
        attaching += 1;
        return job.attach(s);
      },
    },
    broker: expected,
    certificate: {},
    makePeer: () => pc,
    refuse: assert.fail,
    relay: () => () => {
      relayed = true;
    },
    runtime: 'slicc-link/1',
  });
  t.after(() => peers.close());
  const m = { controllerId: 'C', bootstrapId: 'B', runtime: 'slicc-link/1', trust: 'full' };
  peers.join(m);
  await eventually(() => assert.equal(relayed, true, 'the offer was sent'));
  peers.answer({
    ...m,
    answer: { sdp: `a=fingerprint:sha-256 ${expected.match(/../g).join(':')}` },
  });
  ch.dispatchEvent(new Event('open'));
  ch.dispatchEvent(
    new MessageEvent('message', {
      data: JSON.stringify({ v: 1, role: 'node', caps: ['cdp-lease-v1'] }),
    })
  );
  let dropped = false;
  void closed.promise.then(() => {
    dropped = true;
  });
  await eventually(() => assert.equal(dropped, true, 'the refused link was closed'));
  assert.equal(attaching, 1);
  assert.equal(opened, 0);
  assert.equal(job.status().attached, false);
  assert.equal(job.status().requested, null);
  assert.deepEqual(warnings(warned), ['lease: the panel broke']);
});

async function activeJob(t) {
  const job = await createLeaseJob('one');
  t.after(() => job.close());
  const request = await job.adapter.request(initial, ctx);
  const sign = await issuer(request.jkt);
  const broker = peer();
  job.attach(broker.session);
  await eventually(() => assert.equal(job.status().pending, 'R'));
  broker.approve(await sign());
  await eventually(() => assert.equal(job.status().active, request.lease));
  return { job, broker, lease: request.lease };
}

test("an expansion of an active lease waits for the broker's acknowledgement and returns the broker's request", async (t) => {
  const { job, lease } = await activeJob(t);
  const expanded = await job.adapter.request(
    { lease, allow: [{ kind: 'exact', url: 'https://receipts.example/a' }] },
    ctx
  );
  assert.equal(expanded.request, 'R');
  assert.equal(job.status().requested, expanded.lease);
});

test('a broker that ends the data lane with E_EXPIRED leaves the job ended E_EXPIRED', async (t) => {
  const { job, broker, lease } = await activeJob(t);
  await job.adapter.action({ lease, op: 'snapshot', args: {} }, ctx);
  broker.loseEpoch('E_EXPIRED');
  await eventually(() => assert.equal(job.status().ended, 'E_EXPIRED'));
  assert.equal(job.status().active, null);
});
