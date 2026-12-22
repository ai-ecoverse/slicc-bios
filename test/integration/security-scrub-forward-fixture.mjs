import assert from 'node:assert/strict';
import { createNodeKernel } from '@ai-ecoverse/slicc-kernel/node';
import { scrubExplained } from '../../src/seed/causes.js';
import { createExitRouter } from '../../src/seed/exits.js';
import { createScrubForwarder } from '../../src/seed/forward.js';
import { createVault } from '../../src/seed/vault.js';
import { eventually } from './bios.mjs';

const ORIGIN = 'https://vault.example.test';

export const STORED = 'synthetic-stored-value-0000';

export const REDACTED = '[redacted:SYNTHETIC_VALUE]';

export const PLACEHOLDER = `fnox_proxy_${'d'.repeat(24)}`;

export const ITEMS = 'https://api.example.test/v1/items?q=synthetic-query&n=1';

export const MCP = 'https://mcp.example.test/mcp?session=synthetic-session';

const encoder = new TextEncoder();

export const decoder = new TextDecoder();

export const bytes = (text) => encoder.encode(text);

export const scrub = (text) => text.replaceAll(STORED, REDACTED);

export const WELCOMED = {
  locked: false,
  protocol: 1,
  capabilities: { forward: 1, leases: 1, kernelOAuth: 1, streamWiden: 1, mcpScrub: 2 },
};

export const CLASSIFYING = {
  ...WELCOMED,
  capabilities: { ...WELCOMED.capabilities, mcpClassify: 1 },
};

export const STAMP = {
  pid: 41,
  ppid: 1,
  uid: 0,
  user: 'root',
  gid: 0,
  groups: [0],
  users: 'enforce',
};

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

export function responder(label) {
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

export function routes(t, { answer, protectedUrl, credentialed: keep = true, wait } = {}) {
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

export async function kernelWith(t, route, users = 'enforce') {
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

export const call = (route, url, init = {}, stamp = STAMP) =>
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

export const text = async (response) => {
  let all = '';
  for await (const chunk of response.body) all += decoder.decode(chunk);
  return all;
};

export const scrubbedReply = (data, overrides = {}) => ({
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

export const refusedWith = (cause) =>
  `the request was refused (${cause}): ${scrubExplained(cause)}`;
