import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { boot } from '../bios.mjs';
import { devtools, launch } from '../chrome.mjs';

const site = createServer((req, res) => {
  const url = new URL(req.url, 'http://first.test');
  const host = url.searchParams.has('cross') ? 'second.test' : 'first.test';
  const next = `http://${host}:${site.address().port}/next${url.search}`;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(
    `<!doctype html><title>Ordinary</title><a style="position:fixed;inset:0" href="${next.replaceAll('&', '&amp;')}">Next</a>`
  );
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const chrome = await launch({
  tools: false,
  args: [
    '--remote-allow-origins=*',
    '--host-resolver-rules=MAP first.test 127.0.0.1,MAP second.test 127.0.0.1',
  ],
});
after(async () => {
  await chrome.close();
  await new Promise((resolve) => site.close(resolve));
});

async function openClient(page, seed) {
  const { browser } = await devtools(chrome);
  await page.evaluate(async (browser) => {
    const { devtoolsConnection } = await import(new URL('cdp.js', location.href).href);
    const { guardProtected } = await import(new URL('guard.js', location.href).href);
    const connection = guardProtected(
      await devtoolsConnection(browser),
      location.origin,
      new Map(),
      { kind: 'devtools' }
    );
    const pending = new Map();
    let id = 0;
    connection.onmessage = (text) => {
      const msg = JSON.parse(text);
      pending.get(msg.id)?.(msg);
    };
    window.measureCommand = (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const cmd = { id: ++id, method, params, sessionId };
        const timer = setTimeout(() => {
          pending.delete(cmd.id);
          reject(new Error(`no ${method} reply in 8000ms`));
        }, 8000);
        pending.set(cmd.id, (msg) => {
          pending.delete(cmd.id);
          clearTimeout(timer);
          resolve(msg);
        });
        connection.send(JSON.stringify(cmd));
      });
  }, browser);
  const target = await page.within(
    15000,
    async (url) => {
      const { result } = await window.measureCommand('Target.getTargets');
      return result?.targetInfos.find((t) => t.type === 'page' && t.url === url)?.targetId;
    },
    seed
  );
  const session = await page.evaluate(async (targetId) => {
    const { result, error } = await window.measureCommand('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    if (!result?.sessionId) throw new Error(error?.message ?? 'no session');
    return result.sessionId;
  }, target);
  for (const method of ['Page.enable', 'Runtime.enable']) {
    const reply = await page.evaluate(
      (method, session) => window.measureCommand(method, {}, session),
      method,
      session
    );
    assert.equal(reply.error, undefined, method);
  }
  return session;
}

const select = {
  expression: '({url:location.href, generation:performance.timeOrigin})',
  returnByValue: true,
};
const mouse = (type) => ({ type, button: 'left', clickCount: 1, x: 12, y: 12 });

async function trial({ page, tab, session, from, to, mode }) {
  if (mode === 'history') await tab.goto(to);
  await tab.goto(from);
  const old = await page.within(
    15000,
    async (session, select, url) => {
      const { result, error } = await window.measureCommand('Runtime.evaluate', select, session);
      const doc = result?.result?.value;
      if (doc?.url !== url)
        throw new Error(error?.message ?? `expected source document, saw ${doc?.url}`);
      return doc.generation;
    },
    session,
    select,
    from
  );
  let method, params;
  if (mode === 'navigate') {
    method = 'Page.navigate';
    params = { url: to };
  }
  if (mode === 'reload') {
    method = 'Page.reload';
    params = {};
  }
  if (mode === 'link') {
    const down = await page.evaluate(
      (p, s) => window.measureCommand('Input.dispatchMouseEvent', p, s),
      mouse('mousePressed'),
      session
    );
    assert.equal(down.error, undefined);
    method = 'Input.dispatchMouseEvent';
    params = mouse('mouseReleased');
  }
  if (mode === 'history') {
    const { result } = await page.evaluate(
      (s) => window.measureCommand('Page.getNavigationHistory', {}, s),
      session
    );
    const previous = result.entries[result.currentIndex - 1];
    assert.equal(previous.url, to);
    method = 'Page.navigateToHistoryEntry';
    params = { entryId: previous.id };
  }
  const reply = await page.evaluate(
    async (method, params, session, select) => {
      const trigger = await window.measureCommand(method, params, session);
      if (trigger.error || trigger.result?.errorText)
        throw new Error(`${method}: ${trigger.error?.message ?? trigger.result.errorText}`);
      return window.measureCommand('Runtime.evaluate', select, session);
    },
    method,
    params,
    session,
    select
  );
  await tab.within(
    15000,
    (url, previous) => {
      if (
        location.href !== url ||
        performance.timeOrigin === previous ||
        document.readyState !== 'complete'
      )
        throw new Error(
          `waiting for destination; saw ${location.href}, ${performance.timeOrigin}, ${document.readyState}`
        );
      return true;
    },
    to,
    old
  );
  if (reply.error) return `CDP ${reply.error.code}: ${reply.error.message}`;
  assert.equal(reply.result?.exceptionDetails, undefined);
  const current = reply.result.result.value;
  if (current.url === from && current.generation === old) return 'source';
  return current.url === to ? 'destination' : 'other document';
}

test('a plain direct client reads an ordinary document immediately after a navigation command', async (t) => {
  const page = await chrome.page(t);
  await boot(page, undefined, { tools: false });
  const tab = await page.tab();
  const port = site.address().port;
  const origin = `http://first.test:${port}`;
  const seed = `${origin}/seed`;
  await tab.goto(seed);
  const session = await openClient(page, seed);
  const { product } = await chrome.cdp.send('Browser.getVersion');
  t.diagnostic(`ORDINARY-CDP build ${process.env.SUBJECT} ${process.env.SUBJECT_REF} ${product}`);
  for (const mode of ['navigate', 'reload', 'link', 'history']) {
    for (const cross of mode === 'reload' ? [false] : [false, true]) {
      const outcomes = new Map();
      for (let i = 0; i < 10; i++) {
        const query = `?trial=${mode}-${i}${cross ? '&cross' : ''}`;
        const from = `${origin}/start${query}`;
        const destination = cross ? `http://second.test:${port}` : origin;
        const to = mode === 'reload' ? from : `${destination}/next${query}`;
        const outcome = await trial({ page, tab, session, from, to, mode });
        outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
      }
      t.diagnostic(
        `ORDINARY-CDP ${mode} ${cross ? 'cross-site' : 'same-origin'} ${JSON.stringify(Object.fromEntries(outcomes))}`
      );
    }
  }
});
