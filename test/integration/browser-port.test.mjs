import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, eventually, run, screen, shows } from './bios.mjs';
import { devtools as boundPort, debuggerUrl, launch } from './chrome.mjs';
import { countColor, decodePng } from './png.mjs';

const chrome = await launch({
  args: ['--remote-allow-origins=*', '--host-resolver-rules=MAP *.frame.test 127.0.0.1'],
});
const { port } = await boundPort(chrome);
const browser = await debuggerUrl(port);
after(() => chrome.close());

const elsewhere = (path) => {
  const at = new URL(path, chrome.url);
  at.hostname = 'localhost';
  return at.href;
};
const automation = (page) =>
  page.evaluate(() => document.querySelector('slicc-app').model.network.status().browser);
const define = (url) => `Object.defineProperty(globalThis, 'crestDevTools', {
  configurable: true,
  value: Object.freeze({ webSocketDebuggerUrl: ${JSON.stringify(url)} }),
});`;

test('a browser that offers its own DevTools port is driven through the guard, and seven stays out of reach', async (t) => {
  const page = await chrome.page(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: define(browser) });
  await boot(page);
  chrome.overrides.set(
    '/driven.html',
    '<!doctype html><title>driven</title><h1>Driven through the port</h1>'
  );
  assert.deepEqual(await automation(page), { via: 'devtools' });
  await run(
    page,
    `curl -sf http://127.0.0.1:9222/json/list | jq -r '[.[] | select(.url | endswith("/os/"))] | "seven listed " + (length | tostring)'`
  );
  await shows(page, 'seven listed 0');
  await run(
    page,
    `playwright-cli --runtime devtools open about:blank && playwright-cli --runtime devtools goto ${elsewhere('/driven.html')} && playwright-cli --runtime devtools snapshot`
  );
  await shows(page, 'heading "Driven through the port"');
  await run(page, `playwright-cli --runtime devtools goto ${chrome.url}os/; echo refused-$?`);
  await shows(page, 'refused-1');
  await run(page, 'playwright-cli --runtime devtools eval location.href');
  await shows(page, elsewhere('/driven.html'));
});

test('a DevTools port that arrives late is picked up when the browser announces it', async (t) => {
  const page = await chrome.page(t);
  await boot(page);
  assert.deepEqual(await automation(page), { via: null });
  await page.evaluate((url) => {
    Object.defineProperty(globalThis, 'crestDevTools', {
      configurable: true,
      value: Object.freeze({ webSocketDebuggerUrl: url }),
    });
    dispatchEvent(new Event('crestdevtools'));
  }, browser);
  assert.deepEqual(await automation(page), { via: 'devtools' });
  await run(page, 'curl -sf http://127.0.0.1:9222/json/list | jq -r "length > 0"');
  await shows(page, 'true');
});

const holding = (url) => `(() => {
  const Real = globalThis.WebSocket;
  const recent = [];
  let next = 0;
  const note = (line) => {
    recent.push(line);
    if (recent.length > 120) recent.shift();
  };
  const pending = new Map();
  globalThis.portMethods = () => ({ pending: [...pending], recent });
  globalThis.WebSocket = class extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(at, protocols) {
      super();
      if (at !== ${JSON.stringify(url)}) return new Real(at, protocols);
      const asked = new Map();
      this.asked = asked;
      this.port = ++next;
      this.real = new Real(at);
      this.real.onopen = (event) => this.onopen?.(event);
      this.real.onerror = (event) => this.onerror?.(event);
      this.real.onclose = (event) => this.onclose?.(event);
      const crestLike = (node) => {
        if (!node) return;
        delete node.contentDocument;
        for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])])
          crestLike(child);
      };
      this.real.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        const method = asked.get(message.id);
        asked.delete(message.id);
        const key = this.port + ':' + (message.sessionId ?? '') + ':' + message.id;
        pending.delete(key);
        if (method && method !== 'Target.getTargets') note(key + ' ' + method + ' ' + (message.error?.code ?? 'answered'));
        if (method === 'Fetch.enable' && message.result) message.result.holdsDocuments = true;
        if (method === 'DOM.getDocument') crestLike(message.result?.root);
        const changed = method === 'Fetch.enable' || method === 'DOM.getDocument';
        this.onmessage?.({ data: changed ? JSON.stringify(message) : data });
      };
    }
    send(text) {
      const { id, method, sessionId } = JSON.parse(text);
      const key = this.port + ':' + (sessionId ?? '') + ':' + id;
      if (method !== 'Target.getTargets') note(key + ' ' + method + ' sent');
      if (method === 'Target.setAutoAttach' && sessionId) {
        note(key + ' ' + method + ' -32601');
        const error = { code: -32601, message: "'Target.setAutoAttach' wasn't found" };
        queueMicrotask(() =>
          this.onmessage?.({ data: JSON.stringify({ id, sessionId, error }) })
        );
        return;
      }
      pending.set(key, method);
      this.asked.set(id, method);
      this.real.send(text);
    }
    close() {
      this.real.close();
    }
  };
})();`;

test('a browser that attests holdsDocuments paints past a listed frame, takes input, and its screenshot after the guard blocks the frame from loading seven either paints without it or is refused', async (t) => {
  const page = await chrome.page(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: define(browser) });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: holding(browser) });
  await boot(page);
  const methods = () => page.evaluate(() => JSON.stringify(globalThis.portMethods()));
  const stage = async (text, ms) => {
    try {
      await shows(page, text, ms);
    } catch (error) {
      throw new Error(`${error.message}; DevTools commands: ${await methods()}`);
    }
  };
  const framed = new URL('/framed-inner.html', chrome.url);
  framed.hostname = 'inner.frame.test';
  const outer = new URL('/framed-outer.html', chrome.url);
  outer.hostname = 'outer.frame.test';
  chrome.overrides.set('/framed-inner.html', '<!doctype html><title>inner</title><h2>Inner</h2>');
  chrome.overrides.set(
    '/framed-outer.html',
    `<!doctype html><title>outer</title><body style="background:rgb(${ORDINARY})"><h1>Outer</h1><iframe src="${framed.href}"></iframe><iframe></iframe>`
  );
  const marker = (name) => {
    const path = `/marker-${name}-${Date.now()}.html`;
    chrome.overrides.set(
      path,
      `<!doctype html><body style="background:rgb(${MARKER})"><h1>PROTECTED</h1>`
    );
    t.after(() => chrome.overrides.delete(path));
    return { path, href: new URL(path, chrome.url).href };
  };
  const control = marker('control');
  const opened = await chrome.cdp.send('Target.createTarget', { url: outer.href });
  const unguarded = await frames(t, opened.targetId);
  const loaded = await chrome.cdp.send(
    'Runtime.evaluate',
    {
      expression: `new Promise((done) => { const timer = setTimeout(() => done('no marker load; parent ' + document.readyState), 10000); const go = () => { const f = document.querySelectorAll('iframe')[1]; f.onload = () => { clearTimeout(timer); done('loaded'); }; f.src = ${JSON.stringify(control.href)}; }; document.readyState === 'complete' ? go() : addEventListener('load', go); })`,
      awaitPromise: true,
      returnByValue: true,
    },
    unguarded.sessionId
  );
  assert.equal(loaded.result?.value, 'loaded', 'unguarded, the marker frame loads');
  const controlTree = await unguarded.frameURLs();
  const captured = await chrome.cdp.send(
    'Page.captureScreenshot',
    { format: 'png' },
    unguarded.sessionId
  );
  const seenUnguarded = colors(Buffer.from(captured.data, 'base64'));
  await chrome.cdp.send('Target.closeTarget', { targetId: opened.targetId });
  assert.ok(
    seenUnguarded.marker > MIN_PIXELS && seenUnguarded.ordinary > MIN_PIXELS,
    `unguarded, the same image check sees the marker and the ordinary parent: ${JSON.stringify(seenUnguarded)}`
  );
  assert.ok(
    controlTree.includes(control.href),
    `unguarded, the browser's frame tree shows the marker document committed: ${JSON.stringify(controlTree)}`
  );
  await run(
    page,
    `playwright-cli --runtime devtools open about:blank && playwright-cli --runtime devtools goto ${outer.href} && playwright-cli --runtime devtools screenshot --filename=/tmp/framed.png; echo painted-$?`
  );
  await stage('painted-0');
  const framedPixels = colors(await opfsFile(page, '/tmp/framed.png'));
  assert.ok(
    framedPixels.ordinary > MIN_PIXELS && framedPixels.marker === 0,
    `the ordinary screenshot shows the parent and no marker: ${JSON.stringify(framedPixels)}`
  );
  await run(page, 'playwright-cli --runtime devtools press Tab; echo pressed-$?');
  await stage('pressed-0');
  const moved = marker('guarded');
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  const driven = targetInfos.filter((info) => info.type === 'page' && info.url === outer.href);
  assert.equal(driven.length, 1, `one driven tab: ${JSON.stringify(driven.map((i) => i.url))}`);
  const watched = await frames(t, driven[0].targetId);
  await run(
    page,
    `playwright-cli --runtime devtools eval "document.querySelector('iframe').src = '${moved.href}'; 'src' + '-set'" > /tmp/eval.out 2>&1; e=$?; n=$(grep -c src-set /tmp/eval.out); echo "evaled-$((e + 100)) set-$((n + 10))"`
  );
  await stage('evaled-1');
  assert.match(await screen(page), /evaled-100 set-11\b/);
  await eventually(() =>
    assert.ok(
      watched.blocked.includes(moved.href),
      `the guard blocked the marker load: ${JSON.stringify(watched.blocked)}`
    )
  );
  const { result: paintState } = await chrome.cdp.send(
    'Runtime.evaluate',
    {
      expression:
        '({visibility:document.visibilityState,ready:document.readyState,focused:document.hasFocus()})',
      returnByValue: true,
    },
    watched.sessionId
  );
  t.diagnostic(`parent before the screenshot after the block: ${JSON.stringify(paintState.value)}`);
  await run(
    page,
    `rm -f /tmp/moved.png; out=$(playwright-cli --runtime devtools screenshot --filename=/tmp/moved.png 2>&1); code=$?; clear; echo "shot-exit-$code"; echo "$out" | grep -o 'slicc: refused.*' | head -1 | sed 's/^/shot-said: /'; echo "$out" | grep -Eqi 'timed out|timeout' && echo shot-timed-out; [ -s /tmp/moved.png ] && echo shot-file-written; echo "ended-$((40 + 2))"`
  );
  await stage('ended-42', 120000);
  const seen = await screen(page);
  t.diagnostic(
    `screenshot ${/shot-exit-0\b/.test(seen) ? 'painted' : 'did not paint'}; DevTools commands: ${await methods()}`
  );
  assert.doesNotMatch(seen, /shot-timed-out/, seen);
  const painted = /shot-exit-0\b/.test(seen);
  if (painted) {
    assert.match(seen, /shot-file-written/, seen);
    const movedPixels = colors(await opfsFile(page, '/tmp/moved.png'));
    assert.ok(
      movedPixels.ordinary > MIN_PIXELS && movedPixels.marker === 0,
      `the screenshot after the block shows the ordinary parent and no marker: ${JSON.stringify(movedPixels)}`
    );
  } else {
    assert.match(seen, /shot-said: slicc: refused:/, seen);
    assert.doesNotMatch(seen, /shot-file-written/, seen);
  }
  assert.ok(
    watched.blocked.includes(moved.href),
    `the guard blocked the marker load: ${JSON.stringify(watched.blocked)}`
  );
  const drivenTree = await watched.frameURLs();
  assert.equal(
    [...watched.committed, ...drivenTree].includes(moved.href),
    false,
    `no frame committed the protected marker while the frame moved and the screenshot ran: ${JSON.stringify({ committed: watched.committed, tree: drivenTree })}`
  );
});

const ORDINARY = [0, 128, 96];
const MARKER = [255, 0, 255];
const MIN_PIXELS = 2000;

function colors(bytes) {
  const image = decodePng(bytes);
  assert.ok(image.width > 0 && image.height > 0, 'the screenshot is a non-empty image');
  return {
    size: `${image.width}x${image.height}`,
    ordinary: countColor(image, ORDINARY),
    marker: countColor(image, MARKER),
  };
}

async function opfsFile(page, path) {
  const data = await page.evaluate(async (path) => {
    let dir = await navigator.storage.getDirectory();
    const names = path.split('/').filter(Boolean);
    const name = names.pop();
    for (const part of names) dir = await dir.getDirectoryHandle(part);
    const bytes = new Uint8Array(
      await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer()
    );
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
      text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }, path);
  return Buffer.from(data, 'base64');
}

async function committedFrames(sessionId) {
  const { frameTree } = await chrome.cdp.send('Page.getFrameTree', {}, sessionId);
  const urls = [];
  const walk = (node) => {
    urls.push(node.frame.url);
    for (const child of node.childFrames ?? []) walk(child);
  };
  walk(frameTree);
  return urls;
}

async function frames(t, targetId) {
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const sessions = new Set([sessionId]);
  const enabled = [];
  const watch = {
    sessionId,
    committed: [],
    blocked: [],
    frameURLs: async () => {
      const urls = (await Promise.all([...sessions].map(committedFrames))).flat();
      assert.deepEqual(
        (await Promise.all(enabled)).filter(Boolean),
        [],
        'child-frame observation failed'
      );
      return urls;
    },
  };
  const urls = new Map();
  t.after(
    chrome.cdp.on(({ method, params, sessionId: from }) => {
      if (!sessions.has(from)) return;
      if (method === 'Target.attachedToTarget') {
        sessions.add(params.sessionId);
        enabled.push(
          chrome.cdp.send('Page.enable', {}, params.sessionId).then(
            () => null,
            (error) => error.message
          )
        );
        watch.committed.push(params.targetInfo.url);
      }
      if (method === 'Target.detachedFromTarget') sessions.delete(params.sessionId);
      if (method === 'Page.frameNavigated') watch.committed.push(params.frame.url);
      if (method === 'Network.requestWillBeSent') urls.set(params.requestId, params.request.url);
      if (method === 'Network.loadingFailed' && /BLOCKED_BY_CLIENT/.test(params.errorText))
        watch.blocked.push(urls.get(params.requestId));
    })
  );
  t.after(() => chrome.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {}));
  await chrome.cdp.send(
    'Target.setAutoAttach',
    {
      autoAttach: true,
      flatten: true,
      waitForDebuggerOnStart: false,
      filter: [{ type: 'iframe' }, { exclude: true }],
    },
    sessionId
  );
  for (const method of ['Page.enable', 'Network.enable'])
    await chrome.cdp.send(method, {}, sessionId);
  return watch;
}

const getTargetsGate = (url) => `(() => {
  const Real = globalThis.WebSocket;
  globalThis.__getTargetsMode = 'pass';
  globalThis.WebSocket = class extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(at, protocols) {
      super();
      if (at !== ${JSON.stringify(url)}) return new Real(at, protocols);
      this.real = new Real(at);
      this.real.onopen = (event) => this.onopen?.(event);
      this.real.onerror = (event) => this.onerror?.(event);
      this.real.onclose = (event) => this.onclose?.(event);
      this.real.onmessage = ({ data }) => this.onmessage?.({ data });
    }
    send(text) {
      const message = JSON.parse(text);
      if (message.method === 'Target.getTargets' && globalThis.__getTargetsMode === 'fail') {
        queueMicrotask(() =>
          this.onmessage?.({
            data: JSON.stringify({
              id: message.id,
              error: { message: 'Target.getTargets timed out' },
            }),
          })
        );
        return;
      }
      if (message.method === 'Target.getTargets' && globalThis.__getTargetsMode === 'empty') {
        queueMicrotask(() =>
          this.onmessage?.({
            data: JSON.stringify({ id: message.id, result: { targetInfos: [] } }),
          })
        );
        return;
      }
      this.real.send(text);
    }
    close() {
      this.real.close();
    }
  };
})();`;

test('a failed Target.getTargets keeps owned tabs; a successful listing that omits one forgets it', async (t) => {
  const page = await chrome.page(t);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: define(browser) });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: getTargetsGate(browser) });
  await boot(page);
  chrome.overrides.set(
    '/refresh-own.html',
    '<!doctype html><title>Refresh own</title><h1>Owned through DevTools</h1>'
  );
  const target = elsewhere('/refresh-own.html');
  await run(page, `playwright-cli open ${target} && echo opened-$?`);
  await shows(page, 'opened-0');
  const owned = await page
    .within(
      30000,
      (wanted) => {
        const tabs = document.querySelector('slicc-app').model.browser.list();
        const match = tabs.find((tab) => tab.url === wanted);
        const stored = JSON.parse(sessionStorage.getItem('slicc-os.browser.tabs') || '{}');
        return match && stored[match.id] !== undefined && { id: match.id, stored };
      },
      target
    )
    .catch(async (error) => {
      const seen = await page.evaluate(() => ({
        tabs: document.querySelector('slicc-app').model.browser.list(),
        stored: sessionStorage.getItem('slicc-os.browser.tabs'),
      }));
      throw new Error(`${error.message}; saw ${JSON.stringify(seen)}`);
    });
  await page.evaluate(() => {
    globalThis.__getTargetsMode = 'fail';
  });
  const kept = await page
    .within(
      15000,
      (id) => {
        document.querySelector('slicc-app').model.browser.list();
        const tabs = document.querySelector('slicc-app').model.browser.list();
        const stored = JSON.parse(sessionStorage.getItem('slicc-os.browser.tabs') || '{}');
        return tabs.length === 0 && stored[id] !== undefined && { tabs, stored };
      },
      owned.id
    )
    .catch(async (error) => {
      const seen = await page.evaluate(() => ({
        tabs: document.querySelector('slicc-app').model.browser.list(),
        stored: sessionStorage.getItem('slicc-os.browser.tabs'),
        mode: globalThis.__getTargetsMode,
      }));
      throw new Error(
        `transient getTargets failure should keep ownership and clear the panel rows: ${error.message}; saw ${JSON.stringify(seen)}`
      );
    });
  assert.ok(kept.stored[owned.id] !== undefined, JSON.stringify(kept));
  await page.evaluate(() => {
    globalThis.__getTargetsMode = 'empty';
  });
  const forgotten = await page
    .within(15000, () => {
      document.querySelector('slicc-app').model.browser.list();
      const stored = JSON.parse(sessionStorage.getItem('slicc-os.browser.tabs') || '{}');
      return Object.keys(stored).length === 0 && stored;
    })
    .catch(async (error) => {
      const seen = await page.evaluate(() => ({
        tabs: document.querySelector('slicc-app').model.browser.list(),
        stored: sessionStorage.getItem('slicc-os.browser.tabs'),
        mode: globalThis.__getTargetsMode,
      }));
      throw new Error(
        `successful getTargets that omits a tab should forget it: ${error.message}; saw ${JSON.stringify(seen)}`
      );
    });
  assert.deepEqual(forgotten, {});
});
