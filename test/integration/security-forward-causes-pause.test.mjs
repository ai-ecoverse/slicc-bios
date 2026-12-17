import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createForwarder } from '../../src/seed/forward.js';
import { createPolicySync } from '../../src/seed/policy.js';
import { forwarder, head, refusal, request } from './security-forward-causes-fixture.mjs';

async function pausedSeven(t, { answer, call, settle = true } = {}) {
  const CONFIG = '/etc/fnox/config.toml';
  const EXTRA = '/etc/slicc/secrets-policy.toml';
  const statusListeners = new Set();
  const paused = { path: EXTRA, sha256: null, accepted: true, absent: true, paused: true };
  const sends = [];
  const asked = [];
  const ports = [];
  const vault = {
    forwardEpoch: () => 1,
    port: {
      on: (type, listener) => {
        if (type !== 'status') return () => {};
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
      status: () => null,
    },
    call:
      call ?? (async () => ({ accepted: true, files: [{ path: CONFIG, accepted: true }, paused] })),
    async forward(input, port) {
      asked.push(input);
      ports.push(port);
      port.onmessage = ({ data }) => {
        if (data.op === 'body') {
          port.postMessage(data);
          port.postMessage({ op: 'credit', bytes: data.chunk.byteLength });
        } else port.postMessage(data);
      };
      port.start();
      return answer ? answer() : { mode: 'mcp', head, bodyComplete: true };
    },
  };
  const policy = createPolicySync({
    kernel: {
      users: { mode: 'enforce' },
      attest: async (path) => (path === EXTRA ? { path, absent: true } : { path, sha256: 'a' }),
      watch: async () => () => {},
    },
    vault,
  });
  await policy.start();
  if (settle) {
    await policy.settled();
    for (const listener of [...statusListeners]) listener({ policy: [paused] });
    await policy.settled();
    assert.equal(policy.paused(), true);
  }
  t.after(() => {
    policy.close();
    for (const port of ports) port.close();
  });
  const forward = createForwarder({
    vault,
    select: () => ({
      exit: 'page',
      rawTraits: { manualRedirects: true, encodedBodies: false },
      maxRequestBody: 1024,
      active: () => true,
      fetch: async (sent) => {
        sends.push(sent);
        return {
          status: 200,
          statusText: 'OK',
          headers: [],
          url: request.url,
          body: (async function* () {})(),
          cancel: async () => {},
        };
      },
    }),
    ready: policy.ready,
    unready: policy.why,
    paused: policy.paused,
    policyEpoch: policy.epoch,
    onPolicyChange: policy.onChange,
  });
  const status = (policyFiles) => {
    for (const listener of [...statusListeners]) listener({ policy: policyFiles });
  };
  const run = () => forward(request, { signal: new AbortController().signal });
  return { policy, run, status, sends, asked, paused };
}

test('a missing policy file the vault has paused lets the vault decide: MCP goes on, a secret is refused', async (t) => {
  const mcpHead = { ...head, url: request.url };
  const mcp = forwarder({
    ready: () => false,
    unready: () => 'policy-missing',
    paused: () => true,
    answer: () => ({ mode: 'mcp', head: mcpHead, bodyComplete: true }),
    selected: {
      fetch: async () => ({
        status: 200,
        statusText: 'OK',
        headers: [],
        url: request.url,
        body: (async function* () {})(),
        cancel: async () => {},
      }),
    },
  });
  t.after(mcp.close);
  const response = await mcp.run();
  assert.equal(response.status, 200);
  await response.cancel();
  assert.equal(mcp.asked.length, 1);
  const byVault = await refusal(t, {
    ready: () => false,
    unready: () => 'policy-missing',
    paused: () => true,
    answer: () => ({ refused: { status: 403, reason: 'paused', cause: 'policy-paused' } }),
  });
  assert.equal(byVault.cause, 'policy-paused');
  assert.equal(byVault.asked.length, 1);
  const secret = await refusal(t, {
    ready: () => false,
    unready: () => 'policy-missing',
    paused: () => true,
    answer: () => ({ mode: 'secret', head }),
  });
  assert.equal(secret.cause, 'policy-paused');
  const unpaused = await refusal(t, { ready: () => false, unready: () => 'policy-missing' });
  assert.equal(unpaused.cause, 'policy-missing');
  assert.equal(unpaused.asked.length, 0);
});

test('the policy sync lets the vault decide only when its accepted reply confirms every missing file as paused', async () => {
  const CONFIG = '/etc/fnox/config.toml';
  const EXTRA = '/etc/slicc/secrets-policy.toml';
  const present = (path) => ({ path, sha256: 'a' });
  const absent = (path) => ({ path, absent: true });
  const pausedFile = (path) => ({ path, sha256: null, accepted: true, absent: true, paused: true });
  const sync = async (attest, reply, status = []) => {
    const policy = createPolicySync({
      kernel: {
        users: { mode: 'enforce' },
        attest: async (path) => attest[path](path),
        watch: async () => () => {},
      },
      vault: {
        forwardEpoch: () => 1,
        port: { on: () => () => {}, status: () => ({ policy: status }) },
        call: async () => reply,
      },
    });
    assert.equal(policy.paused(), false);
    await policy.start();
    await policy.settled();
    const state = { ready: policy.ready(), why: policy.why(), paused: policy.paused() };
    policy.close();
    assert.equal(policy.paused(), false);
    return state;
  };
  const rejected = { path: CONFIG, sha256: 'a', accepted: false, warnings: ['not trusted'] };
  assert.deepEqual(
    await sync(
      { [CONFIG]: present, [EXTRA]: absent },
      { accepted: false, files: [rejected, pausedFile(EXTRA)] },
      [rejected, pausedFile(EXTRA)]
    ),
    { ready: false, why: 'policy-unaccepted', paused: false },
    'a rejected file and a paused missing one'
  );
  assert.deepEqual(
    await sync({ [CONFIG]: present, [EXTRA]: present }, { accepted: false, files: [rejected] }),
    { ready: false, why: 'policy-unaccepted', paused: false },
    'a rejected file alone'
  );
  assert.deepEqual(
    await sync(
      { [CONFIG]: present, [EXTRA]: absent },
      { accepted: true, files: [{ path: CONFIG, accepted: true }, pausedFile(EXTRA)] }
    ),
    { ready: false, why: 'policy-missing', paused: true },
    'a missing file the reply confirms paused'
  );
  assert.deepEqual(
    await sync(
      { [CONFIG]: absent, [EXTRA]: absent },
      { accepted: true, files: [pausedFile(CONFIG), pausedFile(EXTRA)] }
    ),
    { ready: false, why: 'policy-missing', paused: true },
    'both missing and confirmed paused'
  );
  assert.deepEqual(
    await sync(
      { [CONFIG]: absent, [EXTRA]: absent },
      { accepted: true, files: [pausedFile(EXTRA)] },
      [pausedFile(CONFIG), pausedFile(EXTRA)]
    ),
    { ready: false, why: 'policy-missing', paused: false },
    'a missing file this reply does not confirm, whatever the status says'
  );
  assert.deepEqual(
    await sync(
      { [CONFIG]: present, [EXTRA]: absent },
      { accepted: true, files: [{ path: EXTRA, absent: true, accepted: true }] },
      [pausedFile(EXTRA)]
    ),
    { ready: false, why: 'policy-missing', paused: false },
    'a missing file the reply shows unpaused'
  );
  assert.deepEqual(
    await sync({ [CONFIG]: present, [EXTRA]: absent }, { accepted: true }),
    { ready: false, why: 'policy-missing', paused: false },
    'a reply without files'
  );
  assert.deepEqual(
    await sync(
      { [CONFIG]: present, [EXTRA]: present },
      { accepted: true, files: [pausedFile(EXTRA)] }
    ),
    { ready: true, why: null, paused: false },
    'nothing missing'
  );
});

test('a later status that no longer shows the pause ends the MCP exception at once', async (t) => {
  const seven = await pausedSeven(t);
  seven.status([{ path: '/etc/fnox/config.toml', sha256: 'a', accepted: true }]);
  assert.equal(seven.policy.paused(), false);
  await assert.rejects(seven.run(), { cause: 'policy-syncing' });
  assert.equal(seven.asked.length, 0);
  assert.equal(seven.sends.length, 0);
});

test('a status that ends the pause while a forward is prepared stops it before it is sent', async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const seven = await pausedSeven(t, {
    answer: async () => {
      entered.resolve();
      await release.promise;
      return { mode: 'mcp', head, bodyComplete: true };
    },
  });
  const pending = seven.run();
  await entered.promise;
  seven.status([]);
  release.resolve();
  await assert.rejects(pending);
  assert.equal(seven.sends.length, 0);
});

test('a status that still shows the pause keeps the MCP exception', async (t) => {
  const seven = await pausedSeven(t);
  seven.status([seven.paused]);
  assert.equal(seven.policy.paused(), true);
  const response = await seven.run();
  assert.equal(response.status, 200);
  await response.cancel();
  assert.equal(seven.sends.length, 1);
});

test('an unpaused status while a resync waits for its reply keeps that reply from confirming the pause', async (t) => {
  const replies = [];
  const seven = await pausedSeven(t, {
    settle: false,
    call: () => {
      const reply = Promise.withResolvers();
      replies.push(reply);
      return reply.promise;
    },
  });
  const until = async (count) => {
    for (let tries = 0; replies.length < count; tries += 1) {
      assert.ok(tries < 1000, `the policy call ${count} never came`);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  };
  const confirming = {
    accepted: true,
    files: [{ path: '/etc/fnox/config.toml', accepted: true }, seven.paused],
  };
  await until(1);
  replies[0].resolve(confirming);
  await seven.policy.settled();
  seven.status([seven.paused]);
  await until(2);
  replies[1].resolve(confirming);
  await seven.policy.settled();
  assert.equal(seven.policy.paused(), true);
  seven.status([]);
  await until(3);
  seven.status([]);
  replies[2].resolve(confirming);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(seven.policy.paused(), false);
  await assert.rejects(seven.run(), { cause: 'policy-syncing' });
  assert.equal(seven.asked.length, 0);
  assert.equal(seven.sends.length, 0);
});

test('a status that lists a confirmed path both paused and not ends the exception, in either order', async (t) => {
  const unpaused = { path: '/etc/slicc/secrets-policy.toml', sha256: null, accepted: true };
  for (const order of ['paused first', 'unpaused first']) {
    const seven = await pausedSeven(t);
    seven.status(order === 'paused first' ? [seven.paused, unpaused] : [unpaused, seven.paused]);
    assert.equal(seven.policy.paused(), false, order);
    await assert.rejects(seven.run(), { cause: 'policy-syncing' });
    assert.equal(seven.sends.length, 0, order);
  }
});

test('a reply that lists a missing path both paused and not confirms no pause, in either order', async () => {
  const CONFIG = '/etc/fnox/config.toml';
  const EXTRA = '/etc/slicc/secrets-policy.toml';
  const good = { path: EXTRA, sha256: null, accepted: true, absent: true, paused: true };
  const bad = { path: EXTRA, sha256: null, accepted: true, absent: true };
  for (const files of [
    [good, bad],
    [bad, good],
  ]) {
    const policy = createPolicySync({
      kernel: {
        users: { mode: 'enforce' },
        attest: async (path) => (path === EXTRA ? { path, absent: true } : { path, sha256: 'a' }),
        watch: async () => () => {},
      },
      vault: {
        forwardEpoch: () => 1,
        port: { on: () => () => {}, status: () => null },
        call: async () => ({ accepted: true, files: [{ path: CONFIG, accepted: true }, ...files] }),
      },
    });
    await policy.start();
    await policy.settled();
    assert.deepEqual([policy.why(), policy.paused()], ['policy-missing', false]);
    policy.close();
  }
});
