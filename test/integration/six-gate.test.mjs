import assert from 'node:assert/strict';
import { test } from 'node:test';

const SIX = new URL('../../src/sw/six.js', import.meta.url).href;
let loads = 0;
const fresh = () => import(`${SIX}?gate=${++loads}`);

function browser(href) {
  const url = new URL(href);
  const replaced = [];
  const win = {
    location: {
      get pathname() {
        return url.pathname;
      },
      get search() {
        return url.search;
      },
      get hash() {
        return url.hash;
      },
    },
    history: {
      state: { kept: true },
      replaceState(state, title, next) {
        replaced.push({ state, title, next });
        const moved = new URL(next, url);
        url.search = moved.search;
        url.hash = moved.hash;
      },
    },
  };
  return { win, replaced, href: () => url.href };
}

test('from=six-gate is read once and leaves the address, and every other query parameter keeps its bytes, with the fragment', async () => {
  const cases = [
    ['/7/?from=six-gate', '/7/'],
    ['/7/?from=six-gate#keep=1', '/7/#keep=1'],
    ['/7/?a=1&from=six-gate&b=x%20y+z&c', '/7/?a=1&b=x%20y+z&c'],
    ['/7/?from=other&from=six-gate&from=six%2Dgate&from=', '/7/?from=other&from='],
    ['/7/?stay&from=six-gate&&d=%E2%9C%93#seat=1&x', '/7/?stay&&d=%E2%9C%93#seat=1&x'],
  ];
  for (const [from, to] of cases) {
    const { sixGate } = await fresh();
    const page = browser(`https://www.sliccy.ai${from}`);
    assert.equal(sixGate(page.win), true, from);
    assert.deepEqual(page.replaced, [{ state: { kept: true }, title: '', next: to }], from);
    assert.equal(page.href(), `https://www.sliccy.ai${to}`, from);
  }
});

test('an address without from=six-gate is left alone and reads as no gate', async () => {
  for (const from of [
    '/7/',
    '/7/?from=six',
    '/7/?from=six-gate-x&a=1',
    '/7/?gate=six-gate',
    '/7/?from=six-gate=1',
    '/7/#from=six-gate',
  ]) {
    const { sixGate } = await fresh();
    const page = browser(`https://www.sliccy.ai${from}`);
    assert.equal(sixGate(page.win), false, from);
    assert.deepEqual(page.replaced, [], from);
    assert.equal(page.href(), `https://www.sliccy.ai${from}`, from);
  }
});

test('a later read keeps the first answer and touches the address no more, so the question sees the value read before it was removed', async () => {
  const { sixGate } = await fresh();
  const gated = browser('https://www.sliccy.ai/7/?from=six-gate&a=1');
  assert.equal(sixGate(gated.win), true);
  assert.equal(sixGate(gated.win), true);
  assert.equal(gated.replaced.length, 1);
  const again = browser('https://www.sliccy.ai/7/?from=six-gate');
  assert.equal(sixGate(again.win), true);
  assert.deepEqual(again.replaced, []);

  const plain = await fresh();
  const none = browser('https://www.sliccy.ai/7/');
  assert.equal(plain.sixGate(none.win), false);
  const late = browser('https://www.sliccy.ai/7/?from=six-gate');
  assert.equal(plain.sixGate(late.win), false);
  assert.deepEqual(late.replaced, []);
});

test('the move question gets the gate it was read with, and a declined question boots seven without moving', async () => {
  for (const gate of [true, false]) {
    const { upgradeSix } = await fresh();
    const seen = [];
    const dialog = {
      ask: async (options) => {
        seen.push(['ask', options]);
        return false;
      },
      close: () => seen.push(['close']),
    };
    const result = await upgradeSix({
      root: {},
      storage: {},
      cookies: {},
      container: {},
      origin: 'https://www.sliccy.ai',
      dialog,
      run: () => assert.fail('a declined question moved SLICC 6'),
      gate,
    });
    assert.equal(result, null);
    assert.deepEqual(seen, [['ask', { gate }], ['close']]);
  }
});
