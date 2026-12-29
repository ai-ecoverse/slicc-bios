import assert from 'node:assert/strict';
import { createServer, request as upstreamRequest } from 'node:http';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { FORWARD_CAUSES } from '../../src/seed/causes.js';
import { createExitRouter, DIRECT } from '../../src/seed/exits.js';
import { createForwarder, createScrubForwarder } from '../../src/seed/forward.js';
import { failure, linkExit } from '../../src/seed/link.js';

const HOST = 'https://forward.example.test';
const PLACEHOLDER = `fnox_proxy_${'e'.repeat(24)}`;
const VALUE = 'synthetic-link-credential-0451';
const STORED = 'synthetic-stored-mcp-value-0451';
const REDACTED = '[redacted:SYNTHETIC]';
const CALLER = { pid: 7, ppid: 1, uid: 0, user: 'root', gid: 0, groups: [0], users: 'enforce' };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const deferred = () => Promise.withResolvers();

async function upstream(t) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      const seen = { method: req.method, path: req.url, headers: req.headers, body };
      requests.push(seen);
      if (req.url === '/moved') {
        res.writeHead(302, { location: `${HOST}/elsewhere`, 'content-type': 'text/plain' });
        return res.end('moved');
      }
      const text = JSON.stringify({
        authorization: req.headers.authorization ?? null,
        apiKey: req.headers['x-api-key'] ?? null,
        body,
        echo: STORED,
      });
      if (!/\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) return res.end(text);
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
      res.end(gzipSync(text));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { requests, port: server.address().port };
}

function sent(port, head, body) {
  const url = new URL(head.url);
  const headers = head.headers.filter(([name]) => !/^(accept-encoding|host)$/i.test(name));
  return new Promise((resolve, reject) => {
    const req = upstreamRequest(
      {
        host: '127.0.0.1',
        port,
        method: head.method,
        path: `${url.pathname}${url.search}`,
        headers: [...headers.flat(), 'host', url.host, 'accept-encoding', 'gzip'],
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ res, bytes: Buffer.concat(chunks) }));
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

function cliStream(meta, state, port) {
  const written = [];
  const answer = [];
  let ended = false;
  let reset = null;
  let wake = () => {};
  const notify = () => wake();
  const { promise: closed, resolve: closeWrite } = deferred();
  const stream = {
    write: async (bytes) => {
      written.push(Buffer.from(bytes));
      return bytes.length;
    },
    closeWrite,
    close() {
      reset ??= failure('ECONNRESET: closed');
      closeWrite();
      notify();
    },
    async read() {
      while (!answer.length && !ended && !reset)
        await new Promise((resolve) => {
          wake = resolve;
        });
      if (answer.length) return answer.shift();
      if (reset) throw reset;
      return null;
    },
  };
  void closed.then(async () => {
    if (reset) return;
    const all = Buffer.concat(written);
    const size = all.readUInt32BE(0);
    const head = JSON.parse(all.subarray(4, 4 + size).toString());
    const url = new URL(head.url);
    if (meta.credentialed === true && (url.protocol !== 'https:' || url.port !== '')) {
      reset = failure('EACCES: credentialed requests go only to https on port 443');
      return notify();
    }
    state.log.push(`http ${head.method} ${url.protocol}//${url.host}`);
    const { res, bytes } = await sent(port, head, all.subarray(4 + size));
    const encoded = res.headers['content-encoding'] === 'gzip';
    const decode = encoded && state.misbehave !== 'encoded';
    const headers = Object.entries(res.headers).filter(
      ([name]) => !decode || !['content-encoding', 'content-length'].includes(name)
    );
    const followed = state.misbehave === 'follows' && res.headers.location;
    const top = Buffer.from(
      JSON.stringify({
        status: followed ? 200 : res.statusCode,
        statusText: res.statusMessage,
        headers,
        url: followed ? res.headers.location : head.url,
      })
    );
    const length = Buffer.alloc(4);
    length.writeUInt32BE(top.length);
    answer.push(new Uint8Array(Buffer.concat([length, top])));
    const body = decode ? gunzipSync(bytes) : bytes;
    if (body.length) answer.push(new Uint8Array(body));
    ended = true;
    notify();
  });
  return stream;
}

function linkedCli(port, { caps = ['net', 'http', 'credentialed'], misbehave, protectedUrl } = {}) {
  const state = { peer: { v: 1, role: 'node', caps, routes: { exit: true } }, closed: null };
  Object.assign(state, { opened: [], log: [], misbehave });
  const session = {
    peer: () => state.peer,
    closed: () => state.closed,
    caps: () => state.peer.caps,
    open: async (meta) => {
      state.opened.push(meta);
      return cliStream(meta, state, port);
    },
  };
  const exit = linkExit(session, {
    id: 'link:peer',
    device: () => 'peer',
    address: () => '198.18.57.11',
    label: () => 'peer',
  });
  const router = createExitRouter({ protectedUrl });
  router.add(exit);
  router.choose(exit.id);
  return { state, exit, router };
}

function fillingVault(t, prepare = async () => {}) {
  const forwards = [];
  const relayed = [];
  const ports = [];
  t.after(() => {
    for (const port of ports) port.close();
  });
  return {
    forwards,
    relayed,
    forwardEpoch: () => 1,
    port: { on: () => () => {} },
    async forward(input, port) {
      forwards.push(input);
      ports.push(port);
      port.onmessage = ({ data }) => {
        relayed.push(data.op);
        if (data.op !== 'body') return port.postMessage(data);
        const text = decoder.decode(data.chunk).replaceAll(VALUE, PLACEHOLDER);
        port.postMessage({ op: 'body', chunk: encoder.encode(text) });
        port.postMessage({ op: 'credit', bytes: data.chunk.byteLength });
      };
      port.start();
      await prepare();
      const filled = ([name, value]) => [name, value.replaceAll(PLACEHOLDER, VALUE)];
      return { mode: 'secret', head: { ...input.head, headers: input.head.headers.map(filled) } };
    },
  };
}

function forwarding(t, cli, prepare) {
  const page = { calls: 0 };
  const base = {
    traits: { manualRedirects: true, encodedBodies: false, maxRequestBody: 1024 },
    active: () => true,
    fetch: async () => {
      page.calls += 1;
      throw new Error('the page carried a request routed through the link');
    },
  };
  const vault = fillingVault(t, prepare);
  const forward = createForwarder({
    vault,
    select: (url, why) => cli.router.selectCredentialed(url, base, () => false, why),
    ready: () => true,
  });
  const run = (path, init = {}) =>
    forward(
      {
        v: 1,
        caller: CALLER,
        method: init.method ?? 'GET',
        url: `${HOST}${path}`,
        headers: [['Authorization', `token ${PLACEHOLDER}`], ...(init.headers ?? [])],
        ...(init.bodyStream ? { bodyStream: init.bodyStream } : {}),
      },
      { signal: new AbortController().signal }
    );
  return { vault, page, run };
}

async function text(response) {
  let all = '';
  for await (const chunk of response.body) all += decoder.decode(chunk);
  return all;
}

test('a credentialed request through a linked slicc CLI exit gets its placeholder filled, reaches the server once as an https credentialed stream, and comes back decoded through the vault', async (t) => {
  const server = await upstream(t);
  const cli = linkedCli(server.port);
  const { vault, page, run } = forwarding(t, cli);
  const response = await run('/profile', { headers: [['Accept-Encoding', 'br']] });
  assert.equal(response.status, 200);
  const seen = JSON.parse(await text(response));
  assert.equal(seen.authorization, `token ${PLACEHOLDER}`);
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].headers.authorization, `token ${VALUE}`);
  assert.equal(server.requests[0].headers.host, 'forward.example.test');
  assert.deepEqual(cli.state.opened, [{ kind: 'http', credentialed: true }]);
  assert.equal(vault.forwards[0].exit, 'device:peer');
  assert.deepEqual(vault.forwards[0].rawTraits, { manualRedirects: true, encodedBodies: false });
  assert.deepEqual(cli.state.log, ['http GET https://forward.example.test']);
  assert.equal(page.calls, 0);
  const streamed = await run('/upload', {
    method: 'POST',
    bodyStream: (async function* () {
      yield encoder.encode('streamed ');
      yield encoder.encode('body');
    })(),
  });
  assert.equal(JSON.parse(await text(streamed)).body, 'streamed body');
  assert.equal(server.requests[1].headers.authorization, `token ${VALUE}`);
  assert.equal(JSON.stringify(cli.state.log).includes(VALUE), false);
});

test('a redirect through the link exit comes back to the program unfollowed, and its target sees nothing', async (t) => {
  const server = await upstream(t);
  const cli = linkedCli(server.port);
  const response = await forwarding(t, cli).run('/moved');
  assert.equal(response.status, 302);
  assert.deepEqual(
    response.headers.find(([name]) => name === 'location'),
    ['location', `${HOST}/elsewhere`]
  );
  assert.equal(await text(response), 'moved');
  assert.deepEqual(
    server.requests.map(({ path }) => path),
    ['/moved']
  );
  assert.equal(cli.state.opened.length, 1);
});

test('a linked device without the credentialed cap, or without http, is refused with exit-link before the vault, the device or the page sees the request', async (t) => {
  const server = await upstream(t);
  for (const caps of [
    ['net', 'http'],
    ['net', 'credentialed'],
  ]) {
    const cli = linkedCli(server.port, { caps });
    assert.equal(cli.exit.credentialed, null);
    const { vault, page, run } = forwarding(t, cli);
    await assert.rejects(run('/profile'), {
      status: 403,
      cause: 'exit-link',
      message: `the credentialed request was refused (exit-link): ${FORWARD_CAUSES['exit-link']}`,
    });
    assert.equal(vault.forwards.length + cli.state.opened.length + page.calls, 0);
  }
  assert.equal(server.requests.length, 0);
});

test('a link exit whose credentialed carrier claims the wrong traits is refused with exit-link', () => {
  for (const traits of [
    { manualRedirects: false, encodedBodies: false },
    { manualRedirects: true, encodedBodies: true },
  ]) {
    const router = createExitRouter();
    router.add({
      id: 'link:odd',
      kind: 'link',
      active: () => true,
      claims: () => false,
      offersDefault: () => true,
      prefixes: () => [],
      exitName: () => 'device:odd',
      credentialed: { traits: { ...traits, maxRequestBody: 1 }, active: () => true },
    });
    let why = null;
    const selected = router.selectCredentialed(`${HOST}/profile`, null, undefined, (cause) => {
      why = cause;
    });
    assert.equal(selected, null);
    assert.equal(why, 'exit-link');
  }
});

test('a linked slicc CLI that breaks its contract, following a redirect or returning an encoded body, gets the credentialed request refused and nothing of its answer reaches the program', async (t) => {
  const server = await upstream(t);
  for (const [misbehave, path] of [
    ['follows', '/moved'],
    ['encoded', '/profile'],
  ]) {
    const cli = linkedCli(server.port, { misbehave });
    const { vault, run } = forwarding(t, cli);
    await assert.rejects(run(path), { status: 502, message: 'the credentialed transport failed' });
    assert.equal(vault.relayed.includes('response'), false, misbehave);
  }
});

test('the link carries credentials only to https on port 443 and never to its own name or address', async (t) => {
  const server = await upstream(t);
  const cli = linkedCli(server.port);
  let why = null;
  for (const url of ['https://peer.slicc.internal/x', 'https://198.18.57.11/x'])
    assert.equal(
      cli.router.selectCredentialed(url, null, undefined, (cause) => {
        why = cause;
      }),
      null
    );
  assert.equal(why, 'destination-protected');
  const sender = cli.exit.credentialed;
  for (const url of [
    'http://forward.example.test/x',
    'https://forward.example.test:8443/x',
    'https://peer.slicc.internal/x',
  ])
    await assert.rejects(sender.fetch({ method: 'GET', url, headers: [] }), {
      status: 502,
      code: 'EACCES',
      message: 'a linked device carries credentials only to https on port 443',
    });
  assert.equal(cli.state.opened.length, 0);
  assert.equal(server.requests.length, 0);
});

for (const [what, change] of [
  ['Directly is chosen', (cli) => cli.router.choose(DIRECT)],
  [
    'the link closes',
    (cli) => {
      cli.state.closed = 'the control channel closed';
      cli.router.remove(cli.exit);
    },
  ],
  [
    'the device says HELLO again',
    (cli) => {
      cli.state.peer = { ...cli.state.peer };
    },
  ],
])
  test(`a credentialed request is refused when the exit changes before it is sent: ${what}`, async (t) => {
    const server = await upstream(t);
    const cli = linkedCli(server.port);
    const entered = deferred();
    const finish = deferred();
    const sender = cli.exit.credentialed;
    const { vault, page, run } = forwarding(t, cli, async () => {
      entered.resolve();
      await finish.promise;
    });
    const result = run('/profile');
    await entered.promise;
    change(cli);
    finish.resolve();
    await assert.rejects(result, (error) => /was cancelled|\(changed\)/.test(error.message));
    assert.equal(vault.forwards.length, 1);
    assert.equal(cli.state.opened.length + page.calls + server.requests.length, 0);
    if (cli.state.closed || what.includes('HELLO'))
      await assert.rejects(sender.fetch({ method: 'GET', url: `${HOST}/profile`, headers: [] }), {
        message: 'the selected exit changed',
      });
  });

test('a registered MCP call through the link exit is sent scrubbed on a credentialed stream, and its response is scrubbed before the program sees it', async (t) => {
  const server = await upstream(t);
  const cli = linkedCli(server.port);
  const asked = [];
  const ports = [];
  t.after(() => {
    for (const port of ports) port.close();
  });
  const scrub = (value) => value.replaceAll(STORED, REDACTED);
  const vault = {
    scrubEpoch: () => 1,
    port: { on: () => () => {} },
    async scrubForward(fields, port) {
      asked.push(fields);
      ports.push(port);
      port.onmessage = ({ data }) => {
        if (data.op !== 'body') return port.postMessage(data);
        port.postMessage({ op: 'body', chunk: encoder.encode(scrub(decoder.decode(data.chunk))) });
        port.postMessage({ op: 'credit', bytes: data.chunk.byteLength });
      };
      port.start();
      return {
        v: 1,
        id: asked.length,
        op: 'forward',
        scope: 'registered',
        mode: 'mcp',
        scrubOnly: true,
        bodyComplete: true,
        head: { ...fields.head, headers: fields.head.headers.map(([n, v]) => [n, scrub(v)]) },
        body: encoder.encode(scrub(decoder.decode(fields.body ?? new Uint8Array()))),
      };
    },
  };
  cli.router.scrubWith(createScrubForwarder({ vault }));
  const base = { traits: {}, fetch: async () => assert.fail('the page carried the MCP call') };
  const response = await cli.router.transport(base).fetch(
    {
      method: 'POST',
      url: 'https://forward.example.test/mcp',
      headers: [
        ['x-api-key', STORED],
        ['content-type', 'application/json'],
      ],
      body: encoder.encode(JSON.stringify({ jsonrpc: '2.0', id: 1, params: { key: STORED } })),
      signal: new AbortController().signal,
    },
    CALLER.pid,
    CALLER
  );
  const answered = await text(response);
  assert.equal(response.status, 200);
  assert.equal(answered.includes(STORED), false);
  assert.equal(JSON.parse(answered).echo, REDACTED);
  assert.equal(asked[0].exit, 'device:peer');
  assert.deepEqual(cli.state.opened, [{ kind: 'http', credentialed: true }]);
  assert.equal(server.requests[0].headers['x-api-key'], REDACTED);
  assert.equal(JSON.stringify(server.requests).includes(STORED), false);
});

test('through a linked computer, a request to a protected origin that fails on a redirect gets a plain answer; after a redirect nothing goes to the next address, and the failure doesn’t say where it is', {
  timeout: 10000,
}, async (t) => {
  const { port, requests } = await upstream(t);
  const { router } = linkedCli(port, { protectedUrl: () => true });
  const base = { traits: {}, fetch: async () => assert.fail('the page sent it') };
  const transport = router.transport(base);
  const send = (path, redirect) =>
    transport.fetch({ url: `${HOST}${path}`, method: 'GET', headers: [], redirect });
  const plain = await send('/plain', 'error');
  assert.equal(plain.status, 200);
  await plain.cancel();
  await assert.rejects(send('/moved', 'error'), (error) => {
    assert.deepEqual(
      [error.message, error.code, error.status],
      ['request redirected; not followed', 'EACCES', 502]
    );
    assert.doesNotMatch(inspect(error, { depth: null, showHidden: true }), /elsewhere/);
    return true;
  });
  await assert.rejects(send('/moved', 'manual'), {
    status: 403,
    message: 'the request names a protected origin',
  });
  assert.deepEqual(
    requests.map(({ path }) => path),
    ['/plain', '/moved']
  );
});
