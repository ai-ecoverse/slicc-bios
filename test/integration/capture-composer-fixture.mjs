import assert from 'node:assert/strict';
import { after } from 'node:test';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false });

after(() => chrome.close());

const faux = () => {
  globalThis.sliccKernelDebug = true;
  window.asked = [];
  globalThis.sliccCaptureAgent = {
    approveCapture: async (request) => {
      window.asked.push(request.kind);
      return 'deny';
    },
  };
  window.deep = (selector, root = document) => {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      const inner = element.shadowRoot && window.deep(selector, element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  window.composer = () => {
    const dock = document.querySelector('slicc-app').dock;
    const ids = dock.api.panels.map((panel) => panel.id);
    const chats = [
      ...ids.filter((id) => id.startsWith('chat:')),
      ...ids.filter((id) => id === 'chat'),
    ];
    const view = chats.map((id) => dock.content(id)).find((each) => each?.shadowRoot);
    return view ? window.deep('slicc-composer', view.shadowRoot) : null;
  };
  window.chips = () =>
    [...(window.deep('[data-surface="live"]')?.querySelectorAll('[data-id]') ?? [])].map((chip) =>
      chip.textContent.replace(/\s+/g, ' ').trim()
    );
  window.items = () => document.querySelector('slicc-app').model.live.items();
  window.shown = () =>
    [...(window.deep('[data-surface="live"]')?.querySelectorAll('[data-id]') ?? [])].map(
      (chip) => ({
        text: chip.textContent.replace(/\s+/g, ' ').trim(),
        ended: chip.hasAttribute('data-ended'),
        action: chip.querySelector('[data-action="live-act"]')?.textContent.trim(),
      })
    );
  window.clickItems = () =>
    document
      .querySelector('slicc-app')
      ?.model?.approvals?.list()
      .filter((item) => item.kind === 'click') ?? [];
  window.prompted = 0;
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function (...args) {
    if (this.getRootNode()?.host?.localName === 'slicc-confirm') window.prompted += 1;
    return showModal.apply(this, args);
  };
  window.failed = (error) => ({ name: error?.name, message: error?.message });
  window.head = (blob) =>
    blob
      .slice(0, 4)
      .arrayBuffer()
      .then((buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16)).join(' '));
  window.capture = () => document.querySelector('slicc-app').model.capture;
  window.switchTo = (key, on) => document.querySelector('slicc-app').model.switches.set(key, on);
  window.switchedOn = (key) =>
    document
      .querySelector('slicc-app')
      .model.switches.list()
      .find((each) => each.key === key)?.on === true;
  window.mics = [];
  window.micCalls = 0;
  window.micHold = null;
  window.silent = false;
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    configurable: true,
    value: async (constraints) => {
      window.micCalls += 1;
      const active = navigator.userActivation.isActive;
      if (window.micHold) await window.micHold;
      const context = new AudioContext();
      if (window.silent) await context.suspend();
      const tone = context.createOscillator();
      const out = context.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      const tracks = out.stream.getTracks();
      if (constraints?.video) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const paint = canvas.getContext('2d');
        const timer = setInterval(() => {
          paint.fillStyle = `hsl(${Date.now() % 360} 60% 50%)`;
          paint.fillRect(0, 0, 32, 32);
        }, 50);
        const [track] = canvas.captureStream(10).getVideoTracks();
        const stop = track.stop.bind(track);
        track.stop = () => {
          clearInterval(timer);
          stop();
        };
        tracks.unshift(track);
      }
      window.mics.push({ constraints, active, tracks, context });
      return constraints?.video ? new MediaStream(tracks) : out.stream;
    },
  });
  window.sounding = () => window.mics.at(-1)?.context.state;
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
  window.take = (index) => ({
    chunks: window.recorders[index]?.chunks ?? 0,
    recorder: window.recorders[index]?.recorder.state ?? 'none',
    context: window.sounding() ?? 'none',
  });
  window.feeding = (chunk, file) => {
    window.fed = [];
    window.limited = () => {
      document.querySelector('slicc-app').model.agent.attachmentLimits = () => ({
        image: file,
        text: file,
        file,
        total: file,
      });
      return document.querySelector('slicc-app').model.agent.attachmentLimits().file;
    };
    window.MediaRecorder = class {
      static isTypeSupported() {
        return true;
      }
      state = 'inactive';
      seen = { bytes: 0, read: 0, stops: 0 };
      constructor() {
        window.fed.push(this);
      }
      give() {
        const seen = this.seen;
        seen.bytes += chunk;
        const data = new Blob([new Uint8Array(chunk)]);
        const read = data.arrayBuffer.bind(data);
        data.arrayBuffer = () =>
          read().then((buffer) => {
            seen.read += buffer.byteLength;
            return buffer;
          });
        this.ondataavailable?.(new BlobEvent('dataavailable', { data }));
      }
      start() {
        this.state = 'recording';
      }
      stop() {
        this.seen.stops += 1;
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        setTimeout(() => {
          this.give();
          this.onstop?.(new Event('stop'));
        });
      }
    };
    window.feed = (count) => {
      const recorder = window.fed.at(-1);
      for (let at = 0; at < count; at += 1) recorder.give();
      return recorder.seen.bytes;
    };
    window.fedState = () => {
      const recorder = window.fed.at(-1);
      const label = window.deep('[data-surface="live"] [data-id] .label');
      return {
        ...recorder?.seen,
        recorder: recorder?.state ?? 'none',
        items: window.items().map(({ label, endedAt, action }) => ({
          label,
          ended: typeof endedAt === 'number',
          action: action.label,
        })),
        shown: label?.checkVisibility() ? label.textContent.trim() : null,
        recording: window.composer()?.recording ?? null,
      };
    };
  };
  window.inComposer = (selector) => window.deep(selector, window.composer().shadowRoot);
  window.targets = {
    terminal: () => {
      const { dock } = document.querySelector('slicc-app');
      const id = dock.api.panels.map((panel) => panel.id).find((id) => id.startsWith('terminal:'));
      return id ? dock.content(id) : null;
    },
    add: () =>
      window.inComposer('swc-prompt-field')?.shadowRoot?.querySelector('.swc-PromptField-upload'),
    'record-audio': () =>
      window.inComposer('swc-popover')?.open
        ? window.inComposer('[data-action="record-audio"]')
        : null,
    'record-video': () =>
      window.inComposer('swc-popover')?.open
        ? window.inComposer('[data-action="record-video"]')
        : null,
    stop: () => window.deep('[data-surface="live"] [data-action="live-act"]'),
    probe: () => document.getElementById('probe'),
  };
  window.probe = () => {
    if (document.getElementById('probe')) return;
    const button = document.createElement('button');
    button.id = 'probe';
    button.textContent = 'probe';
    button.style.cssText =
      'position:fixed;left:0;bottom:0;width:48px;height:48px;z-index:2147483647';
    button.addEventListener('click', () => window.onProbe?.());
    document.body.append(button);
  };
  window.again = (kind) => {
    window.called = null;
    window.onProbe = () => {
      window.onProbe = null;
      const first = window.result;
      window.called = (async () => {
        first.stop();
        await first.finished;
        const ended = window.items();
        const next = await window.capture().record(kind);
        const both = window.items();
        window.switchTo(kind === 'video' ? 'camera' : 'microphone', false);
        const off = window.items();
        const failed = await next.finished.then(
          () => null,
          (error) => window.failed(error)
        );
        return { ended, both, off, failed, now: Date.now() };
      })();
    };
  };
  window.call = (what) => {
    window.called = null;
    window.onProbe = () => {
      window.onProbe = null;
      const port = window.capture();
      window.called = (what === 'still' ? port.still() : port.record(what)).then(
        (value) => {
          window.result = value;
          window.ended = value.finished?.then(
            () => null,
            (error) => window.failed(error)
          );
          return { ok: true };
        },
        (error) => ({ error: window.failed(error) })
      );
    };
  };
  window.held = () => {
    window.micHold = new Promise((resolve) => {
      window.micRelease = () => {
        window.micHold = null;
        resolve();
      };
    });
  };
  window.attached = () =>
    [...window.composer().shadowRoot.querySelectorAll('swc-upload-attachment')].map((each) => ({
      error: each.hasAttribute('data-error'),
      text: each.textContent.replace(/\s+/g, ' ').trim(),
    }));
  window.boxes = {};
  window.steady = (name) => {
    const target = window.targets[name]();
    const box = target?.getBoundingClientRect();
    if (!box || !(box.width > 0) || target.disabled) return null;
    const seen = JSON.stringify([box.x, box.y, box.width, box.height]);
    const same = window.boxes[name] === seen;
    window.boxes[name] = seen;
    return same ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
  };
  window.micsLive = () =>
    window.mics.flatMap((mic) => mic.tracks).filter((track) => track.readyState === 'live').length;
  window.heard = [];
  window.listen = () => {
    document.querySelector('slicc-app').model.live.on('items', (list) => {
      for (const { label, endedAt } of list)
        window.heard.push({ label, ended: typeof endedAt === 'number' });
    });
  };
  window.state = () => ({
    items: window.items().map(({ label, what, asker, endedAt, action }) => ({
      label,
      what,
      asker,
      ended: typeof endedAt === 'number',
      action: action?.label,
    })),
    chips: window.shown(),
    live: window.micsLive(),
    opened: window.mics.length,
    recorders: window.recorders.map((seen) => seen.recorder.state),
    switches: Object.fromEntries(
      document
        .querySelector('slicc-app')
        .model.switches.list()
        .map(({ key, on }) => [key, on])
    ),
  });
  window.displays = [];
  window.handle = { handle: 'ordinary', origin: 'https://example.test' };
  window.hold = null;
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    configurable: true,
    value: async (constraints) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      const context = canvas.getContext('2d');
      context.fillStyle = '#0a6';
      context.fillRect(0, 0, 32, 32);
      const stream = canvas.captureStream(10);
      const [track] = stream.getVideoTracks();
      const handle = window.handle;
      track.getCaptureHandle = () => handle;
      window.displays.push({ constraints, active: navigator.userActivation.isActive, track });
      if (window.hold) await window.hold;
      return stream;
    },
  });
};

export async function seven(t, opened = null) {
  const page = opened ?? (await chrome.page(t));
  await page.init(faux);
  await boot(page);
  return page;
}

export async function press(page, name) {
  await page.evaluate((name) => {
    delete window.boxes[name];
  }, name);
  const { x, y } = await page.until((name) => window.steady(name), name);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

export async function clicked(page, what) {
  await page.evaluate((what) => {
    window.probe();
    window.call(what);
  }, what);
  await press(page, 'probe');
  await page.until(() => !!window.called);
}

export const outcome = (page) => page.evaluate(() => window.called);

export const failure = (page) => page.evaluate(() => window.ended);

export async function takes(page) {
  await page.until(() => window.switchedOn('microphone'));
  return page.evaluate(() => window.recorders.length);
}

export async function settled(page, step) {
  await page.until(() => window.chips().length === 0);
  await page.until(() => window.micsLive() === 0);
  assert.deepEqual(page.errors, [], `${step} left page errors: ${JSON.stringify(page.errors)}`);
}

export async function recording(page, index, chunks) {
  const ready = (index, chunks) => {
    const { recorder, chunks: seen } = window.take(index);
    return recorder === 'recording' && seen >= chunks;
  };
  try {
    await page.within(10000, ready, index, chunks);
  } catch {
    const seen = await page.evaluate((index) => window.take(index), index);
    assert.fail(
      `take ${index} wanted ${chunks} chunks while recording and after 10 s had ${seen.chunks}, recorder ${seen.recorder}, AudioContext ${seen.context}`
    );
  }
}

export async function openMenu(page) {
  await press(page, 'add');
  await page.until(() => !!window.targets['record-audio']());
}

export async function chat(page) {
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(() => !!window.composer()?.shadowRoot);
  await page.until(() => !!window.inComposer('swc-prompt-field')?.shadowRoot);
}

export const OFF = (what) => ({
  name: 'NotAllowedError',
  message: `${what} capture is off in SLICC's settings`,
});

export const UNCLICKED = {
  name: 'NotAllowedError',
  message: 'the composer captures only inside a click',
};

export const VIDEO = /video-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.webm/;

export const LIMIT = 8 * 1024 * 1024;

export const CHUNK = 256 * 1024;

export const BELOW = Math.floor((0.9 * LIMIT - 1) / CHUNK);
