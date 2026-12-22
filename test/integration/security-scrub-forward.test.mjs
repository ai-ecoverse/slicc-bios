import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel } from '@ai-ecoverse/slicc-kernel/node';
import { FORWARD_CAUSES, SCRUB_CAUSES, scrubExplained } from '../../src/seed/causes.js';
import { eventually } from './bios.mjs';
import {
  bytes,
  call,
  decoder,
  ITEMS,
  kernelWith,
  MCP,
  PLACEHOLDER,
  REDACTED,
  refusedWith,
  routes,
  STORED,
  scrub,
  scrubbedReply,
  text,
  WELCOMED,
} from './security-scrub-forward-fixture.mjs';

test('a kernel program’s fetch without a placeholder under enforce reaches the vault once, with its whole head and stamp and no body, and an unmatched answer sends the original request once on its route', async (t) => {
  const route = routes(t);
  await route.vault.welcome();
  const { probe, sealed } = await kernelWith(t, route);
  const seen = await probe(ITEMS, 'POST', 'synthetic-body');
  assert.equal(seen.status, 200);
  assert.equal(seen.text, `plain ${STORED}`);
  assert.equal(route.vault.forwards.length, 1);
  const [{ data }] = route.vault.forwards;
  const [sent] = route.plain.sent;
  assert.equal(route.plain.sent.length, 1);
  assert.equal(route.scrubbed.sent.length, 0);
  assert.equal(sealed.length, 0);
  assert.deepEqual(Object.keys(data).sort(), [
    'bodyPresent',
    'exit',
    'head',
    'id',
    'op',
    'owner',
    'rawTraits',
    'streamCredit',
    'v',
  ]);
  assert.deepEqual(data.head, {
    method: 'POST',
    url: ITEMS,
    headers: sent.headers.map((pair) => [...pair]),
  });
  assert.ok(data.head.headers.some(([name, value]) => name === 'x-probe' && value === STORED));
  assert.equal(data.bodyPresent, true);
  assert.equal(data.exit, 'page');
  assert.deepEqual(data.rawTraits, { manualRedirects: true, encodedBodies: false });
  assert.equal(data.owner.users, 'enforce');
  assert.equal(data.owner.uid, 0);
  assert.equal(data.owner.pid, seen.pid);
  assert.equal(decoder.decode(sent.body), 'synthetic-body');
  assert.equal(sent.url, ITEMS);
  assert.equal(sent.method, 'POST');
});

test('unidentified callers can fetch plain HTTP but not a registered MCP request', async (t) => {
  const route = routes(t, {
    answer: (data) => (data.head.url === MCP ? scrubbedReply(data) : { unmatched: true }),
  });
  await route.vault.welcome();
  const caller = { pid: 2, uid: 1000, user: 'cone', users: 'enforce' };
  assert.equal((await call(route, ITEMS, {}, caller)).status, 200);
  await assert.rejects(call(route, MCP, {}, caller), {
    code: 'EACCES',
    message: refusedWith('unidentified'),
  });
  assert.deepEqual(
    route.plain.sent.map(({ url }) => url),
    [ITEMS]
  );
  assert.deepEqual(route.scrubbed.sent, []);
});

test('a registered answer to a kernel program asks for the body only then, sends exactly the scrubbed head and body once with manual redirects on the selected route, and scrubs the response', async (t) => {
  const route = routes(t, {
    answer: (data, n) => (n === 1 ? { needsBody: true, scope: 'registered' } : scrubbedReply(data)),
  });
  await route.vault.welcome();
  const { probe, sealed } = await kernelWith(t, route);
  const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, params: { value: STORED } });
  const seen = await probe(MCP, 'POST', payload);
  assert.equal(seen.status, 200);
  assert.equal(seen.text, `scrubbed ${REDACTED}`);
  assert.ok(seen.headers.some(([name, value]) => name === 'x-echo' && value === REDACTED));
  assert.equal(JSON.stringify(seen).includes(STORED), false);
  const [first, second] = route.vault.forwards.map((item) => item.data);
  assert.equal(route.vault.forwards.length, 2);
  assert.equal(Object.hasOwn(first, 'body'), false);
  assert.equal(first.bodyPresent, true);
  assert.equal(decoder.decode(second.body), payload);
  assert.deepEqual(second.head, first.head);
  assert.equal(route.plain.sent.length, 0);
  assert.equal(sealed.length, 0);
  assert.equal(route.scrubbed.sent.length, 1);
  const [sent] = route.scrubbed.sent;
  assert.equal(sent.redirect, 'manual');
  assert.equal(sent.url, MCP);
  assert.equal(sent.method, 'POST');
  assert.deepEqual(
    sent.headers,
    first.head.headers
      .filter(([name]) => !['content-length', 'transfer-encoding'].includes(name))
      .map(([name, value]) => [name, scrub(value)])
  );
  assert.equal(decoder.decode(sent.body), scrub(payload));
});

test('a kernel request with anything shaped like a placeholder, current or retired, takes the placeholder path and never this one; another users mode and a client’s fetch are never classified', async (t) => {
  const route = routes(t);
  await route.vault.welcome();
  const { probe, sealed } = await kernelWith(t, route);
  await probe(ITEMS, 'GET', undefined, { PROBE_AUTH: `Bearer ${PLACEHOLDER}` });
  await probe(`https://api.example.test/v1/items?token=${PLACEHOLDER}`);
  assert.equal(sealed.length, 2);
  assert.equal(route.vault.forwards.length, 0);
  assert.equal(route.plain.sent.length, 0);
  const { kernel } = await kernelWith(t, route);
  const client = await attachKernel(await kernel.connect());
  t.after(() => client.close());
  const response = await client.fetch({
    url: ITEMS,
    method: 'GET',
    headers: [['x-probe', STORED]],
  });
  assert.equal(await text(response), `plain ${STORED}`);
  assert.equal(route.vault.forwards.length, 0);
  assert.equal(route.plain.sent.length, 1);
  for (const users of ['report', 'off']) {
    const other = await kernelWith(t, route, users);
    const seen = await other.probe(MCP);
    assert.equal(seen.status, 200);
  }
  assert.equal(route.vault.forwards.length, 0);
  assert.equal(route.plain.sent.length, 3);
});

test('a registered refusal is the program’s visible refusal, with its cause and nothing sent, a locked vault’s and 1.31.1’s request-invalid, scrub-unavailable, vault-error and body-too-large included', async (t) => {
  for (const cause of [
    'vault-locked',
    'policy-paused',
    'changed',
    'exit-follows-redirects',
    'exit-encoded-bodies',
    'insecure-destination',
    'endpoint-model',
    'url-credentials',
    'value-in-url',
    'header-unsafe',
    'mcp-body-framing',
    'request-invalid',
    'scrub-unavailable',
    'vault-error',
    'body-too-large',
  ]) {
    const route = routes(t, {
      answer: () => ({
        scope: 'registered',
        refused: { status: 503, reason: `${STORED} x`, cause },
      }),
    });
    await route.vault.welcome({ ...WELCOMED, locked: cause === 'vault-locked' });
    const error = await call(route, MCP).then(
      () => assert.fail('a registered refusal was sent'),
      (e) => e
    );
    assert.equal(error.message, refusedWith(cause));
    assert.equal(error.cause, cause);
    assert.equal(error.status, cause === 'body-too-large' ? 413 : 403);
    assert.equal(error.message.includes(STORED), false);
    assert.equal(route.vault.forwards.length, 1);
    assert.equal(route.plain.sent.length + route.scrubbed.sent.length, 0);
  }
  assert.equal(SCRUB_CAUSES['exit-follows-redirects'], scrubExplained('exit-follows-redirects'));
  assert.equal(FORWARD_CAUSES['vault-locked'], scrubExplained('vault-locked'));
  assert.equal(SCRUB_CAUSES['body-too-large'], scrubExplained('body-too-large'));
  assert.equal(FORWARD_CAUSES['scrub-unavailable'], scrubExplained('scrub-unavailable'));
});

test('a kernel program’s M-SEARCH is asked about like any method: unmatched goes out plain once, and a registered call’s request-invalid is the program’s refusal', async (t) => {
  const route = routes(t, {
    answer: (data) =>
      data.head.url.startsWith(MCP)
        ? {
            scope: 'registered',
            refused: { status: 400, reason: 'fixed', cause: 'request-invalid' },
          }
        : { unmatched: true },
  });
  await route.vault.welcome();
  const { probe } = await kernelWith(t, route);
  const plain = await probe(ITEMS, 'M-SEARCH');
  assert.equal(plain.status, 200);
  assert.equal(route.plain.sent.length, 1);
  assert.equal(route.plain.sent[0].method, 'M-SEARCH');
  const refused = await probe(MCP, 'M-SEARCH');
  assert.equal(refused.status, 403, JSON.stringify(refused));
  assert.match(refused.text, /the request was refused \(request-invalid\)/);
  assert.deepEqual(
    route.vault.forwards.map(({ data }) => [data.head.method, data.head.url]),
    [
      ['M-SEARCH', ITEMS],
      ['M-SEARCH', MCP],
    ]
  );
  assert.equal(route.plain.sent.length, 1);
  assert.equal(route.scrubbed.sent.length, 0);
});

test('a locked vault still classifies: a definite unmatched answer goes out plain once', async (t) => {
  const route = routes(t);
  await route.vault.welcome({ ...WELCOMED, locked: true });
  const response = await call(route, ITEMS);
  assert.equal(await text(response), `plain ${STORED}`);
  assert.equal(route.vault.forwards.length, 1);
  assert.equal(route.plain.sent.length, 1);
});

test('a conservative answer, an ambiguous path or a URL near a stored server, goes out plain once on the selected route', async (t) => {
  for (const cause of ['path-ambiguous', 'mcp-scope-uncertain']) {
    const route = routes(t, {
      answer: () => ({ scope: 'conservative', refused: { status: 403, reason: 'fixed', cause } }),
    });
    await route.vault.welcome();
    const response = await call(route, `${MCP}&probe=${cause}`);
    assert.equal(await text(response), `plain ${STORED}`);
    assert.equal(route.vault.forwards.length, 1);
    assert.equal(route.plain.sent.length, 1);
    assert.equal(route.scrubbed.sent.length, 0);
  }
});

test('without a classification, before the welcome, from a vault on this connection that doesn’t offer exactly mcpScrub 2 (1, missing, another value, an earlier connection’s 2, mcpClassify), past the bound or across a reconnect, the original request goes out plain once, and an answer that comes later sends nothing and asks nothing more', async (t) => {
  const early = routes(t);
  const before = await call(early, MCP);
  assert.equal(await text(before), `plain ${STORED}`);
  early.vault.load();
  assert.equal((await call(early, MCP)).status, 200);
  assert.equal(early.vault.forwards.length, 0);
  assert.equal(early.plain.sent.length, 2);
  await assert.rejects(early.vault.vault.scrubForward({ head: {} }, new MessageChannel().port1), {
    code: 'ENOTCONN',
  });
  for (const capabilities of [
    { forward: 1 },
    { forward: 1, mcpScrub: 1 },
    { forward: 1, mcpScrub: '2' },
    { forward: 1, mcpScrub: 3 },
    { forward: 1, mcpScrub: true },
    { forward: 1, mcpScrub: 1, mcpClassify: 1 },
  ]) {
    const unsupported = routes(t);
    await unsupported.vault.welcome({ ...WELCOMED, capabilities });
    assert.equal((await call(unsupported, MCP)).status, 200);
    assert.equal(unsupported.vault.forwards.length, 0);
    assert.equal(unsupported.plain.sent.length, 1);
  }
  const deployed = routes(t);
  await deployed.vault.welcome();
  assert.equal((await call(deployed, MCP)).status, 200);
  assert.equal(deployed.vault.forwards.length, 1);
  await deployed.vault.welcome({ ...WELCOMED, capabilities: { forward: 1, mcpScrub: 1 } });
  assert.equal((await call(deployed, MCP)).status, 200);
  deployed.vault.post({ v: 1, event: 'status', status: WELCOMED });
  await eventually(() => assert.equal(deployed.vault.vault.scrubEpoch(), 2));
  deployed.vault.post({
    v: 1,
    event: 'status',
    status: { ...WELCOMED, capabilities: { forward: 1 } },
  });
  await eventually(() => assert.equal(deployed.vault.vault.scrubEpoch(), null));
  assert.equal((await call(deployed, MCP)).status, 200);
  assert.equal(deployed.vault.forwards.length, 1);
  assert.equal(deployed.plain.sent.length, 3);
  const older = routes(t);
  await older.vault.welcome({ ...WELCOMED, capabilities: { forward: 1 } });
  assert.equal((await call(older, MCP)).status, 200);
  assert.equal(older.vault.forwards.length, 0);
  assert.equal(older.plain.sent.length, 1);
  for (const late of [
    (data) => scrubbedReply(data),
    () => ({ needsBody: true, scope: 'registered' }),
    () => ({ scope: 'registered', refused: { status: 403, reason: 'x', cause: 'vault-locked' } }),
    () => ({ unmatched: true }),
  ]) {
    const held = [];
    const slow = routes(t, { answer: (_, __, item) => void held.push(item), wait: 50 });
    await slow.vault.welcome();
    assert.equal(
      await text(await call(slow, MCP, { method: 'POST', body: bytes('original') })),
      `plain ${STORED}`
    );
    assert.equal(slow.vault.forwards.length, 1);
    assert.equal(slow.plain.sent.length, 1);
    held[0].reply(late(held[0].data));
    slow.vault.state.answer = () => ({ unmatched: true });
    assert.equal((await call(slow, ITEMS)).status, 200);
    assert.deepEqual(
      slow.vault.forwards.map(({ data }) => [data.head.url, Object.hasOwn(data, 'body')]),
      [
        [MCP, false],
        [ITEMS, false],
      ]
    );
    assert.deepEqual(
      slow.plain.sent.map((sent) => sent.url),
      [MCP, ITEMS]
    );
    assert.equal(decoder.decode(slow.plain.sent[0].body), 'original');
    assert.equal(slow.scrubbed.sent.length, 0);
  }
  const moved = routes(t, { answer: () => undefined });
  await moved.vault.welcome();
  const pending = call(moved, MCP);
  await eventually(() => assert.equal(moved.vault.forwards.length, 1));
  moved.vault.load();
  assert.equal(await text(await pending), `plain ${STORED}`);
  assert.equal(moved.plain.sent.length, 1);
  assert.equal(moved.scrubbed.sent.length, 0);
});
