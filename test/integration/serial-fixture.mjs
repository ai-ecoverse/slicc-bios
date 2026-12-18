import { readFileSync } from 'node:fs';
import { after } from 'node:test';
import { boot, bootSettled } from './bios.mjs';
import { launch } from './chrome.mjs';

export const PINNED = JSON.parse(
  readFileSync(new URL('../../src/packages/package.json', import.meta.url), 'utf8')
).dependencies['@ai-ecoverse/slicc-devices'];

const chrome = await launch({ tools: false });

after(() => chrome.close());

export const AGENT = '{"kind":"agent","agentId":"cone:cone"}';

const faux = () => {
  globalThis.sliccKernelDebug = true;
  const ids = { usbVendorId: 0x2e8a, usbProductId: 0x0005 };
  const granted = [];
  let chosen = ids;
  window.choose = (info) => {
    chosen = info;
  };
  window.serialLog = { chooser: [], opened: [], closed: 0, set: [], held: [] };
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
    window.serialLog.held.push(what);
    await held.gate;
  };
  class FakeRom {
    constructor(port) {
      this.port = port;
      this.mode = 'rom';
      this.packet = null;
      this.escaped = false;
      this.queue = Promise.resolve();
      this.seen = [];
      this.registers = new Map([
        [0x40001000, 0x00f01d83],
        [0x3ff5a004, 0xc4123456],
        [0x3ff5a008, 0x240a],
        [0x3ff5a00c, 1 << 15],
        [0x3ff5a014, 1 << 20],
        [0x3ff6607c, 0x80000000],
        [0x3ff40014, 347],
        [0x3ff42080, 0x164020],
      ]);
    }
    signal(signals) {
      if (signals.requestToSend === true) this.mode = 'rom';
    }
    receive(bytes) {
      for (const byte of bytes) {
        if (this.packet === null) {
          if (byte === 0xc0) this.packet = [];
        } else if (this.escaped) {
          this.escaped = false;
          this.packet.push(byte === 0xdc ? 0xc0 : 0xdb);
        } else if (byte === 0xdb) this.escaped = true;
        else if (byte !== 0xc0) this.packet.push(byte);
        else if (this.packet.length) {
          const done = Uint8Array.from(this.packet);
          this.packet = null;
          this.queue = this.queue.then(() => this.handle(done));
        }
      }
    }
    send(bytes) {
      const out = [0xc0];
      for (const byte of bytes) {
        if (byte === 0xc0) out.push(0xdb, 0xdc);
        else if (byte === 0xdb) out.push(0xdb, 0xdd);
        else out.push(byte);
      }
      out.push(0xc0);
      this.port.feed(Uint8Array.from(out));
    }
    reply(op, value = 0, status = 0) {
      const tail = this.mode === 'rom' ? [status, status && 5, 0, 0] : [status, status && 5];
      const le = [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24];
      this.send([1, op, tail.length, 0, ...le, ...tail]);
    }
    handle(packet) {
      if (packet.length < 8 || packet[0] !== 0) return;
      const op = packet[1];
      this.seen.push(op);
      const word = (at) =>
        (packet[at] | (packet[at + 1] << 8) | (packet[at + 2] << 16) | (packet[at + 3] << 24)) >>>
        0;
      if (op === 0x08) {
        for (let i = 0; i < (this.mode === 'rom' ? 8 : 1); i++)
          this.reply(op, this.mode === 'rom' ? 0x20120707 : 0);
      } else if (op === 0x0a) this.reply(op, this.registers.get(word(8)) ?? 0);
      else if ([0x05, 0x07, 0x09, 0x0d, 0x0f].includes(op)) this.reply(op);
      else if (op === 0x06) {
        this.reply(op);
        this.mode = 'stub';
        this.send([...'OHAI'].map((c) => c.charCodeAt(0)));
      } else this.reply(0, 0, 1);
    }
  }
  class FakePort extends EventTarget {
    constructor(info, rom = false) {
      super();
      this.info = info;
      this.rom = rom ? new FakeRom(this) : null;
      this.readable = null;
      this.writable = null;
      this.isOpen = false;
    }
    getInfo() {
      return { ...this.info };
    }
    async open(options) {
      if (this.isOpen) throw new DOMException('The port is already open.', 'InvalidStateError');
      await passed('open');
      this.isOpen = true;
      window.serialLog.opened.push(options);
      let controller = null;
      this.readable = new ReadableStream({
        start: (given) => {
          controller = given;
        },
      });
      this.feed = (bytes) => controller.enqueue(bytes);
      this.end = () => controller.close();
      this.writable = new WritableStream({
        write: (chunk) =>
          this.rom ? this.rom.receive(new Uint8Array(chunk)) : this.feed(new Uint8Array(chunk)),
      });
    }
    async close() {
      try {
        this.end?.();
      } catch {}
      this.isOpen = false;
      this.readable = null;
      this.writable = null;
      window.serialLog.closed += 1;
    }
    async getSignals() {
      return {
        clearToSend: true,
        dataCarrierDetect: false,
        dataSetReady: true,
        ringIndicator: false,
      };
    }
    async setSignals(signals) {
      if (this.rom) return this.rom.signal(signals);
      window.serialLog.set.push(signals);
    }
  }
  const serial = new EventTarget();
  serial.getPorts = async () => [...granted];
  serial.requestPort = async ({ filters } = {}) => {
    const active = navigator.userActivation.isActive;
    window.serialLog.chooser.push({ active, filters });
    if (!active)
      throw new DOMException(
        'Must be handling a user gesture to show a permission request.',
        'SecurityError'
      );
    await passed('chooser');
    const port = new FakePort(chosen);
    granted.push(port);
    return port;
  };
  Object.defineProperty(Navigator.prototype, 'serial', { configurable: true, get: () => serial });
  window.grant = () => granted.push(new FakePort(ids));
  window.grantEsp = () => {
    const port = new FakePort({ usbVendorId: 0x10c4, usbProductId: 0xea60 }, true);
    granted.push(port);
    window.rom = port.rom;
  };
  window.esptoolLoads = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      if (entry.name.includes('esptool')) window.esptoolLoads.push(entry.name);
  }).observe({ type: 'resource', buffered: true });
  window.feed = (text) => granted.find((port) => port.isOpen)?.feed(new TextEncoder().encode(text));
  window.unplug = () => {
    const port = granted.shift();
    const event = new Event('disconnect');
    Object.defineProperty(event, 'target', { value: port });
    serial.dispatchEvent(event);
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
  window.background = (command, options) => {
    const started = (async () => {
      const client = await globalThis.sliccRequestsClient();
      try {
        return await client.run(['bash', '-c', command], options);
      } finally {
        await client.close();
      }
    })();
    window.runs.push(started);
    return window.runs.length - 1;
  };
};

export async function seven(t, page = null) {
  const opened = page ?? (await chrome.page(t));
  await opened.init(faux);
  await boot(opened);
  await bootSettled(opened);
  return opened;
}

export const asCone = (page, command, tag = AGENT) =>
  page.evaluate(
    ({ command, tag }) => window.runs[window.background(command, { user: 'cone', tag })],
    { command, tag }
  );

export const started = (page, command, options) =>
  page.evaluate(({ command, options }) => window.background(command, options), {
    command,
    options,
  });

export const finished = (page, index) => page.evaluate((index) => window.runs[index], index);
