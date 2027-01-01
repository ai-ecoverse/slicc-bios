import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { env } from 'node:process';
import { after } from 'node:test';
import { download } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/cdn.mjs';
import { launch } from './chrome.mjs';
import { eventFrame, fakeLlm } from './fake-llm.mjs';

export const KEY = 'dummy-bedrock-key-0000';

const AGENT_LOCK = await readFile(
  new URL('../../src/packages/agent/pnpm-lock.yaml', import.meta.url),
  'utf8'
);

export const packages = AGENT_LOCK.split(/^packages:\n/m)[1]
  .split(/^\S/m)[0]
  .match(/^ {2}\S.*:$/gm).length;

const ADOBE = 'https://presto.aem.new/';

export const ADOBE_TOKEN = 'dummy-adobe-token-0000';

const adobeConfig = {
  clientId: 'test-client',
  scopes: 'openid,AdobeID',
  imsEnvironment: 'prod',
  models: [{ id: 'claude-test', name: 'Claude Test', context_window: 200000, max_tokens: 8192 }],
};

export const BEDROCK = 'https://bedrock-runtime.us-west-2.amazonaws.com/';

export const LEDGER = 'https://ledger.example.com/';

export const HARBOR = 'https://harbor.example.com/';

const HARBOR_AUTH = 'https://auth.example.com/';

export const HARBOR_TOKEN = 'dummy-harbor-token-0000';

export const previewed =
  env.GITHUB_EVENT_NAME === 'pull_request' && env.GITHUB_HEAD_REF?.startsWith('bb/');

const json = (status, body, headers = []) => ({
  status,
  headers: [['content-type', 'application/json'], ...headers],
  body: Buffer.from(JSON.stringify(body)),
});

export const bearerOf = (request) =>
  request.headers.find(([name]) => name.toLowerCase() === 'authorization')?.[1];

export const signIns = [];

async function harborAuth(request, raw) {
  const url = new URL(request.url);
  if (url.pathname === '/.well-known/oauth-authorization-server')
    return json(200, {
      issuer: url.origin,
      authorization_endpoint: `${HARBOR_AUTH}authorize`,
      token_endpoint: `${HARBOR_AUTH}token`,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
    });
  if (url.pathname === '/authorize') {
    const {
      client_id: clientId,
      redirect_uri: redirect,
      state,
    } = Object.fromEntries(url.searchParams);
    const document = await (await fetch(clientId)).json();
    signIns.push({ clientId, redirect, listed: document.redirect_uris.includes(redirect) });
    return { status: 302, headers: [['location', `${redirect}?code=harbor&state=${state}`]] };
  }
  if (url.pathname === '/token' && raw.toString().includes('grant_type=authorization_code'))
    return json(200, { access_token: HARBOR_TOKEN, token_type: 'Bearer', expires_in: 3600 });
  return json(400, { error: 'invalid_request' });
}

function harbor(request, raw) {
  if (request.url.includes('/.well-known/oauth-protected-resource'))
    return json(200, {
      resource: `${HARBOR}mcp`,
      authorization_servers: [new URL(HARBOR_AUTH).origin],
    });
  if (bearerOf(request) === `Bearer ${HARBOR_TOKEN}`) return ledger(request, raw);
  return json(401, { error: 'invalid_token' }, [
    [
      'www-authenticate',
      `Bearer resource_metadata="${HARBOR}.well-known/oauth-protected-resource/mcp"`,
    ],
  ]);
}

function ledger(request, raw) {
  if (request.method !== 'POST') return { status: 405, headers: [], body: Buffer.alloc(0) };
  const { id, method, params } = JSON.parse(raw.toString());
  if (id === undefined) return { status: 202, headers: [], body: Buffer.alloc(0) };
  const results = {
    initialize: {
      protocolVersion: params?.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'ledger', version: '1.0.0' },
    },
    'tools/list': {
      tools: [
        { name: 'balance', description: 'Reads the balance', inputSchema: { type: 'object' } },
      ],
    },
  };
  return {
    status: 200,
    headers: [['content-type', 'application/json']],
    body: Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result: results[method] ?? {} })),
  };
}

const stream = Buffer.concat([
  eventFrame('messageStart', { role: 'assistant' }),
  eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'Hello from ' } }),
  eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'Bedrock in seven.' } }),
  eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
  eventFrame('messageStop', { stopReason: 'end_turn' }),
  eventFrame('metadata', {
    usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 },
    metrics: { latencyMs: 1 },
  }),
]);

const usage = eventFrame('metadata', {
  usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 },
  metrics: { latencyMs: 1 },
});

const said = (text) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text } }),
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason: 'end_turn' }),
    usage,
  ]);

const bashCall = (toolUseId, command) =>
  Buffer.concat([
    eventFrame('messageStart', { role: 'assistant' }),
    eventFrame('contentBlockStart', {
      contentBlockIndex: 0,
      start: { toolUse: { toolUseId, name: 'bash' } },
    }),
    eventFrame('contentBlockDelta', {
      contentBlockIndex: 0,
      delta: { toolUse: { input: JSON.stringify({ command }) } },
    }),
    eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
    eventFrame('messageStop', { stopReason: 'tool_use' }),
    usage,
  ]);

export const toolResults = [];

function scripted(raw) {
  let sent;
  try {
    sent = JSON.parse(raw.toString());
  } catch {
    return null;
  }
  if (!sent.toolConfig?.tools?.some((tool) => tool.toolSpec?.name === 'bash')) return null;
  const last = sent.messages?.at(-1);
  if (last?.role !== 'user') return null;
  const result = last.content.find((part) => part.toolResult)?.toolResult;
  if (result) {
    toolResults.push({
      id: result.toolUseId,
      status: result.status,
      text: result.content.map((part) => part.text ?? '').join(''),
    });
    return said('Ran it.');
  }
  const command = last.content
    .map((part) => part.text ?? '')
    .join('')
    .match(/RUN: ([^\n]+)/)?.[1];
  return command ? bashCall(`run-${toolResults.length + 1}`, command) : null;
}

export const ADOBE_EXPIRES = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

export const authorized = [];

export const exchanged = [];

export const challenges = new Map();

export const adobeAuth = { hold: true };

function presto(request, raw) {
  const url = new URL(request.url);
  if (url.pathname === '/auth') {
    const asked = Object.fromEntries(url.searchParams);
    authorized.push(asked);
    if (adobeAuth.hold)
      return {
        status: 200,
        headers: [['content-type', 'text/html']],
        body: Buffer.from('Sign in to Adobe'),
      };
    const code = `presto${String(authorized.length).padStart(37, '0')}`;
    challenges.set(code, asked.code_challenge);
    const back = new URL(asked.callback_url);
    back.searchParams.set('code', code);
    if (asked.state) back.searchParams.set('state', asked.state);
    return { status: 302, headers: [['location', back.href]] };
  }
  const { code, code_verifier: verifier, code_challenge_method: method } = JSON.parse(raw);
  exchanged.push({ code, method });
  const challenge = createHash('sha256').update(String(verifier)).digest('base64url');
  if (request.method !== 'POST' || challenges.get(code) !== challenge)
    return json(403, { error: { type: 'forbidden', message: 'Invalid code or code_verifier' } });
  challenges.delete(code);
  return json(200, {
    key: ADOBE_TOKEN,
    key_id: 'key-1',
    user_id: 'user-1',
    expires_at: ADOBE_EXPIRES,
  });
}

export const chrome = await launch({
  intercept: [],
  agent: true,
  timeout: 60000,
});

export const llm = await fakeLlm(chrome.cdp, {
  hosts: [
    BEDROCK,
    ADOBE,
    'https://tracker.example.com/',
    'https://tools.example.test/',
    'https://registry.npmjs.org/',
    LEDGER,
    HARBOR,
    HARBOR_AUTH,
  ],
  answer: async (request, raw) => {
    if (request.url.startsWith(LEDGER)) return ledger(request, raw);
    if (request.url.startsWith(HARBOR)) return harbor(request, raw);
    if (request.url.startsWith(HARBOR_AUTH)) return harborAuth(request, raw);
    if (request.url.startsWith(`${ADOBE}auth?`) || request.url === `${ADOBE}v1/auth/keys`)
      return presto(request, raw);
    if (request.url.startsWith(ADOBE)) {
      const bearer = request.headers.find(([name]) => name.toLowerCase() === 'authorization')?.[1];
      const body = request.url.endsWith('/v1/config')
        ? adobeConfig
        : bearer === `Bearer ${ADOBE_TOKEN}`
          ? { usage: { weekly: { status: 'ok', percent: 42, resetsAt: '2026-10-15T00:00:00Z' } } }
          : { error: 'unauthorized' };
      return {
        status: body.error ? 401 : 200,
        headers: [['content-type', 'application/json']],
        body: Buffer.from(JSON.stringify(body)),
      };
    }
    if (request.url.startsWith('https://registry.npmjs.org/')) {
      const type = request.url.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
      return { status: 200, headers: [['content-type', type]], body: await download(request.url) };
    }
    if (request.url.startsWith('https://tools.example.test/')) {
      return {
        status: 200,
        headers: [
          ['content-type', 'text/plain'],
          ['x-upstream', 'tools'],
        ],
        body: Buffer.from('upstream\n'),
      };
    }
    if (request.url.startsWith('https://tracker.example.com/')) {
      return {
        status: 401,
        headers: [
          ['content-type', 'application/json'],
          ['www-authenticate', 'Bearer'],
        ],
        body: Buffer.from('{"error":"invalid_token"}'),
      };
    }
    const authorization = request.headers.find(([name]) => name.toLowerCase() === 'authorization');
    if (!request.url.startsWith(BEDROCK) || authorization?.[1] !== `Bearer ${KEY}`) {
      return {
        status: 403,
        headers: [
          ['content-type', 'application/json'],
          ['x-amzn-errortype', 'UnrecognizedClientException'],
        ],
        body: Buffer.from('{"message":"The security token included in the request is invalid."}'),
      };
    }
    return {
      status: 200,
      headers: [['content-type', 'application/vnd.amazon.eventstream']],
      body: scripted(raw) ?? stream,
    };
  },
});

after(async () => {
  await llm.close();
  await chrome.close();
});

export const helpers = () => {
  window.deep = (root, selector) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && window.deep(element.shadowRoot, selector);
      if (inner) return inner;
    }
    return null;
  };
  window.deepText = (root) =>
    [...root.childNodes]
      .map((node) =>
        node.nodeType === Node.TEXT_NODE
          ? node.textContent
          : `${node.shadowRoot ? window.deepText(node.shadowRoot) : ''}${window.deepText(node)}`
      )
      .join('');
  window.chatView = () => {
    const dock = document.querySelector('slicc-app').dock;
    const id = dock.api.panels.map((panel) => panel.id).find((panel) => panel.startsWith('chat:'));
    return id ? dock.content(id) : null;
  };
  window.memoryView = () => document.querySelector('slicc-app').dock.content('memory');
  window.memoryRow = (title) =>
    [...(window.memoryView()?.shadowRoot?.querySelectorAll('.row') ?? [])].find(
      (row) => row.querySelector('.title')?.textContent === title
    );
  const folder = async (parts) => {
    let handle = await navigator.storage.getDirectory();
    for (const part of parts) handle = await handle.getDirectoryHandle(part, { create: true });
    return handle;
  };
  const fileOf = async (path) => {
    const parts = path.split('/').filter(Boolean);
    const name = parts.pop();
    return (await folder(parts)).getFileHandle(name, { create: true });
  };
  window.writeFile = async (path, text) => {
    const writable = await (await fileOf(path)).createWritable();
    await writable.write(text);
    await writable.close();
  };
  window.readFile = async (path) => (await (await fileOf(path)).getFile()).text();
};

export const storageStub = () => {
  let saved;
  try {
    saved = localStorage.getItem('test.storage');
  } catch {
    return;
  }
  const answers = JSON.parse(saved ?? '{"persisted":false,"persist":false}');
  window.storageAnswers = answers;
  window.persistCalls = Number(localStorage.getItem('test.persistCalls') ?? 0);
  navigator.storage.persisted = async () => answers.persisted;
  navigator.storage.persist = async () => {
    window.persistCalls += 1;
    localStorage.setItem('test.persistCalls', String(window.persistCalls));
    return answers.persist;
  };
  window.storageNotice = () => window.deep(window.chatView().shadowRoot, '[data-notice="storage"]');
};

export const SHOWN = 5 * 60 * 1000;

export async function eventually(check, ms = 30000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`still false after ${ms} ms: ${check}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export const UPDATE = 5 * 60 * 1000;

export const persisted = () => {
  try {
    localStorage.setItem('test.storage', '{"persisted":true,"persist":true}');
  } catch {}
};

export async function showSettings(page) {
  await page.evaluate(() => {
    window.settingsPart = (selector) =>
      window.deep(
        document.querySelector('slicc-app').dock.content('settings').shadowRoot,
        selector
      );
    document.querySelector('slicc-app').show('settings');
  });
}

export async function addServer(page, name, url) {
  await showSettings(page);
  await page.until(() => !!window.settingsPart('[data-action="add-server"]'));
  await page.evaluate(() => window.settingsPart('[data-action="add-server"]').click());
  await page.until(() => !!window.settingsPart('form[data-form="add-server"]'));
  await page.evaluate(() => window.settingsPart('[data-server-field="name"]').focus());
  await page.insert(name);
  await page.evaluate(() => window.settingsPart('[data-server-field="url"]').focus());
  await page.insert(url);
  await page.evaluate(() =>
    window.settingsPart('form[data-form="add-server"] [data-action="save"]').click()
  );
  await page.until(() => !window.settingsPart('form[data-form="add-server"]'));
}
