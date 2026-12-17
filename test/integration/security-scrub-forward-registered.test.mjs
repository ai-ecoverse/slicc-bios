import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scrubExplained } from '../../src/seed/causes.js';
import { eventually } from './bios.mjs';
import {
  bytes,
  call,
  ITEMS,
  MCP,
  refusedWith,
  responder,
  routes,
  STORED,
  scrubbedReply,
  text,
} from './security-scrub-forward-fixture.mjs';

async function answered(t, reply) {
  const route = routes(t);
  await route.vault.welcome();
  route.vault.state.answer = () => undefined;
  const pending = call(route, MCP);
  await eventually(() => assert.equal(route.vault.forwards.length, 1));
  const envelope = Object.hasOwn(reply, 'error') ? { v: 1 } : { v: 1, op: 'forward' };
  route.vault.post({ ...envelope, ...reply, id: route.vault.forwards[0].data.id });
  return { route, pending };
}

test('on a first call only a registered forward answer binds: an error, whatever else it carries, an unscoped refusal, injection or needsBody, a scrubOnly without its scope and a malformed envelope are no classification, and the original request goes out plain once on its route', async (t) => {
  for (const reply of [
    { unmatched: false },
    { unmatched: true, extra: 1 },
    { scope: 'conservative' },
    { scope: 'conservative', refused: { status: 403, reason: 'x', cause: 'made-up' }, extra: 1 },
    { scope: 'other' },
    {},
    { v: 2, unmatched: true },
    { v: 2, refused: { status: 403, reason: 'x', cause: 'no-placeholder' } },
    { op: 'other', unmatched: true },
    { scrubOnly: true },
    {
      mode: 'mcp',
      head: { method: 'GET', url: MCP, headers: [['x-probe', '[redacted:X]']] },
      bodyComplete: true,
      scrubOnly: true,
      scope: 'conservative',
    },
    { v: 2, scope: 'registered', needsBody: true },
    { op: 'other', scope: 'registered', needsBody: true },
    {
      error: { code: 'EINVAL', message: 'head must be { method, url, headers: [name, value][] }' },
    },
    { error: { code: 'EAGAIN', message: `${STORED} changed` } },
    { error: { code: 'EIO', message: 'x' }, scope: 'conservative' },
    { v: 2, error: { code: 'EINVAL', message: 'x' }, scope: 'registered' },
    { error: { code: 'EIO', message: 'x' }, scope: 'registered' },
    { refused: { status: 403, reason: 'x', cause: 'no-placeholder' } },
    { mode: 'secret', head: { method: 'GET', url: MCP, headers: [['x-probe', 'filled']] } },
    {
      mode: 'mcp',
      head: { method: 'GET', url: MCP, headers: [] },
      bodyComplete: true,
      scrubOnly: true,
    },
    { needsBody: true },
  ]) {
    const { route, pending } = await answered(t, reply);
    const response = await pending;
    assert.equal(await text(response), `plain ${STORED}`);
    assert.equal(route.plain.sent.length, 1);
    assert.equal(route.plain.sent[0].url, MCP);
    assert.deepEqual(route.plain.sent[0].headers, [['x-probe', STORED]]);
    assert.equal(route.scrubbed.sent.length, 0);
    assert.equal(route.vault.forwards.length, 1);
  }
});

test('once a well-formed answer names the registered scope, one of a form bios doesn’t take is refused, never sent plain', async (t) => {
  const cases = [
    [{ unmatched: true, scope: 'registered' }, 'vault-reply'],
    [{ scope: 'registered' }, 'vault-reply'],
    [{ scope: 'registered', needsBody: true, extra: 1 }, 'vault-reply'],
    [
      { scope: 'registered', refused: { status: 403, reason: 'x', cause: 'made-up' } },
      'vault-refused',
    ],
    [
      { scope: 'registered', mode: 'secret', head: { method: 'GET', url: MCP, headers: [] } },
      'vault-reply',
    ],
  ];
  for (const [reply, cause] of cases) {
    const { route, pending } = await answered(t, reply);
    await assert.rejects(pending, { cause, message: refusedWith(cause) });
    assert.equal(route.plain.sent.length + route.scrubbed.sent.length, 0);
  }
});

test('after a registered match, a failure is a refusal and never a plain send: the body call failing or reconnecting, a body the request lacks, a changed head or body, another needsBody, a later unmatched or conservative answer (refused as changed), an empty one, and a route that changed', async (t) => {
  const post = { method: 'POST', body: bytes(`{"value":"${STORED}"}`) };
  const cases = [
    [
      (data, n) => (n === 1 ? { needsBody: true, scope: 'registered' } : undefined),
      post,
      'vault-error',
      'EAGAIN',
    ],
    [() => ({ needsBody: true, scope: 'registered' }), {}, 'vault-reply'],
    [
      (data, n) =>
        n === 1
          ? { needsBody: true, scope: 'registered' }
          : { needsBody: true, scope: 'registered' },
      post,
      'vault-reply',
    ],
    [
      (data, n) =>
        n === 1
          ? { needsBody: true, scope: 'registered' }
          : {
              scope: 'conservative',
              refused: { status: 403, reason: 'x', cause: 'path-ambiguous' },
            },
      post,
      'changed',
    ],
    [(data, n) => (n === 1 ? { needsBody: true, scope: 'registered' } : {}), post, 'vault-reply'],
    [
      (data, n) => (n === 1 ? { needsBody: true, scope: 'registered' } : { unmatched: true }),
      post,
      'changed',
    ],
    [
      (data, n) =>
        n === 1 ? { needsBody: true, scope: 'registered' } : { unmatched: true, extra: 1 },
      post,
      'vault-reply',
    ],
    [
      (data, n) =>
        n === 1
          ? { needsBody: true, scope: 'registered' }
          : { scope: 'registered', refused: { status: 403, reason: 'x', cause: 'changed' } },
      post,
      'changed',
    ],
    [
      (data) =>
        scrubbedReply(data, { head: { ...scrubbedReply(data).head, headers: [['x-other', 'y']] } }),
      {},
      'vault-reply',
    ],
    [
      (data) =>
        scrubbedReply(data, { head: { ...scrubbedReply(data).head, url: `${MCP}&more=1` } }),
      {},
      'vault-reply',
    ],
    [
      (data, n) =>
        n === 1
          ? { needsBody: true, scope: 'registered' }
          : scrubbedReply(data, { scope: 'conservative' }),
      post,
      'changed',
    ],
    [(data) => scrubbedReply(data, { body: bytes('x') }), {}, 'vault-reply'],
    [
      (data, n) =>
        n === 1
          ? { needsBody: true, scope: 'registered' }
          : scrubbedReply(data, { body: 'not bytes' }),
      post,
      'vault-reply',
    ],
    [(data) => scrubbedReply(data, { bodyComplete: false }), {}, 'vault-reply'],
    [(data) => scrubbedReply(data, { injected: true }), {}, 'vault-reply'],
    [(data) => ({ ...scrubbedReply(data), scrubOnly: false }), {}, 'vault-reply'],
  ];
  for (const [answer, init, cause, code] of cases) {
    const route = routes(t, { answer });
    await route.vault.welcome();
    const pending = call(route, MCP, init);
    if (code) {
      await eventually(() => assert.equal(route.vault.forwards.length, 2));
      route.vault.post({
        v: 1,
        id: route.vault.forwards[1].data.id,
        error: { code, message: 'x' },
      });
    }
    const error = await pending.then(
      () => assert.fail('a failure after a match was sent'),
      (e) => e
    );
    assert.equal(
      error.message,
      `the request was refused (${cause}): ${scrubExplained(cause, code)}`
    );
    assert.equal(route.plain.sent.length + route.scrubbed.sent.length, 0);
  }
  const moved = routes(t, {
    answer: (data, n) => (n === 1 ? { needsBody: true, scope: 'registered' } : undefined),
  });
  await moved.vault.welcome();
  const reconnecting = call(moved, MCP, post);
  await eventually(() => assert.equal(moved.vault.forwards.length, 2));
  moved.vault.load();
  await assert.rejects(reconnecting, { message: 'the request was cancelled' });
  assert.equal(moved.plain.sent.length + moved.scrubbed.sent.length, 0);
  const changed = routes(t, {
    answer: (data) => {
      changed.live.credentialed = false;
      return scrubbedReply(data);
    },
  });
  await changed.vault.welcome();
  await assert.rejects(call(changed, MCP), { cause: 'route-inactive' });
  const later = routes(t, {
    answer: (data, n) => {
      if (n === 2) later.live.credentialed = false;
      return n === 1 ? { needsBody: true, scope: 'registered' } : scrubbedReply(data);
    },
  });
  await later.vault.welcome();
  await assert.rejects(call(later, MCP, post), {
    cause: 'changed',
    message: refusedWith('changed'),
  });
  assert.equal(later.plain.sent.length + later.scrubbed.sent.length, 0);
  const tooLarge = routes(t, { answer: () => ({ needsBody: true, scope: 'registered' }) });
  await tooLarge.vault.welcome();
  const big = new Uint8Array((1 << 20) + 1);
  await assert.rejects(call(tooLarge, MCP, { method: 'POST', body: big }), {
    cause: 'body-too-large',
    status: 413,
  });
  assert.equal(tooLarge.vault.forwards.length, 1);
});

test('a request already sent on its route is never sent again: a failed send is the program’s error, and a cancelled request is never sent', async (t) => {
  const route = routes(t, { answer: (data) => scrubbedReply(data) });
  await route.vault.welcome();
  route.live.fail = true;
  await assert.rejects(call(route, MCP), { message: 'the transport failed' });
  assert.equal(route.scrubbed.sent.length, 1);
  assert.equal(route.plain.sent.length, 0);
  assert.equal(route.vault.forwards.length, 1);
  const waiting = routes(t, { answer: () => undefined });
  await waiting.vault.welcome();
  const controller = new AbortController();
  const pending = call(waiting, MCP, { signal: controller.signal });
  await eventually(() => assert.equal(waiting.vault.forwards.length, 1));
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  waiting.vault.forwards[0].reply({ unmatched: true });
  waiting.vault.state.answer = () => ({ unmatched: true });
  assert.equal((await call(waiting, ITEMS)).status, 200);
  assert.equal(waiting.plain.sent.length, 1);
  assert.equal(waiting.plain.sent[0].url, ITEMS);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(call(waiting, MCP, { signal: aborted.signal }), { name: 'AbortError' });
  assert.equal(waiting.vault.forwards.length, 2);
});

test('the classification names the selected route and its raw traits; a route that carries no scrubbed request, or that the vault can’t name, sends an unmatched or unclassified request plain once, and a registered one is refused', async (t) => {
  const link = { sent: [] };
  const linkExit = (id, kind = 'link') => ({
    id,
    kind,
    redirectPolicy: true,
    credentialed: null,
    exitName: () => (kind === 'tailnet' ? 'tailscale' : id === 'nameless' ? null : `device:${id}`),
    chosenOnly: false,
    automatic: false,
    caps: () => [],
    active: () => true,
    offersDefault: () => false,
    claims: (host) => host === `${id}.example.test`,
    prefixes: () => [],
    knows: () => null,
    fetch: async (request) => {
      link.sent.push(request);
      return responder('link').respond(request);
    },
  });
  const route = routes(t, { answer: () => ({ unmatched: true }) });
  await route.vault.welcome();
  for (const [id, kind] of [
    ['peer', 'link'],
    ['tail', 'tailnet'],
    ['nameless', 'link'],
  ])
    route.exits.add(linkExit(id, kind));
  assert.equal((await call(route, 'https://peer.example.test/mcp')).status, 200);
  assert.equal((await call(route, 'https://tail.example.test/mcp')).status, 200);
  assert.deepEqual(
    route.vault.forwards.map(({ data }) => [data.exit, data.rawTraits]),
    [
      ['device:peer', { manualRedirects: false, encodedBodies: true }],
      ['tailscale', { manualRedirects: false, encodedBodies: true }],
    ]
  );
  assert.equal(link.sent.length, 2);
  assert.equal((await call(route, 'https://nameless.example.test/mcp')).status, 200);
  assert.equal(route.vault.forwards.length, 2);
  assert.equal(link.sent.length, 3);
  assert.equal(link.sent[2].url, 'https://nameless.example.test/mcp');
  route.vault.state.answer = (data) => scrubbedReply(data);
  await assert.rejects(call(route, 'https://peer.example.test/mcp'), { cause: 'exit-link' });
  await assert.rejects(call(route, 'https://tail.example.test/mcp'), { cause: 'exit-tailnet' });
  assert.equal(link.sent.length, 3);
  assert.equal(route.scrubbed.sent.length + route.plain.sent.length, 0);
  const old = routes(t, { answer: () => ({ unmatched: true }), credentialed: false });
  await old.vault.welcome();
  assert.equal(await text(await call(old, MCP)), `plain ${STORED}`);
  assert.equal(old.plain.sent.length, 1);
  old.vault.state.answer = (data) => scrubbedReply(data);
  await assert.rejects(call(old, MCP), {
    cause: 'extension-outdated',
    message: refusedWith('extension-outdated'),
  });
  assert.deepEqual(old.vault.forwards[0].data.rawTraits, {
    manualRedirects: false,
    encodedBodies: true,
  });
  const guarded = routes(t, {
    answer: () => ({ unmatched: true }),
    protectedUrl: (url) => url.startsWith('https://guarded.example.test/'),
  });
  await guarded.vault.welcome();
  assert.equal((await call(guarded, 'https://guarded.example.test/mcp')).status, 200);
  assert.equal(guarded.plain.sent.length, 1);
  guarded.plain.sent.length = 0;
  guarded.vault.state.answer = (data) => scrubbedReply(data);
  await assert.rejects(call(guarded, 'https://guarded.example.test/mcp'), {
    cause: 'destination-protected',
    message: refusedWith('destination-protected'),
  });
  assert.equal(guarded.scrubbed.sent.length + guarded.plain.sent.length, 0);
});
