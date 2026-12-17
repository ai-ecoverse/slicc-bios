import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createScrubForwarder } from '../../src/seed/forward.js';
import { eventually } from './bios.mjs';
import {
  bytes,
  call,
  decoder,
  MCP,
  PLACEHOLDER,
  REDACTED,
  refusedWith,
  responder,
  routes,
  STAMP,
  STORED,
  scrubbedReply,
  text,
} from './security-scrub-forward-fixture.mjs';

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
