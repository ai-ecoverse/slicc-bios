import { after } from 'node:test';
import { boot } from './bios.mjs';
import { standIn } from './camera-standin.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, intercept: [] });

after(() => chrome.close());

const camera = await standIn(chrome);

const faux = () => {
  globalThis.sliccKernelDebug = true;
  window.faux = { answer: 'once', seen: [] };
  globalThis.sliccCaptureAgent = {
    approveCapture: async (request) => {
      window.faux.seen.push({
        kind: request.kind,
        options: request.options,
        label: request.label ?? null,
      });
      const { answer } = window.faux;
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
  window.states = { camera: 'granted', microphone: 'granted' };
  const query = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = (descriptor) =>
    Object.hasOwn(window.states, descriptor?.name)
      ? Promise.resolve({ state: window.states[descriptor.name] })
      : query(descriptor);
  Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
    configurable: true,
    value: async () => [
      { kind: 'videoinput', deviceId: 'cam-1', label: 'Fake Camera', groupId: 'g' },
      { kind: 'audioinput', deviceId: 'mic-1', label: 'Fake Microphone', groupId: 'g' },
    ],
  });
  window.chunks = 0;
  const Recorder = MediaRecorder;
  globalThis.MediaRecorder = class extends Recorder {
    constructor(...args) {
      super(...args);
      this.addEventListener('dataavailable', ({ data }) => {
        if (data.size) window.chunks += 1;
      });
    }
  };
  window.opened = [];
  window.running = 0;
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    configurable: true,
    value: async (constraints) => {
      window.opened.push({ constraints, active: navigator.userActivation.isActive });
      const tracks = [];
      if (constraints?.video) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 64;
        const context = canvas.getContext('2d');
        const paint = () => {
          context.fillStyle = `hsl(${Date.now() % 360} 60% 50%)`;
          context.fillRect(0, 0, 64, 64);
        };
        paint();
        const timer = setInterval(paint, 50);
        const [track] = canvas.captureStream(10).getVideoTracks();
        const stop = track.stop.bind(track);
        track.stop = () => {
          clearInterval(timer);
          stop();
        };
        tracks.push(track);
      }
      if (constraints?.audio) {
        const context = new AudioContext();
        const tone = context.createOscillator();
        const out = context.createMediaStreamDestination();
        tone.connect(out);
        tone.start();
        tracks.push(...out.stream.getAudioTracks());
      }
      for (const track of tracks) {
        window.running += 1;
        const stop = track.stop.bind(track);
        let stopped = false;
        track.stop = () => {
          if (!stopped) window.running -= 1;
          stopped = true;
          stop();
        };
      }
      return new MediaStream(tracks);
    },
  });
};

export async function seven(t) {
  const page = await chrome.page(t);
  camera();
  await page.init(faux);
  await boot(page);
  return page;
}

export const states = (page, value) =>
  page.evaluate((value) => Object.assign(window.states, value), value);

export const ask = (header, file, name) =>
  `exec 3<>/dev/embedder; printf '%s\\n' '${JSON.stringify({ kind: 'capture.camera', ...header })}' >&3; cat <&3 > ${file}; echo "${name} $?"; exec 3<&-`;

export const plain = (header, name) =>
  `printf '%s\\n' '${JSON.stringify({ kind: 'capture.camera', ...header })}' | cat > /dev/embedder; echo "${name} $?"`;

export const recorded = async (page) => {
  const before = await page.evaluate(() => window.chunks);
  await page.until((before) => window.chunks > before, before);
};

export const STOP = '[data-surface="live"] [data-action="live-act"]';
