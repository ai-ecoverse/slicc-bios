import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { boot, run, screen, shows } from '../bios.mjs';
import { launch } from '../chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const faux = () => {
  globalThis.sliccKernelDebug = true;
  window.faux = { answer: 'once', seen: [], held: [], aborted: [] };
  globalThis.sliccCaptureAgent = {
    approveCapture: async (request, options) => {
      window.faux.seen.push(request.kind);
      options?.signal?.addEventListener('abort', () =>
        window.faux.aborted.push(options.signal.reason?.message ?? null)
      );
      const { answer } = window.faux;
      if (answer === 'hold') return new Promise((resolve) => window.faux.held.push(resolve));
      return answer;
    },
  };
  window.deep = (selector) => {
    const walk = (root) => {
      const found = root.querySelector(selector);
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && walk(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return walk(document);
  };
  window.clickItems = () =>
    document
      .querySelector('slicc-app')
      ?.model?.approvals?.list()
      .filter((item) => item.kind === 'click') ?? [];
  window.chips = () =>
    [...(window.deep('[data-surface="live"]')?.querySelectorAll('[data-id]') ?? [])].map((chip) =>
      chip.textContent.replace(/\s+/g, ' ').trim()
    );
  window.prompted = 0;
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function (...args) {
    if (this.getRootNode()?.host?.localName === 'slicc-confirm') window.prompted += 1;
    return showModal.apply(this, args);
  };
  window.displays = [];
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    configurable: true,
    value: async () => {
      window.displays.push({ active: navigator.userActivation.isActive });
      throw new DOMException('the picker is not part of this test', 'NotAllowedError');
    },
  });
};

async function seven(t) {
  const page = await chrome.page(t);
  await page.init(faux);
  await boot(page);
  return page;
}

const answer = (page, value) =>
  page.evaluate((value) => {
    window.faux.answer = value;
  }, value);

const CLICK_MS = 300000;
const DECIDING = 'waiting for the agent to answer the request to capture';
const UNANSWERED = "the agent couldn't answer the request to capture";
const ANSWER_MS = 360000;
const count = (text, part) => text.split(part).length - 1;

test('on the real clock, a click nobody answers times out after 5 minutes with nobody clicked within 5 min, and the terminal program exits 1', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await seven(t);
  await run(
    page,
    `sleep 8; printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "late $?"`
  );
  await page.until(() => window.clickItems().length === 1);
  const started = Date.now();
  await shows(page, 'nobody clicked within 5 min', CLICK_MS + 60000);
  await shows(page, 'late 1');
  const took = Date.now() - started;
  assert.ok(took >= CLICK_MS - 5000 && took < CLICK_MS + 60000, `refused after ${took} ms`);
  await page.until(() => window.clickItems().length === 0);
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.deepEqual(page.errors, []);
});

test('on the real clock, an agent that never answers is refused after 6 min with the agent couldn’t answer, the terminal program exits 1, its late answer opens nothing, and the next request goes to the agent', {
  timeout: 12 * 60 * 1000,
}, async (t) => {
  const page = await seven(t);
  await answer(page, 'hold');
  const started = Date.now();
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "unanswered $?"`
  );
  await shows(page, DECIDING);
  assert.equal(await page.evaluate(() => window.faux.held.length), 1);
  await shows(page, UNANSWERED, ANSWER_MS + 60000);
  await shows(page, 'unanswered 1');
  const took = Date.now() - started;
  assert.ok(took >= ANSWER_MS - 5000 && took < ANSWER_MS + 60000, `refused after ${took} ms`);
  assert.equal(count(await screen(page), DECIDING), 1);
  assert.deepEqual(await page.evaluate(() => window.faux.aborted), [UNANSWERED]);
  assert.equal(await page.evaluate(() => window.prompted), 0);

  await page.evaluate(() => {
    for (const resolve of window.faux.held) resolve('once');
  });
  await answer(page, { answer: 'deny', message: 'capture: after the late answer' });
  await run(
    page,
    `printf '%s\\n' '{"kind":"capture.screen","type":"image/png"}' | cat > /dev/embedder; echo "next $?"`
  );
  await shows(page, 'capture: after the late answer');
  await shows(page, 'next 1');
  assert.deepEqual(await page.evaluate(() => window.faux.seen), [
    'capture.screen',
    'capture.screen',
  ]);
  assert.equal(await page.evaluate(() => window.displays.length), 0);
  assert.deepEqual(await page.evaluate(() => window.clickItems()), []);
  assert.deepEqual(await page.evaluate(() => window.chips()), []);
  assert.equal(await page.evaluate(() => window.prompted), 0);
  assert.equal(count(await screen(page), DECIDING), 1);
  assert.deepEqual(page.errors, []);
});
