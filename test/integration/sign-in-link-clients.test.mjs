import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import puppeteer from 'puppeteer-core';
import { WebSocketServer } from 'ws';
import { boot } from './bios.mjs';
import {
  browserUrl,
  chrome,
  debugSignIn,
  diagnose,
  guarded,
  listed,
  ORDINARY,
  ORDINARY_ORIGIN,
  onRoute,
  sevenOverLink,
  unreachable,
  waitFor,
} from './sign-in-link-fixture.mjs';

async function sevenOnDevtools(t) {
  const page = await chrome.page(t);
  await page.init(debugSignIn);
  await page.init(
    `() => Object.defineProperty(globalThis, 'crestDevTools', { configurable: true, value: Object.freeze({ webSocketDebuggerUrl: ${JSON.stringify(browserUrl)} }) })`
  );
  await boot(page, undefined, { tools: false });
  return page;
}

async function heldTab(t, page) {
  const marker = `g5${Math.random().toString(36).slice(2)}`;
  const before = new Set((await listed()).map((tab) => tab.id));
  const held = await page.evaluate(async (marker) => {
    window.heldTab = window.open(
      `about:blank#slicc-sign-in-${marker}`,
      'slicc-mcp-oauth',
      'popup,width=520,height=720'
    );
    const channel = new BroadcastChannel('slicc-held');
    const answer = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('no answer in 8 s'), 8000);
      channel.onmessage = ({ data }) => {
        if (data?.marker !== marker || data.type === 'hold') return;
        clearTimeout(timer);
        resolve(data.type);
      };
      channel.postMessage({ type: 'hold', marker });
    });
    channel.close();
    return answer;
  }, marker);
  if (held !== 'held') assert.fail(`the hold answered ${held}, not held: ${await diagnose(page)}`);
  const url = `${ORDINARY_ORIGIN}/held-${marker}`;
  await page.evaluate((url) => {
    window.heldTab.location.href = url;
  }, url);
  const targetId = await waitFor(
    'the held tab on an ordinary page',
    async () => (await listed()).find((tab) => !before.has(tab.id) && tab.url === url)?.id
  );
  t.after(() => chrome.cdp.send('Target.closeTarget', { targetId }).catch(() => {}));
  return { targetId, url };
}

async function bridge(t, page) {
  const sockets = new Map();
  await page.expose('bridgeOut', ({ id, text, closed }) => {
    const socket = sockets.get(id);
    if (!socket) return;
    if (closed !== undefined) socket.close(1011, closed.slice(0, 120));
    else if (socket.readyState === 1) socket.send(text);
  });
  await page.evaluate(() => {
    window.bridged = new Map();
    window.bridgeOpen = async (id) => {
      try {
        const connection = await globalThis.sliccBrowserHook({
          caller: { kind: 'device', id: 'puppeteer', name: 'puppeteer' },
        });
        connection.onmessage = (text) => window.bridgeOut(JSON.stringify({ id, text }));
        connection.onclose = (reason) =>
          window.bridgeOut(JSON.stringify({ id, closed: String(reason ?? '') }));
        window.bridged.set(id, connection);
        return true;
      } catch (error) {
        return String(error?.message ?? error);
      }
    };
    window.bridgeSend = (id, text) => {
      window.bridged.get(id)?.send(text);
      return true;
    };
    window.bridgeClose = (id) => {
      window.bridged.get(id)?.close();
      window.bridged.delete(id);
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
  wss.on('connection', (socket) => {
    ids += 1;
    const id = ids;
    sockets.set(id, socket);
    let chain = page
      .evaluate((id) => window.bridgeOpen(id), id)
      .then((opened) => {
        if (opened !== true) socket.close(1011, String(opened).slice(0, 120));
      });
    socket.on('message', (data) => {
      const text = data.toString();
      chain = chain
        .then(() => page.evaluate((id, text) => window.bridgeSend(id, text), id, text))
        .catch(() => {});
    });
    socket.on('close', () => {
      sockets.delete(id);
      chain = chain.then(() => page.evaluate((id) => window.bridgeClose(id), id)).catch(() => {});
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of wss.clients) socket.terminate();
    server.close();
  });
  return `ws://127.0.0.1:${server.address().port}/devtools/browser/bridge`;
}

const bounded = (promise, ms, what) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};

for (const [route, open] of [
  ['link', sevenOverLink],
  ['devtools', sevenOnDevtools],
])
  test(`on the ${route} route, stock Puppeteer connects while a held sign-in tab is open, and never sees it`, {
    timeout: 5 * 60 * 1000,
  }, async (t) => {
    const page = await open(t);
    const held = await heldTab(t, page);
    const agent = await guarded(page, `held-${route}`);
    t.after(() => agent.close().catch(() => {}));
    await onRoute(agent, route);
    await unreachable(agent, { 'the held tab on an ordinary page': held.targetId }, page);
    const endpoint = await bridge(t, page);
    const driven = await bounded(
      puppeteer.connect({ browserWSEndpoint: endpoint, protocolTimeout: 30000 }),
      30000,
      `puppeteer.connect beside a held tab on the ${route} route`
    );
    try {
      const targets = driven.targets().map((target) => target.url());
      assert.ok(
        !targets.includes(held.url),
        `Puppeteer lists the held tab: ${JSON.stringify(targets)}`
      );
      const pages = await bounded(driven.pages(), 30000, 'pages()');
      assert.ok(!pages.some((one) => one.url() === held.url), 'Puppeteer pages() has the held tab');
      const fresh = await bounded(driven.newPage(), 30000, 'newPage()');
      await bounded(fresh.goto(ORDINARY), 30000, 'goto');
      assert.equal(await fresh.title(), 'plain /page');
      await fresh.close();
    } finally {
      await bounded(driven.disconnect(), 10000, 'disconnect').catch(() => {});
    }
  });
