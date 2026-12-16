import assert from 'node:assert/strict';
import test from 'node:test';
import { observeNavigationNotice } from './native-notice-observer.mjs';

const confirmed = 'Seven’s guard blocked navigation to reading.test (failed-proof).';
const unconfirmed =
  'Seven’s guard asked to block navigation to reading.test (protected), but the browser did not confirm it.';

function surface(t, initial) {
  let notify,
    body = initial,
    visible = true;
  const card = { checkVisibility: () => visible, querySelector: () => ({ textContent: body }) };
  const root = { querySelectorAll: () => (body == null ? [] : [card]) };
  const host = { shadowRoot: root, isConnected: true, checkVisibility: () => true };
  const panel = { shadowRoot: { querySelector: () => host } };
  const dock = { api: { panels: [{ id: 'chat:fixture' }] }, content: () => panel };
  const globals = {
    document: { querySelector: () => ({ dock }) },
    MutationObserver: class {
      constructor(fn) {
        notify = fn;
      }
      observe(at) {
        assert.equal(at, root);
      }
      disconnect() {
        notify = null;
      }
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else delete globalThis[key];
    });
  }
  const observer = observeNavigationNotice();
  return {
    observer,
    host,
    show(text, shown = true) {
      body = text;
      visible = shown;
      notify?.();
    },
  };
}

for (const [text, expected] of [
  [confirmed, { status: 'confirmed', reason: 'failed-proof' }],
  [unconfirmed, { status: 'unconfirmed', reason: 'protected' }],
])
  test(`a fresh visible card yields ${expected.status} and only its fixed reason`, async (t) => {
    const { observer, show } = surface(t);
    observer.begin();
    const seen = observer.result();
    show(text);
    assert.deepEqual(await seen, expected);
  });

for (const label of [
  'pre-existing',
  'before root request',
  'other host',
  'hidden',
  'conflicting cards',
])
  test(`notice attribution is ambiguous: ${label}`, async (t) => {
    const { observer, show } = surface(t, label === 'pre-existing' ? confirmed : undefined);
    if (label === 'before root request') {
      show(confirmed);
      show(null);
    }
    observer.begin();
    if (label === 'other host') show(confirmed.replace('reading.test', 'other.invalid'));
    if (label === 'hidden') show(confirmed, false);
    if (label === 'conflicting cards') show(unconfirmed);
    show(confirmed);
    assert.deepEqual(await observer.result(), { status: 'ambiguous' });
  });

test('no rendered guard card by the bound is not-observed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { observer } = surface(t);
  observer.begin();
  const seen = observer.result();
  t.mock.timers.tick(7500);
  assert.deepEqual(await seen, { status: 'not-observed' });
});

test('a lost notice surface is unavailable', async (t) => {
  const { observer, host, show } = surface(t);
  observer.begin();
  host.isConnected = false;
  show(confirmed);
  assert.deepEqual(await observer.result(), { status: 'unavailable' });
});
