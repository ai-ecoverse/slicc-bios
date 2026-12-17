import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FORWARD_CAUSES, VAULT_CAUSES } from '../../src/seed/causes.js';
import { createExitRouter } from '../../src/seed/exits.js';
import { createPolicySync } from '../../src/seed/policy.js';
import { failure, forwardState } from '../../src/seed/vault.js';
import {
  forwarder,
  head,
  PLACEHOLDER,
  refusal,
  request,
  SECRET,
} from './security-forward-causes-fixture.mjs';

const bytes = (text) => new TextEncoder().encode(text);

const stream = (...chunks) =>
  (async function* () {
    for (const chunk of chunks) yield chunk;
  })();

test('protocol refusals name the version, the body framing and a vault reply this seven does not take', async (t) => {
  const cases = [
    [{}, { ...request, v: 2 }, 'protocol-version'],
    [{}, { ...request, body: bytes('a'), bodyStream: stream(bytes('a')) }, 'body-framing'],
    [{}, { ...request, body: 'not bytes' }, 'body-framing'],
    [{}, { ...request, bodyStream: stream('not bytes') }, 'body-framing'],
    [{ answer: () => ({ needsBody: true }) }, request, 'vault-reply'],
    [
      { answer: () => ({ mode: 'secret', head: { ...head, headers: [] } }) },
      request,
      'vault-reply',
    ],
    [{ answer: () => ({ mode: 'secret', head, body: bytes('x') }) }, request, 'vault-reply'],
    [{ answer: () => ({ mode: 'other', head }) }, request, 'vault-reply'],
    [{ answer: () => ({ mode: 'mcp', head }) }, request, 'vault-reply'],
    [
      { answer: () => ({ mode: 'mcp', head, bodyComplete: true, body: 'text' }) },
      { ...request, body: bytes('a') },
      'vault-reply',
    ],
    [
      {
        answer: (_, n) => (n === 1 ? { needsBody: true } : { mode: 'secret', head }),
      },
      { ...request, body: bytes('a') },
      'vault-reply',
    ],
  ];
  for (const [options, input, want] of cases) {
    assert.equal((await refusal(t, options, input)).cause, want, JSON.stringify(input.v));
  }
});

test('precondition refusals name users, the vault, the policy sync and the route, before the vault is asked', async (t) => {
  const cases = [
    [{}, { ...request, caller: { ...request.caller, users: 'report' } }, 'users-off'],
    [{ vault: { forwardEpoch: () => null } }, request, 'vault-unavailable'],
    [
      { vault: { forwardEpoch: () => null, forwardBlocked: () => 'vault-locked' } },
      request,
      'vault-locked',
    ],
    [{ ready: () => false }, request, 'policy-syncing'],
    [{ ready: () => false, unready: () => 'policy-missing' }, request, 'policy-missing'],
    [{ ready: () => false, unready: () => 'policy-unaccepted' }, request, 'policy-unaccepted'],
    [{ ready: () => false, unready: () => 'policy-unavailable' }, request, 'policy-unavailable'],
    [{ ready: () => false, unready: () => 'made-up' }, request, 'policy-syncing'],
    [{ select: () => null }, request, 'exit-not-credentialed'],
    [
      {
        select: (_, why) => {
          why('exit-tailnet');
          return null;
        },
      },
      request,
      'exit-tailnet',
    ],
    [
      {
        select: (_, why) => {
          why('made-up');
          return null;
        },
      },
      request,
      'exit-not-credentialed',
    ],
    [
      { selected: { rawTraits: { manualRedirects: false, encodedBodies: false } } },
      request,
      'exit-not-credentialed',
    ],
    [
      { selected: { rawTraits: { manualRedirects: true, encodedBodies: true } } },
      request,
      'exit-not-credentialed',
    ],
    [{ selected: { maxRequestBody: -1 } }, request, 'exit-not-credentialed'],
    [{ selected: { active: () => false } }, request, 'route-inactive'],
  ];
  for (const [options, input, want] of cases) {
    const { cause, asked } = await refusal(t, options, input);
    assert.equal(cause, want);
    assert.equal(asked.length, 0);
  }
});

test('a body larger than the route carries is refused as too large, whole, streamed or returned by the vault', async (t) => {
  const big = bytes('x'.repeat(2048));
  const options = { answer: () => ({ mode: 'secret', head }) };
  for (const input of [
    { ...request, body: big },
    { ...request, bodyStream: stream(big) },
  ])
    assert.equal((await refusal(t, options, input, 413)).cause, 'body-too-large');
  assert.equal(
    (
      await refusal(
        t,
        { answer: () => ({ mode: 'mcp', head, bodyComplete: true, body: big }) },
        { ...request, body: bytes('a') },
        413
      )
    ).cause,
    'body-too-large'
  );
});

test('the vault’s own cause reaches the client from an allow-list, never its reason text', async (t) => {
  const reason = `${SECRET} ${PLACEHOLDER} BB_TOKEN isn't a credential of the MCP server BB`;
  for (const cause of Object.keys(VAULT_CAUSES)) {
    const got = await refusal(t, { answer: () => ({ refused: { status: 403, reason, cause } }) });
    assert.equal(got.cause, cause);
  }
  for (const cause of [undefined, 'made-up', 'toString']) {
    const got = await refusal(t, { answer: () => ({ refused: { status: 403, reason, cause } }) });
    assert.equal(got.cause, 'vault-refused');
  }
  const later = await refusal(
    t,
    {
      answer: (_, n) =>
        n === 1
          ? { needsBody: true }
          : { refused: { status: 403, reason, cause: 'record-expired' } },
    },
    { ...request, body: bytes('{}') }
  );
  assert.equal(later.cause, 'record-expired');
  assert.equal(later.asked.length, 2);
});

test('a vault call that fails is refused as a vault error with its errno, or with its allowed cause', async (t) => {
  const failing = (error) => ({
    vault: {
      forward: async () => {
        throw error;
      },
    },
  });
  const f = forwarder(failing({ code: 'EINVAL', message: `bad ${SECRET}` }));
  t.after(f.close);
  await assert.rejects(f.run(), {
    cause: 'vault-error',
    message: `the credentialed request was refused (vault-error): ${FORWARD_CAUSES['vault-error']} (EINVAL)`,
  });
  const odd = forwarder(failing({ code: `E${SECRET}` }));
  t.after(odd.close);
  await assert.rejects(odd.run(), {
    message: `the credentialed request was refused (vault-error): ${FORWARD_CAUSES['vault-error']}`,
  });
  const paused = forwarder(failing(failure({ code: 'EACCES', cause: 'policy-paused' })));
  t.after(paused.close);
  await assert.rejects(paused.run(), { cause: 'policy-paused' });
});

test('a policy change while the vault prepares the request is refused as changed', async (t) => {
  let policy = 1;
  const f = forwarder({
    policyEpoch: () => policy,
    answer: () => {
      policy = 2;
      return { mode: 'secret', head };
    },
  });
  t.after(f.close);
  await assert.rejects(f.run(), { cause: 'changed', status: 403 });
});

test('the router names why a host has no credentialed route', () => {
  const base = {
    traits: { manualRedirects: true, encodedBodies: false, maxRequestBody: 1024 },
    active: () => true,
  };
  const why = (router, url, sender = base) => {
    let said;
    const selected = router.selectCredentialed(
      url,
      sender,
      () => false,
      (cause) => {
        said = cause;
      }
    );
    return selected ? 'selected' : said;
  };
  const plain = createExitRouter();
  assert.equal(why(plain, 'https://mcp.example.test/'), 'selected');
  assert.equal(why(plain, 'https://mcp.example.test/', null), 'extension-outdated');
  assert.equal(
    why(plain, 'https://mcp.example.test/', { active: () => true }),
    'exit-not-credentialed'
  );
  for (const url of [
    'http://localhost/',
    'https://slicc/',
    'http://169.254.169.254/',
    'http://1.kernel.localhost/',
  ])
    assert.equal(why(plain, url), 'destination-protected');
  assert.equal(plain.selectCredentialed('http://localhost/', base), null);
  const exit = (kind, extra = {}) => ({
    id: kind,
    kind,
    active: () => true,
    claims: () => true,
    offersDefault: () => true,
    prefixes: () => [],
    exitName: () => kind,
    ...extra,
  });
  for (const [kind, want] of [
    ['tailnet', 'exit-tailnet'],
    ['link', 'exit-link'],
    ['proxy', 'exit-not-credentialed'],
  ]) {
    const router = createExitRouter();
    router.add(exit(kind, kind === 'link' ? { credentialed: null } : {}));
    assert.equal(why(router, 'https://mcp.example.test/'), want);
  }
  const unnamed = createExitRouter();
  unnamed.add(exit('proxy', { credentialed: base, exitName: () => null }));
  assert.equal(why(unnamed, 'https://mcp.example.test/'), 'exit-not-credentialed');
});

test('the policy sync says why it is not ready: syncing, a missing file, not accepted, or unavailable', async () => {
  const sync = async (attest, call) => {
    const policy = createPolicySync({
      kernel: {
        users: { mode: 'enforce' },
        attest: async (path) => attest(path),
        watch: async () => () => {},
      },
      vault: { forwardEpoch: () => 1, port: { on: () => () => {} }, call },
    });
    assert.equal(policy.why(), 'policy-syncing');
    await policy.start();
    await policy.settled();
    const state = { ready: policy.ready(), why: policy.why() };
    policy.close();
    assert.equal(policy.why(), 'policy-syncing');
    return state;
  };
  const present = (path) => ({ path, sha256: 'a' });
  assert.deepEqual(await sync(present, async () => ({ accepted: true })), {
    ready: true,
    why: null,
  });
  assert.deepEqual(
    await sync(
      (path) => ({ path, absent: true }),
      async () => ({ accepted: true })
    ),
    { ready: false, why: 'policy-missing' }
  );
  assert.deepEqual(await sync(present, async () => ({ accepted: false })), {
    ready: false,
    why: 'policy-unaccepted',
  });
  assert.deepEqual(
    await sync(present, async () => {
      throw new Error('gone');
    }),
    { ready: false, why: 'policy-unavailable' }
  );
});

test('a dropped [secrets] entry is refused as config-entry, naming the placeholder entry to add; a rule-less secret stays no-rule', async (t) => {
  const reason = `GITHUB_TOKEN's [secrets] entry in /etc/fnox/config.toml needs value = "${PLACEHOLDER}"`;
  const vaultSays = (cause) => ({ answer: () => ({ refused: { status: 403, reason, cause } }) });
  const dropped = await refusal(t, vaultSays('config-entry'));
  assert.equal(dropped.cause, 'config-entry');
  assert.match(FORWARD_CAUSES['config-entry'], /\[secrets\] entry in \/etc\/fnox\/config\.toml/);
  assert.match(FORWARD_CAUSES['config-entry'], /value = "<placeholder>"/);
  assert.match(FORWARD_CAUSES['config-entry'], /dropped the entry and its rules/);
  assert.equal(FORWARD_CAUSES['config-entry'].includes('GITHUB_TOKEN'), false);
  assert.equal((await refusal(t, vaultSays('no-rule'))).cause, 'no-rule');
  assert.match(FORWARD_CAUSES['no-rule'], /no \[\[proxy\.rules\]\] entry/);
  assert.equal((await refusal(t, vaultSays('config-entries'))).cause, 'vault-refused');
  const thrown = forwarder({
    vault: {
      forward: async () => {
        throw { code: 'EACCES', message: reason, cause: 'config-entry' };
      },
    },
  });
  t.after(thrown.close);
  await assert.rejects(thrown.run(), {
    cause: 'config-entry',
    message: `the credentialed request was refused (config-entry): ${FORWARD_CAUSES['config-entry']}`,
  });
  const kept = failure({ code: 'EACCES', message: reason, cause: 'config-entry' });
  assert.equal(kept.cause, 'config-entry');
  assert.equal(
    kept.message,
    reason,
    "a vault call keeps the vault's own message, which names the secret"
  );
});

test('a vault call failure keeps only allowed causes', () => {
  assert.equal(
    failure({ code: 'EACCES', message: 'x', cause: 'policy-paused' }).cause,
    'policy-paused'
  );
  assert.equal(
    failure({ code: 'EACCES', message: 'x', cause: 'record-expired' }).cause,
    'record-expired'
  );
  assert.equal(failure({ code: 'EACCES', message: 'x', cause: SECRET }).cause, undefined);
});

test('the vault says whether forwarding is blocked by a lock or by no forwarding vault', () => {
  const state = (view) => {
    const { forwardEpoch, forwardBlocked } = forwardState(view, () => 3);
    return [forwardEpoch(), forwardBlocked()];
  };
  const forward = { capabilities: { forward: 1 } };
  assert.deepEqual(state({ welcomed: true, status: forward }), [3, 'vault-unavailable']);
  assert.deepEqual(state({ welcomed: true, status: { ...forward, locked: true } }), [
    null,
    'vault-locked',
  ]);
  assert.deepEqual(state({ welcomed: true, status: { capabilities: {} } }), [
    null,
    'vault-unavailable',
  ]);
  assert.deepEqual(state({ welcomed: false, status: null }), [null, 'vault-unavailable']);
});
