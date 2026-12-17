import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually, pressDeep, ready } from './bios.mjs';
import {
  dialog,
  ENTER,
  open,
  origin,
  runSix,
  showing,
  state,
  storage,
} from './six-upgrade-fixture.mjs';

const REPEAT_MS = 33;

const settled = (page) =>
  page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const box = document.querySelector('.six');
    return {
      state: box.dataset.state,
      modal: box.matches(':modal'),
      frames: document.querySelectorAll('iframe').length,
    };
  });

async function heldFrames(page) {
  const seen = [];
  await page.expose('pointed', (event) => seen.push(event));
  await page.init(() => {
    if (!location.pathname.startsWith('/7/')) return;
    const real = window.requestAnimationFrame.bind(window);
    const held = [];
    window.sixFrames = {
      hold: true,
      held: () => held.length,
      release() {
        this.hold = false;
        for (const next of held.splice(0)) real(next);
      },
    };
    window.requestAnimationFrame = (next) => {
      if (!window.sixFrames.hold || !document.querySelector('.six')?.open) return real(next);
      held.push(next);
      return 0;
    };
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click']) {
      addEventListener(
        type,
        (event) => {
          if (!event.target.closest?.('.six-move')) return;
          window.pointed(
            JSON.stringify({
              type,
              armed: 'armed' in document.querySelector('.six').dataset,
              trusted: event.isTrusted,
              pointer: event.pointerType,
              id: event.pointerId,
            })
          );
        },
        true
      );
    }
  });
  return seen;
}

async function unarmed(page) {
  await page.until(() => {
    const box = document.querySelector('.six');
    return (
      box?.dataset.state === 'asking' &&
      box.matches(':modal') &&
      !('armed' in box.dataset) &&
      window.sixFrames.held() > 0
    );
  });
  return page.until(() => {
    const move = document.querySelector('.six-move');
    const { x, y, width, height } = move.getBoundingClientRect();
    const point = { x: x + width / 2, y: y + height / 2 };
    return document.elementFromPoint(point.x, point.y)?.closest('.six-move') === move && point;
  });
}

async function armNow(page) {
  await page.evaluate(() => window.sixFrames.release());
  await page.until(() => 'armed' in document.querySelector('.six').dataset);
}

const unnamed = (events) => events.map(({ id, ...rest }) => rest);

async function shots(page, name) {
  for (const [color, width] of [
    ['light', 1280],
    ['dark', 1280],
    ['light', 420],
    ['dark', 420],
  ]) {
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: color }],
    });
    await page.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.until(
      (color, width) =>
        innerWidth === width &&
        document.documentElement.clientWidth === width &&
        matchMedia(`(prefers-color-scheme: ${color})`).matches,
      color,
      width
    );
    await page.screenshot(new URL(`six-${name}-${color}-${width}.png`, page.dir));
  }
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.send('Emulation.setEmulatedMedia', { features: [] });
}

test('Enter at the question declines, the next boot asks again, and messages from another frame or another origin are ignored', async (t) => {
  state.mode = 'spoof';
  const page = await open(t);
  const six = await dialog(page);
  await runSix(page);
  await page.goto(`${origin}/7/`);
  await showing(page, 'asking');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Not now');
  await page.enter();
  await ready(page);
  assert.deepEqual(six.states(), ['asking', 'closed']);
  assert.deepEqual(await storage(page), { marker: null, pending: null });

  await page.goto(`${origin}/7/`);
  await showing(page, 'asking');
  await page.evaluate(() => {
    let posted = false;
    addEventListener(
      'click',
      (event) => {
        if (posted || !event.target.closest?.('.six-move')) return;
        posted = true;
        window.postMessage(
          {
            type: 'slicc-six-upgrade',
            done: true,
            exportId: 'window',
            dir: '/slicc-v6-upgrade/window/',
          },
          location.origin
        );
      },
      true
    );
  });
  await pressDeep(page, '.six-move');
  await ready(page);
  const { marker, pending } = await storage(page);
  assert.equal(marker, 'upgraded');
  assert.match(pending, /^\/slicc-v6-upgrade\/[0-9a-f-]{36}\/$/);
  assert.deepEqual(six.states(), ['asking', 'closed', 'asking', 'moving', 'closed']);
  assert.deepEqual(page.errors, []);
});

test("from SLICC 6's gate the question focuses Move to seven, the address drops only from=six-gate, a reload asks with focus on Not now, and Escape still declines", async (t) => {
  state.mode = 'ok';
  const page = await open(t);
  const six = await dialog(page);
  await runSix(page);
  const asking = () =>
    page.evaluate(() => ({
      focused: document.activeElement?.textContent,
      address: location.href.slice(location.origin.length),
    }));
  const kept = '/7/?a=1&?from=six-gate&from=other&b=x%20y&c#keep=1';
  await page.goto(
    `${origin}/7/?a=1&from=six-gate&?from=six-gate&from=other&b=x%20y&c&from=six%2Dgate#keep=1`
  );
  await showing(page, 'asking');
  assert.deepEqual(await asking(), { focused: 'Move to SLICC 7', address: kept });

  await page.reload();
  await showing(page, 'asking');
  assert.deepEqual(await asking(), { focused: 'Not now', address: kept });

  await page.goto(`${origin}/7/?from=six-gate&#`);
  await showing(page, 'asking');
  assert.deepEqual(await asking(), { focused: 'Move to SLICC 7', address: '/7/?#' });
  await page.press('Escape');
  await ready(page);
  assert.deepEqual(six.states(), ['asking', 'asking', 'asking', 'closed']);
  assert.deepEqual(six.framed(), []);
  assert.deepEqual(await storage(page), { marker: null, pending: null });

  const tab = await page.tab();
  await runSix(tab);
  assert.equal(await tab.evaluate(() => location.pathname), '/');
  assert.deepEqual(page.errors, []);
});

test('when the browser refuses to rewrite the address, from=six-gate stays in it and the question keeps focus on Not now', async (t) => {
  state.mode = 'ok';
  const page = await open(t);
  const six = await dialog(page);
  await page.init(() => {
    if (!location.pathname.startsWith('/7/')) return;
    History.prototype.replaceState = () => {
      throw new DOMException('the test refuses the rewrite', 'SecurityError');
    };
  });
  await runSix(page);
  await page.goto(`${origin}/7/?from=six-gate&a=1`);
  await showing(page, 'asking');
  assert.deepEqual(
    await page.evaluate(() => ({
      focused: document.activeElement?.textContent,
      address: location.href.slice(location.origin.length),
    })),
    { focused: 'Not now', address: '/7/?from=six-gate&a=1' }
  );
  await page.press('Escape');
  await ready(page);
  assert.deepEqual(six.states(), ['asking', 'closed']);
  assert.deepEqual(await storage(page), { marker: null, pending: null });
});

test("an Enter held from SLICC 6's gate into the question moves nothing: no exporter until the key is released and pressed again", async (t) => {
  state.mode = 'ok';
  const page = await open(t);
  const six = await dialog(page);
  const presses = [];
  await page.expose('held', (event) => presses.push(event));
  await page.init(() => {
    if (!location.pathname.startsWith('/7/')) return;
    addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Enter') return;
        const box = document.querySelector('.six');
        window.held(
          JSON.stringify({
            repeat: event.repeat,
            on: document.activeElement?.textContent ?? null,
            armed: !!box && 'armed' in box.dataset,
            state: box?.dataset.state ?? null,
          })
        );
      },
      true
    );
  });
  await runSix(page);
  const key = (type, autoRepeat = false) =>
    page.send(
      'Input.dispatchKeyEvent',
      { ...ENTER, type, autoRepeat, ...(type === 'keyDown' ? { text: '\r' } : {}) },
      5000
    );
  await key('keyDown');
  let holding = true;
  const holder = (async () => {
    while (holding) {
      await key('keyDown', true).catch(() => {});
      await new Promise((done) => setTimeout(done, REPEAT_MS));
    }
  })();
  const onMove = () =>
    presses.filter(
      (press) =>
        press.repeat && press.on === 'Move to SLICC 7' && press.armed && press.state === 'asking'
    );
  try {
    await page.goto(`${origin}/7/?from=six-gate`);
    await showing(page, 'asking');
    await eventually(() =>
      assert.ok(
        onMove().length >= 10,
        `only ${onMove().length} repeats reached an armed Move, last ${JSON.stringify(presses.at(-1))}`
      )
    );
  } finally {
    holding = false;
    await holder;
  }
  const still = () =>
    page.evaluate(() => ({
      state: document.querySelector('.six').dataset.state,
      focused: document.activeElement?.textContent,
      frames: document.querySelectorAll('iframe').length,
    }));
  assert.deepEqual(await still(), { state: 'asking', focused: 'Move to SLICC 7', frames: 0 });
  assert.deepEqual(six.states(), ['asking']);
  assert.deepEqual(six.framed(), []);
  await key('keyUp');
  assert.deepEqual(await still(), { state: 'asking', focused: 'Move to SLICC 7', frames: 0 });
  assert.deepEqual(await storage(page), { marker: null, pending: null });

  await page.press('Enter');
  await ready(page);
  assert.deepEqual(six.states(), ['asking', 'moving', 'closed']);
  assert.deepEqual(six.framed(), [{ type: 'framed', src: `${origin}/upgrade-to-seven.html` }]);
  assert.equal((await storage(page)).marker, 'upgraded');
  assert.deepEqual(page.errors, []);
});

test('a pointer press on Move to seven that began before the question was armed moves nothing: no exporter until a fresh click', async (t) => {
  state.mode = 'ok';
  const page = await open(t);
  const six = await dialog(page);
  const seen = await heldFrames(page);
  await runSix(page);
  await page.goto(`${origin}/7/`);
  const at = await unarmed(page);
  const mouse = (type) =>
    page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  await mouse('mousePressed');
  await eventually(() =>
    assert.deepEqual(unnamed(seen), [
      { type: 'pointerdown', armed: false, trusted: true, pointer: 'mouse' },
    ])
  );
  await armNow(page);
  await mouse('mouseReleased');
  await eventually(() =>
    assert.deepEqual(unnamed(seen), [
      { type: 'pointerdown', armed: false, trusted: true, pointer: 'mouse' },
      { type: 'pointerup', armed: true, trusted: true, pointer: 'mouse' },
      { type: 'click', armed: true, trusted: true, pointer: 'mouse' },
    ])
  );
  assert.deepEqual(await settled(page), { state: 'asking', modal: true, frames: 0 });
  assert.deepEqual(six.states(), ['asking']);
  assert.deepEqual(six.framed(), []);
  assert.deepEqual(await storage(page), { marker: null, pending: null });

  await pressDeep(page, '.six-move');
  await ready(page);
  assert.deepEqual(unnamed(seen.slice(3)), [
    { type: 'pointerdown', armed: true, trusted: true, pointer: 'mouse' },
    { type: 'pointerup', armed: true, trusted: true, pointer: 'mouse' },
    { type: 'click', armed: true, trusted: true, pointer: 'mouse' },
  ]);
  assert.deepEqual(six.states(), ['asking', 'moving', 'closed']);
  assert.deepEqual(six.framed(), [{ type: 'framed', src: `${origin}/upgrade-to-seven.html` }]);
  assert.equal((await storage(page)).marker, 'upgraded');
  assert.deepEqual(page.errors, []);
});

test("a canceled touch that pressed Move after arming doesn't let a pen that pressed it before arming move", async (t) => {
  state.mode = 'ok';
  const page = await open(t);
  const six = await dialog(page);
  const seen = await heldFrames(page);
  await runSix(page);
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  t.after(() =>
    page.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {})
  );
  await page.goto(`${origin}/7/`);
  const at = await unarmed(page);
  const pen = (type) =>
    page.send('Input.dispatchMouseEvent', {
      type,
      ...at,
      button: 'left',
      clickCount: 1,
      pointerType: 'pen',
    });
  const of = (type, pointer) =>
    seen.filter((event) => event.type === type && event.pointer === pointer);
  await pen('mousePressed');
  await eventually(() =>
    assert.deepEqual(unnamed(seen), [
      { type: 'pointerdown', armed: false, trusted: true, pointer: 'pen' },
    ])
  );
  const penId = seen[0].id;
  await armNow(page);
  await page.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: at.x + 8, y: at.y, id: 1 }],
  });
  await eventually(() => assert.equal(of('pointerdown', 'touch').length, 1, JSON.stringify(seen)));
  const touch = of('pointerdown', 'touch')[0];
  assert.deepEqual(
    { armed: touch.armed, trusted: touch.trusted, other: touch.id !== penId },
    { armed: true, trusted: true, other: true }
  );
  await page.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await eventually(() =>
    assert.deepEqual(unnamed(of('pointercancel', 'touch')), [
      { type: 'pointercancel', armed: true, trusted: true, pointer: 'touch' },
    ])
  );
  await pen('mouseReleased');
  await eventually(() =>
    assert.deepEqual(of('click', 'pen'), [
      { type: 'click', armed: true, trusted: true, pointer: 'pen', id: penId },
    ])
  );
  assert.deepEqual(of('click', 'touch'), []);
  assert.deepEqual(await settled(page), { state: 'asking', modal: true, frames: 0 });
  assert.deepEqual(six.states(), ['asking']);
  assert.deepEqual(six.framed(), []);
  assert.deepEqual(await storage(page), { marker: null, pending: null });

  await pressDeep(page, '.six-move');
  await ready(page);
  assert.deepEqual(six.states(), ['asking', 'moving', 'closed']);
  assert.deepEqual(six.framed(), [{ type: 'framed', src: `${origin}/upgrade-to-seven.html` }]);
  assert.equal((await storage(page)).marker, 'upgraded');
  assert.deepEqual(page.errors, []);
});

test('a script click on an armed Move to seven moves nothing, and a real Enter then moves', async (t) => {
  state.mode = 'ok';
  const page = await open(t);
  const six = await dialog(page);
  await runSix(page);
  await page.goto(`${origin}/7/?from=six-gate`);
  await showing(page, 'asking');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Move to SLICC 7');
  await page.evaluate(() => {
    const move = document.querySelector('.six-move');
    move.click();
    move.dispatchEvent(new PointerEvent('click', { bubbles: true, pointerType: '' }));
    move.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    move.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
    move.dispatchEvent(new PointerEvent('click', { bubbles: true, pointerType: 'mouse' }));
  });
  assert.deepEqual(await settled(page), { state: 'asking', modal: true, frames: 0 });
  assert.deepEqual(six.states(), ['asking']);
  assert.deepEqual(six.framed(), []);
  assert.deepEqual(await storage(page), { marker: null, pending: null });

  await page.press('Enter');
  await ready(page);
  assert.deepEqual(six.states(), ['asking', 'moving', 'closed']);
  assert.deepEqual(six.framed(), [{ type: 'framed', src: `${origin}/upgrade-to-seven.html` }]);
  assert.equal((await storage(page)).marker, 'upgraded');
  assert.deepEqual(page.errors, []);
});

test('the question, from SLICC 6 and from its gate, the progress and the failure, in light and dark at 1280 and 420', async (t) => {
  state.mode = 'slow';
  const page = await open(t);
  const six = await dialog(page);
  await runSix(page);
  await page.goto(`${origin}/7/`);
  await showing(page, 'asking');
  await shots(page, 'asking');
  await page.goto(`${origin}/7/?from=six-gate`);
  await showing(page, 'asking');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Move to SLICC 7');
  await shots(page, 'asking-gate');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Move to SLICC 7');
  await page.enter();
  await page.until(
    () => document.querySelector('.six-progress')?.textContent === 'Writing the export: 0 of 1'
  );
  assert.deepEqual(six.states(), ['asking', 'asking', 'moving']);
  assert.equal(await page.evaluate(() => document.querySelector('.six-bar').value), 0);
  await page.press('Escape');
  assert.equal(
    await page.evaluate(() => {
      const box = document.querySelector('.six');
      return `${box.dataset.state} ${box.matches(':modal')}`;
    }),
    'moving true'
  );
  await shots(page, 'moving');
  assert.deepEqual(await storage(page), { marker: null, pending: null });

  state.mode = 'error';
  const failing = await page.tab();
  await page.close();
  await failing.goto(`${origin}/7/`);
  await showing(failing, 'asking');
  await pressDeep(failing, '.six-move');
  await showing(failing, 'failed');
  await shots(failing, 'failed');
  assert.deepEqual(page.errors, []);
});
