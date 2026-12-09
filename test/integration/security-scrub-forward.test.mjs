import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachKernel, createNodeKernel } from '@ai-ecoverse/slicc-kernel/node';
import { FORWARD_CAUSES, SCRUB_CAUSES, scrubExplained } from '../../src/seed/causes.js';
import { createExitRouter } from '../../src/seed/exits.js';
import { createScrubForwarder, destinationOf } from '../../src/seed/forward.js';
import { createVault } from '../../src/seed/vault.js';
import { eventually } from './bios.mjs';

const ORIGIN = 'https://vault.example.test';
const STORED = 'synthetic-stored-value-0000';
const REDACTED = '[redacted:SYNTHETIC_VALUE]';
const PLACEHOLDER = `fnox_proxy_${'d'.repeat(24)}`;
const ITEMS = 'https://api.example.test/v1/items?q=synthetic-query&n=1';
const MCP = 'https://mcp.example.test/mcp?session=synthetic-session';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const bytes = (text) => encoder.encode(text);
const scrub = (text) => text.replaceAll(STORED, REDACTED);
const WELCOMED = {
  locked: false,
  protocol: 1,
  capabilities: { forward: 1, leases: 1, kernelOAuth: 1, streamWiden: 1, mcpScrub: 2 },
};
const CLASSIFYING = {
  ...WELCOMED,
  capabilities: { ...WELCOMED.capabilities, mcpClassify: 1 },
};
const STAMP = { pid: 41, ppid: 1, uid: 0, gid: 0, groups: [0], users: 'enforce' };
const AUTO = {
  list: { list: { secrets: [], mcp: [], refused: [], audit: [], auditMore: false } },
  placeholders: { placeholders: [], scrub: null },
};

const PROBE = `export default async function (ctx) {
  const [, url, method, body] = ctx.argv;
  const headers = [['x-probe', ${JSON.stringify(STORED)}], ['accept', 'application/json']];
  if (ctx.env.PROBE_AUTH) headers.push(['authorization', ctx.env.PROBE_AUTH]);
  try {
    const response = await ctx.fetch(url, { method, headers, ...(body ? { body } : {}) });
    const text = await response.text();
    await ctx.write(1, JSON.stringify({ pid: ctx.pid, status: response.status, headers: [...response.headers], text }));
    return 0;
  } catch (error) {
    await ctx.write(1, JSON.stringify({ pid: ctx.pid, failed: String(error?.cause?.message ?? error?.message), code: error?.cause?.code ?? null }));
    return 1;
  }
}
`;

function memory() {
  const kept = new Map();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}

function relayScrubbed(port) {
  port.onmessage = ({ data }) => {
    if (data.op === 'response')
      port.postMessage({
        ...data,
        statusText: scrub(data.statusText),
        url: scrub(data.url),
        headers: data.headers.map(([name, value]) => [scrub(name), scrub(value)]),
      });
    else if (data.op === 'body') {
      port.postMessage({ op: 'body', chunk: bytes(scrub(decoder.decode(data.chunk))) });
      port.postMessage({ op: 'credit', bytes: data.chunk.byteLength });
    } else {
      port.postMessage(data);
      port.close();
    }
  };
  port.start();
}

function fakeVault(t, answer = () => ({ unmatched: true })) {
  const loads = [];
  const forwards = [];
  const classifies = [];
  const ports = [];
  let page = null;
  const reply = (call, fields) => {
    page.postMessage({ v: 1, id: call.data.id, op: 'forward', ...fields });
    if (!Object.hasOwn(fields, 'head')) call.port.close();
    else relayScrubbed(call.port);
  };
  const state = { answer, classify: () => ({ unmatched: true }) };
  const frame = {
    dataset: {},
    style: {},
    setAttribute() {},
    remove() {},
    addEventListener(type, listener) {
      if (type === 'load') loads.push(listener);
    },
    contentWindow: {
      postMessage(message, _origin, [given]) {
        if (message.role !== 'page') return;
        page = given;
        ports.push(given);
        given.onmessage = ({ data, ports: moved }) => {
          if (Object.hasOwn(AUTO, data.op))
            given.postMessage({ v: 1, id: data.id, op: data.op, ...AUTO[data.op] });
          else if (data.op === 'forward') {
            const call = { data, port: moved[0], reply: (fields) => reply(call, fields) };
            forwards.push(call);
            ports.push(call.port);
            const fields = state.answer(data, forwards.length, call);
            if (fields) reply(call, fields);
          } else if (data.op === 'classify') {
            const call = {
              data,
              reply: (fields) => page.postMessage({ v: 1, id: data.id, op: 'classify', ...fields }),
            };
            classifies.push(call);
            const fields = state.classify(data, classifies.length, call);
            if (fields) call.reply(fields);
          }
        };
      },
    },
  };
  const vault = createVault({
    origin: ORIGIN,
    document: {
      documentElement: { style: {} },
      body: { append() {} },
      createElement: () => frame,
    },
    storage: memory(),
    media: null,
    timers: { setTimeout: () => 0, clearTimeout() {} },
  });
  t.after(() => {
    vault.close();
    for (const port of ports) port.close();
  });
  return {
    vault,
    forwards,
    classifies,
    state,
    load() {
      for (const listener of loads) listener();
    },
    async welcome(status = WELCOMED) {
      this.load();
      page.postMessage({ v: 1, op: 'welcome', status, placeholders: [] });
      await eventually(() => assert.ok(vault.port.status()));
    },
    post: (message) => page.postMessage(message),
  };
}

function responder(label) {
  const sent = [];
  return {
    sent,
    respond: (request) => ({
      status: 200,
      statusText: 'OK',
      url: request.url,
      headers: [
        ['content-type', 'text/plain'],
        ['x-echo', STORED],
      ],
      body: (async function* () {
        yield bytes(`${label} ${STORED}`);
      })(),
      cancel: async () => {},
    }),
  };
}

function routes(t, { answer, protectedUrl, credentialed: keep = true, wait } = {}) {
  const vault = fakeVault(t, answer);
  const plain = responder('plain');
  const scrubbed = responder('scrubbed');
  const live = { credentialed: true };
  const base = {
    traits: {
      manualRedirects: false,
      redirectPolicy: true,
      encodedBodies: false,
      maxRequestBody: 1 << 20,
    },
    fetch: async (request) => {
      plain.sent.push(request);
      return plain.respond(request);
    },
  };
  const credentialed = keep
    ? {
        traits: {
          manualRedirects: true,
          redirectPolicy: true,
          encodedBodies: false,
          maxRequestBody: 1 << 20,
        },
        active: () => live.credentialed,
        fetch: async (request) => {
          scrubbed.sent.push(request);
          if (live.fail) throw new Error('synthetic network failure');
          return scrubbed.respond(request);
        },
      }
    : null;
  const exits = createExitRouter(protectedUrl ? { protectedUrl } : {});
  const transport = exits.transport(base, credentialed);
  exits.scrubWith(createScrubForwarder({ vault: vault.vault, ...(wait ? { wait } : {}) }));
  return { vault, exits, transport, plain, scrubbed, live };
}

async function kernelWith(t, route, users = 'enforce') {
  const sealed = [];
  const kernel = await createNodeKernel({
    users,
    network: { transport: route.transport },
    sealed: {
      request: async () => ({ v: 1, error: { code: 'ENOTSUP', message: 'synthetic' } }),
      fetch: async (req) => {
        sealed.push(req);
        return {
          status: 403,
          statusText: 'Forbidden',
          headers: [],
          body: (async function* () {})(),
          cancel: async () => {},
        };
      },
    },
  });
  t.after(() => kernel.terminate());
  await kernel.writeFile(
    '/node_modules/scrub-probe/package.json',
    JSON.stringify({ slicc: { commands: { probe: { abi: 'js', module: 'probe.mjs' } } } })
  );
  await kernel.writeFile('/node_modules/scrub-probe/probe.mjs', PROBE);
  const probe = async (url, method = 'GET', body, env = {}) => {
    const result = await kernel.run(['probe', url, method, ...(body ? [body] : [])], {
      cwd: '/',
      env,
    });
    return JSON.parse(result.stdout);
  };
  return { kernel, sealed, probe };
}

const call = (route, url, init = {}, stamp = STAMP) =>
  route.transport.fetch(
    {
      url,
      method: init.method ?? 'GET',
      headers: init.headers ?? [['x-probe', STORED]],
      ...(init.body ? { body: init.body } : {}),
      ...(init.bodyStream ? { bodyStream: init.bodyStream } : {}),
      signal: init.signal ?? new AbortController().signal,
      ...(init.redirect ? { redirect: init.redirect } : {}),
    },
    stamp?.pid,
    stamp
  );

const text = async (response) => {
  let all = '';
  for await (const chunk of response.body) all += decoder.decode(chunk);
  return all;
};

const scrubbedReply = (data, overrides = {}) => ({
  mode: 'mcp',
  head: {
    method: data.head.method,
    url: data.head.url,
    headers: data.head.headers.map(([name, value]) => [name, scrub(value)]),
  },
  bodyComplete: true,
  ...(data.bodyPresent ? { body: bytes(scrub(decoder.decode(data.body))) } : {}),
  scrubOnly: true,
  scope: 'registered',
  ...overrides,
});

const refusedWith = (cause) => `the request was refused (${cause}): ${scrubExplained(cause)}`;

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

test('the route’s own refusals come first and ask no vault: an unfilled placeholder, a protected origin and a redirect policy the route can’t honor', async (t) => {
  const route = routes(t, {
    protectedUrl: (url) => url.startsWith('https://guarded.example.test/'),
  });
  await route.vault.welcome();
  route.exits.add({
    id: 'strict',
    kind: 'link',
    redirectPolicy: false,
    exitName: () => 'device:strict',
    active: () => true,
    offersDefault: () => false,
    claims: (host) => host === 'strict.example.test',
    prefixes: () => [],
    knows: () => null,
    fetch: async () => assert.fail('a refused request was sent'),
  });
  await assert.rejects(
    call(route, MCP, { headers: [['authorization', `Bearer ${PLACEHOLDER}`]] }),
    {
      message: 'the request carries an unfilled placeholder',
    }
  );
  await assert.rejects(call(route, 'https://guarded.example.test/x', { redirect: 'manual' }), {
    message: 'the request names a protected origin',
  });
  await assert.rejects(call(route, 'https://strict.example.test/x', { redirect: 'manual' }), {
    message: 'the selected exit cannot honor this redirect policy',
  });
  assert.equal(route.vault.forwards.length, 0);
  assert.equal(route.plain.sent.length + route.scrubbed.sent.length, 0);
});

test('a registered call’s redirect comes back to the program unfollowed: an opaque one as the route’s 502, and a followed one is refused', async (t) => {
  const route = routes(t, { answer: (data) => scrubbedReply(data) });
  await route.vault.welcome();
  const opaque = { status: 0, statusText: '', headers: [], opaqueRedirect: true, url: MCP };
  const cancelled = new Set();
  const responses = [
    {
      ...opaque,
      body: (async function* () {})(),
      cancel: async () => void cancelled.add('opaque'),
    },
    {
      ...responder('moved').respond({ url: 'https://elsewhere.example.test/' }),
      cancel: async () => {
        cancelled.add('moved');
        throw new Error('synthetic cancel failure');
      },
    },
  ];
  for (let i = 0; i < 2; i += 1)
    responses.push({
      status: 307,
      statusText: 'Temporary Redirect',
      url: MCP,
      headers: [['location', `https://mcp.example.test/next?value=${STORED}`]],
      body: (async function* () {})(),
      cancel: async () => {},
    });
  route.scrubbed.respond = () => responses.shift();
  const shown = await call(route, MCP);
  assert.equal(shown.status, 502);
  assert.equal(await text(shown), 'request redirected; not followed');
  await assert.rejects(call(route, MCP), { message: 'the transport failed' });
  assert.deepEqual([...cancelled].sort(), ['moved', 'opaque']);
  const hop = await call(route, MCP);
  assert.equal(hop.status, 307);
  assert.deepEqual(hop.headers, [['location', `https://mcp.example.test/next?value=${REDACTED}`]]);
  await assert.rejects(call(route, MCP, { redirect: 'error' }), {
    message: 'request redirected; not followed',
  });
  assert.equal(route.scrubbed.sent.length, 4);
  assert.equal(route.plain.sent.length, 0);
});

test('a registered call’s body can be a stream, read once and bounded, and the carrier’s late answer or failing cancel after a cancellation goes nowhere', async (t) => {
  const chunks = (...parts) =>
    (async function* () {
      for (const part of parts) yield part;
    })();
  const route = routes(t, {
    answer: (data, n) => (n === 1 ? { needsBody: true, scope: 'registered' } : scrubbedReply(data)),
  });
  await route.vault.welcome();
  const response = await call(route, MCP, {
    method: 'POST',
    bodyStream: chunks(bytes('{"a":"'), bytes(`${STORED}"}`)),
  });
  assert.equal(await text(response), `scrubbed ${REDACTED}`);
  assert.equal(decoder.decode(route.vault.forwards[1].data.body), `{"a":"${STORED}"}`);
  assert.equal(decoder.decode(route.scrubbed.sent[0].body), `{"a":"${REDACTED}"}`);
  for (const [stream, cause] of [
    [chunks('not bytes'), 'body-framing'],
    [chunks(new Uint8Array(1 << 20), new Uint8Array(1)), 'body-too-large'],
  ]) {
    const refused = routes(t, { answer: () => ({ needsBody: true, scope: 'registered' }) });
    await refused.vault.welcome();
    await assert.rejects(call(refused, MCP, { method: 'POST', bodyStream: stream }), { cause });
    assert.equal(refused.vault.forwards.length, 1);
    assert.equal(refused.scrubbed.sent.length + refused.plain.sent.length, 0);
  }
  const held = Promise.withResolvers();
  const slow = routes(t, { answer: (data) => scrubbedReply(data) });
  await slow.vault.welcome();
  const dropped = [];
  slow.scrubbed.respond = () => held.promise;
  const controller = new AbortController();
  const pending = call(slow, MCP, { signal: controller.signal });
  await eventually(() => assert.equal(slow.scrubbed.sent.length, 1));
  controller.abort();
  await assert.rejects(pending, { message: 'the request was cancelled' });
  held.resolve({
    ...responder('late').respond({ url: MCP }),
    cancel: async () => {
      dropped.push('late');
      throw new Error('synthetic cancel failure');
    },
  });
  await eventually(() => assert.deepEqual(dropped, ['late']));
  assert.equal(slow.plain.sent.length, 0);
});

test('a registered call’s response without a URL is the request’s own, the vault relay’s error ends its body, and a refused cancel of an opaque redirect is ignored', async (t) => {
  const route = routes(t, { answer: (data) => scrubbedReply(data) });
  await route.vault.welcome();
  const { url, ...rest } = responder('bare').respond({ url: MCP });
  route.scrubbed.respond = () => rest;
  const bare = await call(route, MCP);
  assert.equal(bare.url, MCP);
  assert.equal(await text(bare), `bare ${REDACTED}`);
  route.scrubbed.respond = () => ({
    status: 0,
    statusText: '',
    headers: [],
    opaqueRedirect: true,
    body: (async function* () {})(),
    cancel: async () => {
      throw new Error('synthetic cancel failure');
    },
  });
  const opaque = await call(route, MCP);
  assert.equal(opaque.status, 502);
  assert.equal(await text(opaque), 'request redirected; not followed');
  const failing = routes(t, {
    answer: (data, n, item) => {
      const fields = scrubbedReply(data);
      item.reply(fields);
      item.port.onmessage = ({ data: message }) => {
        if (message.op === 'response') item.port.postMessage(message);
        else if (message.op === 'body') item.port.postMessage({ op: 'error', message: 'x' });
      };
    },
  });
  await failing.vault.welcome();
  const broken = await call(failing, MCP);
  await assert.rejects(text(broken), { message: 'the transport failed' });
});

test('a route the vault can’t name gets no classification: the request goes out plain once without asking the vault', async () => {
  const sent = [];
  const forwarder = createScrubForwarder({
    vault: {
      scrubEpoch: () => 1,
      scrubForward: () => assert.fail('a route without a name was classified'),
    },
  });
  const answer = await forwarder(
    { url: MCP, method: 'GET', headers: [] },
    STAMP,
    { exit: null, why: 'exit-link' },
    () => {
      sent.push(MCP);
      return 'plain';
    }
  );
  assert.equal(answer, 'plain');
  assert.deepEqual(sent, [MCP]);
});

test('a registered call on a route without a credentialed carrier and no known cause is refused as exit-not-credentialed', async () => {
  for (const why of [undefined, 'made-up']) {
    const reply = {
      v: 1,
      id: 1,
      op: 'forward',
      mode: 'mcp',
      head: { method: 'GET', url: MCP, headers: [] },
      bodyComplete: true,
      scrubOnly: true,
      scope: 'registered',
    };
    const forwarder = createScrubForwarder({
      vault: { scrubEpoch: () => 1, scrubForward: async () => reply },
    });
    await assert.rejects(
      forwarder(
        { url: MCP, method: 'GET', headers: [] },
        STAMP,
        { exit: 'page', rawTraits: { manualRedirects: false, encodedBodies: true }, why },
        () => assert.fail('a registered call was sent plain')
      ),
      { cause: 'exit-not-credentialed', message: refusedWith('exit-not-credentialed') }
    );
  }
});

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
