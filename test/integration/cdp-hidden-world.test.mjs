import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ready } from './bios.mjs';
import { devtools as boundPort, debuggerUrl, launch } from './chrome.mjs';
import { extensionOver } from './fake-extension.mjs';
import { linkNode } from './linked-node.mjs';

test('a browser extension’s hidden world stays out of reach through the guard on a browser-level socket: a world named like it, its id and a binding into it are refused as an extension’s, and its mark is never readable', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const worlds = await launch({
    extensions: [fileURLToPath(new URL('./fixtures/injected-frame', import.meta.url))],
  });
  const { port: debugging } = await boundPort(worlds);
  t.after(() => worlds.close());
  const overSocket = extensionOver(await debuggerUrl(debugging));
  worlds.overrides.set('/marked.html', '<!doctype html><title>marked</title><h1>Ordinary</h1>');
  const url = new URL('/marked.html', worlds.url);
  url.hostname = 'localhost';
  const { targetId } = await worlds.cdp.send('Target.createTarget', { url: url.href });
  t.after(() => worlds.cdp.send('Target.closeTarget', { targetId }).catch(() => {}));
  const { sessionId: watching } = await worlds.cdp.send('Target.attachToTarget', {
    targetId,
    flatten: true,
  });
  const contexts = [];
  const off = worlds.cdp.on((event) => {
    if (event.sessionId === watching && event.method === 'Runtime.executionContextCreated')
      contexts.push(event.params.context);
  });
  t.after(off);
  await worlds.cdp.send('Runtime.enable', {}, watching);
  const deadline = Date.now() + 15000;
  let hidden;
  while (
    !(hidden = contexts.find(
      (context) =>
        context.auxData?.type === 'isolated' &&
        context.origin.startsWith('chrome-extension://') &&
        context.origin !== `chrome-extension://${worlds.extension?.id}`
    ))
  ) {
    if (Date.now() > deadline)
      throw new Error(`no extension world on the page: ${JSON.stringify(contexts)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const MARK =
    'typeof chrome === "object" && Boolean(chrome.runtime && chrome.runtime.id) && document.documentElement.dataset.extensionFixture === chrome.runtime.id';
  const control = await worlds.cdp.send(
    'Runtime.evaluate',
    { contextId: hidden.id, expression: MARK, returnByValue: true },
    watching
  );
  assert.equal(control.result?.value, true, 'the observer reads the mark in the extension world');
  const page = await worlds.page(t);
  const socket = await overSocket(page);
  t.after(() => socket.close?.());
  await page.goto('/');
  await ready(page);
  const results = await page.evaluate(
    async ({ targetId, hidden, MARK }) => {
      const { guardProtected } = await import(new URL('guard.js', location.href).href);
      const { extensionConnection } = await import(new URL('cdp.js', location.href).href);
      const connection = guardProtected(
        extensionConnection(globalThis.sliccExtension.cdp),
        location.origin,
        new Map(),
        { kind: 'extension', version: globalThis.sliccExtension.version },
        typeof globalThis.sliccExtension.frames === 'function'
          ? (targetId) => globalThis.sliccExtension.frames(Number(targetId))
          : undefined
      );
      const pending = new Map();
      const events = [];
      let next = 0;
      connection.onmessage = (text) => {
        const message = JSON.parse(text);
        if (message.id === undefined) return events.push(message);
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      };
      const send = (method, params = {}, sessionId) =>
        new Promise((resolve) => {
          next += 1;
          const id = next;
          const timer = setTimeout(
            () => resolve({ error: { message: `${method} got no answer` } }),
            20000
          );
          pending.set(id, (message) => {
            clearTimeout(timer);
            resolve(message);
          });
          connection.send(
            JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })
          );
        });
      const attached = await send('Target.attachToTarget', { targetId, flatten: true });
      const session = attached.result?.sessionId;
      if (!session) return { attach: JSON.stringify(attached) };
      const frameId = targetId;
      const named = await send(
        'Page.createIsolatedWorld',
        { frameId, worldName: hidden.name },
        session
      );
      await send('Runtime.enable', {}, session);
      const byId = await send(
        'Runtime.evaluate',
        { contextId: hidden.id, expression: MARK, returnByValue: true },
        session
      );
      const byUnique = await send(
        'Runtime.evaluate',
        { uniqueContextId: hidden.uniqueId, expression: MARK, returnByValue: true },
        session
      );
      const binding = await send(
        'Runtime.addBinding',
        { name: 'leak', executionContextName: hidden.name },
        session
      );
      const marks = [];
      for (let id = 1; id <= 32; id += 1) {
        const out = await send(
          'Runtime.evaluate',
          { contextId: id, expression: MARK, returnByValue: true },
          session
        );
        if (out.result?.result?.value === true) marks.push(id);
      }
      const own = await send(
        'Runtime.evaluate',
        { expression: MARK, returnByValue: true },
        session
      );
      return {
        named: named.error?.message ?? null,
        byId: byId.error?.message ?? null,
        byUnique: byUnique.error?.message ?? null,
        binding: binding.error?.message ?? null,
        marks,
        own: own.result?.result?.value ?? null,
        leaked: JSON.stringify(events).includes('chrome-extension://'),
      };
    },
    {
      targetId,
      hidden: { id: hidden.id, uniqueId: hidden.uniqueId, name: hidden.name },
      MARK,
    }
  );
  assert.match(results.named ?? '', /belongs to a browser extension/, JSON.stringify(results));
  assert.match(results.byId ?? '', /belongs to a browser extension/, JSON.stringify(results));
  assert.match(results.byUnique ?? '', /belongs to a browser extension/, JSON.stringify(results));
  assert.match(results.binding ?? '', /^slicc: refused:/, JSON.stringify(results));
  assert.deepEqual(
    results.marks,
    [],
    `the extension's mark was readable in contexts ${results.marks}`
  );
  assert.equal(results.own, false);
  assert.equal(results.leaked, false, 'no event named the extension');
});

test('a browser extension’s hidden world stays out of reach through the guard on the link path: a world named like it, its id and a binding into it are refused, and its mark is never readable', {
  timeout: 5 * 60 * 1000,
}, async (t) => {
  const worlds = await launch({
    extensions: [fileURLToPath(new URL('./fixtures/injected-frame', import.meta.url))],
  });
  const { port: debugging } = await boundPort(worlds);
  t.after(() => worlds.close());
  await debuggerUrl(debugging);
  worlds.overrides.set('/marked.html', '<!doctype html><title>marked</title><h1>Ordinary</h1>');
  const url = new URL('/marked.html', worlds.url);
  url.hostname = 'localhost';
  const { targetId } = await worlds.cdp.send('Target.createTarget', { url: url.href });
  t.after(() => worlds.cdp.send('Target.closeTarget', { targetId }).catch(() => {}));
  const { sessionId: watching } = await worlds.cdp.send('Target.attachToTarget', {
    targetId,
    flatten: true,
  });
  const contexts = [];
  const off = worlds.cdp.on((event) => {
    if (event.sessionId === watching && event.method === 'Runtime.executionContextCreated')
      contexts.push(event.params.context);
  });
  t.after(off);
  await worlds.cdp.send('Runtime.enable', {}, watching);
  const deadline = Date.now() + 15000;
  let hidden;
  while (
    !(hidden = contexts.find(
      (context) =>
        context.auxData?.type === 'isolated' &&
        context.origin.startsWith('chrome-extension://') &&
        context.origin !== `chrome-extension://${worlds.extension?.id}`
    ))
  ) {
    if (Date.now() > deadline)
      throw new Error(`no extension world on the page: ${JSON.stringify(contexts)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const MARK =
    'typeof chrome === "object" && Boolean(chrome.runtime && chrome.runtime.id) && document.documentElement.dataset.extensionFixture === chrome.runtime.id';
  const control = await worlds.cdp.send(
    'Runtime.evaluate',
    { contextId: hidden.id, expression: MARK, returnByValue: true },
    watching
  );
  assert.equal(control.result?.value, true, 'the observer reads the mark in the extension world');
  const page = await worlds.page(t);
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await page.goto('/');
  await ready(page);
  await linkNode(t, page, debugging);
  const results = await page.evaluate(
    async ({ targetId, hidden, MARK }) => {
      const { guardProtected } = await import(new URL('guard.js', location.href).href);
      const connection = guardProtected(
        await globalThis.sliccLinkedBrowsers()[0].open(),
        location.origin,
        new Map(),
        globalThis.sliccLinkedBrowsers()[0].route
      );
      const pending = new Map();
      const events = [];
      let next = 0;
      connection.onmessage = (text) => {
        const message = JSON.parse(text);
        if (message.id === undefined) return events.push(message);
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      };
      const send = (method, params = {}, sessionId) =>
        new Promise((resolve) => {
          next += 1;
          const id = next;
          const timer = setTimeout(
            () => resolve({ error: { message: `${method} got no answer` } }),
            20000
          );
          pending.set(id, (message) => {
            clearTimeout(timer);
            resolve(message);
          });
          connection.send(
            JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })
          );
        });
      const attached = await send('Target.attachToTarget', { targetId, flatten: true });
      const session = attached.result?.sessionId;
      if (!session) return { attach: JSON.stringify(attached) };
      const frameId = targetId;
      const named = await send(
        'Page.createIsolatedWorld',
        { frameId, worldName: hidden.name },
        session
      );
      await send('Runtime.enable', {}, session);
      const byId = await send(
        'Runtime.evaluate',
        { contextId: hidden.id, expression: MARK, returnByValue: true },
        session
      );
      const byUnique = await send(
        'Runtime.evaluate',
        { uniqueContextId: hidden.uniqueId, expression: MARK, returnByValue: true },
        session
      );
      const binding = await send(
        'Runtime.addBinding',
        { name: 'leak', executionContextName: hidden.name },
        session
      );
      const marks = [];
      for (let id = 1; id <= 32; id += 1) {
        const out = await send(
          'Runtime.evaluate',
          { contextId: id, expression: MARK, returnByValue: true },
          session
        );
        if (out.result?.result?.value === true) marks.push(id);
      }
      const own = await send(
        'Runtime.evaluate',
        { expression: MARK, returnByValue: true },
        session
      );
      return {
        named: named.error?.message ?? null,
        byId: byId.error?.message ?? null,
        byUnique: byUnique.error?.message ?? null,
        binding: binding.error?.message ?? null,
        marks,
        own: own.result?.result?.value ?? null,
        leaked: JSON.stringify(events).includes('chrome-extension://'),
      };
    },
    {
      targetId,
      hidden: { id: hidden.id, uniqueId: hidden.uniqueId, name: hidden.name },
      MARK,
    }
  );
  assert.match(results.byId ?? '', /^slicc: refused:/, JSON.stringify(results));
  assert.match(results.byUnique ?? '', /^slicc: refused:/, JSON.stringify(results));
  assert.match(results.binding ?? '', /^slicc: refused:/, JSON.stringify(results));
  assert.deepEqual(
    results.marks,
    [],
    `the extension's mark was readable in contexts ${results.marks}`
  );
  assert.equal(results.own, false);
  assert.equal(results.leaked, false, 'no event named the extension');
});
