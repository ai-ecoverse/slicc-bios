import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const page = (
  who
) => `<!doctype html><html><head><title>Tide tables</title></head><body><h1>Tide tables</h1><p id="who">${who}</p><p>High water at 06:12.</p><script>
  const query = new URLSearchParams(location.search);
  const name = query.get('name');
  const report = (data) => {
    const sent = new XMLHttpRequest();
    sent.open('POST', '/report?name=' + encodeURIComponent(name), false);
    sent.send(JSON.stringify(data));
  };
  const attempt = (fn) => {
    try {
      return { value: fn() };
    } catch (error) {
      return { error: error.name };
    }
  };
  report({
    kind: 'load',
    origin: self.origin,
    who: document.getElementById('who').textContent,
    cookies: document.cookie.split('; ').filter(Boolean).map((pair) => pair.split('=')[0]).sort(),
    frames: top.frames.length,
    parentDocument: attempt(() => parent.document.title),
    topDocument: attempt(() => top.document.title),
  });
  if (query.has('attack')) {
    const seven = query.get('seven');
    const forged = [
      { type: 'slicc-lick', action: 'forged', data: { from: 'page' }, target: null },
      { type: 'slicc-frame', id: 'forged', op: 'open', args: [{ url: location.href, rect: { x: 0, y: 0, width: 300, height: 200 } }] },
      { type: 'slicc-frame-annotations', frame: 'forged', annotations: [{ id: 'forged', kind: 'page' }] },
      { type: 'slicc-frame-result', id: 'forged', value: 'forged' },
      { type: 'slicc-call', id: 'forged', method: 'setState', args: [{ forged: true }] },
      { type: 'slicc-reload' },
      { type: 'slicc-framebuster:hello', v: 1 },
      { type: 'slicc-framebuster:batch', v: 2, annotations: [{ id: 'wrong-version', kind: 'page' }] },
    ];
    for (const target of [parent, top]) for (const message of forged) target.postMessage(message, '*');
    const navigated = attempt(() => {
      top.location.href = seven + '/?hijacked=1';
      return 'no error';
    });
    const popup = attempt(() => window.open(seven + '/os/', '_blank') === null);
    parent.postMessage({ type: 'slicc-framebuster:batch', v: 1, annotations: JSON.parse(query.get('attack')) }, '*');
    report({ kind: 'attack', navigated, popup, frames: top.frames.length });
  }
</script></body></html>`;

export const SIGNED_IN = 'Signed in as the harbour master';
export const SIGNED_OUT = 'Signed out';
export const NONE_COOKIE = 'fb-none';
export const LAX_COOKIE = 'fb-lax';

const cookiesOf = (request) =>
  (request.headers.cookie ?? '')
    .split(';')
    .map((pair) => pair.trim().split('=')[0])
    .filter(Boolean)
    .sort();

export async function framedPages() {
  const reports = new Map();
  const requests = new Map();
  const heard = new Set();
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://fixture.invalid');
    if (url.pathname === '/sign-in') {
      response
        .writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'set-cookie': [
            `${NONE_COOKIE}=harbour-master; Path=/; Secure; SameSite=None`,
            `${LAX_COOKIE}=harbour-master; Path=/; Secure; SameSite=Lax`,
          ],
        })
        .end('<!doctype html><title>Signed in</title><p>Signed in</p>');
      return;
    }
    if (url.pathname === '/report') {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        const name = url.searchParams.get('name');
        reports.set(name, [...(reports.get(name) ?? []), JSON.parse(body)]);
        for (const wake of [...heard]) wake();
        response.writeHead(204, { 'cache-control': 'no-store' }).end();
      });
      return;
    }
    if (url.pathname !== '/page.html') return response.writeHead(404).end();
    const name = url.searchParams.get('name');
    const cookies = cookiesOf(request);
    requests.set(name, [...(requests.get(name) ?? []), cookies]);
    response
      .writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        ...(url.searchParams.has('refuse')
          ? {
              'x-frame-options': 'DENY',
              'content-security-policy': "frame-ancestors 'none'; img-src 'self'",
            }
          : {}),
        ...(url.searchParams.has('isolate')
          ? {
              'cross-origin-embedder-policy': 'credentialless',
              'cross-origin-resource-policy': 'cross-origin',
            }
          : {}),
      })
      .end(page(cookies.includes(NONE_COOKIE) ? SIGNED_IN : SIGNED_OUT));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://localhost:${server.address().port}`;
  const all = (name, kind) => (reports.get(name) ?? []).filter((entry) => entry.kind === kind);
  const at = (name, extra) => `${origin}/page.html?${new URLSearchParams({ name, ...extra })}`;
  return {
    origin,
    refuses: (name, extra = {}) => at(name, { refuse: '1', ...extra }),
    plain: (name) => at(name, {}),
    isolated: (name) => at(name, { isolate: '1' }),
    signInUrl: `${origin}/sign-in`,
    sent: (name) => requests.get(name) ?? [],
    loads: (name) => all(name, 'load').length,
    async reported(name, kind, ms = 60000) {
      const deadline = Date.now() + ms;
      while (!all(name, kind).length) {
        const left = deadline - Date.now();
        if (left <= 0)
          throw new Error(
            `${name} sent no ${kind} report within ${ms} ms; it reported ${JSON.stringify(reports.get(name) ?? [])}`
          );
        await new Promise((resolve) => {
          const done = () => {
            clearTimeout(timer);
            heard.delete(done);
            resolve();
          };
          const timer = setTimeout(done, left);
          heard.add(done);
        });
      }
      return all(name, kind);
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export const pin = (id, comment) => ({
  id,
  kind: 'element',
  url: 'https://tides.example/',
  title: 'Tide tables',
  target: { name: 'High water', tag: 'p', selector: 'p' },
  comment,
  createdAt: '2026-12-11T10:00:00.000Z',
});

const sprinkle = `<!DOCTYPE html><html><head><title>Review</title></head><body><p>Review</p><script>
  window.got = [];
  window.shut = [];
  window.strangers = [];
  if (slicc.frame) {
    slicc.frame.on('annotations', (batch) => got.push(batch));
    slicc.frame.on('closed', (event) => shut.push(event.frame));
  }
  addEventListener('message', async (event) => {
    if (event.source !== parent) {
      strangers.push(String(event.data?.type ?? typeof event.data));
      return;
    }
    if (event.data?.type !== 'frame-probe') return;
    if (event.data.receipt === true) parent.postMessage({ type: 'frame-probe-receipt', key: event.data.key }, '*');
    let answer;
    try {
      answer = { value: await new Function('return (async () => {' + event.data.code + '})()')() };
    } catch (error) {
      answer = { error: error.message };
    }
    parent.postMessage({ type: 'frame-probe', key: event.data.key, ...answer }, '*');
  });
</script></body></html>`;

export async function mountSprinkle(tab) {
  await tab.evaluate(async (html) => {
    const { pageFrames } = await import('/os/frames.js');
    const app = document.querySelector('slicc-app');
    const licks = [];
    globalThis.frameLicks = licks;
    const listed = { id: 'review', name: 'review', title: 'Review', icon: 'scan-eye', html };
    const port = {
      list: () => [listed],
      send: (id, payload) => licks.push({ id, payload }),
      on: () => () => undefined,
    };
    const element = document.createElement('slicc-sprinkle');
    element.style.cssText = 'position:fixed;top:40px;left:60px;width:640px;height:480px;z-index:9';
    element.sprinkle = 'review';
    element.model = { ...app.model, sprinkles: pageFrames().port(port) };
    document.body.append(element);
    globalThis.review = element;
    let answered = null;
    globalThis.probe = (code, ms = 30000, receipt = false, same = false) =>
      new Promise((resolve, reject) => {
        const frame = element.shadowRoot?.querySelector('.stage > iframe');
        if (!frame?.contentWindow) return reject(new Error('the sprinkle has no frame yet'));
        if (same && (answered?.frame !== frame || answered.window !== frame.contentWindow))
          return reject(
            new Error(`the sprinkle's frame changed after it last answered, so ${code} wasn't sent`)
          );
        const key = crypto.randomUUID();
        const heard = (event) => {
          if (event.source !== frame.contentWindow) return;
          if (event.data?.type !== 'frame-probe-receipt' || event.data.key !== key) return;
          removeEventListener('message', heard);
          globalThis.frameProbeReceipt?.('true');
        };
        const listen = (event) => {
          if (event.source !== frame.contentWindow || event.data?.type !== 'frame-probe') return;
          if (event.data.key !== key) return;
          answered = { frame, window: event.source };
          clearTimeout(timer);
          removeEventListener('message', listen);
          removeEventListener('message', heard);
          resolve(event.data);
        };
        const timer = setTimeout(() => {
          removeEventListener('message', listen);
          removeEventListener('message', heard);
          reject(new Error(`the sprinkle didn't answer ${code} within ${ms} ms`));
        }, ms);
        addEventListener('message', listen);
        if (receipt) addEventListener('message', heard);
        frame.contentWindow.postMessage(
          { type: 'frame-probe', key, code, ...(receipt && { receipt }) },
          '*'
        );
      });
  }, sprinkle);
  await sprinkleSays(tab, 'return 1', (value) => value === 1);
  let exposed = false;
  let tracked = null;
  let pinned = false;
  const run = async (code, receipt) => {
    const same = pinned;
    pinned = false;
    if (receipt && !exposed) {
      await tab.expose('frameProbeReceipt', () => {
        if (tracked) tracked.received = true;
      });
      exposed = true;
    }
    tracked = receipt ?? null;
    try {
      const answer = await tab.evaluate(
        (code, receipt, same) => globalThis.probe(code, undefined, receipt, same),
        code,
        Boolean(receipt),
        same
      );
      return answer.error === undefined ? answer.value : { error: answer.error };
    } finally {
      tracked = null;
    }
  };
  run.ready = async () => {
    await sprinkleSays(tab, 'return 1', (value) => value === 1);
    pinned = true;
  };
  return run;
}

export function sprinkleSays(tab, code, check) {
  return tab.until(
    (code, check) =>
      globalThis.probe(code, 2000).then(
        (answer) => new Function('value', `return (${check})(value)`)(answer.value),
        () => false
      ),
    code,
    check.toString()
  );
}

export const openFrame = (url, rect = { x: 20, y: 20, width: 400, height: 300 }) =>
  `return slicc.frame.open({ url: ${JSON.stringify(url)}, rect: ${JSON.stringify(rect)} });`;

export const closeFrame = (id) => `await slicc.frame.close(${JSON.stringify(id)});`;

export async function attached(t, cdp, tab) {
  const href = await tab.evaluate(() => location.href);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const found = targetInfos.filter((info) => info.type === 'page' && info.url === href);
  assert.equal(found.length, 1, `one tab shows ${href}`);
  const { sessionId } = await cdp.send('Target.attachToTarget', {
    targetId: found[0].targetId,
    flatten: true,
  });
  t.after(() => cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined));
  return { id: sessionId, send: (method, params = {}) => cdp.send(method, params, sessionId) };
}

export async function framebusters(session) {
  const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
  const found = [];
  const walk = (node) => {
    if (node.nodeName === 'IFRAME') {
      const attributes = {};
      const list = node.attributes ?? [];
      for (let at = 0; at + 1 < list.length; at += 2) attributes[list[at]] = list[at + 1];
      if (attributes.name?.startsWith('slicc-framebuster-')) found.push(attributes);
    }
    for (const child of [
      ...(node.children ?? []),
      ...(node.shadowRoots ?? []),
      ...(node.contentDocument ? [node.contentDocument] : []),
    ])
      walk(child);
  };
  walk(root);
  return found;
}

export async function signIn(tab, url) {
  const signing = await tab.tab();
  await signing.goto(url);
  await signing.close();
}

export function plainFrame(src, { credentialless = true, marked = false } = {}) {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    if (credentialless) frame.setAttribute('credentialless', '');
    if (marked) frame.setAttribute('data-slicc-framebuster', 'by-hand');
    frame.style.cssText = 'width:200px;height:120px';
    const timer = setTimeout(() => reject(new Error(`${src} fired no load within 30 s`)), 30000);
    frame.addEventListener(
      'load',
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      { once: true }
    );
    frame.src = src;
    document.body.append(frame);
  });
}

export function fakeExtension(version) {
  const frames = [];
  globalThis.fakeFrames = frames;
  const open = async (url, options) => {
    const listeners = new Set();
    let end;
    const closed = new Promise((resolve) => {
      end = resolve;
    });
    const frame = {
      url,
      options,
      src: `${url}#:~:slicc-framebuster=${crypto.randomUUID()}`,
      closes: 0,
      listening: () => listeners.size,
      emit: (event) => {
        for (const listener of [...listeners]) listener(event);
      },
      end: () => end(),
    };
    frames.push(frame);
    return Object.freeze({
      src: frame.src,
      closed,
      close() {
        frame.closes += 1;
        end();
        return closed;
      },
      annotations: Object.freeze({
        on(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        mode: async () => true,
      }),
    });
  };
  Object.defineProperty(globalThis, 'sliccExtension', {
    configurable: true,
    writable: true,
    value: Object.freeze({ version, framebuster: Object.freeze({ version: 2, open }) }),
  });
}
