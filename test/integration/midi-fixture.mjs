import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after } from 'node:test';
import { boot, bootSettled } from './bios.mjs';
import { launch } from './chrome.mjs';

export const PINNED = JSON.parse(
  readFileSync(new URL('../../src/packages/package.json', import.meta.url), 'utf8')
).dependencies['@ai-ecoverse/slicc-devices'];

const chrome = await launch({ tools: false });

after(() => chrome.close());

const AGENT = '{"kind":"agent","agentId":"cone:cone"}';

export const OFF = "MIDI devices are off in SLICC's settings";

const faux = () => {
  globalThis.sliccKernelDebug = true;
  window.midiLog = {
    requests: [],
    opens: 0,
    closes: 0,
    played: [],
    scheduled: [],
    cleared: 0,
    held: [],
  };
  const gates = {};
  window.hold = (what) => {
    let release = null;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    gates[what] = { gate, release };
  };
  window.release = (what) => {
    const held = gates[what];
    delete gates[what];
    held?.release();
  };
  const passed = async (what) => {
    const held = gates[what];
    if (!held) return;
    window.midiLog.held.push(what);
    await held.gate;
  };
  class FakePort extends EventTarget {
    constructor(id, type) {
      super();
      this.id = id;
      this.type = type;
      this.name = 'IAC Driver Bus 1';
      this.manufacturer = 'Apple';
      this.version = '1.0';
      this.state = 'connected';
      this.connection = 'closed';
      this.onmidimessage = null;
    }
    async open() {
      await passed(`open ${this.type}`);
      this.connection = 'open';
      window.midiLog.opens += 1;
      return this;
    }
    async close() {
      if (this.connection === 'open') window.midiLog.closes += 1;
      this.connection = 'closed';
      return this;
    }
  }
  class FakeOutput extends FakePort {
    send(data, timestamp) {
      const bytes = [...data];
      if (timestamp === undefined || timestamp <= performance.now()) {
        window.midiLog.played.push(bytes);
        return;
      }
      const item = { bytes, timestamp };
      window.midiLog.scheduled.push(item);
      setTimeout(() => {
        const at = window.midiLog.scheduled.indexOf(item);
        if (at < 0) return;
        window.midiLog.scheduled.splice(at, 1);
        window.midiLog.played.push(bytes);
      }, timestamp - performance.now());
    }
    clear() {
      window.midiLog.cleared += 1;
      window.midiLog.scheduled.length = 0;
    }
  }
  const input = new FakePort('iac-bus-1-in', 'input');
  const output = new FakeOutput('iac-bus-1-out', 'output');
  const access = new EventTarget();
  access.inputs = new Map([[input.id, input]]);
  access.outputs = new Map([[output.id, output]]);
  access.sysexEnabled = false;
  access.onstatechange = null;
  Object.defineProperty(Navigator.prototype, 'requestMIDIAccess', {
    configurable: true,
    writable: true,
    value: async (options = {}) => {
      window.midiLog.requests.push({
        sysex: options.sysex === true,
        active: navigator.userActivation.isActive,
      });
      await passed('request');
      if (options.sysex === true) access.sysexEnabled = true;
      return access;
    },
  });
  window.play = (bytes) =>
    input.onmidimessage?.({ data: Uint8Array.from(bytes), timeStamp: performance.now() });
  window.listening = () => typeof input.onmidimessage === 'function';
  window.inputOpen = () => input.connection === 'open';
  window.outputOpen = () => output.connection === 'open';
  window.unplug = () => {
    output.state = 'disconnected';
    output.connection = 'closed';
    const event = new Event('statechange');
    event.port = output;
    access.dispatchEvent(event);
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
  window.runs = [];
  window.streamed = [];
  window.background = (command, options) => {
    const index = window.runs.length;
    window.streamed.push('');
    const started = (async () => {
      const client = await globalThis.sliccRequestsClient();
      try {
        return await client.run(['bash', '-c', command], {
          ...options,
          onStdout: (text) => {
            window.streamed[index] += text;
          },
        });
      } finally {
        await client.close();
      }
    })();
    window.runs.push(started);
    return index;
  };
  window.interrupt = async (...tail) => {
    const client = await globalThis.sliccRequestsClient();
    try {
      const found = (await client.ps()).filter(({ argv = [] }) =>
        tail.every((arg, at) => argv.at(at - tail.length) === arg)
      );
      for (const { pid } of found) await client.kill(pid, 'SIGINT');
      return found.map(({ argv }) => argv.slice(-tail.length));
    } finally {
      await client.close();
    }
  };
};

export async function seven(t) {
  const page = await chrome.page(t);
  await page.init(faux);
  await boot(page);
  await bootSettled(page);
  return page;
}

export const started = (page, command) =>
  page.evaluate(({ command, tag }) => window.background(command, { user: 'cone', tag }), {
    command,
    tag: AGENT,
  });

export const finished = (page, index) => page.evaluate((index) => window.runs[index], index);

export const asCone = async (page, command) => finished(page, await started(page, command));

export const midiSwitch = (page, on) =>
  page.evaluate((on) => document.querySelector('slicc-app').model.switches.set('midi', on), on);

export const granted = async (page) => {
  const asked = await asCone(page, 'midi request; echo "granted $?"');
  assert.match(asked.stdout, /granted 0/, asked.stderr);
};
