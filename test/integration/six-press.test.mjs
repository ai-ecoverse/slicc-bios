import assert from 'node:assert/strict';
import { test } from 'node:test';

const SIX = new URL('../../src/sw/six.js', import.meta.url).href;
let loads = 0;
const fresh = () => import(`${SIX}?press=${++loads}`);

const MOVE = { left: 0, right: 100, top: 0, bottom: 40 };

function element(name) {
  const listeners = {};
  return {
    name,
    hidden: false,
    textContent: '',
    dataset: {},
    open: false,
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    focus() {},
    addEventListener(type, fn) {
      listeners[type] = fn;
    },
    fire(type, event = {}) {
      listeners[type]?.({ type, target: this, ...event });
    },
    contains(node) {
      return node === this;
    },
    removeAttribute() {},
  };
}

function page() {
  const parts = {
    '.six-title': element('title'),
    '.six-body': element('body'),
    '.six-progress': element('line'),
    '.six-bar': element('bar'),
    '.six-move': element('move'),
    '.six-later': element('later'),
  };
  const box = element('box');
  box.querySelector = (selector) => parts[selector];
  const move = parts['.six-move'];
  const root = element('root');
  const frames = [];
  const doc = {
    querySelector: (selector) => (selector === '.six' ? box : element('splash')),
    defaultView: { requestAnimationFrame: (fn) => frames.push(fn) },
    addEventListener: (type, fn) => root.addEventListener(type, fn),
    elementFromPoint: (x, y) =>
      x >= MOVE.left && x < MOVE.right && y >= MOVE.top && y < MOVE.bottom ? move : box,
  };
  const arm = () => {
    for (let frame = 0; frame < 2; frame += 1) for (const next of frames.splice(0)) next();
    assert.equal('armed' in box.dataset, true);
  };
  return { doc, box, move, later: parts['.six-later'], root, arm };
}

async function asking() {
  const { sixDialog } = await fresh();
  const at = page();
  let answer = null;
  const asked = sixDialog(at.doc)
    .ask({ gate: true })
    .then((value) => {
      answer = value;
    });
  const open = async () => {
    await new Promise((done) => setImmediate(done));
    return answer === null;
  };
  const decline = async () => {
    at.later.fire('click', { isTrusted: true, detail: 0 });
    await asked;
    return answer;
  };
  return { ...at, asked, open, decline, answer: () => answer };
}

const down = (pointerId, pointerType = 'touch') => ({ isTrusted: true, pointerType, pointerId });
const click = (fields) => ({
  isTrusted: true,
  pointerType: '',
  pointerId: -1,
  detail: 0,
  ...fields,
});
const tap = (pointerId, pointerType = 'touch') => click({ pointerType, pointerId, detail: 1 });
const lift = (pointerId, x, y) => ({ pointerId, clientX: x, clientY: y, target: undefined });

test("a pointer click with no usable pointerId is refused, and leaves another contact's press in place", async () => {
  const q = await asking();
  q.move.fire('pointerdown', down(1));
  q.arm();
  q.move.fire('pointerdown', down(2));
  for (const idless of [
    { isTrusted: true, detail: 1 },
    { isTrusted: true, detail: 1, pointerType: 'touch' },
    { isTrusted: true, detail: 0, pointerType: 'pen' },
    click({ pointerType: 'mouse', detail: 1 }),
    click({ pointerType: 'touch', pointerId: undefined, detail: 1 }),
  ]) {
    q.move.fire('click', idless);
    assert.equal(await q.open(), true, JSON.stringify(idless));
  }
  q.move.fire('click', tap(1));
  assert.equal(await q.open(), true);
  q.move.fire('click', tap(2));
  assert.equal(await q.open(), false, "the second contact's own click was refused");
  await q.asked;
  assert.equal(q.answer(), true);
});

test('a click with detail 0 and no pointer, as from the keyboard or assistive technology, still counts once armed', async () => {
  for (const plain of [click(), { isTrusted: true, detail: 0 }]) {
    const q = await asking();
    q.move.fire('pointerdown', down(1));
    q.move.fire('click', plain);
    assert.equal(await q.open(), true);
    q.arm();
    q.move.fire('click', plain);
    assert.equal(await q.open(), false, 'an armed click with no pointer was refused');
    await q.asked;
    assert.equal(q.answer(), true);
  }
});

test("a release off Move forgets the press even when pointer capture keeps pointerup's target on Move", async () => {
  const off = await asking();
  off.arm();
  off.move.fire('pointerdown', down(3));
  off.root.fire('pointerup', { ...lift(3, 300, 300), target: off.move });
  off.move.fire('click', tap(3));
  assert.equal(await off.open(), true);
  assert.equal(await off.decline(), false);

  const on = await asking();
  on.arm();
  on.move.fire('pointerdown', down(4));
  on.root.fire('pointerup', { ...lift(4, 50, 20), target: on.box });
  on.move.fire('click', tap(4));
  assert.equal(await on.open(), false, 'a press released on Move was refused');
  await on.asked;
  assert.equal(on.answer(), true);
});
