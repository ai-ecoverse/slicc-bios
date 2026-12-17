import assert from 'node:assert/strict';
import { after } from 'node:test';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });

after(() => chrome.close());

const faux = () => {
  globalThis.sliccKernelDebug = true;
  window.faux = { answer: 'once', seen: [], held: [], aborted: [] };
  globalThis.sliccCaptureAgent = {
    approveCapture: async (request, options) => {
      window.faux.seen.push({
        kind: request.kind,
        options: request.options,
        tag: request.stamp?.tag ?? null,
        tags: request.stamp?.tags ?? [],
        users: request.stamp?.users ?? null,
        label: request.label ?? null,
        signal: options?.signal instanceof AbortSignal,
      });
      options?.signal?.addEventListener('abort', () =>
        window.faux.aborted.push(options.signal.reason?.message ?? null)
      );
      const { answer } = window.faux;
      if (answer === 'hold') return new Promise((resolve) => window.faux.held.push(resolve));
      if (answer === 'slow')
        return new Promise((resolve) => setTimeout(() => resolve('once'), 3000));
      if (answer === 'EAGAIN')
        throw Object.assign(new Error('the agent is restarting'), { code: 'EAGAIN' });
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
  window.micState = 'granted';
  const query = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = (descriptor) =>
    descriptor?.name === 'microphone'
      ? Promise.resolve({ state: window.micState })
      : query(descriptor);
  window.recognitions = 0;
  window.SpeechRecognition = class {
    constructor() {
      window.recognitions += 1;
    }
    start() {}
    stop() {
      this.onend?.();
    }
    abort() {
      this.onend?.();
    }
  };
  window.recorders = [];
  const Recorder = MediaRecorder;
  window.MediaRecorder = class extends Recorder {
    constructor(...args) {
      super(...args);
      const seen = { recorder: this, chunks: 0 };
      window.recorders.push(seen);
      this.addEventListener('dataavailable', (event) => {
        if (event.data?.size) seen.chunks += 1;
      });
    }
  };
  window.take = () => ({
    recorders: window.recorders.length,
    chunks: window.recorders.at(-1)?.chunks ?? 0,
    recorder: window.recorders.at(-1)?.recorder.state ?? 'none',
  });
  window.displays = [];
  window.mics = [];
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    configurable: true,
    value: async () => {
      window.displays.push({ active: navigator.userActivation.isActive });
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d');
      const paint = () => {
        context.fillStyle = `hsl(${Date.now() % 360} 60% 50%)`;
        context.fillRect(0, 0, 64, 64);
      };
      paint();
      const timer = setInterval(paint, 50);
      const stream = canvas.captureStream(10);
      const [track] = stream.getVideoTracks();
      const stop = track.stop.bind(track);
      track.stop = () => {
        clearInterval(timer);
        stop();
      };
      track.getCaptureHandle = () =>
        window.handle ?? { handle: 'ordinary', origin: 'https://example.test' };
      window.displayTrack = track;
      return stream;
    },
  });
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    configurable: true,
    value: async () => {
      window.mics.push({ active: navigator.userActivation.isActive });
      const context = new AudioContext();
      const tone = context.createOscillator();
      const out = context.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      return out.stream;
    },
  });
};

export async function seven(t, page = null) {
  const opened = page ?? (await chrome.page(t));
  await opened.init(faux);
  await boot(opened);
  return opened;
}

export const answer = (page, value) =>
  page.evaluate((value) => {
    window.faux.answer = value;
  }, value);

export async function pressDeep(page, selector) {
  const ready = (selector) => {
    const button = window.deep(selector);
    const box = button?.getBoundingClientRect();
    let owner = button;
    while (owner && typeof owner.arming !== 'number')
      owner = owner.parentElement ?? owner.getRootNode()?.host;
    const arming = owner?.arming ?? 500;
    const x = box ? box.x + box.width / 2 : 0;
    const y = box ? box.y + box.height / 2 : 0;
    let hit = box?.width > 0 ? document.elementFromPoint(x, y) : null;
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    const within = (outer, node) => {
      for (let at = node; at; at = at.parentNode ?? at.host) if (at === outer) return true;
      return false;
    };
    const on = !!hit && (within(button, hit) || within(hit, button));
    const key = [
      selector,
      button?.disabled,
      button?.textContent,
      box?.x,
      box?.y,
      box?.width,
      box?.height,
    ].join();
    const now = performance.now();
    if (window.settled?.key !== key) window.settled = { key, since: now };
    const stable = now - window.settled.since;
    window.pressing = {
      found: !!button,
      box: box && [box.x, box.y, box.width, box.height].map(Math.round),
      hit: hit
        ? `${hit.localName}${hit.dataset?.action ? `[data-action=${hit.dataset.action}]` : ''}`
        : null,
      on,
      stable: Math.round(stable),
      arming,
    };
    return box?.width > 0 && on && stable >= arming + 100;
  };
  await page.evaluate(() => {
    window.settled = null;
  });
  try {
    await page.until(ready, selector);
  } catch (error) {
    const seen = await page.evaluate(() => window.pressing);
    assert.fail(
      `waited for ${selector} to be the hit target at its centre with its rect unchanged for the arming time, and saw ${JSON.stringify(seen)}: ${error.message}`
    );
  }
  const { x, y } = await page.evaluate((selector) => {
    const box = window.deep(selector).getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, selector);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

export const CLICK = 'dialog[data-kind="click"]';

export async function recording(page) {
  try {
    await page.within(10000, () => {
      const { recorder, chunks } = window.take();
      return recorder === 'recording' && chunks >= 1;
    });
  } catch {
    const seen = await page.evaluate(() => window.take());
    assert.fail(
      `waited 10 s for the screen recorder's first chunk while recording, and saw ${seen.recorders} recorders, the last ${seen.recorder} with ${seen.chunks} chunks`
    );
  }
}
