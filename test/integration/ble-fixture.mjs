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
  const uuid = (short) => `0000${short.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
  window.bleLog = {
    chooser: [],
    connects: 0,
    disconnects: 0,
    reads: 0,
    writes: [],
    started: 0,
    stopped: 0,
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
    window.bleLog.held.push(what);
    await held.gate;
  };
  class FakeCharacteristic extends EventTarget {
    constructor(service, short, properties, bytes) {
      super();
      this.service = service;
      this.uuid = uuid(short);
      this.properties = properties;
      this.value = new DataView(Uint8Array.from(bytes).buffer);
      this.notifying = false;
    }
    async getDescriptors() {
      return [];
    }
    async readValue() {
      window.bleLog.reads += 1;
      return this.value;
    }
    async writeValueWithResponse(data) {
      window.bleLog.writes.push([this.uuid, [...new Uint8Array(data)]]);
    }
    async writeValueWithoutResponse(data) {
      window.bleLog.writes.push([this.uuid, [...new Uint8Array(data)], 'no response']);
    }
    async startNotifications() {
      this.notifying = true;
      window.bleLog.started += 1;
      return this;
    }
    async stopNotifications() {
      this.notifying = false;
      window.bleLog.stopped += 1;
      return this;
    }
  }
  class FakeService {
    constructor(device) {
      this.device = device;
      this.uuid = uuid(0x180d);
      this.isPrimary = true;
      this.characteristics = [
        new FakeCharacteristic(this, 0x2a37, { notify: true }, [0x00, 0x3c]),
        new FakeCharacteristic(this, 0x2a38, { read: true, write: true }, [0x01]),
      ];
    }
    async getCharacteristic(wanted) {
      const found = this.characteristics.find((each) => each.uuid === wanted);
      if (!found)
        throw new DOMException('No Characteristics matching UUID found.', 'NotFoundError');
      return found;
    }
    async getCharacteristics() {
      return [...this.characteristics];
    }
  }
  const device = new EventTarget();
  device.id = 'polar-h10-id';
  device.name = 'Polar H10';
  const service = new FakeService(device);
  device.gatt = {
    device,
    connected: false,
    async connect() {
      await passed('connect');
      this.connected = true;
      window.bleLog.connects += 1;
      return this;
    },
    disconnect() {
      if (!this.connected) return;
      this.connected = false;
      window.bleLog.disconnects += 1;
      device.dispatchEvent(new Event('gattserverdisconnected'));
    },
    async getPrimaryService(wanted) {
      if (!this.connected) throw new DOMException('GATT Server is disconnected.', 'NetworkError');
      if (wanted !== service.uuid)
        throw new DOMException('No Services matching UUID found.', 'NotFoundError');
      return service;
    },
    async getPrimaryServices() {
      if (!this.connected) throw new DOMException('GATT Server is disconnected.', 'NetworkError');
      return [service];
    },
  };
  const granted = [];
  const bluetooth = new EventTarget();
  bluetooth.getAvailability = async () => true;
  bluetooth.getDevices = async () => [...granted];
  bluetooth.requestDevice = async (options = {}) => {
    const active = navigator.userActivation.isActive;
    window.bleLog.chooser.push({ active, options });
    if (!active)
      throw new DOMException(
        'Must be handling a user gesture to show a permission request.',
        'SecurityError'
      );
    await passed('chooser');
    if (!granted.includes(device)) granted.push(device);
    return device;
  };
  Object.defineProperty(Navigator.prototype, 'bluetooth', {
    configurable: true,
    get: () => bluetooth,
  });
  window.grant = () => {
    if (!granted.includes(device)) granted.push(device);
  };
  window.drop = () => device.gatt.disconnect();
  window.beat = (bytes) => {
    const [measurement] = service.characteristics;
    measurement.value = new DataView(Uint8Array.from(bytes).buffer);
    measurement.dispatchEvent(new Event('characteristicvaluechanged'));
  };
  window.bleConnected = () => device.gatt.connected;
  window.bleNotifying = () => service.characteristics[0].notifying;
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

export const started = (page, command) =>
  page.evaluate(({ command, tag }) => window.background(command, { user: 'cone', tag }), {
    command,
    tag: AGENT,
  });

export const finished = (page, index) => page.evaluate((index) => window.runs[index], index);

export const asCone = async (page, command) => finished(page, await started(page, command));
