import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { after, test } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { boot, ready } from './bios.mjs';
import { debuggerUrl, devtools, launch } from './chrome.mjs';
import { attach, CLI } from './cli.mjs';
import { bounded, median, ratios } from './guard-overhead.mjs';

const chrome = await launch();
after(() => chrome.close());

const WARMUP = 2;
const ROUNDS = 9;
const TABS = 10;
const WAIT = 45000;
const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
const FIXTURE = `<!doctype html><title>bench</title>
<nav>${rows(30, (i) => `<a href="#l${i}">Link ${i}</a> `)}</nav>
<main><h1>Settings</h1>
<form>${rows(12, (i) => `<label>Field ${i} <input name="f${i}"></label><br>`)}<button>Save</button></form>
<table>${rows(20, (i) => `<tr><td>r${i}</td><td><a href="#r${i}">open</a></td><td><button>edit ${i}</button></td></tr>`)}</table>
<ul>${rows(40, (i) => `<li>Item ${i} <button>remove</button></li>`)}</ul></main>`;

function fixture() {
  const server = createServer((_, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(FIXTURE);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const METHODS = new Set([
  'Target.getTargets',
  'Target.getTargetInfo',
  'Target.attachToTarget',
  'Target.detachFromTarget',
  'Target.setAutoAttach',
  'Target.activateTarget',
  'Page.enable',
  'Page.getFrameTree',
  'Page.getNavigationHistory',
  'Page.createIsolatedWorld',
  'Page.captureScreenshot',
  'Runtime.enable',
  'Runtime.disable',
  'Runtime.evaluate',
  'Runtime.getProperties',
  'Runtime.releaseObjectGroup',
  'Runtime.runIfWaitingForDebugger',
  'DOM.enable',
  'DOM.disable',
  'DOM.describeNode',
  'DOM.getDocument',
  'DOMSnapshot.captureSnapshot',
  'Fetch.enable',
  'Network.enable',
  'Network.setBypassServiceWorker',
  'Overlay.setShowHinge',
]);
const PATHS = new Set(['/json/version', '/json/list', '/json']);

function covered(spans) {
  let total = 0;
  let end = -Infinity;
  for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (s > end) {
      total += e - s;
      end = e;
    } else if (e > end) {
      total += e - end;
      end = e;
    }
  }
  return total;
}

function profiler() {
  let open = null;
  const ops = {};
  const shape = (n) => Number(n.toFixed(1));
  return {
    begin() {
      open = { at: performance.now(), spans: [], pending: new Map(), events: 0 };
    },
    send(conn, text) {
      if (!open) return;
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (!Number.isInteger(message.id)) return;
      open.pending.set(`${conn}:${message.id}`, {
        at: performance.now(),
        method: METHODS.has(message.method) ? message.method : 'other',
        kind: message.id >= 2 ** 30 ? 'internal' : 'forwarded',
      });
    },
    reply(conn, text) {
      if (!open) return;
      const id = /^\{"id":(\d+)/.exec(text)?.[1];
      if (id === undefined) {
        open.events += 1;
        return;
      }
      const call = open.pending.get(`${conn}:${id}`);
      if (!call) return;
      open.pending.delete(`${conn}:${id}`);
      open.spans.push({ ...call, end: performance.now() });
    },
    http(path, at) {
      if (open && at >= open.at)
        open.spans.push({
          at,
          end: performance.now(),
          method: PATHS.has(path) ? `GET ${path}` : 'GET other',
          kind: 'http',
        });
    },
    end(name, timed, ms) {
      const done = open;
      open = null;
      if (!timed || !done) return;
      const stop = performance.now();
      const spans = done.spans;
      const of = (pick) => spans.filter(pick).map((s) => [s.at, s.end]);
      const sum = (pick) => spans.filter(pick).reduce((n, s) => n + (s.end - s.at), 0);
      const row = {
        benchMs: ms,
        windowMs: shape(stop - done.at),
        upstreamCovered: shape(covered(of(() => true))),
        internalCovered: shape(covered(of((s) => s.kind === 'internal'))),
        forwardedCovered: shape(covered(of((s) => s.kind === 'forwarded'))),
        httpCovered: shape(covered(of((s) => s.kind === 'http'))),
        internalSum: shape(sum((s) => s.kind === 'internal')),
        forwardedSum: shape(sum((s) => s.kind === 'forwarded')),
        firstSend: shape(spans.length ? Math.min(...spans.map((s) => s.at)) - done.at : 0),
        afterLast: shape(spans.length ? stop - Math.max(...spans.map((s) => s.end)) : 0),
        unanswered: done.pending.size,
        events: done.events,
        calls: {},
      };
      row.notUpstream = shape(row.windowMs - row.upstreamCovered);
      for (const s of spans) {
        const key = `${s.kind} ${s.method}`;
        const c = (row.calls[key] ??= { count: 0, sumMs: 0, spans: [] });
        c.count += 1;
        c.sumMs += s.end - s.at;
        c.spans.push([s.at, s.end]);
      }
      for (const c of Object.values(row.calls)) {
        c.coveredMs = shape(covered(c.spans));
        c.sumMs = shape(c.sumMs);
        delete c.spans;
      }
      (ops[name] ??= []).push(row);
    },
    summary() {
      const out = {};
      for (const [name, rows] of Object.entries(ops)) {
        const fields = Object.keys(rows[0]).filter((k) => k !== 'calls');
        const entry = { rounds: rows.length };
        for (const k of fields) entry[k] = median(rows.map((r) => r[k]));
        const keys = new Set(rows.flatMap((r) => Object.keys(r.calls)));
        entry.calls = {};
        for (const key of [...keys].sort()) {
          const pick = (f) => median(rows.map((r) => r.calls[key]?.[f] ?? 0));
          entry.calls[key] = { count: pick('count'), sumMs: pick('sumMs'), coveredMs: pick('coveredMs') };
        }
        out[name] = entry;
      }
      return out;
    },
  };
}

function recording(port) {
  const seen = { snapshot: null };
  const profile = profiler();
  let connections = 0;
  const server = createServer(async (req, res) => {
    const at = performance.now();
    try {
      const answer = await fetch(`http://127.0.0.1:${port}${req.url}`);
      const body = (await answer.text()).replaceAll(
        `127.0.0.1:${port}`,
        `127.0.0.1:${server.address().port}`
      );
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      res.end(body);
      profile.http(new URL(req.url, 'http://x').pathname, at);
    } catch {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'the benchmark browser is unavailable' }));
    }
  });
  server.on('upgrade', (req, socket, head) => {
    const upstream = new WebSocket(`ws://127.0.0.1:${port}${req.url}`, {
      perMessageDeflate: false,
    });
    const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
    wss.handleUpgrade(req, socket, head, (client) => {
      const conn = ++connections;
      const early = [];
      upstream.on('open', () => {
        for (const text of early.splice(0)) upstream.send(text);
      });
      client.on('message', (data) => {
        const text = data.toString();
        if (text.includes('"Runtime.evaluate"') && text.includes('sliccAriaSnapshot')) {
          const expression = JSON.parse(text).params?.expression;
          if (expression.length > (seen.snapshot?.length ?? 0)) seen.snapshot = expression;
        }
        if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
        else early.push(text);
        profile.send(conn, text);
      });
      upstream.on('message', (data) => {
        const text = data.toString();
        if (client.readyState === WebSocket.OPEN) client.send(text);
        profile.reply(conn, text);
      });
      client.on('close', () => upstream.close());
      upstream.on('close', () => client.close());
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: server.address().port,
        seen,
        profile,
        close: () =>
          new Promise((done) => {
            server.close(done);
            server.closeAllConnections();
          }),
      })
    )
  );
}

async function raw(port) {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(version.webSocketDebuggerUrl, { perMessageDeflate: false });
  let id = 0;
  const pending = new Map();
  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  await new Promise((resolve) => ws.on('open', resolve));
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve) => {
      id += 1;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  return { send, close: () => ws.close() };
}

async function attached(port, targetId, work) {
  const c = await raw(port);
  await c.send('Target.getTargets');
  const { result } = await c.send('Target.attachToTarget', { targetId, flatten: true });
  await work(c, result.sessionId);
  await c.send('Target.detachFromTarget', { sessionId: result.sessionId });
  c.close();
}

const unguarded = {
  async 'tab-list'(port) {
    const c = await raw(port);
    await c.send('Target.getTargets');
    c.close();
  },
  eval: (port, target) =>
    attached(port, target, (c, s) =>
      c.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, s)
    ),
  snapshot: (port, target, expression) => {
    assert.ok(expression, 'the snapshot script went through the CLI');
    return attached(port, target, async (c, s) => {
      await c.send('Page.enable', {}, s);
      await c.send('Runtime.enable', {}, s);
      const tree = await c.send('Page.getFrameTree', {}, s);
      const world = await c.send(
        'Page.createIsolatedWorld',
        { frameId: tree.result.frameTree.frame.id, grantUniveralAccess: true },
        s
      );
      const contextId = world.result.executionContextId;
      const snap = await c.send(
        'Runtime.evaluate',
        { expression, returnByValue: true, contextId },
        s
      );
      assert.ok(snap.result && !snap.result.exceptionDetails, JSON.stringify(snap).slice(0, 300));
      const handle = await c.send(
        'Runtime.evaluate',
        { expression: 'globalThis.__sliccAriaElements', objectGroup: 'bench', contextId },
        s
      );
      const props = await c.send(
        'Runtime.getProperties',
        { objectId: handle.result.result.objectId, ownProperties: true },
        s
      );
      for (const prop of props.result.result)
        if (prop.value?.objectId)
          await c.send('DOM.describeNode', { objectId: prop.value.objectId }, s);
      await c.send('Runtime.releaseObjectGroup', { objectGroup: 'bench' }, s);
    });
  },
  screenshot: (port, target) =>
    attached(port, target, async (c, s) => {
      const shot = await c.send('Page.captureScreenshot', { format: 'png' }, s);
      assert.ok(shot.result?.data, JSON.stringify(shot).slice(0, 300));
    }),
};

async function kernel(page, script) {
  const { out, done } = await page.evaluate(
    async ({ script, wait }) => {
      const { model } = document.querySelector('slicc-app');
      const terminal = model.terminals.open();
      const decoder = new TextDecoder();
      let out = '';
      let done;
      const exited = new Promise((resolve) => {
        done = resolve;
      });
      const session = await model.terminals.backend(terminal.id).open(
        {
          output: (bytes) => {
            out += decoder.decode(bytes, { stream: true });
          },
          exit: done,
        },
        { cols: 200, rows: 50 }
      );
      session.write(`${script}\nexit\n`);
      let timer;
      const finished = await Promise.race([
        exited.then(() => true),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), wait);
        }),
      ]);
      clearTimeout(timer);
      if (!finished) session.close();
      model.terminals.close(terminal.id);
      return { out, done: finished };
    },
    { script, wait: WAIT }
  );
  assert.ok(
    done,
    `the kernel did not finish in ${WAIT} ms:\n${script}\n--- output so far:\n${out.slice(-3000)}`
  );
  return out;
}

test('the benchmark recording proxy returns an explicit failure when the isolated browser stops during an HTTP poll', {
  timeout: 10000,
}, async (t) => {
  const browser = createServer((_req, res) => res.end('{}'));
  await new Promise((resolve) => browser.listen(0, '127.0.0.1', resolve));
  const port = browser.address().port;
  const proxy = await recording(port);
  t.after(() => proxy.close());
  await new Promise((resolve) => browser.close(resolve));
  const response = await fetch(`http://127.0.0.1:${proxy.port}/json/version`, {
    signal: AbortSignal.timeout(2000),
  });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'the benchmark browser is unavailable' });
});

const tenth = (x) => Number(x.toFixed(1));

async function shell(page) {
  await page.evaluate(async () => {
    const { model } = document.querySelector('slicc-app');
    const terminal = model.terminals.open();
    const decoder = new TextDecoder();
    const bench = { terminal, out: '', exited: false, heard: () => {} };
    bench.session = await model.terminals.backend(terminal.id).open(
      {
        output: (bytes) => {
          bench.out += decoder.decode(bytes, { stream: true });
          bench.heard();
        },
        exit: () => {
          bench.exited = true;
          bench.heard();
        },
      },
      { cols: 200, rows: 50 }
    );
    globalThis.sliccBench = bench;
  });
  return {
    async run(script) {
      const { out, answered, exited } = await page.evaluate(
        async ({ script, wait }) => {
          const bench = globalThis.sliccBench;
          bench.out = '';
          let timer;
          const answered = await new Promise((resolve) => {
            timer = setTimeout(() => resolve(false), wait);
            bench.heard = () => {
              if (/^BENCH \d+ \d+\r?$/m.test(bench.out)) resolve(true);
              else if (bench.exited) resolve(false);
            };
            bench.session.write(`${script}\n`);
          });
          clearTimeout(timer);
          bench.heard = () => {};
          return { out: bench.out, answered, exited: bench.exited };
        },
        { script, wait: WAIT }
      );
      assert.ok(
        answered,
        `the benchmark shell ${exited ? 'exited' : `did not answer in ${WAIT} ms`}:\n${script}\n--- output so far:\n${out.slice(-3000)}`
      );
      return out;
    },
    close: () =>
      page.evaluate(() => {
        const { model } = document.querySelector('slicc-app');
        globalThis.sliccBench.session.close();
        model.terminals.close(globalThis.sliccBench.terminal.id);
      }),
  };
}

test('guard overhead: snapshot and screenshot through seven, the link and the CLI take at most 10x what they take unguarded in Chrome', {
  skip: !CLI,
}, async (t) => {
  const site = await fixture();
  let other;
  let proxy;
  let node;
  t.after(async () => {
    node?.kill();
    await proxy?.close();
    await other?.close();
    site.close();
  });
  other = await launch({ vault: false });
  const { port: debugPort } = await devtools(other);
  await debuggerUrl(debugPort);
  proxy = await recording(debugPort);
  const direct = await raw(debugPort);
  const url = `http://127.0.0.1:${site.address().port}/`;
  const { targetId: target } = (await direct.send('Target.createTarget', { url })).result;
  for (let i = 0; i < TABS; i += 1)
    await direct.send('Target.createTarget', { url: `${url}?tab=${i}`, background: true });
  direct.close();
  const page = await chrome.page(t);
  await boot(page);
  await ready(page);
  node = attach(
    CLI,
    [
      '--signal',
      'stdio',
      '--name',
      'ref-node',
      '--no-kernel',
      '--cdp-extra',
      `http://127.0.0.1:${proxy.port}`,
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] }
  );
  await page.expose('sliccLinkSend', (message) => node.stdin.write(`${JSON.stringify(message)}\n`));
  createInterface({ input: node.stdout }).on('line', (line) =>
    page.evaluate((line) => globalThis.sliccLinkReceive(line), line).catch(() => {})
  );
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.network.status()
      .links?.devices.some((d) => d.state === 'connected')
  );
  const listed = await kernel(page, "curl -s 'http://127.0.0.1:9222/json/list?runtime=nope'");
  const runtime = /ref-node\/[A-Za-z0-9._-]+/.exec(listed)?.[0];
  assert.ok(runtime, listed);
  const pw = `playwright-cli --runtime ${runtime}`;
  const ops = {
    'tab-list': `${pw} tab-list`,
    eval: `${pw} eval --tab ${target} document.title`,
    snapshot: `${pw} snapshot --tab ${target}`,
    screenshot: `${pw} screenshot --tab ${target} --filename /tmp/bench.png`,
  };
  const bench = await shell(page);
  const throughSeven = async (name, cmd, timed = false) => {
    proxy.profile.begin();
    const out = await bench.run(
      `a=\${EPOCHREALTIME/./}; ${cmd} > /tmp/bench.out 2>&1; r=$?; b=\${EPOCHREALTIME/./}; [ $r = 0 ] || { head -c 600 /tmp/bench.out; echo; }; echo "BENCH $r $((b - a))"`
    );
    const [, code, us] = /^BENCH (\d+) (\d+)\r?$/m.exec(out);
    proxy.profile.end(name, timed, tenth(Number(us) / 1000));
    assert.equal(code, '0', `${name} failed:\n${out.slice(-3000)}`);
    return Number(us) / 1000;
  };
  const inChrome = async (name) => {
    const started = performance.now();
    await unguarded[name](debugPort, target, proxy.seen.snapshot);
    return performance.now() - started;
  };
  const samples = { start: { guarded: [] } };
  for (const name of Object.keys(ops)) samples[name] = { guarded: [], unguarded: [] };
  for (let round = 0; round < WARMUP + ROUNDS; round += 1) {
    const timed = round >= WARMUP;
    const start = await throughSeven('start', 'playwright-cli --version', timed);
    if (timed) samples.start.guarded.push(tenth(start));
    for (const [name, cmd] of Object.entries(ops)) {
      const sides = round % 2 ? ['unguarded', 'guarded'] : ['guarded', 'unguarded'];
      for (const side of sides) {
        const ms =
          side === 'guarded' ? await throughSeven(name, cmd, timed) : await inChrome(name);
        if (timed) samples[name][side].push(tenth(ms));
      }
    }
  }
  await bench.close();
  const report = { 'process start': { guardedMs: median(samples.start.guarded) } };
  for (const name of Object.keys(ops)) {
    const { guarded, unguarded } = samples[name];
    report[name] = {
      guardedMs: median(guarded),
      unguardedMs: median(unguarded),
      ratio: tenth(median(ratios(samples[name]))),
    };
  }
  console.table(report);
  console.log(`guard overhead samples: ${JSON.stringify(samples)}`);
  console.log(`guard overhead profile: ${JSON.stringify(proxy.profile.summary())}`);
  for (const name of ['snapshot', 'screenshot']) bounded(name, samples[name], WARMUP);
});
