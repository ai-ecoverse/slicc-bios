import assert from 'node:assert/strict';
import { test } from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { engine } from '@ai-ecoverse/slicc-browsers/protected.mjs';
import { RELAY } from '../../src/seed/adobe.js';
import { pickBrowserOpen } from '../../src/seed/cdp.js';
import { debuggerRouteSupported } from '../../src/seed/debugger.js';
import { guardProtected } from '../../src/seed/guard.js';
import { guardRoute } from './guard-route.mjs';

const own = 'https://route-policy.invalid';
const ordinary = 'https://ordinary.invalid/page';
const cutOnly = ordinary + '?destination=' + new URL(RELAY).host;
const { schema, seven, protectedOrigins, refusals } = catalog;
const reference = engine({
  catalog: { schema, seven, protectedOrigins, refusals },
  extraOrigins: [own],
});

function picker(t) {
  const unopened = () =>
    assert.fail('selecting the route must not open a transport or invoke its frame reader');
  for (const [key, value] of Object.entries({
    WebSocket: unopened,
    crestDevTools: { webSocketDebuggerUrl: 'ws://unused.invalid/devtools/browser/test' },
  })) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else delete globalThis[key];
    });
  }
  const extension = { version: '7.15.8', cdp: { on: unopened, send: unopened }, frames: unopened };
  const link = {
    label: 'fixture',
    mode: 'local',
    peer: { version: '1.83.10' },
    exit: { browsers: () => [{ id: 'page', seven: true }], cdp: unopened },
  };
  const links = () => ({ links: new Map([['fixture', link]]) });
  return {
    extension,
    pick: (runtime, ext = null) => pickBrowserOpen(links, { runtime, extension: ext }),
  };
}

async function checkGuard(route, frames, { hint, debuggerEnabled, selectedDevtools, cut }) {
  let guard,
    closes = 0;
  const sent = [];
  const raw = {
    captureGuard(candidate) {
      guard = candidate;
    },
    close() {
      closes++;
    },
    send(text) {
      const m = JSON.parse(text);
      sent.push(m);
      assert.equal(m.method, 'Browser.getVersion', 'no other command belongs on the fixture wire');
      queueMicrotask(() =>
        raw.onmessage(
          JSON.stringify({ id: m.id, result: { product: 'fixture', slicc: { route: 'backend' } } })
        )
      );
    },
  };
  const client = guardProtected(raw, [own], new Map(), route, frames);
  let timer;
  try {
    assert.equal(Object.hasOwn(guard, 'removalKeys'), selectedDevtools);
    if (selectedDevtools) assert.equal(guard.removalKeys.size, 0);
    assert.equal(guard.debuggerSupported, debuggerEnabled);
    assert.equal(debuggerRouteSupported(route), debuggerEnabled);
    assert.strictEqual(guard.privateFrames, frames);
    assert.equal(guard.extensionFrames, hint === 'extension');
    for (const [url, protectedPage] of [
      [own + '/document', true],
      [ordinary, false],
    ]) {
      const facts = { type: 'page', url };
      assert.equal(reference.url(url), protectedPage);
      assert.deepEqual(guard.is.targetClass(facts), reference.targetClass(facts));
      assert.equal(guard.is.url(url), protectedPage);
    }
    assert.equal(reference.url(cutOnly), false);
    assert.equal(
      guard.is.url(cutOnly),
      cut,
      'only a linked guard applies the BIOS callback-host cut'
    );
    const packet = { id: 1, method: 'Browser.getVersion' };
    const reply = new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('no Browser.getVersion reply; sent ' + JSON.stringify(sent))),
        1500
      );
      client.onmessage = (text) => {
        const m = JSON.parse(text);
        if (m.id === packet.id) resolve(m);
      };
    });
    client.send(JSON.stringify(packet));
    assert.deepEqual(await reply, {
      id: 1,
      result: { product: 'fixture', slicc: { route: hint } },
    });
    assert.deepEqual(sent, [packet]);
  } finally {
    clearTimeout(timer);
    client.close();
  }
  assert.equal(closes, 1);
}

const devtools = { hint: 'devtools', debuggerEnabled: false, selectedDevtools: true, cut: false };
for (const selection of ['explicit', 'default'])
  test('the ' + selection + ' DevTools opener supplies the selected guard route', async (t) => {
    const { pick, extension } = picker(t);
    const chosen = selection === 'explicit' ? pick('devtools', extension) : pick();
    assert.deepEqual(chosen.route, guardRoute('devtools'));
    assert.deepEqual(chosen.route, { kind: 'devtools' });
    assert.equal(typeof chosen.open, 'function');
    assert.equal(chosen.host, undefined);
    assert.equal(chosen.frames, undefined);
    await checkGuard(chosen.route, chosen.frames, devtools);
  });

test('a direct guard with no selected route retains the legacy DevTools hint but not removal eligibility', async () => {
  await checkGuard(undefined, undefined, { ...devtools, selectedDevtools: false });
});
test('an unknown direct descriptor does not select the DevTools removal path', async () => {
  await checkGuard({ kind: 'other' }, undefined, {
    ...devtools,
    hint: 'other',
    selectedDevtools: false,
  });
});

test('the extension opener keeps its own route version and frame reader', async (t) => {
  const { pick, extension } = picker(t);
  const chosen = pick(undefined, extension);
  assert.deepEqual(chosen.route, { kind: 'extension', version: extension.version });
  assert.deepEqual(pick('extension', extension).route, chosen.route);
  assert.strictEqual(chosen.host, extension.cdp);
  assert.equal(typeof chosen.frames, 'function');
  await checkGuard(chosen.route, chosen.frames, {
    hint: 'extension',
    debuggerEnabled: true,
    selectedDevtools: false,
    cut: false,
  });
});
test('named and fallback link selection preserve the peer version and link-only cut', async (t) => {
  const { pick, extension } = picker(t);
  const named = pick('fixture/page', extension);
  Object.defineProperty(globalThis, 'crestDevTools', { configurable: true, value: undefined });
  const fallback = pick();
  assert.deepEqual(named.route, { kind: 'link', version: '1.83.10' });
  assert.deepEqual(fallback.route, named.route);
  assert.equal(named.frames, undefined);
  assert.equal(fallback.frames, undefined);
  assert.throws(() => pick('devtools', extension), /no DevTools port/);
  await checkGuard(fallback.route, fallback.frames, {
    hint: 'link',
    debuggerEnabled: true,
    selectedDevtools: false,
    cut: true,
  });
});
