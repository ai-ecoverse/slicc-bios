import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { atFloor, KEEPS, STARTS_FROM, UNCHECKED } from '../../src/seed/agent.js';
import { agentUp, eventually, ready } from './bios.mjs';
import { launch, VAULT_KEY } from './chrome.mjs';
import { startFakeVault } from './fake-vault.mjs';

const SCRUB_KEY = 'slicc-os.vault-scrub';
const AGENT_VAULT = '/opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist/secrets/vault.js';
const HELD = 60000;
const UPDATE = 5 * 60 * 1000;

const relabel = (page, version) =>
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
const PLACEHOLDER = /fnox_proxy_\d{24}/;

const chrome = await launch({ tools: false, agent: true, timeout: 120000 });
const fake = chrome.vault;
const bench = await startFakeVault({ agentReal: true });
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

const PATHS = [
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

const helpers = `() => {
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

function waiting() {
  const { agent, vault } = document.querySelector('slicc-app').model;
  const hold = agent.hold?.() ?? null;
  const shown = window.held();
  if (hold?.reason !== 'waiting' || shown?.reason !== 'waiting') return false;
  if (vault.availability() !== 'waiting') return false;
  return { hold: hold.reason, shown: shown.text, availability: vault.availability() };
}

const send = (page, text) =>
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

const agentOps = (log) => log.filter((entry) => entry.role === 'agent').map((entry) => entry.op);

function confirmedFirst(log) {
  const ops = agentOps(log);
  const welcome = ops.indexOf('welcome');
  const first = ops.findIndex((op) => op !== 'hello' && op !== 'welcome');
  assert.ok(welcome >= 0, `the vault never welcomed the agent port: ${ops.join(', ')}`);
  assert.ok(
    first > welcome,
    `the agent sent its vault port ${ops[first]} before the welcome: ${ops.join(', ')}`
  );
}

async function reboot(page) {
  await page.evaluate(() => {
    window.rebooting = true;
    setTimeout(() => location.reload());
  });
  await page.until(() => !window.rebooting && location.pathname === '/os/');
}

async function showChat(page) {
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
}

const CASES = [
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

test('slicc-agent holds output until its own vault port welcomes, and a worker without one shows Waiting for the vault', {
  timeout: 50 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await agentUp(page);

  await t.test(
    "seven's own boot: boot 1 saves needed: false, boot 2 holds the welcome; the worker's first { vault, scrub } is the cached pair, the chat says Waiting for the vault and holds a send with a sealed value, and after the welcome the transcript has only its placeholder",
    async () => {
      const cached = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), SCRUB_KEY);
      assert.deepEqual(cached, { needed: false, version: 0, ready: true });
      fake.set({ secrets: ['BUOY_TOKEN'], version: 1, greet: false });
      const value = 'dummy-value-buoy_token';
      const since = fake.log.length;
      await page.reload();
      await ready(page, undefined, { tools: false });
      await agentUp(page, { label: 'agent with the welcome held' });
      const posted = await page.until(
        () => window.posted.some((message) => message.port) && window.posted
      );
      assert.deepEqual(posted[0], { keys: ['scrub', 'vault'], scrub: cached, port: true });
      assert.equal(
        posted.some((message) => !message.port),
        false,
        `seven posted a pair before the welcome: ${JSON.stringify(posted)}`
      );
      await showChat(page);
      const shown = await page.within(HELD, waiting);
      assert.match(shown.shown, /^Waiting for the vault/);
      await send(page, `hold-2135 the buoy token is ${value}`);
      const held = await page.within(
        HELD,
        () => window.transcript().queued.includes('hold-2135') && window.transcript()
      );
      assert.equal(held.messages.includes('hold-2135'), false, held.messages);
      assert.equal(held.messages.includes(value), false);
      assert.deepEqual(agentOps(fake.log.slice(since)), ['hello']);

      fake.set({ greet: true });
      const shownAfter = await page.within(
        HELD,
        () => window.transcript().messages.includes('hold-2135') && window.transcript()
      );
      assert.equal(shownAfter.messages.includes(value), false, shownAfter.messages);
      assert.match(shownAfter.messages, PLACEHOLDER);
      assert.equal(await page.evaluate(() => window.sent), 'sent');
      await eventually(() => confirmedFirst(fake.log.slice(since)));
      const live = await page.until(() =>
        window.posted.find((message) => !message.port && message.scrub?.version === 1)
      );
      assert.deepEqual(live, {
        keys: ['scrub'],
        scrub: { needed: true, version: 1, ready: true },
        port: false,
      });
      assert.equal(
        await page.within(
          HELD,
          () => document.querySelector('slicc-app').model.agent.hold?.() === null
        ),
        true
      );
    }
  );

  await page.evaluate(
    async ({ origin, at }) => {
      const { createVault } = await import('/os/vault.js');
      const { ScrubWorkers } = await import('/os/scrub-receipts.js');
      const { Vault, listenVault } = await import(at);
      const kept = new Map();
      const storage = {
        getItem: (key) => kept.get(key) ?? null,
        setItem: (key, value) => kept.set(key, String(value)),
        removeItem: (key) => kept.delete(key),
      };
      const boot = (worker) => {
        const vault = createVault({ origin, storage });
        if (!worker) return { vault };
        const listeners = [];
        const agent = new Vault();
        listenVault(
          { addEventListener: (type, listener) => type === 'message' && listeners.push(listener) },
          agent
        );
        const posted = [];
        const sink = {
          postMessage(message, transfer = []) {
            posted.push({
              keys: Object.keys(message).sort(),
              scrub: message.scrub ?? null,
              port: message.vault instanceof MessagePort,
            });
            for (const listener of listeners) listener({ data: message, ports: transfer });
          },
        };
        vault.attach(sink);
        return { vault, agent, posted, sink, out: {} };
      };
      const probe = (two, key, value) => {
        two.out[key] = {};
        two.agent.texts([`texts ${value}`]).then(
          ([text]) => {
            two.out[key].texts = text;
          },
          (error) => {
            two.out[key].texts = `refused: ${error.message}`;
          }
        );
        two.agent
          .stream()
          .push(new TextEncoder().encode(`stream ${value}`))
          .then(
            (chunk) => {
              two.out[key].stream = new TextDecoder().decode(chunk);
            },
            (error) => {
              two.out[key].stream = `refused: ${error.message}`;
            }
          );
      };
      const receipt = async (two, scrub) => {
        const workers = new ScrubWorkers();
        workers.attach(two.sink, () => undefined);
        await workers.wait(scrub);
        return two.agent.state.value;
      };
      window.bench = { kept, boot, probe, receipt };
    },
    { origin: bench.origin, at: AGENT_VAULT }
  );

  const answered = (key) =>
    page.within(
      HELD,
      (key) => {
        const out = window.bench.two.out[key];
        return out.texts !== undefined && out.stream !== undefined && { ...out };
      },
      key
    );
  const scrubbed = (out, value) => {
    for (const [kind, text] of Object.entries(out)) {
      assert.equal(text.includes(value), false, `${kind} came back unscrubbed: ${text}`);
      assert.match(text, new RegExp(`^${kind} ${PLACEHOLDER.source}$`));
    }
  };

  await t.test(
    "two boots of seven's vault broker with slicc-agent's own vault client: the first { vault, scrub } carries what boot 1 cached; texts and a stream started after it wait without a message on the port until that port welcomes; a live pair seven posts first doesn't release them; and the welcome scrubs them with the live pair",
    async (t) => {
      for (const each of CASES) {
        await t.test(each.name, async () => {
          await page.evaluate(() => window.bench.kept.clear());
          if (each.before) {
            bench.set({ ...each.before, greet: true });
            await page.evaluate(() => {
              window.bench.one = window.bench.boot(false);
            });
            const saved = await page.within(
              HELD,
              (key) =>
                window.bench.one.vault.port.availability() === 'ready' &&
                window.bench.kept.get(key),
              SCRUB_KEY
            );
            assert.deepEqual(JSON.parse(saved), each.cached);
            await page.evaluate(() => window.bench.one.vault.close());
          }
          bench.set({ ...each.after, greet: false });
          const since = bench.log.length;
          await page.evaluate(() => {
            window.bench.two = window.bench.boot(true);
          });
          const first = await page.within(
            HELD,
            () => window.bench.two.posted.length > 0 && window.bench.two.posted
          );
          assert.deepEqual(first, [{ keys: ['scrub', 'vault'], scrub: each.cached, port: true }]);
          await page.evaluate(
            (value) => window.bench.probe(window.bench.two, 'held', value),
            each.value
          );
          const held = await page.within(HELD, () => {
            const { agent, posted, vault, out } = window.bench.two;
            const state = agent.state.value;
            return (
              state.port === 'waiting' &&
              vault.port.availability() === 'waiting' && {
                posted: [...posted],
                state,
                out: { ...out.held },
              }
            );
          });
          assert.deepEqual(held.posted, first);
          assert.deepEqual(held.out, {});
          assert.deepEqual(held.state, {
            port: 'waiting',
            needed: true,
            version: each.cached?.version ?? 0,
            locked: 'no',
            held: 3,
          });
          assert.deepEqual(agentOps(bench.log.slice(since)), ['hello']);

          bench.set({ greet: ['page'] });
          const floored = await page.within(
            HELD,
            (version) => {
              const { agent, posted, out } = window.bench.two;
              return (
                posted.some((message) => !message.port && message.scrub?.version === version) && {
                  posted: [...posted],
                  state: agent.state.value,
                  out: { ...out.held },
                }
              );
            },
            each.live.version
          );
          assert.deepEqual(floored.posted.at(-1), {
            keys: ['scrub'],
            scrub: each.live,
            port: false,
          });
          assert.deepEqual(floored.out, {});
          assert.deepEqual(floored.state, {
            port: 'waiting',
            needed: true,
            version: each.live.version,
            locked: 'no',
            held: 3,
          });
          assert.deepEqual(agentOps(bench.log.slice(since)), ['hello']);

          bench.set({ greet: true });
          scrubbed(await answered('held'), each.value);
          assert.deepEqual(await page.evaluate(() => window.bench.two.agent.state.value), {
            port: 'ready',
            needed: true,
            version: each.live.version,
            locked: 'no',
            held: 0,
          });
          await eventually(() => confirmedFirst(bench.log.slice(since)));
          await page.evaluate(() => window.bench.two.vault.close());
        });
      }
    }
  );

  await t.test(
    "after a needed: true welcome, a newer needed: false that seven posts, plain or with a receipt, doesn't stop slicc-agent's own vault client from scrubbing texts and a stream",
    async () => {
      const value = 'dummy-value-keel_token';
      await page.evaluate(() => window.bench.kept.clear());
      bench.set({ secrets: ['KEEL_TOKEN'], version: 1, greet: true, pushed: null });
      await page.evaluate(() => {
        window.bench.two = window.bench.boot(true);
      });
      const live = { needed: true, version: 1, ready: true };
      const welcomed = await page.within(HELD, () => {
        const { agent, posted } = window.bench.two;
        const state = agent.state.value;
        return (
          state.port === 'ready' &&
          posted.some((message) => !message.port && message.scrub?.version === 1) && {
            state,
            posted: [...posted],
          }
        );
      });
      assert.deepEqual(welcomed.posted.at(-1), { keys: ['scrub'], scrub: live, port: false });
      assert.deepEqual(welcomed.state, {
        port: 'ready',
        needed: true,
        version: 1,
        locked: 'no',
        held: 0,
      });
      await page.evaluate(
        (value) => window.bench.probe(window.bench.two, 'welcomed', value),
        value
      );
      scrubbed(await answered('welcomed'), value);

      const plain = { needed: false, version: 2, ready: true };
      const since = bench.log.length;
      bench.set({ pushed: { id: 'needed-false-2', scrub: plain } });
      const forwarded = await page.within(HELD, () =>
        window.bench.two.posted.find((message) => !message.port && message.scrub?.version === 2)
      );
      assert.deepEqual(forwarded, { keys: ['scrub'], scrub: plain, port: false });
      assert.equal(
        await page.evaluate(() => window.bench.two.agent.state.value.needed),
        true,
        "seven's needed: false at version 2 cleared the agent's scrubbing"
      );
      await page.evaluate((value) => window.bench.probe(window.bench.two, 'plain', value), value);
      scrubbed(await answered('plain'), value);
      await eventually(() => {
        const at = bench.log.findIndex(
          (entry, index) => index >= since && entry.op === 'pushed' && entry.id === 'needed-false-2'
        );
        assert.ok(at >= 0, 'the fake vault never logged pushing the needed: false');
        const after = agentOps(bench.log.slice(at + 1));
        assert.ok(
          after.includes('redact'),
          `the agent sent its vault port no redact after the needed: false: ${after.join(', ')}`
        );
      });

      const receipted = await page.evaluate(
        (scrub) => window.bench.receipt(window.bench.two, scrub),
        { needed: false, version: 3, ready: true }
      );
      assert.equal(
        receipted.needed,
        true,
        `a receipted needed: false at version 3 cleared the agent's scrubbing: ${JSON.stringify(receipted)}`
      );
      await page.evaluate((value) => window.bench.probe(window.bench.two, 'receipt', value), value);
      scrubbed(await answered('receipt'), value);
      await page.evaluate(() => window.bench.two.vault.close());
      bench.set({ pushed: null });
    }
  );

  for (const path of PATHS) {
    await t.test(
      `${path.name}: the agent still comes up, the chat says Waiting for the vault, and a send with a sealed value stays out of the transcript`,
      async (t) => {
        await page.evaluate(
          ([key, origin]) => localStorage.setItem(key, origin),
          [VAULT_KEY, path.origin]
        );
        await reboot(page);
        await ready(page, undefined, { tools: false });
        await agentUp(page, { label: `agent with ${path.name}` });
        await showChat(page);
        const shown = await page.within(HELD, waiting);
        assert.match(shown.shown, /^Waiting for the vault/);
        const value = 'dummy-value-buoy_token';
        await send(page, `away-2135 the buoy token is ${value}`);
        const held = await page.within(
          HELD,
          () => window.transcript().queued.includes('away-2135') && window.transcript()
        );
        assert.equal(held.messages.includes('away-2135'), false, held.messages);
        assert.equal(held.messages.includes(value), false);
        const seen = await page.evaluate(() => ({
          loads: document.querySelector('slicc-app').model.vault.diagnostics().loads,
          ports: window.posted.filter((message) => message.port).length,
          hold: document.querySelector('slicc-app').model.agent.hold?.() ?? null,
        }));
        t.diagnostic(
          `${path.name}: core frame loads ${seen.loads}, agent ports ${seen.ports}, hold ${JSON.stringify(seen.hold)}`
        );
        if (path.loads === 0) assert.deepEqual([seen.loads, seen.ports], [0, 0]);
        assert.equal(seen.hold?.reason, 'waiting');
      }
    );
  }
  await page.evaluate(
    ([key, origin]) => localStorage.setItem(key, origin),
    [VAULT_KEY, fake.origin]
  );

  await t.test(
    "seven's Restart agent onto an older agent its update check didn't leave is refused before anything of it loads: the running agent keeps its worker and its chat, Install / Update says why, and Retry offers the restart again, which then replaces it",
    async () => {
      fake.set({ greet: true });
      await reboot(page);
      await ready(page, undefined, { tools: false });
      await agentUp(page, { label: 'agent before the refused restart' });
      await page.within(UPDATE, () => Number.isFinite(window.agentRow()?.checkedAt));
      const lock = await readFile(
        new URL('../../src/packages/agent/pnpm-lock.yaml', import.meta.url),
        'utf8'
      );
      chrome.overrides.set('/packages/agent/pnpm-lock.yaml', `${lock}# updated\n`);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.within(UPDATE, () => {
        const row = window.agentRow();
        return row?.state === 'ready' && row.actions.includes('restart-agent');
      });
      const was = await relabel(page, '8.4.2');
      const pinned = JSON.parse(
        await readFile(new URL('../../src/packages/agent/package.json', import.meta.url), 'utf8')
      ).dependencies['@ai-ecoverse/slicc-agent'];
      assert.equal(was, pinned);
      assert.equal(atFloor(was), true, `seven's agent ${was} is below ${STARTS_FROM}`);
      const before = await page.evaluate(() => ({
        workers: window.agentWorkers(),
        imports: window.agentImports(),
        cones: document.querySelector('slicc-app').model.agent.list().length,
      }));
      assert.ok(before.workers.made >= 1 && before.cones > 0, JSON.stringify(before));
      await page.evaluate(() =>
        document.querySelector('slicc-app').model.updates.act('agent', 'restart-agent')
      );
      const row = await page.within(
        HELD,
        (text) => {
          const row = window.agentRow();
          return row?.state === 'failed' && row.error === text && row;
        },
        `${UNCHECKED('8.4.2')} ${KEEPS}`
      );
      assert.deepEqual(row.actions, ['retry']);
      const after = await page.evaluate(() => ({
        workers: window.agentWorkers(),
        imports: window.agentImports(),
        cones: document.querySelector('slicc-app').model.agent.list().length,
        older: document
          .querySelector('slicc-app')
          .model.notices.list()
          .some((notice) => notice.id === 'agent:older'),
      }));
      assert.deepEqual(after, { ...before, older: false });
      await relabel(page, was);
      await page.evaluate(() =>
        document.querySelector('slicc-app').model.updates.act('agent', 'retry')
      );
      await page.within(UPDATE, () => {
        const row = window.agentRow();
        return row?.state === 'ready' && row.actions.includes('restart-agent');
      });
      await page.evaluate(() =>
        document.querySelector('slicc-app').model.updates.act('agent', 'restart-agent')
      );
      await page.within(UPDATE, () => window.agentRow()?.state === 'current');
      const restarted = await page.evaluate(() => ({
        workers: window.agentWorkers(),
        imports: window.agentImports(),
      }));
      assert.deepEqual(restarted.workers, {
        made: before.workers.made + 1,
        ended: before.workers.ended + 1,
      });
      assert.ok(restarted.imports > before.imports, JSON.stringify({ before, restarted }));
      chrome.overrides.delete('/packages/agent/pnpm-lock.yaml');
    }
  );
});
