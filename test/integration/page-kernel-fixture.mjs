import 'fake-indexeddb/auto';
import { memoryRoot } from '@ai-ecoverse/slicc-kernel/node';

const WORKER = import.meta
  .resolve('@ai-ecoverse/slicc-kernel')
  .replace(/index\.js$/, 'kernel-worker.js');

let started = 0;
const open = [];

class TrackedChannel extends MessageChannel {
  constructor() {
    super();
    open.push(this.port1, this.port2);
  }
}

class TrackedBroadcast extends BroadcastChannel {
  constructor(name) {
    super(name);
    open.push(this);
  }
}

class KernelWorker extends EventTarget {
  constructor() {
    super();
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    port1.onmessage = ({ data }) => this.dispatchEvent(new MessageEvent('message', { data }));
    globalThis.postMessage = (message, transfer) => port2.postMessage(message, transfer);
    globalThis.addEventListener = (type, listener) => port2.addEventListener(type, listener);
    started += 1;
    void import(`${WORKER}?${started}`).then(() => port2.start());
  }
  postMessage(message, transfer) {
    this.port.postMessage(message, transfer);
  }
  terminate() {
    this.port.close();
  }
}

export async function pageKernels() {
  const root = memoryRoot();
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => root },
  });
  Object.assign(globalThis, {
    Worker: KernelWorker,
    MessageChannel: TrackedChannel,
    BroadcastChannel: TrackedBroadcast,
    crossOriginIsolated: true,
  });
  return { root, ...(await import('@ai-ecoverse/slicc-kernel')) };
}

export function closeChannels() {
  for (const channel of open) channel.close();
}

export async function folderAt(root, path) {
  let folder = root;
  for (const name of path.split('/'))
    folder = await folder.getDirectoryHandle(name, { create: true });
  folder.uncloneable = () => {};
  return folder;
}

export async function namesIn(folder) {
  const names = [];
  for await (const name of folder.keys()) names.push(name);
  return names.sort();
}
