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

export const CLICK = 'dialog[data-kind="click"]';

const faux = () => {
  globalThis.sliccKernelDebug = true;
  window.usbLog = {
    chooser: [],
    opened: 0,
    closed: 0,
    claimed: [],
    out: [],
    control: [],
    selected: [],
    reset: 0,
    halted: [],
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
    window.usbLog.held.push(what);
    await held.gate;
  };
  class FakeDevice {
    constructor() {
      this.vendorId = 0x2341;
      this.productId = 0x0043;
      this.manufacturerName = 'Arduino LLC';
      this.productName = 'Arduino Uno';
      this.serialNumber = 'UNO1';
      this.deviceClass = 2;
      this.opened = false;
      this.queue = [];
      const alternate = {
        alternateSetting: 0,
        interfaceClass: 0xff,
        interfaceSubclass: 0,
        interfaceProtocol: 0,
        endpoints: [
          { endpointNumber: 1, direction: 'out', type: 'bulk', packetSize: 64 },
          { endpointNumber: 2, direction: 'in', type: 'bulk', packetSize: 64 },
        ],
      };
      this.iface = { interfaceNumber: 0, alternate, alternates: [alternate], claimed: false };
      this.configuration = { configurationValue: 1, interfaces: [this.iface] };
      this.configurations = [this.configuration];
    }
    async open() {
      if (this.opened) throw new DOMException('The device is already open.', 'InvalidStateError');
      await passed('open');
      this.opened = true;
      window.usbLog.opened += 1;
    }
    async close() {
      this.opened = false;
      this.iface.claimed = false;
      window.usbLog.closed += 1;
    }
    async selectConfiguration(value) {
      window.usbLog.selected.push(value);
    }
    async reset() {
      window.usbLog.reset += 1;
    }
    async clearHalt(direction, endpoint) {
      window.usbLog.halted.push([direction, endpoint]);
    }
    async claimInterface(number) {
      this.iface.claimed = true;
      window.usbLog.claimed.push(number);
    }
    async releaseInterface() {
      this.iface.claimed = false;
    }
    async transferOut(endpoint, data) {
      const bytes = new Uint8Array(data.buffer, data.byteOffset ?? 0, data.byteLength).slice();
      window.usbLog.out.push([endpoint, [...bytes]]);
      this.queue.push(bytes);
      return { status: 'ok', bytesWritten: bytes.byteLength };
    }
    async transferIn(_endpoint, length) {
      const next = this.queue.shift() ?? Uint8Array.from([0x6f, 0x6b]);
      return {
        status: 'ok',
        data: new DataView(next.buffer, 0, Math.min(length, next.byteLength)),
      };
    }
    async controlTransferIn(setup) {
      window.usbLog.control.push(setup);
      return { status: 'ok', data: new DataView(Uint8Array.from([1, 2, 3]).buffer) };
    }
    async controlTransferOut(setup, data) {
      window.usbLog.control.push(setup);
      return { status: 'ok', bytesWritten: data.byteLength };
    }
  }
  const device = new FakeDevice();
  const granted = [];
  const usb = new EventTarget();
  usb.getDevices = async () => [...granted];
  usb.requestDevice = async ({ filters } = {}) => {
    const active = navigator.userActivation.isActive;
    window.usbLog.chooser.push({ active, filters });
    if (!active)
      throw new DOMException(
        'Must be handling a user gesture to show a permission request.',
        'SecurityError'
      );
    await passed('chooser');
    if (!granted.includes(device)) granted.push(device);
    return device;
  };
  Object.defineProperty(Navigator.prototype, 'usb', { configurable: true, get: () => usb });
  window.grant = () => {
    if (!granted.includes(device)) granted.push(device);
  };
  window.unplug = () => {
    granted.splice(granted.indexOf(device), 1);
    const event = new Event('disconnect');
    Object.defineProperty(event, 'device', { value: device });
    usb.dispatchEvent(event);
  };
  window.usbOpen = () => device.opened;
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

export async function seven(t) {
  const page = await chrome.page(t);
  await page.init(faux);
  await boot(page);
  await bootSettled(page);
  return page;
}

export const asCone = (page, command) =>
  page.evaluate(
    ({ command, tag }) => window.runs[window.background(command, { user: 'cone', tag })],
    { command, tag: AGENT }
  );

export const started = (page, command) =>
  page.evaluate(({ command, tag }) => window.background(command, { user: 'cone', tag }), {
    command,
    tag: AGENT,
  });

export const finished = (page, index) => page.evaluate((index) => window.runs[index], index);
