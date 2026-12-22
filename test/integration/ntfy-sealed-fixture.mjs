import assert from 'node:assert/strict';
import { createNodeKernel } from '@ai-ecoverse/slicc-kernel/node';
import { createExitRouter } from '../../src/seed/exits.js';
import { createForwarder } from '../../src/seed/forward.js';
import { guardOf } from '../../src/seed/guard-engine.js';
import { NTFY } from '../../src/seed/ntfy.js';
import { createVault } from '../../src/seed/vault.js';
import { eventually } from './bios.mjs';
import { bounded } from './full-storage-security-fixture.mjs';
import { CONE, gatewayOf, opened, seven } from './ntfy-gateway-fixture.mjs';

export const SEVEN = 'https://seven.sliccy.ai';

export const WELCOMED = { locked: false, protocol: 1, capabilities: { forward: 1 } };

export const RULE = {
  domain: 'ntfy.sliccy.ai',
  header: 'authorization',
  scheme: 'bearer',
  methods: ['GET', 'POST', 'PUT'],
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const PROGRAMS = {
  sub: `export default async function (ctx) {
  const [, url, connects, lines] = ctx.argv;
  const say = (fields) => ctx.write(1, JSON.stringify(fields) + '\\n');
  const decoder = new TextDecoder();
  for (let at = 0; at < Number(connects); at += 1) {
    let response;
    try {
      response = await ctx.fetch(url, { headers: [['authorization', ctx.env.NTFY_AUTH]] });
    } catch (error) {
      await say({ at, failed: String(error?.cause?.message ?? error?.message), code: error?.cause?.code ?? null });
      return 1;
    }
    await say({ at, status: response.status });
    const reader = response.body.getReader();
    let rest = '';
    let seen = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
      const parts = rest.split('\\n');
      rest = parts.pop();
      for (const line of parts) {
        await say({ at, line: JSON.parse(line) });
        seen += 1;
        if (at === Number(connects) - 1 && seen >= Number(lines)) {
          await reader.cancel();
          return 0;
        }
      }
    }
    await say({ at, ended: true });
  }
  return 2;
}
`,
  pub: `export default async function (ctx) {
  const [, url, body] = ctx.argv;
  try {
    const response = await ctx.fetch(url, { method: 'POST', headers: [['authorization', ctx.env.NTFY_AUTH]], body });
    await ctx.write(1, JSON.stringify({ status: response.status, text: await response.text() }));
    return 0;
  } catch (error) {
    await ctx.write(1, JSON.stringify({ failed: String(error?.cause?.message ?? error?.message), code: error?.cause?.code ?? null }));
    return 1;
  }
}
`,
};

function memory() {
  const kept = new Map();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}

export function sealingVault(t) {
  const records = new Map();
  const rules = [];
  const forwards = [];
  const seals = [];
  const loads = [];
  const ports = [];
  let page = null;
  const hide = (text) => {
    let out = text;
    for (const record of records.values())
      for (const value of [record.value, ...record.replaced])
        out = out.split(value).join(record.placeholder);
    return out;
  };
  const refused = (cause) => ({ refused: { status: 403, reason: cause, cause } });
  const decide = ({ head, owner }) => {
    const record = [...records.values()].find((each) =>
      head.headers.some(([, value]) => value.includes(each.placeholder))
    );
    if (!record) return refused('no-placeholder');
    if (!record.uids.includes(owner?.uid)) return refused('record-uid');
    const rule = rules.find((each) => each.secret === record.name);
    if (!rule) return refused('no-rule');
    if (new URL(head.url).hostname !== rule.domain) return refused('rule-domain');
    if (!rule.methods.includes(head.method)) return refused('rule-request');
    const headers = [];
    for (const [name, value] of head.headers) {
      if (!value.includes(record.placeholder)) headers.push([name, value]);
      else if (name.toLowerCase() !== rule.header) return refused('rule-request');
      else if (value !== `Bearer ${record.placeholder}`) return refused('rule-scheme');
      else headers.push([name, `Bearer ${record.value}`]);
    }
    return { mode: 'secret', head: { ...head, headers } };
  };
  const relay = (port) => {
    port.onmessage = ({ data }) => {
      if (data.op === 'response')
        port.postMessage({ ...data, headers: data.headers.map(([n, v]) => [n, hide(v)]) });
      else if (data.op === 'body') {
        port.postMessage({ op: 'body', chunk: encoder.encode(hide(decoder.decode(data.chunk))) });
        port.postMessage({ op: 'credit', bytes: data.chunk.byteLength });
      } else {
        port.postMessage(data);
        port.close();
      }
    };
    port.start();
  };
  const state = { refuse: null };
  const seal = (data) => {
    seals.push(data);
    if (state.refuse) return { error: state.refuse };
    const found = records.get(data.name);
    const placeholder =
      found?.placeholder ?? `fnox_proxy_${(records.size + 1).toString(16).padStart(24, '0')}`;
    records.set(data.name, {
      name: data.name,
      value: data.value,
      uids: data.uids,
      placeholder,
      replaced: found ? [found.value] : [],
    });
    return { name: data.name, placeholder, state: 'inert' };
  };
  const answer = (data, moved) => {
    if (data.op === 'list')
      return { list: { secrets: [], mcp: [], refused: [], audit: [], auditMore: false } };
    if (data.op === 'placeholders')
      return { placeholders: [...records.values()].map((each) => each.placeholder), scrub: null };
    if (data.op === 'seal') return seal(data);
    if (data.op !== 'forward') return { error: { code: 'ENOTSUP', message: data.op } };
    forwards.push(data);
    ports.push(moved[0]);
    const fields = decide(data);
    if (fields.head) relay(moved[0]);
    else moved[0].close();
    return fields;
  };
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
          const { error, ...fields } = answer(data, moved);
          given.postMessage({ v: 1, id: data.id, op: data.op, ...(error ? { error } : fields) });
        };
      },
    },
  };
  const vault = createVault({
    origin: 'https://vault.example.test',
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
    records,
    rules,
    forwards,
    seals,
    state,
    async welcome(status = WELCOMED) {
      for (const listener of loads) listener();
      page.postMessage({ v: 1, op: 'welcome', status, placeholders: [] });
      await eventually(() => assert.deepEqual(vault.port.status(), status));
    },
    async status(status) {
      page.postMessage({ v: 1, event: 'status', status });
      await eventually(() => assert.deepEqual(vault.port.status(), status));
    },
  };
}

function sender(base) {
  return {
    traits: { manualRedirects: true, encodedBodies: false, maxRequestBody: 1 << 20 },
    active: () => true,
    fetch: async (request) => {
      const response = await fetch(`${base}${request.url.slice(NTFY.length)}`, {
        method: request.method,
        headers: request.headers,
        ...(request.body ? { body: request.body } : {}),
        redirect: 'manual',
        signal: request.signal,
      });
      return {
        status: response.status,
        statusText: response.statusText,
        url: request.url,
        headers: [...response.headers],
        body: (async function* () {
          for await (const chunk of response.body) yield new Uint8Array(chunk);
        })(),
        cancel: async () => response.body?.cancel(),
      };
    },
  };
}

export async function sealedPath(t) {
  const shared = await gatewayOf(t, undefined, { keepalive: 40 });
  const sealing = sealingVault(t);
  await sealing.welcome();
  const made = await seven(t, { shared, vault: sealing.vault });
  const guard = guardOf(SEVEN);
  const exits = createExitRouter({
    protectedUrl: (url) => guard.url(url),
    credentialHost: (url) => guard.credentialHost(url),
  });
  const credentialed = sender(made.base);
  const plain = [];
  const base = {
    traits: { manualRedirects: false, redirectPolicy: true, encodedBodies: false },
    fetch: async (request) => {
      plain.push(request);
      throw new Error('a plain request left the kernel');
    },
  };
  const forwarder = createForwarder({
    vault: sealing.vault,
    select: (url, why) => exits.selectCredentialed(url, credentialed, (v) => guard.url(v), why),
    ready: () => true,
  });
  const kernel = await createNodeKernel({
    users: 'enforce',
    network: { transport: exits.transport(base, credentialed) },
    sealed: {
      request: async () => ({ v: 1, error: { code: 'ENOTSUP', message: 'synthetic' } }),
      fetch: forwarder,
    },
  });
  t.after(() => kernel.terminate());
  await kernel.users.add({ name: 'cone' });
  await kernel.users.add({ name: 'scoop' });
  await kernel.writeFile(
    '/node_modules/ntfy-probe/package.json',
    JSON.stringify({
      slicc: {
        commands: {
          sub: { abi: 'js', module: 'sub.mjs' },
          pub: { abi: 'js', module: 'pub.mjs' },
        },
      },
    })
  );
  for (const [name, source] of Object.entries(PROGRAMS))
    await kernel.writeFile(`/node_modules/ntfy-probe/${name}.mjs`, source);
  const setup = async (stamp) => opened(await made.ask({ op: 'ntfy' }, stamp));
  const options = (user) => ({ cwd: '/', user, ...(user === 'cone' ? { tag: CONE.tag } : {}) });
  const pub = async (user, placeholder, topic, body) => {
    const { stdout } = await bounded(
      kernel.run(['pub', `${NTFY}/${topic}`, body], {
        ...options(user),
        env: { NTFY_AUTH: `Bearer ${placeholder}` },
      }),
      `pub as ${user}`,
      10_000
    );
    return JSON.parse(stdout);
  };
  const sub = (user, placeholder, topic, connects, lines) => {
    const events = [];
    let rest = '';
    const run = kernel.run(['sub', `${NTFY}/${topic}/json`, String(connects), String(lines)], {
      ...options(user),
      env: { NTFY_AUTH: `Bearer ${placeholder}` },
      onStdout: (chunk) => {
        rest += typeof chunk === 'string' ? chunk : decoder.decode(chunk);
        const parts = rest.split('\n');
        rest = parts.pop();
        for (const line of parts) events.push(JSON.parse(line));
      },
    });
    return { events, run };
  };
  return { ...made, sealing, exits, guard, kernel, plain, setup, pub, sub };
}
