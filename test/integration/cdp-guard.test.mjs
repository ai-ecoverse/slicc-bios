import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, run, shows } from './bios.mjs';
import {
  chrome,
  devtools,
  elsewhere,
  fakeExtension,
  heard,
  hits,
  listed,
  PLAIN,
  port,
  read,
  standPort,
  tabAt,
  VAULT,
} from './cdp-fixture.mjs';

test('a session that only reads a found tab’s frame tree, as slicc-cdp’s guard does for an about:blank since 2.9.0, leaves the tab out of the browser port; the first other command lists it', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await page.init(() => {
    globalThis.sliccKernelDebug = true;
  });
  await boot(page);
  chrome.overrides.set(
    '/found.html',
    '<!doctype html><title>Found tide</title><h1>Found tide</h1>'
  );
  const opened = async (url) =>
    (await fetch(`http://127.0.0.1:${port}/json/new?${url}`, { method: 'PUT' })).json();
  const blank = await opened('about:blank');
  t.after(() => fetch(`http://127.0.0.1:${port}/json/close/${blank.id}`));
  const found = await opened(elsewhere('/found.html'));
  t.after(() => fetch(`http://127.0.0.1:${port}/json/close/${found.id}`));
  await page.until(() => typeof globalThis.sliccBrowserHook === 'function');
  await page.evaluate(async () => {
    const connection = await globalThis.sliccBrowserHook({
      runtime: 'extension',
      stamp: { uid: 0, user: 'root' },
    });
    const pending = new Map();
    let next = 0;
    connection.onmessage = (text) => {
      const message = JSON.parse(text);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    };
    const action = (params) => connection.send(JSON.stringify({ method: 'Slicc.action', params }));
    action({ phase: 'start', kind: 'snapshot', agent: 'cone:harbor' });
    action({ phase: 'end', ok: true });
    window.program = {
      close: () => connection.close(),
      send: (method, params, sessionId) =>
        new Promise((resolve) => {
          next += 1;
          const id = next;
          const timer = setTimeout(() => {
            pending.delete(id);
            resolve({ error: { message: `${method} got no answer` } });
          }, 20000);
          pending.set(id, (message) => {
            clearTimeout(timer);
            resolve(message);
          });
          connection.send(
            JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })
          );
        }),
    };
  });
  t.after(() => page.evaluate(() => window.program.close()).catch(() => {}));
  const send = (method, params = {}, sessionId) =>
    page.evaluate(([m, p, s]) => window.program.send(m, p, s), [method, params, sessionId]);
  const attach = async (targetId) => {
    const answer = await send('Target.attachToTarget', { targetId, flatten: true });
    assert.ok(answer.result?.sessionId, JSON.stringify(answer));
    return answer.result.sessionId;
  };
  const tree = async (sessionId, url) => {
    const answer = await send('Page.getFrameTree', {}, sessionId);
    assert.equal(answer.result?.frameTree?.frame?.url, url, JSON.stringify(answer));
  };

  const looked = await attach(blank.id);
  await tree(looked, 'about:blank');
  assert.equal((await send('Target.detachFromTarget', { sessionId: looked })).error, undefined);
  const kept = await attach(blank.id);
  await tree(kept, 'about:blank');

  const driven = await attach(found.id);
  await tree(driven, elsewhere('/found.html'));
  const title = await send(
    'Runtime.evaluate',
    { expression: 'document.title', returnByValue: true },
    driven
  );
  assert.equal(title.result?.result?.value, 'Found tide', JSON.stringify(title));
  const listed = () =>
    document
      .querySelector('slicc-app')
      .model.browser.list()
      .map(({ id, agentId, controlled }) => [id, agentId, controlled]);
  let tabs;
  try {
    tabs = await page.within(
      30000,
      (id) => {
        const tabs = document.querySelector('slicc-app').model.browser.list();
        return tabs.some((tab) => tab.id === id && tab.controlled) && tabs;
      },
      found.id
    );
  } catch (error) {
    throw new Error(
      `the driven tab never showed: ${error.message}\nlast list: ${JSON.stringify(await page.evaluate(listed))}`
    );
  }
  assert.deepEqual(
    tabs.map(({ id, agentId, controlled }) => [id, agentId, controlled]),
    [[found.id, 'harbor', true]]
  );
  const refused = await page.evaluate(
    (id) =>
      document
        .querySelector('slicc-app')
        .model.browser.screenshot(id)
        .then(
          () => 'shown',
          (error) => error.message
        ),
    blank.id
  );
  assert.equal(refused, `not a tab SLICC is using: ${blank.id}`);
  await page.evaluate(() => {
    window.relisted = [];
    document
      .querySelector('slicc-app')
      .model.browser.on('tabs', (tabs) => window.relisted.push(tabs.map(({ id }) => id)));
  });
  const relisted = await page.within(15000, () => {
    document.querySelector('slicc-app').model.browser.list();
    return window.relisted.length > 0 && window.relisted;
  });
  assert.deepEqual(
    relisted,
    relisted.map(() => [found.id])
  );
  assert.deepEqual(await page.evaluate(listed), [[found.id, 'harbor', true]]);
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(sessionStorage.getItem('slicc-os.browser.tabs'))),
    { [found.id]: 'harbor' }
  );
  assert.equal(extension.sent.filter((method) => method.startsWith('Slicc.')).length, 0);
  assert.deepEqual(page.errors, []);
});

test('the guard keeps seven’s tabs and the vault out of reach, and a protected document’s requests away from the agent', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page);
  t.after(extension.close);
  await boot(page);
  const vault = await tabAt(VAULT, 'VAULT-MARK');
  const plain = await tabAt(PLAIN, 'PLAIN-MARK');
  t.after(() =>
    Promise.all([vault, plain].map((id) => fetch(`http://127.0.0.1:${port}/json/close/${id}`)))
  );
  const seven = (await devtools('/json/list')).find(
    (tab) => tab.type === 'page' && tab.url.startsWith(new URL('/os/', chrome.url).href)
  ).id;
  await page.evaluate(async () => {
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
      if (message.id !== undefined) {
        pending.get(message.id)?.(message);
        pending.delete(message.id);
        return;
      }
      events.push(message);
      if (message.method === 'Fetch.requestPaused') {
        connection.send(
          JSON.stringify({
            id: ++next,
            method: 'Fetch.continueRequest',
            params: { requestId: message.params.requestId },
            sessionId: message.sessionId,
          })
        );
      }
    };
    window.guarded = {
      events,
      send: (method, params = {}, sessionId) =>
        new Promise((resolve) => {
          next += 1;
          const id = next;
          const timer = setTimeout(() => {
            pending.delete(id);
            resolve({ error: { message: `${method} got no answer` } });
          }, 20000);
          pending.set(id, (message) => {
            clearTimeout(timer);
            resolve(message);
          });
          connection.send(
            JSON.stringify({ id: next, method, params, ...(sessionId ? { sessionId } : {}) })
          );
        }),
    };
  });
  const send = (method, params, sessionId) =>
    page.evaluate(([m, p, s]) => window.guarded.send(m, p, s), [method, params, sessionId]);
  const events = () => page.evaluate(() => window.guarded.events);
  const REFUSAL =
    'slicc: refused: this page or frame is protected and cannot be read or controlled.';

  assert.equal(
    (await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })).error?.message,
    'slicc: refused: Fetch needs a tab session; it can’t pause the whole browser'
  );
  assert.equal(
    await page.evaluate(() => fetch(location.href).then((response) => response.status)),
    200
  );
  const listing = await send('Target.getTargets');
  assert.ok(listing.result, JSON.stringify(listing));
  const { result } = listing;
  const ids = result.targetInfos.map((info) => info.targetId);
  assert.ok(ids.includes(plain));
  assert.ok(!ids.includes(vault) && !ids.includes(seven));
  assert.ok(!JSON.stringify(result).includes('VAULT-MARK'));
  for (const targetId of [seven, vault]) {
    for (const method of [
      'Target.attachToTarget',
      'Target.activateTarget',
      'Target.getTargetInfo',
      'Target.closeTarget',
    ]) {
      const answer = await send(method, { targetId, flatten: true });
      assert.equal(
        answer.error?.message,
        REFUSAL,
        `${method} on ${targetId === seven ? 'seven' : 'the vault'}`
      );
    }
    assert.equal(await listed(targetId), true);
  }

  const errorPage = async (sessionId) => {
    let href = null;
    for (let n = 0; n < 50 && href !== 'data:text/html,%3Ctitle%3Eblocked%3C%2Ftitle%3E'; n += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      href = (
        await send(
          'Runtime.evaluate',
          { expression: 'location.href', returnByValue: true },
          sessionId
        )
      ).result?.result?.value;
    }
    return href;
  };
  const session = (await send('Target.attachToTarget', { targetId: plain, flatten: true })).result
    .sessionId;
  assert.equal(
    (await send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, session))
      .result.result.value,
    'PLAIN-MARK'
  );
  for (const [method, params] of [
    ['Page.enable', {}],
    ['Network.enable', {}],
    ['Fetch.enable', { patterns: [{ urlPattern: '*' }] }],
  ]) {
    assert.deepEqual((await send(method, params, session)).error, undefined, method);
  }
  assert.equal(
    (
      await send(
        'Runtime.evaluate',
        {
          expression: "fetch('/data?from=plain').then((r) => r.text())",
          awaitPromise: true,
          returnByValue: true,
        },
        session
      )
    ).result.result.value,
    'data for plain'
  );
  const plainRequest = (await events()).find(
    (event) =>
      event.method === 'Network.requestWillBeSent' &&
      event.params.request.url.endsWith('from=plain')
  ).params.requestId;
  assert.ok(
    (await events()).some(
      (event) =>
        event.method === 'Fetch.requestPaused' && event.params.request.url.endsWith('from=plain')
    )
  );
  assert.equal(
    (await send('Network.getResponseBody', { requestId: plainRequest }, session)).result.body,
    'data for plain'
  );
  assert.match(
    (await send('Network.getResponseBody', { requestId: 'never-seen' }, session)).error.message,
    /wasn’t seen/
  );

  hits.length = 0;
  await send(
    'Runtime.evaluate',
    {
      expression: `document.body.append(Object.assign(document.createElement('iframe'), { src: ${JSON.stringify(`${VAULT}?framed`)} }))`,
    },
    session
  );
  await new Promise((resolve) => setTimeout(resolve, 3000));
  assert.ok(
    !hits.some((hit) => hit.endsWith('from=vault') || hit.endsWith('/vault?framed')),
    `the vault frame is failed at the request: ${hits.join(' ')}`
  );
  assert.equal(
    (await send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, session))
      .result?.result?.value,
    'PLAIN-MARK',
    'the client keeps its session on the page that framed the vault'
  );

  const walker = await tabAt(`http://localhost:${standPort}/walker`, 'WALKER-MARK');
  t.after(() => fetch(`http://127.0.0.1:${port}/json/close/${walker}`));
  const walking = (await send('Target.attachToTarget', { targetId: walker, flatten: true })).result
    .sessionId;
  for (const method of ['Page.enable', 'Network.enable', 'Runtime.enable']) {
    assert.deepEqual((await send(method, {}, walking)).error, undefined, method);
  }
  const SESSION_WIDE = /settings for a whole session/;
  for (const [method, params] of [
    ['Network.setExtraHTTPHeaders', { headers: { 'X-Agent': 'set-by-agent' } }],
    ['Network.setUserAgentOverride', { userAgent: 'agent-set-ua/1' }],
    ['Emulation.setUserAgentOverride', { userAgent: 'agent-set-ua/1' }],
  ]) {
    assert.match((await send(method, params, walking)).error?.message ?? '', SESSION_WIDE, method);
  }
  heard.length = 0;
  await send(
    'Runtime.evaluate',
    { expression: `location.href = ${JSON.stringify(`${VAULT}?walked`)}` },
    walking
  );
  await page.within(
    20000,
    (session) =>
      window.guarded.events.some(
        (event) =>
          event.method === 'Target.detachedFromTarget' && event.params?.sessionId === session
      ),
    walking
  );
  assert.ok(
    !heard.some((hit) => hit.path === '/vault?walked'),
    `the walk into the vault is failed at the request: ${JSON.stringify(heard)}`
  );
  assert.match(
    (await send('Runtime.evaluate', { expression: 'location.href' }, walking)).error?.message ?? '',
    /^slicc: refused:/,
    'the tab left on the blocked error page is cut: its session is refused'
  );
  assert.equal(
    (await send('Target.attachToTarget', { targetId: walker, flatten: true })).error?.message,
    REFUSAL,
    'and it stays refused'
  );
  assert.equal(await listed(walker), true, 'the tab itself still exists');
  const seen = JSON.stringify(await events());
  assert.ok(!seen.includes('VAULT') && !seen.includes('vault.sliccy.ai'), seen.slice(0, 2000));

  await run(
    page,
    `playwright-cli tab-list > /tmp/tabs 2>&1; playwright-cli eval --tab ${vault} 'document.title' > /tmp/eval 2>&1; echo "eval-$?"`
  );
  await shows(page, 'eval-1');
  assert.doesNotMatch(await read(page, '/tmp/tabs'), /VAULT-MARK|vault\.sliccy\.ai/);
  assert.doesNotMatch(await read(page, '/tmp/eval'), /VAULT-MARK/);
  assert.equal(await listed(vault), true);
  assert.deepEqual(page.errors, []);
});

test('slicc-cdp#252: a guard setup step that answers after 12 s still arms the tab, inside the shared budget, and the page opens', async (t) => {
  const page = await chrome.page(t);
  const extension = await fakeExtension(page, { slow: { 'Target.setDiscoverTargets': 12000 } });
  t.after(extension.close);
  await boot(page);
  chrome.overrides.set(
    '/slow-guard.html',
    '<!doctype html><title>slow guard</title><h1>Armed late</h1>'
  );
  const target = elsewhere('/slow-guard.html');
  await run(
    page,
    `clear; playwright-cli open ${target} > /tmp/slow-guard 2>&1; echo opened=$?; playwright-cli tab-list | grep -c 'slow guard' | sed 's/^/listed=/'; echo slow-$((40 + 2))`
  );
  await shows(page, 'slow-42', 180000);
  const text = await read(page, '/tmp/slow-guard');
  assert.doesNotMatch(text, /refused/, text);
  assert.match(text, /Opened /, text);
  await shows(page, 'opened=0');
  await shows(page, 'listed=1');
  assert.ok(extension.sent.includes('Target.setDiscoverTargets'));
  assert.deepEqual(page.errors, []);
});
