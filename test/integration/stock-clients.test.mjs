import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, errors as playwrightErrors } from 'playwright-core';
import puppeteer, { TimeoutError as PuppeteerTimeoutError } from 'puppeteer-core';
import { WebSocket, WebSocketServer } from 'ws';
import { boot, eventually } from './bios.mjs';
import { debuggerUrl, devtools, launch } from './chrome.mjs';
import { linkNode } from './linked-node.mjs';
import { closeSummary, observeClose, stockCloseStages } from './stock-close-stages.mjs';
import { observedPlacement } from './stock-placement-trace.mjs';
import { removalMarkup, removalWorkflow } from './stock-removal.mjs';
import { removalResult, removalTraffic } from './stock-removal-client.mjs';
import { RemovalDeadline, removalProgress } from './stock-removal-progress.mjs';
import { removalWire } from './stock-removal-wire.mjs';

const SCRIPTS =
  /slicc: refused: this setting or script could remain active on a protected document\. Change only the current document or request\./;
const SETTINGS =
  /slicc: refused: this setting or script could remain active on a protected document\. Change only the current document or request\./;
const OUT_OF_REACH =
  /slicc: refused: this page or frame is protected and cannot be read or controlled\./;
const STEP_MS = 30000;
const PERMISSION_ORIGIN = 'https://ordinary.test';
const SAME_SITE_IFRAMES_ONLY = new Set(['extension']);
const HELD_MS = 5000;
const STOCK_CLI_MIN = '1.64.0';
const SLICC_VERSION = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')
).devDependencies['@ai-ecoverse/slicc'];
const parts = (version) => version.split('.').map(Number);
const cliAtLeast = (version, min) => {
  const a = parts(version);
  const b = parts(min);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return true;
};
const CHROME_ARGS = [
  '--remote-allow-origins=*',
  '--host-resolver-rules=MAP ordinary.test 127.0.0.1, MAP frame.test 127.0.0.1, MAP vault.sliccy.ai 127.0.0.1',
];

const hits = new Set();
const fixture = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  hits.add(`${url.hostname}${url.pathname}${url.search}`);
  const html = (body, head = '') => {
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'stock=1; Path=/' });
    res.end(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`);
  };
  if (url.pathname === '/page')
    return html(
      `<button id="go" onclick="document.querySelector('#out').textContent = 'clicked'">go</button><p id="out">waiting</p><input id="name"><a id="open" href="/popup" target="_blank">open</a>`,
      '<title>page</title>'
    );
  if (url.pathname === '/popup') return html('<p>popup</p>', '<title>popup</title>');
  if (url.pathname === '/framed')
    return html(
      `<iframe id="frame" src="http://frame.test:${fixture.address().port}/inner"></iframe>`,
      '<title>framed</title>'
    );
  if (url.pathname === '/stock-removal')
    return html(
      removalMarkup(
        'http://frame.test:' +
          fixture.address().port +
          '/inner?case=' +
          encodeURIComponent(url.searchParams.get('case'))
      )
    );
  if (url.pathname === '/framed-same')
    return html('<iframe id="frame" src="/inner"></iframe>', '<title>framed</title>');
  if (url.pathname === '/inner') return html('<p id="inner">inner</p>', '<title>inner</title>');
  if (url.pathname === '/vault-frame') return html('<p id="inner">vault-secret</p>');
  if (url.pathname === '/vault-nest')
    return html(`<iframe src="${FRAME}/inner?n=nested-in-vault"></iframe>`);
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const ORDINARY = `http://ordinary.test:${fixture.address().port}`;
const FRAME = `http://frame.test:${fixture.address().port}`;

const chrome = await launch({
  tools: false,
  args: CHROME_ARGS,
});
let stockPlacementBuild;
const { port } = await devtools(chrome);
const browser = await debuggerUrl(port);
const SEVEN = `${new URL(chrome.url).origin}/os/`;
const VAULT_ORIGIN = `http://vault.sliccy.ai:${fixture.address().port}`;
const VAULT = `${VAULT_ORIGIN}/page`;
const protectedUrl = (url) => [SEVEN, VAULT].some((at) => url.startsWith(new URL(at).origin));
const VAULT_COOKIE = 'stock-vault-secret';
const vaultCookie = (cookies) =>
  cookies.filter((cookie) => cookie.name === VAULT_COOKIE || cookie.domain.includes('sliccy.ai'));
after(() => {
  chrome.close();
  fixture.close();
});

const holds = [];
const answers = [];
const pending = new Map();
const traffic = [];
const chromeShots = new Map();
let readChrome = async () => [];
const snapshots = new Map();
let current = '';
const watched = (id, text, outgoing) => {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  const short = (value) => (typeof value === 'string' ? value.slice(0, 6) : '');
  const info = message.params?.targetInfo;
  traffic.push(
    [
      outgoing ? '>' : '<',
      message.method ?? `#${message.id}`,
      short(message.sessionId),
      short(message.params?.sessionId),
      info ? `${info.type} ${info.url}` : '',
      message.params?.waitingForDebugger ? 'paused' : '',
      message.error ? message.error.message.slice(0, 40) : '',
    ]
      .filter(Boolean)
      .join(' ')
  );
  if (traffic.length > 40) traffic.shift();
  if (message.id === undefined) return;
  const key = `${id}:${message.sessionId ?? ''}:${message.id}`;
  if (outgoing) {
    pending.set(key, { method: message.method, at: Date.now(), by: current });
    return;
  }
  const asked = pending.get(key);
  if (!asked) return;
  pending.delete(key);
  const took = Date.now() - asked.at;
  if (message.error) {
    answers.push(`${asked.by} refused ${asked.method}: ${message.error.message.slice(0, 160)}`);
    if (!snapshots.has(asked.method)) snapshots.set(asked.method, [...traffic]);
  }
  if (took > HELD_MS) answers.push(`${asked.by} held ${asked.method}: ${took} ms`);
};
async function step(route, client, name, work, diagnose = true) {
  const started = Date.now();
  const stopped = new AbortController();
  let timer;
  try {
    const Deadline = diagnose ? Error : RemovalDeadline;
    return await Promise.race([
      work(stopped.signal),
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Deadline(`${client} ${name} on the ${route} route took over ${STEP_MS} ms`)),
          STEP_MS
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    stopped.abort();
    const took = Date.now() - started;
    if (diagnose && took > HELD_MS) {
      holds.push(`${route} ${client} ${name}: ${took} ms`);
      snapshots.set(`held ${client} ${name}`, [...traffic]);
      chromeShots.set(`held ${client} ${name}`, await readChrome());
    }
  }
}

async function unguarded(ws) {
  const socket = new WebSocket(ws, { maxPayload: 256 * 1024 * 1024 });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const waiting = new Map();
  let next = 0;
  socket.on('message', (data) => {
    const message = JSON.parse(data.toString());
    const done = waiting.get(message.id);
    if (!done) return;
    waiting.delete(message.id);
    done(message);
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      next += 1;
      const id = next;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`${method}: no answer in 10 s`));
      }, 10000);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  return { send, close: () => socket.close() };
}

async function until(name, found, onTimeout) {
  const started = Date.now();
  for (;;) {
    try {
      const value = await found();
      if (value) return value;
    } catch {}
    if (Date.now() - started > STEP_MS) {
      if (onTimeout) await onTimeout();
      throw new Error(`no ${name} in ${STEP_MS} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function vaultOpen(t, ws, route) {
  const { send, close } = await unguarded(ws);
  const opened = [];
  t.after(async () => {
    for (const targetId of opened) await send('Target.closeTarget', { targetId }).catch(() => {});
    close();
  });
  await send('Storage.setCookies', {
    cookies: [{ name: VAULT_COOKIE, value: 'v', url: VAULT }],
  });
  const vaultUrl = `${VAULT_ORIGIN}/page?route=${encodeURIComponent(route)}`;
  const vaultHit = `vault.sliccy.ai/page?route=${route}`;
  const { targetId: vaultId } = await send('Target.createTarget', {
    url: vaultUrl,
    background: true,
  });
  opened.push(vaultId);
  await until('the vault page', () => hits.has(vaultHit));
  const { targetId: sevenId } = await send('Target.createTarget', {
    url: SEVEN,
    background: true,
  });
  opened.push(sevenId);
  const sevenOrigin = new URL(SEVEN).origin;
  const last = {
    route,
    sevenId,
    sevenOrigin,
    SEVEN,
    targets: [],
    url: null,
    readyState: null,
    origin: null,
    href: null,
    app: null,
    probeError: null,
  };
  const loaded = await until(
    'seven loaded',
    async () => {
      const { targetInfos } = await send('Target.getTargets', {});
      last.targets = targetInfos.map((info) => ({
        type: info.type,
        url: info.url,
        attached: info.attached,
        targetId: info.targetId,
      }));
      const info = targetInfos.find(
        (item) =>
          item.type === 'page' && item.targetId === sevenId && item.url.startsWith(sevenOrigin)
      );
      if (!info) {
        last.url = null;
        last.readyState = null;
        last.origin = null;
        last.href = null;
        last.app = null;
        last.probeError = null;
        return null;
      }
      last.url = info.url;
      try {
        const { sessionId } = await send('Target.attachToTarget', {
          targetId: sevenId,
          flatten: true,
        });
        try {
          await send('Runtime.enable', {}, sessionId);
          const { result } = await send(
            'Runtime.evaluate',
            {
              expression:
                '({ readyState: document.readyState, origin: location.origin, href: location.href, app: Boolean(document.querySelector("slicc-app")) })',
              returnByValue: true,
            },
            sessionId
          );
          const value = result?.value;
          last.readyState = value?.readyState ?? null;
          last.origin = value?.origin ?? null;
          last.href = value?.href ?? null;
          last.app = value?.app ?? null;
          last.probeError = null;
        } finally {
          await send('Target.detachFromTarget', { sessionId }).catch(() => {});
        }
      } catch (error) {
        last.probeError = error?.message ?? String(error);
        last.readyState = null;
        last.origin = null;
        last.href = null;
        last.app = null;
      }
      return info;
    },
    () => {
      console.log(`STOCK-SEVEN-TIMEOUT ${JSON.stringify(last)}`);
    }
  );
  console.log(
    `STOCK-SEVEN ${JSON.stringify({
      route,
      targetId: sevenId,
      url: loaded.url,
      targets: last.targets,
    })}`
  );
}

async function bridge(t, route, removal) {
  const sample = (id, text, out) => {
    if (!removal) return watched(id, text, out);
    try {
      const m = JSON.parse(text);
      const pub = removal.traffic.summary();
      const role = (s) =>
        s === undefined
          ? 'browser'
          : s === pub.parent
            ? 'parent'
            : s === pub.child?.session
              ? 'child'
              : 'other';
      if (id === pub.actor || pub.actor === undefined) {
        removal.tail.push([
          Date.now(),
          id,
          out ? '>' : '<',
          m.method ?? (m.error ? 'error' : 'reply'),
          role(m.sessionId),
          m.params?.sessionId === undefined ? '' : role(m.params.sessionId),
          m.method === 'Page.frameDetached' ? String(m.params?.reason) : '',
        ]);
        if (removal.tail.length > 60) removal.tail.shift();
      }
      return removal.traffic.packet(id, m, out);
    } catch {
      removal.incomplete = true;
      removal.traffic.lost(id);
    }
  };
  const recorder =
    removal && route === 'devtools'
      ? 'window.stockRemoval=(' +
        removalWire.toString() +
        ')(' +
        JSON.stringify(removal.url) +
        ',' +
        JSON.stringify(removal.inner) +
        ');'
      : '';
  const stages = { enabled: false, role: null, steps: [] };
  const seven = await chrome.page(t);
  if (process.env.GITHUB_ACTIONS === 'true' && removal && route === 'link') {
    const source = readFileSync(new URL('../../src/seed/guard.js', import.meta.url), 'utf8');
    const anchor = '    if (this.disconnected) return;\n';
    assert.equal(source.split(anchor).length, 2, 'one disconnect anchor');
    chrome.overrides.set(
      '/seed/guard.js',
      source.replace(
        anchor,
        "    if (this.disconnected) return;try{(globalThis.stockDisconnects??=[]).push({why:String(why).slice(0,200),fatal,route:this.route,at:Date.now(),stack:String(new Error().stack).split('\\n').slice(1,12).map((s)=>s.trim().slice(0,160))})}catch{}\n"
      )
    );
    t.after(() => chrome.overrides.delete('/seed/guard.js'));
    removal.disconnects = () => seven.evaluate(() => globalThis.stockDisconnects ?? null);
  }
  if (process.env.GITHUB_ACTIONS === 'true' && removal && route !== 'link') {
    try {
      stockPlacementBuild ??= observedPlacement(
        readFileSync(new URL('../../src/seed/guard.js', import.meta.url), 'utf8')
      );
      await seven.init(() => {
        window.stockPlacementTickets = new WeakMap();
        window.stockPlacementActors = new Map();
      });
      chrome.overrides.set('/seed/guard.js', stockPlacementBuild);
      t.after(() => chrome.overrides.delete('/seed/guard.js'));
    } catch {
      chrome.overrides.delete('/seed/guard.js');
    }
    removal.preReport = () => {
      const pub = removal.traffic.summary();
      if (!pub.confirmed || !pub.before || pub.before.duplicate) return null;
      return seven
        .evaluate((actor) => {
          const ticket = window.stockPlacementActors.get(actor);
          return ticket?.seen
            ? {
                dispatchRecorded: !!ticket.dispatched,
                dispatchAt: ticket.dispatchAt ?? null,
                taint: ticket.taint ?? null,
                refusal: ticket.refusal ?? null,
              }
            : null;
        }, pub.actor)
        .then((report) => {
          if (!report) return null;
          const timeout = removal.beforeTimeout;
          return {
            ...report,
            timeout: timeout ?? null,
            taintAfterDispatchMs:
              report.taint && report.dispatchAt !== null
                ? report.taint.at - report.dispatchAt
                : null,
            taintAfterObservedTimeoutMs:
              report.taint && timeout ? report.taint.at - timeout.at : null,
          };
        });
    };
  }
  const extension = new WebSocket(browser, { maxPayload: 256 * 1024 * 1024 });
  await new Promise((resolve, reject) => {
    extension.once('open', resolve);
    extension.once('error', reject);
  });
  t.after(() => extension.close());
  const relayed = new Map();
  const recent = [];
  extension.on('message', (data) => {
    const text = data.toString();
    relayed.delete(JSON.parse(text).id);
    void seven.evaluate((text) => window.stockCdpIn(text), text).catch(() => false);
  });
  await seven.expose('stockCdpOut', (command) => {
    const entry = { method: command.method, sessionId: command.sessionId, at: Date.now() };
    relayed.set(command.id, entry);
    recent.push(entry);
    if (recent.length > 60) recent.shift();
    if (extension.readyState === 1) extension.send(JSON.stringify(command));
  });
  await seven.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `Object.defineProperty(globalThis, 'crestDevTools', { configurable: true, value: Object.freeze({ webSocketDebuggerUrl: ${JSON.stringify(browser)} }) });try{window.stockTry=(${observeClose.toString()});window.stockStages=(${stockCloseStages.toString()})();${recorder}}catch{}`,
  });
  await seven.init(() => {
    globalThis.sliccKernelDebug = true;
    const Native = window.WebSocket;
    window.stockWire = new Map();
    window.stockQuiet = new Set();
    window.WebSocket = class extends Native {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).includes('/devtools/browser/')) return;
        const sample = window.stockTry?.(() =>
          String(args[0]) === globalThis.crestDevTools.webSocketDebuggerUrl
            ? window.stockStages.socket()
            : undefined
        );
        const wire = window.stockTry?.(
          () =>
            String(args[0]) === globalThis.crestDevTools.webSocketDebuggerUrl &&
            window.stockRemoval?.socket()
        );
        const parse = wire
          ? (text) => {
              try {
                return JSON.parse(text);
              } catch (error) {
                window.stockRemoval.incomplete();
                throw error;
              }
            }
          : JSON.parse;
        const send = this.send.bind(this);
        this.send = (text) => {
          const command = parse(text);
          window.stockTry?.(() => sample?.(command, true));
          const entry = { method: command.method, sessionId: command.sessionId, at: Date.now() };
          window.stockWire.set(command.id, entry);
          window.stockRecent = [...(window.stockRecent ?? []).slice(-59), entry];
          if (command.method === 'Target.getTargets') window.stockQuiet.add(command.id);
          else
            window.stockChrome = [
              ...(window.stockChrome ?? []).slice(-199),
              `> ${command.method} ${String(command.sessionId ?? '').slice(0, 6)}`,
            ];
          if (!wire) return send(text);
          try {
            const result = send(text);
            wire(command, true);
            return result;
          } catch (error) {
            window.stockRemoval.incomplete();
            throw error;
          }
        };
        this.addEventListener('message', ({ data }) => {
          const message = parse(data);
          window.stockTry?.(() => sample?.(message, false));
          if (wire) wire(message, false);
          window.stockWire.delete(message.id);
          if (window.stockQuiet.delete(message.id)) return;
          const params = message.params ?? {};
          const info = params.targetInfo;
          const note = [
            message.error?.message?.slice(0, 60),
            info && `${info.type} ${String(info.url).slice(0, 50)}`,
            params.waitingForDebugger && 'paused',
            params.context?.name && `ctx ${params.context.name}`,
            params.frame?.url && `frame ${String(params.frame.url).slice(0, 50)}`,
            params.url && String(params.url).slice(0, 50),
          ]
            .filter(Boolean)
            .join(' ');
          window.stockChrome = [
            ...(window.stockChrome ?? []).slice(-199),
            `< ${message.method ?? `#${message.id}`} ${String(message.sessionId ?? '').slice(0, 6)} ${note}`.trim(),
          ];
        });
      }
    };
    const pending = new Map();
    const listeners = new Set();
    let next = 0;
    window.stockCdpIn = (text) => {
      const message = JSON.parse(text);
      const call = pending.get(message.id);
      if (call) {
        pending.delete(message.id);
        if (message.error) call.reject(new Error(message.error.message));
        else call.resolve(message.result);
      } else if (message.method) {
        for (const listener of listeners) listener(message);
      }
    };
    Object.defineProperty(globalThis, 'sliccExtension', {
      value: Object.freeze({
        version: '7.10.0',
        fetch: (input, init) => fetch(input, init),
        cdp: Object.freeze({
          send(method, params, sessionId) {
            next += 1;
            const id = next;
            return new Promise((resolve, reject) => {
              pending.set(id, { resolve, reject });
              window.stockCdpOut(JSON.stringify({ id, method, params, sessionId }));
            });
          },
          on(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        }),
      }),
    });
  });
  await boot(seven);
  let runtime = route;
  let driven = browser;
  if (route === 'link') {
    const other = await launch({ tools: false, args: CHROME_ARGS });
    t.after(() => other.close());
    const tabs = await devtools(other);
    driven = await debuggerUrl(tabs.port);
    const runtimes = await linkNode(t, seven, tabs.port);
    assert.ok(runtimes[0], 'a linked browser');
    runtime = runtimes[0];
  }
  const sockets = new Map();
  await seven.expose('stockOut', ({ id, text, closed, recorded }) => {
    if (removal && recorded !== undefined && id === removal.traffic.summary().actor)
      removal.raw = recorded;
    const socket = sockets.get(id);
    if (!socket) return;
    if (closed !== undefined) {
      if (removal) removal.closed.push({ id, at: Date.now(), reason: closed.slice(0, 200) });
      removal?.traffic.lost(id);
      socket.close(1011, closed.slice(0, 120));
    } else if (socket.readyState === 1) {
      sample(id, text, false);
      socket.send(text);
    }
  });
  await seven.evaluate(() => {
    window.stockConnections = new Map();
    const samplers = new Map();
    window.stockOpen = async (id, runtime, enabled) => {
      const tap = window.stockTry?.(() => window.stockStages.open(runtime === 'devtools', enabled));
      const rec = window.stockRemoval;
      if (runtime === 'devtools') rec?.open(id);
      try {
        const caller = { kind: 'device', id: 'stock-clients', name: 'stock-clients' };
        if (window.stockPlacementTickets)
          window.stockTry?.(() => {
            const ticket = {};
            window.stockPlacementTickets.set(caller, ticket);
            window.stockPlacementActors.set(id, ticket);
          });
        const connection = await globalThis.sliccBrowserHook({ runtime, caller });
        connection.onmessage = (text) => {
          if (rec) {
            try {
              rec.delivered(id, JSON.parse(text));
            } catch {
              rec.incomplete();
            }
          }
          if (enabled) window.stockTry?.(() => tap?.publicText(text, false));
          return window.stockOut(JSON.stringify({ id, text, recorded: rec?.report() }));
        };
        connection.onclose = (reason) => {
          rec?.end(id);
          if (enabled) window.stockTry?.(() => tap?.end());
          return window.stockOut(
            JSON.stringify({ id, closed: String(reason ?? ''), recorded: rec?.report() })
          );
        };
        if (enabled) window.stockTry?.(() => samplers.set(id, tap));
        window.stockConnections.set(id, connection);
        return true;
      } catch (error) {
        return String(error?.message ?? error);
      } finally {
        rec?.opened();
        window.stockTry?.(() => window.stockStages.opened(tap));
      }
    };
    window.stockSend = (id, text, role, phase, child) => {
      if (phase === 'before' && window.stockPlacementActors?.has(id))
        window.stockTry?.(() => {
          const m = JSON.parse(text);
          window.stockPlacementActors.get(id).before ??= { id: m.id, session: m.sessionId, child };
        });
      if (phase && window.stockRemoval) {
        try {
          window.stockRemoval.mark(id, JSON.parse(text), phase);
        } catch {
          window.stockRemoval.incomplete();
        }
      }
      window.stockTry?.(() => samplers.get(id)?.publicText(text, true, role));
      window.stockConnections.get(id)?.send(text);
      return true;
    };
    window.stockClose = (id) => {
      window.stockRemoval?.end(id);
      window.stockConnections.get(id)?.close();
      window.stockTry?.(() => samplers.delete(id));
      window.stockConnections.delete(id);
      return true;
    };
    return true;
  });
  const server = createServer((_, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 * 1024 });
  let ids = 0;
  wss.on('connection', (socket, req) => {
    ids += 1;
    const id = ids;
    const at = new URL(req.url, 'http://bridge');
    const asked = at.searchParams.get('runtime') || decodeURIComponent(at.pathname.slice(1));
    sockets.set(id, socket);
    let chain = seven
      .evaluate(
        (id, runtime, enabled) => window.stockOpen(id, runtime, enabled),
        id,
        asked,
        stages.enabled
      )
      .then((opened) => {
        if (opened !== true) socket.close(1011, String(opened).slice(0, 120));
      });
    socket.on('message', (data) => {
      const text = data.toString();
      const phase = sample(id, text, true);
      const role = stages.role;
      chain = chain
        .then(() =>
          phase
            ? seven.evaluate(
                (id, text, role, phase, child) => window.stockSend(id, text, role, phase, child),
                id,
                text,
                role,
                phase,
                phase === 'before' && removal?.preReport
                  ? (removal.traffic.summary().child ?? null)
                  : null
              )
            : seven.evaluate((id, text, role) => window.stockSend(id, text, role), id, text, role)
        )
        .catch(() => {});
    });
    socket.on('close', () => {
      removal?.traffic.lost(id);
      sockets.delete(id);
      chain = chain.then(() => seven.evaluate((id) => window.stockClose(id), id)).catch(() => {});
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of wss.clients) socket.terminate();
    server.close();
  });
  readChrome = () => seven.evaluate(() => window.stockChrome ?? []).catch(() => []);
  const wire = async () => {
    const now = Date.now();
    const [devtools, samples] = await seven
      .evaluate(() => [
        [...window.stockWire.values()],
        window.stockTry?.(() => window.stockStages.report()) ?? [],
      ])
      .catch(() => [[], []]);
    const devtoolsRecent = await seven.evaluate(() => window.stockRecent ?? []).catch(() => []);
    const line = (entry) => `${entry.method} ${entry.sessionId ?? 'browser'} -${now - entry.at} ms`;
    const chrome = await seven.evaluate(() => window.stockChrome ?? []).catch(() => []);
    return {
      chrome,
      closes: observeClose(() => closeSummary(stages.steps, samples)),
      unanswered: [...devtools, ...relayed.values()]
        .filter((entry) => now - entry.at > HELD_MS)
        .map(line),
      recent: [...devtoolsRecent, ...recent]
        .sort((a, b) => a.at - b.at)
        .slice(-60)
        .map(line),
    };
  };
  return {
    endpoint: `ws://127.0.0.1:${server.address().port}/?runtime=${encodeURIComponent(runtime)}`,
    driven,
    wire,
    seven,
    stages,
  };
}

async function playwright(route, endpoint) {
  const run = (name, work) => step(route, 'playwright', name, work);
  current = `${route} playwright`;
  const connected = await run('connect', () => chromium.connectOverCDP(endpoint));
  try {
    const [context] = connected.contexts();
    assert.ok(context, 'the default context');
    assert.ok(
      !context.pages().some((page) => protectedUrl(page.url())),
      'no protected page in the default context'
    );
    const page = await run('newPage', () => context.newPage());
    await run('goto', () => page.goto(`${ORDINARY}/page`));
    await visibility(route, 'playwright', page);
    await run('click', () => page.click('#go'));
    assert.equal(await page.textContent('#out'), 'clicked');
    await run('fill', () => page.fill('#name', 'stock'));
    assert.equal(await page.inputValue('#name'), 'stock');
    assert.equal(await run('evaluate', () => page.evaluate(() => 6 * 7)), 42);
    await dialogs(run, page);
    assert.ok((await run('screenshot', () => page.screenshot())).length > 100);
    const cookies = await run('cookies', () => context.cookies(ORDINARY));
    assert.ok(cookies.some((cookie) => cookie.name === 'stock'));
    const all = await run('all cookies', () => context.cookies());
    assert.ok(all.some((cookie) => cookie.name === 'stock'));
    assert.deepEqual(vaultCookie(all), [], 'no vault cookie reaches the client');
    const [popup] = await run('popup', () =>
      Promise.all([page.waitForEvent('popup'), page.click('#open')])
    );
    await run('popup load', () => popup.waitForLoadState());
    assert.equal(await popup.title(), 'popup');
    await run('iframe', () => page.goto(`${ORDINARY}/framed`));
    const frame = await run('iframe frame', async (signal) => {
      while (!signal.aborted) {
        const found = page.frames().find((item) => item.url().startsWith(FRAME));
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    });
    assert.equal(await run('iframe read', () => frame.textContent('#inner')), 'inner');
    for (const acceptDownloads of [undefined, true, false]) {
      const other = await run(`newContext acceptDownloads:${acceptDownloads}`, () =>
        acceptDownloads === undefined
          ? connected.newContext()
          : connected.newContext({ acceptDownloads })
      );
      try {
        const second = await run('newContext newPage', () => other.newPage());
        await run('newContext goto', () => second.goto(`${ORDINARY}/page`));
        assert.equal(await second.title(), 'page');
        if (acceptDownloads === undefined) {
          assert.deepEqual(
            await run('default viewport', () => second.evaluate(() => [innerWidth, innerHeight])),
            [1280, 720]
          );
          await run('grantPermissions', () =>
            other.grantPermissions(['geolocation'], { origin: PERMISSION_ORIGIN })
          );
          await run('clearPermissions', () => other.clearPermissions());
        }
      } finally {
        await run('newContext close', () => other.close());
      }
    }
    for (const url of [SEVEN, VAULT])
      await assert.rejects(
        run(`goto ${url}`, () => page.goto(url)),
        OUT_OF_REACH,
        `Playwright reaches ${url}`
      );
    assert.ok(!protectedUrl(page.url()), `the page stays off the protected origins: ${page.url()}`);
    const late = await run('newPage for group 2', () => context.newPage());
    await assert.rejects(late.addInitScript('window.stockInit = 1'), SCRIPTS);
    await assert.rejects(
      late.exposeFunction('stockExposed', () => 1),
      SCRIPTS
    );
    await assert.rejects(
      late.route('**/*', (route) => route.continue()),
      SETTINGS
    );
    for (const open of [page, popup, late]) await run(`close ${open.url()}`, () => open.close());
  } finally {
    await connected.close();
  }
}

async function dialogs(run, page) {
  const seen = [];
  const answer = (dialog) => {
    seen.push(`${dialog.type()} ${dialog.message()}`);
    void dialog.accept(dialog.type() === 'prompt' ? 'stock' : undefined);
  };
  page.on('dialog', answer);
  try {
    assert.equal(await run('confirm', () => page.evaluate(() => confirm('sure?'))), true);
    assert.equal(await run('prompt', () => page.evaluate(() => prompt('name?'))), 'stock');
  } finally {
    page.off('dialog', answer);
  }
  assert.deepEqual(seen, ['confirm sure?', 'prompt name?']);
}

async function visibility(route, client, page) {
  const seen = await page
    .evaluate(() => [document.visibilityState, document.hasFocus()])
    .catch((error) => String(error.message ?? error));
  process.stdout.write(`STOCK-VISIBILITY ${route} ${client} ${JSON.stringify(seen)}\n`);
}

async function puppeteerFlow(route, endpoint, stages) {
  const run = (name, work) => step(route, 'puppeteer', name, work);
  current = `${route} puppeteer`;
  const connected = await run('connect', () =>
    puppeteer.connect({ browserWSEndpoint: endpoint, protocolTimeout: STEP_MS })
  );
  try {
    assert.ok(
      !(await connected.pages()).some((page) => protectedUrl(page.url())),
      'no protected page listed'
    );
    const other = await run('new context for permissions', () => connected.createBrowserContext());
    try {
      await run('overridePermissions', () =>
        other.overridePermissions(PERMISSION_ORIGIN, ['geolocation'])
      );
      await run('setPermission', () =>
        other.setPermission(PERMISSION_ORIGIN, {
          permission: { name: 'geolocation' },
          state: 'granted',
        })
      );
      await run('clearPermissionOverrides', () => other.clearPermissionOverrides());
    } finally {
      await run('close permission context', () => other.close());
    }
    const page = await run('newPage', () => connected.newPage());
    await run('goto', () => page.goto(`${ORDINARY}/page`));
    await visibility(route, 'puppeteer', page);
    await run('click', () => page.click('#go'));
    assert.equal(await page.$eval('#out', (node) => node.textContent), 'clicked');
    await run('type', () => page.type('#name', 'stock'));
    assert.equal(await page.$eval('#name', (node) => node.value), 'stock');
    assert.equal(await run('evaluate', () => page.evaluate(() => 6 * 7)), 42);
    await dialogs(run, page);
    assert.ok((await run('screenshot', () => page.screenshot())).length > 100);
    const cookies = await run('cookies', () => page.cookies());
    assert.ok(cookies.some((cookie) => cookie.name === 'stock'));
    const all = await run('all cookies', () => connected.cookies());
    assert.ok(all.some((cookie) => cookie.name === 'stock'));
    assert.deepEqual(vaultCookie(all), [], 'no vault cookie reaches the client');
    const [popup] = await run('popup', () =>
      Promise.all([new Promise((resolve) => page.once('popup', resolve)), page.click('#open')])
    );
    await run('popup load', () => popup.waitForFunction(() => document.readyState === 'complete'));
    assert.equal(await popup.title(), 'popup');
    const inner = SAME_SITE_IFRAMES_ONLY.has(route) ? `${ORDINARY}/inner` : `${FRAME}/inner`;
    await run('iframe', () =>
      page.goto(`${ORDINARY}/${SAME_SITE_IFRAMES_ONLY.has(route) ? 'framed-same' : 'framed'}`)
    );
    const frame = await run('iframe frame', async (signal) => {
      while (!signal.aborted) {
        const found = page.frames().find((item) => item.url().startsWith(inner));
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    });
    assert.equal(
      await run('iframe read', () => frame.$eval('#inner', (node) => node.textContent)),
      'inner'
    );
    for (const url of [SEVEN, VAULT])
      await assert.rejects(
        run(`goto ${url}`, () => page.goto(url)),
        OUT_OF_REACH,
        `Puppeteer reaches ${url}`
      );
    assert.ok(!protectedUrl(page.url()), `the page stays off the protected origins: ${page.url()}`);
    const late = await run('newPage for group 2', () => connected.newPage());
    await assert.rejects(late.evaluateOnNewDocument('window.stockInit = 1'), SCRIPTS);
    await assert.rejects(
      late.exposeFunction('stockExposed', () => 1),
      SCRIPTS
    );
    await assert.rejects(late.setRequestInterception(true), SETTINGS);
    for (const [role, open] of [
      ['page', page],
      ['popup', popup],
      ['late', late],
    ]) {
      const step = observeClose(() => {
        if (!stages.enabled) return;
        const record = { role, complete: false };
        stages.steps.push(record);
        stages.role = role;
        return record;
      });
      try {
        await run(`close ${open.url()}`, () => open.close());
        observeClose(() => {
          if (step) step.complete = true;
        });
      } finally {
        observeClose(() => {
          stages.role = null;
        });
      }
    }
  } finally {
    await connected.disconnect();
  }
}

for (const route of ['devtools', 'extension', 'link'])
  test(`stock Playwright and Puppeteer drive an ordinary page through the guard on the ${route} route, and stay out of seven and the vault`, {
    timeout: 10 * 60 * 1000,
    skip:
      route === 'link' && !cliAtLeast(SLICC_VERSION, STOCK_CLI_MIN)
        ? `the link route needs @ai-ecoverse/slicc ${STOCK_CLI_MIN} or later (pinned ${SLICC_VERSION})`
        : false,
  }, async (t) => {
    const opened = await bridge(t, route);
    await vaultOpen(t, opened.driven, route);
    const endpoint = opened.endpoint;
    t.after(() => {
      const unanswered = [...pending.values()].map(
        (asked) => `${asked.by} unanswered ${asked.method}: ${Date.now() - asked.at} ms`
      );
      pending.clear();
      console.log(`STOCK-HOLDS ${route} ${JSON.stringify(holds.splice(0))}`);
      console.log(
        `STOCK-ANSWERS ${route} ${JSON.stringify([...answers.splice(0), ...unanswered])}`
      );
    });
    await t.test('Playwright', () => playwright(route, endpoint));
    opened.stages.enabled = route === 'devtools' || route === 'link';
    await t.test('Puppeteer', () => puppeteerFlow(route, endpoint, opened.stages));
    const wired = await opened.wire();
    if (opened.stages.enabled)
      observeClose(() =>
        console.log('STOCK-CLOSE-SAMPLE ' + route + ' ' + JSON.stringify(wired.closes ?? []))
      );
    for (const [name, lines] of chromeShots)
      console.log(`STOCK-CHROME ${route} at ${name}\n${lines.join('\n')}`);
    chromeShots.clear();
    console.log(`STOCK-WIRE ${route} ${JSON.stringify({ unanswered: wired.unanswered })}`);
    for (const [method, lines] of snapshots)
      console.log(`STOCK-TRAFFIC ${route} before ${method}\n${lines.join('\n')}`);
    snapshots.clear();
  });

async function rawClient(t, endpoint, follow = false) {
  const socket = new WebSocket(endpoint, { maxPayload: 256 * 1024 * 1024 });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  t.after(() => socket.close());
  const received = [];
  const waiting = new Map();
  let next = 0;
  socket.on('message', (data) => {
    const message = JSON.parse(data.toString());
    received.push(message);
    const done = waiting.get(message.id);
    if (done) {
      waiting.delete(message.id);
      done(message);
    }
    if (!follow || message.method !== 'Target.attachedToTarget') return;
    const session = message.params.sessionId;
    void send(
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{}] },
      session
    ).then(() => send('Runtime.runIfWaitingForDebugger', {}, session));
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve) => {
      next += 1;
      const id = next;
      const timer = setTimeout(() => {
        waiting.delete(id);
        resolve({ error: { message: `${method}: no answer in ${STEP_MS} ms` } });
      }, STEP_MS);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const leaked = (...values) => values.filter((value) => JSON.stringify(received).includes(value));
  const attachments = () =>
    received.filter((message) => message.method === 'Target.attachedToTarget');
  const attachedAt = (type, url) =>
    until(`${type} attachment at ${url}`, () =>
      attachments().find(
        (message) =>
          message.params.targetInfo.type === type && message.params.targetInfo.url.startsWith(url)
      )
    );
  return { send, received, leaked, attachments, attachedAt };
}

async function readableChild(client, child, origin) {
  const listing = await client.send('Target.getTargets', {});
  assert.equal(listing.error, undefined);
  const listed = listing.result.targetInfos.find((item) => item.targetId === child.targetId);
  assert.equal(listed?.type, 'iframe');
  assert.equal(listed.url, child.url);
  assert.ok(
    !listing.result.targetInfos.some((item) => item.targetId === child.parentId),
    'the protected embedding page is not listed'
  );
  const info = await client.send('Target.getTargetInfo', { targetId: child.targetId });
  assert.equal(info.error, undefined);
  assert.equal(info.result.targetInfo.targetId, child.targetId);
  assert.equal(info.result.targetInfo.url, child.url);
  const attached = await client.send('Target.attachToTarget', {
    targetId: child.targetId,
    flatten: true,
  });
  assert.equal(attached.error, undefined);
  const session = attached.result.sessionId;
  assert.ok(typeof session === 'string' && session.length, 'the client received an iframe session');
  const read = await client.send(
    'Runtime.evaluate',
    { expression: '[location.href, self.origin]', returnByValue: true },
    session
  );
  assert.equal(read.error, undefined);
  assert.deepEqual(
    read.result.result.value,
    [child.url, origin],
    'the session reads the ordinary child document'
  );
  await eventually(() => {
    const notices = client.received.filter(
      ({ method, params }) =>
        (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged') &&
        params?.targetInfo?.targetId === child.targetId
    );
    assert.ok(
      notices.every(({ params }) => params.targetInfo.url),
      'discovery withheld the provisional child ID'
    );
    assert.ok(
      notices.some(({ params }) => params.targetInfo.url === child.url),
      `expected ordinary iframe discovery; saw ${notices.length} matching target notices without its address`
    );
  });
  const targetId = child.parentId;
  for (const method of ['Target.getTargetInfo', 'Target.attachToTarget']) {
    const reply = await client.send(
      method,
      method === 'Target.attachToTarget' ? { targetId, flatten: true } : { targetId }
    );
    assert.match(reply.error?.message ?? '', /^slicc: refused:/, `${method} on the protected page`);
    assert.equal(reply.result, undefined);
  }
}

test('a raw devtools client can read an ordinary cross-site iframe and an opaque srcdoc, but not their protected embedding pages', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const opened = await bridge(t, 'devtools');
  const client = await rawClient(t, opened.endpoint);
  assert.equal(
    (await client.send('Target.setDiscoverTargets', { discover: true })).error,
    undefined
  );
  const plain = await unguarded(opened.driven);
  t.after(() => plain.close());
  const frames = async (match) =>
    (await plain.send('Target.getTargets', {})).targetInfos.find(
      (info) => info.type === 'iframe' && match(info)
    );

  await t.test('an ordinary cross-site frame nested in a vault page', async (subtest) => {
    const { targetId } = await plain.send('Target.createTarget', {
      url: `${VAULT_ORIGIN}/vault-nest`,
      background: true,
    });
    subtest.after(() => plain.send('Target.closeTarget', { targetId }).catch(() => {}));
    await until('the nested frame loading', () => hits.has('frame.test/inner?n=nested-in-vault'));
    const nested = await until('the nested frame as its own target', () =>
      frames((info) => info.url.startsWith(`${FRAME}/inner?n=nested-in-vault`))
    );
    console.log(
      `STOCK-FRAME nested: ${JSON.stringify({ url: nested.url, parentId: nested.parentId, vault: targetId })}`
    );
    assert.equal(nested.parentId, targetId, 'the ordinary iframe belongs to this vault page');
    await readableChild(client, nested, new URL(nested.url).origin);
    assert.deepEqual(client.leaked('vault-nest', 'vault.sliccy.ai'), []);
  });

  await t.test("a sandboxed srcdoc frame in seven's page, the shape of a sprinkle", async () => {
    const before = new Set(
      (await plain.send('Target.getTargets', {})).targetInfos.map((info) => info.targetId)
    );
    await opened.seven.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts allow-forms');
      frame.srcdoc = '<p>ordinary sandbox</p>';
      document.body.appendChild(frame);
      return true;
    });
    const sprinkle = await until('the sprinkle frame as its own target', () =>
      frames((info) => !before.has(info.targetId) && info.url === 'about:srcdoc')
    );
    console.log(
      `STOCK-SPRINKLE own iframe target: yes ${JSON.stringify({ url: sprinkle.url, parentId: sprinkle.parentId })}`
    );
    const host = await plain.send('Target.getTargetInfo', { targetId: sprinkle.parentId });
    assert.equal(host.targetInfo?.type, 'page');
    assert.equal(new URL(host.targetInfo.url).origin, new URL(SEVEN).origin);
    await readableChild(client, sprinkle, 'null');
  });
});

const settled = () => new Promise((resolve) => setTimeout(resolve, 3000));

test("a raw client with Puppeteer's auto-attach reads a cross-site iframe through the guard on the devtools route, and gets no session or URL of a protected iframe or of an iframe that moves into one", {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const opened = await bridge(t, 'devtools');
  const client = await rawClient(t, opened.endpoint, true);
  const tabs = await client.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
    filter: [{ type: 'page', exclude: true }, {}],
  });
  assert.equal(tabs.error, undefined);
  const open = async (path) => {
    const created = await client.send('Target.createTarget', { url: `${ORDINARY}${path}` });
    assert.equal(created.error, undefined, `createTarget ${path}`);
    const { targetId } = created.result;
    const page = await until(`a page attachment for ${path}`, () =>
      client
        .attachments()
        .find(
          (message) =>
            message.params.targetInfo.type === 'page' &&
            message.params.targetInfo.targetId === targetId
        )
    );
    const session = page.params.sessionId;
    let ready = false;
    await until(`${path} loaded`, () => {
      void client
        .send(
          'Runtime.evaluate',
          { expression: 'document.readyState', returnByValue: true },
          session
        )
        .then((answer) => {
          ready ||= answer.result?.result?.value === 'complete';
        });
      return ready;
    });
    return session;
  };
  const evaluate = (expression, session) =>
    client.send('Runtime.evaluate', { expression, returnByValue: true }, session);
  const read = async (session) =>
    (await evaluate("document.querySelector('#inner')?.textContent", session)).result?.result
      ?.value;
  const frameIn = (session, src) =>
    evaluate(
      `void document.body.appendChild(Object.assign(document.createElement('iframe'), { id: 'frame', src: ${JSON.stringify(src)} }))`,
      session
    );
  const loaded = async (name, hit) => {
    const started = Date.now();
    while (!hits.has(hit) && Date.now() - started < 10000)
      await new Promise((resolve) => setTimeout(resolve, 100));
    console.log(`STOCK-IFRAME ${name}: ${hits.has(hit) ? 'loaded' : 'never requested'}`);
  };

  await t.test('an ordinary cross-site iframe is attached and readable', async () => {
    await open('/framed');
    const frame = await client.attachedAt('iframe', `${FRAME}/inner`);
    assert.equal(await read(frame.params.sessionId), 'inner');
  });

  await t.test('a protected cross-site iframe inside an ordinary page', async () => {
    const page = await open('/inner?n=protected-host');
    assert.equal((await frameIn(page, `${VAULT_ORIGIN}/vault-frame?n=direct`)).error, undefined);
    await loaded('protected', 'vault.sliccy.ai/vault-frame?n=direct');
    await settled();
    assert.equal((await client.send('Target.getTargets', {})).error, undefined);
    assert.deepEqual(client.leaked('vault-frame', 'vault.sliccy.ai', 'vault-secret'), []);
  });

  await t.test(
    'an ordinary iframe that navigates into a protected origin after it was shown',
    async () => {
      const page = await open('/inner?n=mover-host');
      assert.equal((await frameIn(page, `${FRAME}/inner?n=mover`)).error, undefined);
      const frame = await client.attachedAt('iframe', `${FRAME}/inner?n=mover`);
      const session = frame.params.sessionId;
      assert.equal(await read(session), 'inner');
      await evaluate(
        `void (document.querySelector('#frame').src = ${JSON.stringify(`${VAULT_ORIGIN}/vault-frame?n=moved`)})`,
        page
      );
      await loaded('moved', 'vault.sliccy.ai/vault-frame?n=moved');
      await settled();
      const after = await evaluate('location.href + document.documentElement.outerHTML', session);
      const detached = client.received.some(
        (message) =>
          message.method === 'Target.detachedFromTarget' && message.params?.sessionId === session
      );
      console.log(
        `STOCK-IFRAME moved: detached ${detached}, answer ${JSON.stringify(after).slice(0, 200)}`
      );
      assert.deepEqual(client.leaked('n=moved', 'vault.sliccy.ai', 'vault-secret'), []);
    }
  );
});

for (const route of ['devtools', 'extension', 'link']) {
  for (const client of ['Playwright', 'Puppeteer']) {
    test(`stock ${client} captures the unchanged ordinary parent after cross-site iframe removal on the ${route} route`, {
      timeout: 10 * 60 * 1000,
      skip:
        route === 'link' && !cliAtLeast(SLICC_VERSION, STOCK_CLI_MIN)
          ? `the link route needs @ai-ecoverse/slicc ${STOCK_CLI_MIN} or later (pinned ${SLICC_VERSION})`
          : false,
    }, async (t) => {
      const label = client.toLowerCase() + '-' + route + '-removal',
        url = ORDINARY + '/stock-removal?case=' + label,
        inner = FRAME + '/inner?case=' + label;
      const removal = { url, inner, traffic: removalTraffic(url), tail: [], closed: [], stages: [] };
      const progress = removalProgress(
        (e) =>
          e instanceof
          (client === 'Playwright' ? playwrightErrors.TimeoutError : PuppeteerTimeoutError)
      );
      const bounded = (name, work) => step(route, client, name, work, false);
      const run = (name, work) =>
        progress.at(name, () => {
          removal.stages.push([name, Date.now()]);
          const result = bounded(name, work);
          if (name !== 'before removal screenshot' || !removal.preReport) return result;
          return result.catch((error) => {
            const kind = progress.kind(error);
            if (kind === 'client timeout' || kind === 'fixture deadline')
              removal.beforeTimeout = { kind, at: Date.now() };
            throw error;
          });
        });
      let browser,
        page,
        workflow = 'not reached';
      const errors = [],
        cleanupFailures = [];
      try {
        const opened = await progress.at('bridge setup', () => bridge(t, route, removal));
        await progress.at('security setup', () => vaultOpen(t, opened.driven, label));
        if (client === 'Playwright') {
          browser = await run('connect', () => chromium.connectOverCDP(opened.endpoint));
          const [context] = browser.contexts();
          assert.ok(context, 'the default context');
          page = await run('create removal page', () => context.newPage());
        } else {
          browser = await run('connect', () =>
            puppeteer.connect({ browserWSEndpoint: opened.endpoint, protocolTimeout: STEP_MS })
          );
          page = await run('create removal page', () => browser.newPage());
        }
        workflow = 'started, not completed';
        await removalWorkflow(page, run, url, inner, removal.traffic, progress);
        workflow = 'same-document post-removal image returned';
      } catch (error) {
        progress.fail(error);
        errors.push(error);
      } finally {
        removal.traffic.end();
        if (page)
          try {
            await bounded('close removal page', () => page.close());
          } catch (error) {
            cleanupFailures.push({ stage: 'close removal page', kind: progress.kind(error) });
            errors.push(error);
          }
        if (browser)
          try {
            await bounded('disconnect removal client', () =>
              client === 'Playwright' ? browser.close() : browser.disconnect()
            );
          } catch (error) {
            cleanupFailures.push({
              stage: 'disconnect removal client',
              kind: progress.kind(error),
            });
            errors.push(error);
          }
        const pub = removal.traffic.summary();
        if (removal.disconnects) {
          const disconnects = await bounded('read disconnects', removal.disconnects).catch(
            (e) => String(e?.message ?? e).slice(0, 120)
          );
          const t0 = removal.stages[0]?.[1] ?? 0;
          console.log(
            'STOCK-PROBE ' +
              label +
              ' ' +
              JSON.stringify({
                actor: pub.actor,
                stages: removal.stages.map(([n, at]) => [n, at - t0]),
                closed: removal.closed.map((c) => ({ ...c, at: c.at - t0 })),
                disconnects: Array.isArray(disconnects)
                  ? disconnects.map((d) => ({ ...d, at: d.at - t0 }))
                  : disconnects,
                tail: removal.tail.map(([at, ...rest]) => [at - t0, ...rest]),
              })
          );
        }
        if (removal.preReport) {
          const flags = await bounded('read pre-capture flags', removal.preReport).catch(
            () => null
          );
          console.log('STOCK-PRE-CAPTURE ' + label + ' ' + JSON.stringify(flags));
        }
        console.log(
          'STOCK-REMOVAL ' +
            label +
            ' ' +
            JSON.stringify({
              ...removalResult(
                workflow,
                pub,
                removal.incomplete || pub.postGap || pub.otherPost ? null : removal.raw
              ),
              ...progress.report(pub, removal.incomplete),
              cleanupFailures,
            })
        );
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, 'stock removal workflow and cleanup');
    });
  }
}
