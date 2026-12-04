import assert from 'node:assert/strict';
import { test } from 'node:test';

const SIX = new URL('../../src/sw/six.js', import.meta.url).href;
const WWW = 'https://www.sliccy.ai';
let loads = 0;
const fresh = () => import(`${SIX}?gate=${++loads}`);

function browser(href, { refuse = false } = {}) {
  let at = href;
  const replaced = [];
  const win = {
    location: {
      get href() {
        return at;
      },
    },
    history: {
      state: { kept: true },
      replaceState(state, title, next) {
        replaced.push({ state, title, next });
        if (refuse) throw new DOMException('refused', 'SecurityError');
        at = new URL(next).href;
      },
    },
  };
  return { win, replaced, href: () => at };
}

test('from=six-gate is read once and leaves the address, and every other query segment keeps its bytes, with the fragment', async () => {
  const cases = [
    ['/7/?from=six-gate', '/7/'],
    ['/7/?from=six-gate#keep=1', '/7/#keep=1'],
    ['/7/?a=1&from=six-gate&b=x%20y+z&c', '/7/?a=1&b=x%20y+z&c'],
    ['/7/?from=other&from=six-gate&from=six%2Dgate&fr%6Fm=six-gate&from=', '/7/?from=other&from='],
    ['/7/?stay&from=six-gate&&d=%E2%9C%93#seat=1&x', '/7/?stay&&d=%E2%9C%93#seat=1&x'],
    ['/7/?from=six-gate&x=1#', '/7/?x=1#'],
    ['/7/?from=six-gate#', '/7/#'],
    ['/7/?from=six-gate&', '/7/?'],
    ['/7/?&from=six-gate', '/7/?'],
    ['/7/?from=six-gate&&', '/7/?&'],
    ['//7/?from=six-gate&a=1#b', '//7/?a=1#b'],
    ['//evil.example/?from=six-gate', '//evil.example/'],
    ['/7/?a=1&?from=six-gate&from=six-gate', '/7/?a=1&?from=six-gate'],
    ['/7/?from=six-gate#from=six-gate?x', '/7/#from=six-gate?x'],
  ];
  for (const [from, to] of cases) {
    const { sixGate } = await fresh();
    const page = browser(`${WWW}${from}`);
    assert.equal(sixGate(page.win), true, from);
    assert.deepEqual(
      page.replaced,
      [{ state: { kept: true }, title: '', next: `${WWW}${to}` }],
      from
    );
    assert.equal(page.href(), `${WWW}${to}`, from);
  }
});

test('an address without an exact from=six-gate is left alone and reads as no gate', async () => {
  for (const from of [
    '/7/',
    '/7/?',
    '/7/?#',
    '/7/?from=six',
    '/7/?from=six-gate-x&a=1',
    '/7/?gate=six-gate',
    '/7/?from=six-gate=1',
    '/7/?from=six+gate',
    '/7/?from',
    '/7/?a=1&?from=six-gate',
    '/7/?%3Ffrom=six-gate',
    '/7/?from%3Dsix-gate',
    '/7/?from=six-gate%',
    '/7/?from=%E0%A4%A&from=six-gate%ZZ',
    '/7/#from=six-gate',
    '//7/?gate',
  ]) {
    const { sixGate } = await fresh();
    const page = browser(`${WWW}${from}`);
    assert.equal(sixGate(page.win), false, from);
    assert.deepEqual(page.replaced, [], from);
    assert.equal(page.href(), `${WWW}${from}`, from);
  }
});

test('when the browser refuses the rewrite, the gate stays off, so the question keeps focus on Not now', async () => {
  const { sixGate, upgradeSix } = await fresh();
  const page = browser(`${WWW}/7/?from=six-gate&a=1`, { refuse: true });
  assert.equal(sixGate(page.win), false);
  assert.equal(page.replaced.length, 1);
  assert.equal(page.href(), `${WWW}/7/?from=six-gate&a=1`);
  assert.equal(sixGate(browser(`${WWW}/7/?from=six-gate`).win), false);
  const seen = [];
  await upgradeSix({
    root: {},
    storage: {},
    cookies: {},
    container: {},
    origin: WWW,
    dialog: {
      ask: async (options) => {
        seen.push(options);
        return false;
      },
      close() {},
    },
    run: () => assert.fail('a declined question moved SLICC 6'),
    gate: sixGate(page.win),
  });
  assert.deepEqual(seen, [{ gate: false }]);
});

test('a later read keeps the first answer and touches the address no more, so the question sees the value read before it was removed', async () => {
  const { sixGate } = await fresh();
  const gated = browser(`${WWW}/7/?from=six-gate&a=1`);
  assert.equal(sixGate(gated.win), true);
  assert.equal(sixGate(gated.win), true);
  assert.equal(gated.replaced.length, 1);
  const again = browser(`${WWW}/7/?from=six-gate`);
  assert.equal(sixGate(again.win), true);
  assert.deepEqual(again.replaced, []);

  const plain = await fresh();
  const none = browser(`${WWW}/7/`);
  assert.equal(plain.sixGate(none.win), false);
  const late = browser(`${WWW}/7/?from=six-gate`);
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
      origin: WWW,
      dialog,
      run: () => assert.fail('a declined question moved SLICC 6'),
      gate,
    });
    assert.equal(result, null);
    assert.deepEqual(seen, [['ask', { gate }], ['close']]);
  }
});
