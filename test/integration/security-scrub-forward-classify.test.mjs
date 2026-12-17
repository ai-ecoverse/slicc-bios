import assert from 'node:assert/strict';
import { test } from 'node:test';
import { destinationOf } from '../../src/seed/forward.js';
import { eventually } from './bios.mjs';
import {
  bytes,
  CLASSIFYING,
  call,
  decoder,
  ITEMS,
  kernelWith,
  MCP,
  REDACTED,
  refusedWith,
  routes,
  STORED,
  scrub,
  scrubbedReply,
  text,
  WELCOMED,
} from './security-scrub-forward-fixture.mjs';

const MCP_DESTINATION = 'https://mcp.example.test/mcp';

const ITEMS_DESTINATION = 'https://api.example.test/v1/items';

test('with mcpClassify 1 on the connection, a kernel program’s request is first classified by its destination alone: scheme, host, port and raw path, and an unmatched answer sends the original request once with nothing more asked', async (t) => {
  const route = routes(t, { answer: () => assert.fail('a nonmatch reached forward') });
  await route.vault.welcome(CLASSIFYING);
  const { probe, sealed } = await kernelWith(t, route);
  const seen = await probe(ITEMS, 'POST', 'synthetic-body');
  assert.equal(seen.status, 200);
  assert.equal(seen.text, `plain ${STORED}`);
  assert.deepEqual(
    route.vault.classifies.map(({ data }) => data),
    [{ v: 1, id: route.vault.classifies[0].data.id, op: 'classify', url: ITEMS_DESTINATION }]
  );
  assert.equal(route.vault.forwards.length, 0);
  assert.equal(sealed.length, 0);
  const crossed = JSON.stringify(route.vault.classifies.map(({ data }) => data));
  for (const kept of [STORED, 'synthetic-query', 'synthetic-body', 'x-probe'])
    assert.equal(crossed.includes(kept), false, kept);
  assert.equal(route.plain.sent.length, 1);
  assert.equal(route.plain.sent[0].url, ITEMS);
  assert.equal(decoder.decode(route.plain.sent[0].body), 'synthetic-body');
  assert.ok(
    route.plain.sent[0].headers.some(([name, value]) => name === 'x-probe' && value === STORED)
  );
  assert.equal(route.scrubbed.sent.length, 0);
});

test('a registered destination then goes to forward with the whole head and no body, the body only after needsBody, and is sent scrubbed once on its route', async (t) => {
  const route = routes(t, {
    answer: (data, n) => (n === 1 ? { needsBody: true, scope: 'registered' } : scrubbedReply(data)),
  });
  await route.vault.welcome(CLASSIFYING);
  route.vault.state.classify = () => ({ scope: 'registered' });
  const { probe } = await kernelWith(t, route);
  const payload = JSON.stringify({ value: STORED });
  const seen = await probe(MCP, 'POST', payload);
  assert.equal(seen.status, 200);
  assert.equal(seen.text, `scrubbed ${REDACTED}`);
  assert.deepEqual(
    route.vault.classifies.map(({ data }) => data.url),
    [MCP_DESTINATION]
  );
  const [first, second] = route.vault.forwards.map(({ data }) => data);
  assert.equal(route.vault.forwards.length, 2);
  assert.equal(first.head.url, MCP);
  assert.ok(first.head.headers.some(([name, value]) => name === 'x-probe' && value === STORED));
  assert.equal(Object.hasOwn(first, 'body'), false);
  assert.equal(decoder.decode(second.body), payload);
  assert.equal(route.scrubbed.sent.length, 1);
  assert.equal(decoder.decode(route.scrubbed.sent[0].body), scrub(payload));
  assert.equal(route.plain.sent.length, 0);
});

test('a classify answer that isn’t a registered scope is a nonmatch, conservative or unknown: nothing more of the request goes to the vault, and the original request goes out plain once', async (t) => {
  for (const reply of [
    { unmatched: true },
    { unmatched: true, extra: 1 },
    { scope: 'conservative', cause: 'path-ambiguous', reason: 'fixed' },
    { scope: 'conservative', cause: 'mcp-scope-uncertain', reason: 'fixed' },
    { scope: 'conservative' },
    { scope: 'other' },
    {},
    { error: { code: 'EINVAL', message: 'fixed' } },
    { error: { code: 'EIO', message: 'fixed' }, scope: 'registered' },
    { v: 2, scope: 'registered' },
    { op: 'forward', scope: 'registered' },
  ]) {
    const route = routes(t, { answer: () => assert.fail('a classify nonmatch reached forward') });
    await route.vault.welcome(CLASSIFYING);
    route.vault.state.classify = () => undefined;
    const pending = call(route, MCP, { method: 'POST', body: bytes('original') });
    await eventually(() => assert.equal(route.vault.classifies.length, 1));
    route.vault.post({
      v: 1,
      op: 'classify',
      ...reply,
      id: route.vault.classifies[0].data.id,
    });
    assert.equal(await text(await pending), `plain ${STORED}`);
    assert.equal(route.vault.forwards.length, 0);
    assert.equal(route.plain.sent.length, 1);
    assert.equal(decoder.decode(route.plain.sent[0].body), 'original');
    assert.equal(route.scrubbed.sent.length, 0);
  }
});

test('a classify without an answer, past the bound or across a reconnect, is unknown: the request goes out plain once, and a registered answer that comes later sends nothing and asks nothing more', async (t) => {
  const slow = routes(t, {
    answer: () => assert.fail('a late classify reached forward'),
    wait: 50,
  });
  await slow.vault.welcome(CLASSIFYING);
  slow.vault.state.classify = () => undefined;
  assert.equal(
    await text(await call(slow, MCP, { method: 'POST', body: bytes('original') })),
    `plain ${STORED}`
  );
  slow.vault.classifies[0].reply({ scope: 'registered' });
  slow.vault.state.classify = () => ({ unmatched: true });
  assert.equal((await call(slow, ITEMS)).status, 200);
  assert.deepEqual(
    slow.vault.classifies.map(({ data }) => data.url),
    [MCP_DESTINATION, ITEMS_DESTINATION]
  );
  assert.equal(slow.vault.forwards.length, 0);
  assert.deepEqual(
    slow.plain.sent.map((sent) => sent.url),
    [MCP, ITEMS]
  );
  const moved = routes(t, { answer: () => assert.fail('a reconnected classify reached forward') });
  await moved.vault.welcome(CLASSIFYING);
  moved.vault.state.classify = () => undefined;
  const pending = call(moved, MCP);
  await eventually(() => assert.equal(moved.vault.classifies.length, 1));
  moved.vault.load();
  assert.equal(await text(await pending), `plain ${STORED}`);
  assert.equal(moved.vault.forwards.length, 0);
  assert.equal(moved.plain.sent.length, 1);
  const controller = new AbortController();
  const waiting = routes(t, { answer: () => assert.fail('a cancelled classify reached forward') });
  await waiting.vault.welcome(CLASSIFYING);
  waiting.vault.state.classify = () => undefined;
  const cancelled = call(waiting, MCP, { signal: controller.signal });
  await eventually(() => assert.equal(waiting.vault.classifies.length, 1));
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(waiting.plain.sent.length + waiting.scrubbed.sent.length, 0);
});

test('after a registered classify, the forward recheck may refuse but never falls back or replays: unmatched or conservative as changed, an error, a reconnect, a registered refusal, a malformed classify and a connection that dropped its support', async (t) => {
  const cases = [
    [() => ({ unmatched: true }), 'changed'],
    [
      () => ({
        scope: 'conservative',
        refused: { status: 403, reason: 'x', cause: 'path-ambiguous' },
      }),
      'changed',
    ],
    [() => ({ refused: { status: 403, reason: 'x', cause: 'no-placeholder' } }), 'vault-reply'],
    [
      () => ({ scope: 'registered', refused: { status: 403, reason: 'x', cause: 'vault-locked' } }),
      'vault-locked',
    ],
    [
      () => ({
        scope: 'registered',
        refused: { status: 400, reason: 'x', cause: 'request-invalid' },
      }),
      'request-invalid',
    ],
    [() => ({ mode: 'secret', head: { method: 'GET', url: MCP, headers: [] } }), 'vault-reply'],
  ];
  for (const [answer, cause] of cases) {
    const route = routes(t, { answer });
    await route.vault.welcome(CLASSIFYING);
    route.vault.state.classify = () => ({ scope: 'registered' });
    await assert.rejects(call(route, MCP), { cause, message: refusedWith(cause) });
    assert.equal(route.vault.classifies.length, 1);
    assert.equal(route.vault.forwards.length, 1);
    assert.equal(route.plain.sent.length + route.scrubbed.sent.length, 0);
  }
  const failing = routes(t, { answer: () => undefined });
  await failing.vault.welcome(CLASSIFYING);
  failing.vault.state.classify = () => ({ scope: 'registered' });
  const errored = call(failing, MCP);
  await eventually(() => assert.equal(failing.vault.forwards.length, 1));
  failing.vault.post({
    v: 1,
    id: failing.vault.forwards[0].data.id,
    error: { code: 'EIO', message: 'x' },
  });
  await assert.rejects(errored, {
    cause: 'vault-error',
    message: `${refusedWith('vault-error')} (EIO)`,
  });
  const moved = routes(t, { answer: () => undefined });
  await moved.vault.welcome(CLASSIFYING);
  moved.vault.state.classify = () => ({ scope: 'registered' });
  const reconnecting = call(moved, MCP);
  await eventually(() => assert.equal(moved.vault.forwards.length, 1));
  moved.vault.load();
  await assert.rejects(reconnecting, { cause: 'vault-error' });
  assert.equal(moved.plain.sent.length + moved.scrubbed.sent.length, 0);
  const malformed = routes(t, {
    answer: () => assert.fail('a malformed classify reached forward'),
  });
  await malformed.vault.welcome(CLASSIFYING);
  malformed.vault.state.classify = () => ({ scope: 'registered', extra: 1 });
  await assert.rejects(call(malformed, MCP), { cause: 'vault-reply' });
  assert.equal(malformed.plain.sent.length + malformed.scrubbed.sent.length, 0);
  const dropped = routes(t, { answer: () => assert.fail('a dropped connection reached forward') });
  await dropped.vault.welcome(CLASSIFYING);
  dropped.vault.state.classify = (data, n, item) => {
    dropped.vault.post({
      v: 1,
      event: 'status',
      status: { ...WELCOMED, capabilities: { forward: 1, mcpScrub: 1 } },
    });
    item.reply({ scope: 'registered' });
  };
  await assert.rejects(call(dropped, MCP), { cause: 'changed' });
  assert.equal(dropped.plain.sent.length + dropped.scrubbed.sent.length, 0);
});

test('a registered destination on a route that carries no scrubbed request is refused without sending its head to forward', async (t) => {
  const route = routes(t, { answer: () => assert.fail('an ineligible route reached forward') });
  await route.vault.welcome(CLASSIFYING);
  route.vault.state.classify = () => ({ scope: 'registered' });
  route.exits.add({
    id: 'peer',
    kind: 'link',
    redirectPolicy: true,
    credentialed: null,
    exitName: () => 'device:peer',
    active: () => true,
    offersDefault: () => false,
    claims: (host) => host === 'peer.example.test',
    prefixes: () => [],
    knows: () => null,
    fetch: async () => assert.fail('a registered call went out plain over a link'),
  });
  await assert.rejects(call(route, 'https://peer.example.test/mcp'), {
    cause: 'exit-link',
    message: refusedWith('exit-link'),
  });
  assert.deepEqual(
    route.vault.classifies.map(({ data }) => data.url),
    ['https://peer.example.test/mcp']
  );
  assert.equal(route.vault.forwards.length, 0);
});

test('classify is used only where this connection offers mcpClassify 1 next to mcpScrub 2: an older or other connection keeps the full-head forward, or sends plain without asking', async (t) => {
  for (const [capabilities, classifies, forwards] of [
    [{ forward: 1, mcpScrub: 2 }, 0, 1],
    [{ forward: 1, mcpScrub: 2, mcpClassify: 2 }, 0, 1],
    [{ forward: 1, mcpScrub: 2, mcpClassify: '1' }, 0, 1],
    [{ forward: 1, mcpScrub: 1, mcpClassify: 1 }, 0, 0],
    [{ forward: 1, mcpClassify: 1 }, 0, 0],
    [{ forward: 1, mcpScrub: 2, mcpClassify: 1 }, 1, 0],
  ]) {
    const route = routes(t);
    await route.vault.welcome({ ...WELCOMED, capabilities });
    assert.equal((await call(route, MCP)).status, 200);
    assert.equal(route.vault.classifies.length, classifies, JSON.stringify(capabilities));
    assert.equal(route.vault.forwards.length, forwards, JSON.stringify(capabilities));
    assert.equal(route.plain.sent.length, 1);
  }
  const later = routes(t);
  await later.vault.welcome(CLASSIFYING);
  assert.equal((await call(later, MCP)).status, 200);
  later.vault.post({ v: 1, event: 'status', status: WELCOMED });
  await eventually(() => assert.equal(later.vault.vault.classifyEpoch(), null));
  assert.equal((await call(later, MCP)).status, 200);
  assert.equal(later.vault.classifies.length, 1);
  assert.equal(later.vault.forwards.length, 1);
  const early = routes(t);
  await assert.rejects(early.vault.vault.classifyDestination(MCP_DESTINATION), {
    code: 'ENOTCONN',
  });
});

test('the destination is the raw URL cut at its first ? or # with its userinfo dropped, the path as sent', async (t) => {
  assert.equal(
    destinationOf('https://user:pw@mcp.example.test:8443/a/%2e%2e/B//c?x=1#f'),
    'https://mcp.example.test:8443/a/%2e%2e/B//c'
  );
  assert.equal(destinationOf('https://a@b@mcp.example.test/x#y?z'), 'https://mcp.example.test/x');
  assert.equal(destinationOf('https://mcp.example.test'), 'https://mcp.example.test');
  assert.equal(destinationOf('not a url?x'), 'not a url');
  const route = routes(t);
  await route.vault.welcome(CLASSIFYING);
  assert.equal(
    (await call(route, 'https://user:pw@mcp.example.test/a/%2e/mcp?token=synthetic#frag')).status,
    200
  );
  assert.deepEqual(
    route.vault.classifies.map(({ data }) => data.url),
    ['https://mcp.example.test/a/%2e/mcp']
  );
  assert.equal(
    route.plain.sent[0].url,
    'https://user:pw@mcp.example.test/a/%2e/mcp?token=synthetic#frag'
  );
});
