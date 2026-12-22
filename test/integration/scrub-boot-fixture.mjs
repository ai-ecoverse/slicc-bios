import assert from 'node:assert/strict';
import { installAgent } from '../../src/seed/agent.js';

export const LOCKS = globalThis.navigator.locks;

export class Port {
  onmessage = null;
  other = null;
  start() {}
  close() {}
  postMessage(data, transfer = []) {
    this.other.onmessage?.({ data, ports: transfer });
  }
}

class Channel {
  constructor() {
    this.port1 = new Port();
    this.port2 = new Port();
    this.port1.other = this.port2;
    this.port2.other = this.port1;
  }
}

Object.defineProperty(globalThis, 'MessageChannel', {
  value: Channel,
  configurable: true,
  writable: true,
});

export const CASES = [
  { name: 'a first boot, with nothing cached', cached: null },
  {
    name: 'a second boot after the first cached needed: false',
    cached: { needed: false, version: 0, ready: true },
  },
  {
    name: 'a second boot after the first cached needed: true',
    cached: { needed: true, version: 3, ready: true },
  },
];

export const faults = new Map();

function fault(path, at) {
  const name = faults.get(path)?.[at];
  if (name) throw new DOMException(`${path} can't be read`, name);
}

export function directory(files) {
  const missing = (path) => new DOMException(`${path} isn't there`, 'NotFoundError');
  const handle = (path) => ({
    getDirectoryHandle: async (name, { create = false } = {}) => {
      const dir = path ? `${path}/${name}` : name;
      fault(dir, 'lookup');
      if (!create && !Object.keys(files).some((file) => file.startsWith(`${dir}/`)))
        throw missing(dir);
      return handle(dir);
    },
    removeEntry: async (name) => {
      const entry = path ? `${path}/${name}` : name;
      const gone = Object.keys(files).filter(
        (file) => file === entry || file.startsWith(`${entry}/`)
      );
      if (!gone.length) throw missing(entry);
      for (const file of gone) delete files[file];
    },
    getFileHandle: async (name, { create = false } = {}) => {
      const file = path ? `${path}/${name}` : name;
      fault(file, 'lookup');
      if (!create && !Object.hasOwn(files, file)) throw missing(file);
      return {
        getFile: async () => {
          fault(file, 'read');
          return { text: async () => files[file] };
        },
        createWritable: async () => {
          let written = '';
          return {
            write: async (data) => {
              written += data;
            },
            close: async () => {
              fault(file, 'write');
              files[file] = written;
            },
          };
        },
      };
    },
  });
  return handle('');
}

export const AGENT = 'opt/agent/node_modules/@ai-ecoverse/slicc-agent/package.json';

export const RECEIPT = 'var/lib/slicc/agent/pnpm-lock.yaml';

export const LOCK = "lockfileVersion: '9.0'\n";

const MANIFEST = JSON.stringify({ name: 'slicc-bios-agent', private: true });

function serialLocks(held) {
  const busy = new Map();
  return {
    query: async () => ({ held: [], pending: [] }),
    request(name, run) {
      if (!name.includes('#asker:')) held.push(name);
      const turn = Promise.resolve(busy.get(name)).then(run);
      busy.set(
        name,
        turn.catch(() => undefined)
      );
      return turn;
    },
  };
}

export function opfs(files, real = false) {
  const held = [];
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      storage: { getDirectory: async () => directory(files) },
      locks: real ? LOCKS : serialLocks(held),
    },
    configurable: true,
    writable: true,
  });
  return held;
}

export const stored = new Map();

Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: (key) => stored.delete(key),
  },
  configurable: true,
  writable: true,
});

export const OTHER_LOCK = "lockfileVersion: '9.0'\n\nimporters: {}\n";

export const RESOLVED = 'opt/agent/pnpm-lock.yaml';

export const checking = (files) => ({
  ...files,
  'var/lib/slicc/agent/readable': '1\n',
  'var/lib/slicc/agent/package.json': MANIFEST,
  'opt/agent/package.json': MANIFEST,
  [RESOLVED]: LOCK,
});

export const WORKSPACE = "minimumReleaseAge: 1440\noverrides:\n  '@google/genai>ws': '-'\n";

export const WORKSPACE_FILE = 'opt/agent/pnpm-workspace.yaml';

export const deployedAgent = (lock) => async (name) =>
  ({ 'pnpm-lock.yaml': lock, 'package.json': MANIFEST, 'pnpm-workspace.yaml': WORKSPACE })[name];

export const check = (lock = LOCK) =>
  installAgent(async () => assert.fail('the install started a kernel'), {
    read: deployedAgent(lock),
  });

export const OFFLINE =
  'ERR_PNPM_META_FETCH_FAIL  GET https://registry.npmjs.org/@ai-ecoverse%2Fslicc-agent: request to https://registry.npmjs.org/@ai-ecoverse%2Fslicc-agent failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org';

export function kernel(network = { up: true }) {
  const ran = [];
  const started = async () => ({
    run: async (argv, { cwd, onStderr } = {}) => {
      ran.push({ argv: argv.join(' '), cwd });
      if (argv[0] === 'pnpm' && !network.up) {
        onStderr(`${OFFLINE}\n`);
        return { status: 1 };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    terminate() {},
  });
  return { ran, started };
}

export const INSTALLING = 'var/lib/slicc/agent/installing';

export const USER = 'var/lib/slicc/agent/user.json';

export const NO_LAYER = { layer: { add: {}, pin: {} } };

export const manifestAt = (version) =>
  `${JSON.stringify(
    {
      name: 'slicc-bios-agent',
      private: true,
      dependencies: { '@ai-ecoverse/slicc-agent': version },
    },
    null,
    2
  )}\n`;

export const lockAt = (version) =>
  `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      '@ai-ecoverse/slicc-agent':\n        specifier: ${version}\n        version: ${version}\n`;

export const deployment = (version) => async (name) =>
  ({
    'pnpm-lock.yaml': lockAt(version),
    'package.json': manifestAt(version),
    'pnpm-workspace.yaml': WORKSPACE,
  })[name];

export function completed(version, layer = { add: {}, pin: {} }) {
  return {
    ...installed(version),
    [RECEIPT]: lockAt(version),
    [RESOLVED]: lockAt(version),
    'var/lib/slicc/agent/readable': '1\n',
    'var/lib/slicc/agent/package.json': manifestAt(version),
    'var/lib/slicc/agent/applied.json': manifestAt(version),
    'opt/agent/package.json': manifestAt(version),
    [WORKSPACE_FILE]: WORKSPACE,
    [USER]: `${JSON.stringify(layer, null, 2)}\n`,
  };
}

export function agents({ before, after, failing = false } = {}) {
  const starts = [];
  const released = [];
  const entering = Promise.withResolvers();
  const startAgent = async (options) => {
    starts.push(options.held);
    entering.resolve();
    await before;
    const worker = options.worker?.();
    await after;
    return {
      worker,
      release: async () => {
        released.push(worker);
        worker?.terminate();
        if (failing) throw new Error('the agent was already gone');
      },
    };
  };
  return {
    load: async () => ({ startAgent, createAgentModel: () => ({}) }),
    starts,
    released,
    entered: entering.promise,
  };
}

export const made = [];

class FakeWorker {
  terminated = false;
  constructor(url) {
    this.url = String(url);
    made.push(this);
  }
  addEventListener() {}
  postMessage() {}
  terminate() {
    this.terminated = true;
  }
}

Object.defineProperty(globalThis, 'Worker', {
  value: FakeWorker,
  configurable: true,
  writable: true,
});

export const installed = (version) => ({
  [RECEIPT]: LOCK,
  [AGENT]: JSON.stringify({ name: '@ai-ecoverse/slicc-agent', version }),
});

export const BELOW = [
  '3.26.0',
  '5.0.3',
  '7.34.0',
  '8.3.6',
  '8.4.0',
  '8.4.1',
  '8.4.2',
  '8.4.2+build.1',
];

export const UNPARSED = [
  '',
  'latest',
  '8.4',
  '8.4.3.1',
  'v8.4.3',
  ' 8.4.3',
  '08.4.3',
  '8.04.3',
  '8.4.3-',
  '8.4.3-01',
  '8.4.3+',
  '8.4.3+build..1',
];

export const TEN = `${JSON.stringify({ durableSchema: 3, profile: 1, agent: '10.0.0' })}\n`;

export const NINE = `${JSON.stringify({ durableSchema: 3, agent: '9.0.0' })}\n`;
