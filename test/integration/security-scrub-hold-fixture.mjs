import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after } from 'node:test';
import { launch } from './chrome.mjs';
import { startFakeVault } from './fake-vault.mjs';

export const SCRUB_KEY = 'slicc-os.vault-scrub';

export const AGENT_VAULT = '/opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist/secrets/vault.js';

export const HELD = 60000;

export const UPDATE = 5 * 60 * 1000;

export const relabel = (page, version) =>
  page.evaluate(async (version) => {
    let dir = await navigator.storage.getDirectory();
    for (const part of ['opt', 'agent', 'node_modules', '@ai-ecoverse', 'slicc-agent'])
      dir = await dir.getDirectoryHandle(part);
    const handle = await dir.getFileHandle('package.json');
    const manifest = JSON.parse(await (await handle.getFile()).text());
    const writable = await handle.createWritable();
    await writable.write(JSON.stringify({ ...manifest, version }, null, 2));
    await writable.close();
    return manifest.version;
  }, version);

export const PLACEHOLDER = /fnox_proxy_\d{24}/;

export const chrome = await launch({ tools: false, agent: true, timeout: 120000 });

export const fake = chrome.vault;

export const bench = await startFakeVault({ agentReal: true });

const seven = new URL(chrome.url).origin;

const hung = new Set();

const silent = createServer((_req, res) => hung.add(res));

const proxy = (headers) =>
  createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const upstream = await fetch(new URL(req.url, fake.origin), {
      method: req.method,
      ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}),
    });
    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'text/plain',
      'cache-control': 'no-store',
      ...headers,
    });
    res.end(Buffer.from(await upstream.arrayBuffer()));
  });

const framing = proxy({
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'cross-origin',
  'content-security-policy': "frame-ancestors 'none'",
});

const isolated = proxy({ 'cross-origin-embedder-policy': 'require-corp' });

const listening = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

const gone = createServer();

const refusedPort = await listening(gone);

await new Promise((resolve) => gone.close(resolve));

export const PATHS = [
  {
    name: 'a vault origin that never answers',
    origin: `http://localhost:${await listening(silent)}`,
    loads: 0,
  },
  { name: 'an unreachable vault origin (offline)', origin: `http://localhost:${refusedPort}` },
  {
    name: 'a vault whose frame-ancestors refuse seven',
    origin: `http://localhost:${await listening(framing)}`,
  },
  {
    name: "a vault seven's COEP blocks (no CORP header)",
    origin: `http://localhost:${await listening(isolated)}`,
  },
];

after(async () => {
  for (const res of hung) res.destroy();
  for (const server of [silent, framing, isolated]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  bench.close();
  await chrome.close();
});

export const helpers = `() => {
  if (location.origin !== ${JSON.stringify(seven)}) return;
  window.posted = [];
  performance.setResourceTimingBufferSize(20000);
  const made = [];
  const Real = Worker;
  globalThis.Worker = class extends Real {
    constructor(url, options) {
      super(url, options);
      if (String(url).includes('slicc-agent/dist/agent-worker.js')) made.push(this);
    }
  };
  const ended = new Set();
  const terminate = Real.prototype.terminate;
  Real.prototype.terminate = function () {
    ended.add(this);
    return terminate.call(this);
  };
  window.agentWorkers = () => ({
    made: made.length,
    ended: made.filter((worker) => ended.has(worker)).length,
  });
  window.agentImports = () =>
    performance
      .getEntriesByType('resource')
      .filter((entry) => new URL(entry.name).pathname.endsWith('/slicc-agent/dist/page.js')).length;
  window.agentRow = () =>
    document
      .querySelector('slicc-app')
      .model.updates.list()
      .find((item) => item.id === 'agent');
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message && typeof message === 'object' && ('vault' in message || 'scrub' in message))
      window.posted.push({
        keys: Object.keys(message).sort(),
        scrub: message.scrub ?? null,
        port: message.vault instanceof MessagePort,
      });
    return post.call(this, message, ...rest);
  };
  window.deep = (root, selector) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && window.deep(element.shadowRoot, selector);
      if (inner) return inner;
    }
    return null;
  };
  window.held = () => {
    const dock = document.querySelector('slicc-app')?.dock;
    const chat = dock?.api.panels.map((panel) => panel.id).find((id) => id === 'chat' || id.startsWith('chat:'));
    const root = chat && dock.content(chat)?.shadowRoot;
    const composer = root && window.deep(root, 'slicc-composer');
    const hold = composer?.shadowRoot?.querySelector('.hold[data-hold]');
    return hold ? { reason: hold.dataset.hold, text: hold.textContent.replace(/\\s+/g, ' ').trim() } : null;
  };
  window.transcript = () => {
    const { agent } = document.querySelector('slicc-app').model;
    return {
      messages: JSON.stringify(agent.messages(agent.active())),
      queued: JSON.stringify(agent.queue(agent.active())),
    };
  };
}`;

export function waiting() {
  const { agent, vault } = document.querySelector('slicc-app').model;
  const hold = agent.hold?.() ?? null;
  const shown = window.held();
  if (hold?.reason !== 'waiting' || shown?.reason !== 'waiting') return false;
  if (vault.availability() !== 'waiting') return false;
  return { hold: hold.reason, shown: shown.text, availability: vault.availability() };
}

export const send = (page, text) =>
  page.evaluate((text) => {
    const { agent } = document.querySelector('slicc-app').model;
    window.sent = null;
    agent.send(agent.active(), text).then(
      () => {
        window.sent = 'sent';
      },
      (error) => {
        window.sent = `refused: ${error.message}`;
      }
    );
  }, text);

export const agentOps = (log) =>
  log.filter((entry) => entry.role === 'agent').map((entry) => entry.op);

export function confirmedFirst(log) {
  const ops = agentOps(log);
  const welcome = ops.indexOf('welcome');
  const first = ops.findIndex((op) => op !== 'hello' && op !== 'welcome');
  assert.ok(welcome >= 0, `the vault never welcomed the agent port: ${ops.join(', ')}`);
  assert.ok(
    first > welcome,
    `the agent sent its vault port ${ops[first]} before the welcome: ${ops.join(', ')}`
  );
}

export async function reboot(page) {
  await page.evaluate(() => {
    window.rebooting = true;
    setTimeout(() => location.reload());
  });
  await page.until(() => !window.rebooting && location.pathname === '/os/');
}

export async function showChat(page) {
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
}

export const CASES = [
  {
    name: 'a first boot with no cached pair',
    before: null,
    cached: null,
    after: { secrets: ['TIDE_TOKEN'], version: 1 },
    live: { needed: true, version: 1, ready: true },
    value: 'dummy-value-tide_token',
  },
  {
    name: 'a cached pair that says needed: false while the live one says needed: true',
    before: { secrets: [], version: 0 },
    cached: { needed: false, version: 0, ready: true },
    after: { secrets: ['HARBOR_TOKEN'], version: 1 },
    live: { needed: true, version: 1, ready: true },
    value: 'dummy-value-harbor_token',
  },
  {
    name: 'a cached needed: true pair older than the live one',
    before: { secrets: ['DOCK_TOKEN'], version: 1 },
    cached: { needed: true, version: 1, ready: true },
    after: { secrets: ['DOCK_TOKEN', 'QUAY_TOKEN'], version: 2 },
    live: { needed: true, version: 2, ready: true },
    value: 'dummy-value-quay_token',
  },
];
