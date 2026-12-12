import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  ABSENT,
  atFloor,
  BELOW_FLOOR,
  installAgent,
  judges,
  KEEPS,
  NO_REPLACEMENT,
  precedence,
  project,
  restartChat,
  STARTS_FROM,
  startable,
  startChat,
  UNCHECKED,
  UNLOCKED,
  UNVERSIONED,
  whileStarting,
} from '../../src/seed/agent.js';
import { OLDER } from '../../src/seed/durable.js';
import { edit, PENDING, UNREAD, unfinished, userRows } from '../../src/seed/layer.js';
import { installTailscale } from '../../src/seed/tailscale.js';
import { adopt } from '../../src/seed/user.js';
import { createVault, SCRUB_KEY } from '../../src/seed/vault.js';

const ORIGIN = 'https://vault.example.test';
const LOCKS = globalThis.navigator.locks;

class Port {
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

function storage() {
  const kept = new Map();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}

async function bounded(promise, what, ms = 5000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} didn't come in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

function boot(t, kept) {
  const listeners = [];
  const hellos = { page: Promise.withResolvers(), agent: [] };
  const frame = {
    dataset: {},
    style: {},
    setAttribute() {},
    remove() {},
    addEventListener(type, listener) {
      if (type === 'load') listeners.push(listener);
    },
    load: () => {
      for (const listener of listeners) listener();
    },
    contentWindow: {
      postMessage(message, origin, [port]) {
        assert.equal(origin, ORIGIN);
        if (message.role === 'page') hellos.page.resolve(port);
        else hellos.agent.push(port);
      },
    },
  };
  const document = {
    documentElement: { style: {} },
    body: { append() {} },
    createElement: () => frame,
  };
  const vault = createVault({
    origin: ORIGIN,
    document,
    storage: kept,
    media: null,
    timers: { setTimeout: () => 0, clearTimeout() {} },
  });
  t.after(() => vault.close());
  return { vault, frame, page: hellos.page.promise, agents: hellos.agent };
}

const welcome = (scrub) => ({ v: 1, op: 'welcome', status: { locked: false, scrub } });
const posted = (message) => ({
  keys: Object.keys(message).sort(),
  scrub: message.scrub ?? null,
  port: message.vault instanceof Port,
});

const CASES = [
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

for (const { name, cached } of CASES) {
  test(`${name}: until the vault welcomes, seven's first and only message to a new agent worker is { vault, scrub } with exactly the cached pair, and the live pair follows as { scrub } once the page port is welcomed`, async (t) => {
    const kept = storage();
    if (cached) {
      const first = boot(t, kept);
      first.frame.load();
      (await bounded(first.page, "boot 1's page hello")).postMessage(welcome(cached));
      assert.deepEqual(JSON.parse(kept.getItem(SCRUB_KEY)), cached);
      first.vault.close();
    }
    const second = boot(t, kept);
    const seen = [];
    second.vault.attach({ postMessage: (message) => seen.push(posted(message)) });
    assert.deepEqual(seen, []);
    second.frame.load();
    const page = await bounded(second.page, "boot 2's page hello");
    assert.equal(second.agents.length, 1);
    assert.deepEqual(seen, [{ keys: ['scrub', 'vault'], scrub: cached, port: true }]);
    assert.deepEqual(second.vault.scrub(), cached);
    assert.equal(second.vault.port.availability(), 'connecting');
    const live = { needed: true, version: (cached?.version ?? 0) + 1, ready: true };
    page.postMessage(welcome(live));
    assert.deepEqual(seen, [
      { keys: ['scrub', 'vault'], scrub: cached, port: true },
      { keys: ['scrub'], scrub: live, port: false },
    ]);
    assert.deepEqual(JSON.parse(kept.getItem(SCRUB_KEY)), live);
  });
}

const faults = new Map();

function fault(path, at) {
  const name = faults.get(path)?.[at];
  if (name) throw new DOMException(`${path} can't be read`, name);
}

function directory(files) {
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

const AGENT = 'opt/agent/node_modules/@ai-ecoverse/slicc-agent/package.json';
const RECEIPT = 'var/lib/slicc/agent/pnpm-lock.yaml';
const LOCK = "lockfileVersion: '9.0'\n";
const MANIFEST = JSON.stringify({ name: 'slicc-bios-agent', private: true });

function opfs(files, real = false) {
  const held = [];
  let busy = Promise.resolve();
  const serial = {
    request(name, run) {
      held.push(name);
      const turn = busy.then(run);
      busy = turn.catch(() => undefined);
      return turn;
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      storage: { getDirectory: async () => directory(files) },
      locks: real ? LOCKS : serial,
    },
    configurable: true,
    writable: true,
  });
  return held;
}

const stored = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: (key) => stored.delete(key),
  },
  configurable: true,
  writable: true,
});

const OTHER_LOCK = "lockfileVersion: '9.0'\n\nimporters: {}\n";

const RESOLVED = 'opt/agent/pnpm-lock.yaml';

const checking = (files) => ({
  ...files,
  'var/lib/slicc/agent/readable': '1\n',
  'var/lib/slicc/agent/package.json': MANIFEST,
  'opt/agent/package.json': MANIFEST,
  [RESOLVED]: LOCK,
});

const WORKSPACE = "minimumReleaseAge: 1440\noverrides:\n  '@google/genai>ws': '-'\n";
const WORKSPACE_FILE = 'opt/agent/pnpm-workspace.yaml';

const deployedAgent = (lock) => async (name) =>
  ({ 'pnpm-lock.yaml': lock, 'package.json': MANIFEST, 'pnpm-workspace.yaml': WORKSPACE })[name];

const check = (lock = LOCK) =>
  installAgent(async () => assert.fail('the install started a kernel'), {
    read: deployedAgent(lock),
  });

const OFFLINE =
  'ERR_PNPM_META_FETCH_FAIL  GET https://registry.npmjs.org/@ai-ecoverse%2Fslicc-agent: request to https://registry.npmjs.org/@ai-ecoverse%2Fslicc-agent failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org';

function kernel(network = { up: true }) {
  const ran = [];
  const started = async () => ({
    run: async (argv, { cwd } = {}) => {
      ran.push({ argv: argv.join(' '), cwd });
      if (argv[0] === 'pnpm' && !network.up) return { status: 1, stdout: '', stderr: OFFLINE };
      return { status: 0, stdout: '', stderr: '' };
    },
    terminate() {},
  });
  return { ran, started };
}

const INSTALLING = 'var/lib/slicc/agent/installing';
const USER = 'var/lib/slicc/agent/user.json';
const NO_LAYER = { layer: { add: {}, pin: {} } };

const manifestAt = (version) =>
  `${JSON.stringify(
    {
      name: 'slicc-bios-agent',
      private: true,
      dependencies: { '@ai-ecoverse/slicc-agent': version },
    },
    null,
    2
  )}\n`;

const lockAt = (version) =>
  `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      '@ai-ecoverse/slicc-agent':\n        specifier: ${version}\n        version: ${version}\n`;

const deployment = (version) => async (name) =>
  ({
    'pnpm-lock.yaml': lockAt(version),
    'package.json': manifestAt(version),
    'pnpm-workspace.yaml': WORKSPACE,
  })[name];

function completed(version, layer = { add: {}, pin: {} }) {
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

function agents({ before, after, failing = false } = {}) {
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

const made = [];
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

async function startsAt(files) {
  opfs(files);
  return startable();
}

const installed = (version) => ({
  [RECEIPT]: LOCK,
  [AGENT]: JSON.stringify({ name: '@ai-ecoverse/slicc-agent', version }),
});

const BELOW = ['3.26.0', '5.0.3', '7.34.0', '8.3.6', '8.4.0', '8.4.1', '8.4.2', '8.4.2+build.1'];
const UNPARSED = [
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

test(`boot starts an installed agent only from slicc-agent ${STARTS_FROM} on, by SemVer precedence, so a returning user's agent from before the scrub hold isn't started before the update check installs the pinned one`, async () => {
  for (const version of [...BELOW, `${STARTS_FROM}-rc.1`, `${STARTS_FROM}-0`])
    assert.equal(await startsAt(installed(version)), false, `${version} started at boot`);
  for (const version of UNPARSED)
    assert.equal(
      await startsAt(installed(version)),
      false,
      `${JSON.stringify(version)} started at boot`
    );
  assert.equal(await startsAt({ [RECEIPT]: LOCK, [AGENT]: '{}' }), false);
  for (const version of [STARTS_FROM, `${STARTS_FROM}+build.1`, '8.99.0', '9.0.0-beta.1', '9.0.0'])
    assert.equal(await startsAt(installed(version)), true, `${version} didn't start at boot`);
  assert.equal(await startsAt({ [AGENT]: installed(STARTS_FROM)[AGENT] }), false);
  assert.equal(await startsAt({ [RECEIPT]: LOCK }), false);
});

test('the floor compares SemVer precedence: pre-releases sort below their release, by identifier, and build metadata never raises a version', () => {
  const ordered = [
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
    '1.0.1',
    '1.1.0',
    '2.0.0',
    '10.0.0',
  ];
  for (const [at, lower] of ordered.entries())
    for (const higher of ordered.slice(at + 1)) {
      assert.equal(precedence(lower, higher), -1, `${lower} < ${higher}`);
      assert.equal(precedence(higher, lower), 1, `${higher} > ${lower}`);
    }
  assert.equal(precedence('8.4.2+build.1', '8.4.3'), -1);
  assert.equal(precedence('8.4.3+build.9', '8.4.3'), 0);
  assert.equal(precedence('8.4.3+a', '8.4.3+b'), 0);
  assert.equal(precedence('9007199254740993.0.0', '9007199254740992.0.0'), 1);
  for (const version of [...UNPARSED, null, undefined, 843])
    assert.equal(precedence(version, '8.4.3'), null, JSON.stringify(version));
  assert.equal(atFloor(`${STARTS_FROM}+build.1`), true);
  assert.equal(atFloor('8.4.2+build.1'), false);
});

test(`under the install lock, before this page's own agent install has run, startChat refuses an installed agent below ${STARTS_FROM} that changed after boot looked, without loading it; once that install has run, the agent it leaves (a rollback or deployment pin) starts`, async () => {
  const files = checking(installed(STARTS_FROM));
  const held = opfs(files);
  const loaded = [];
  const starts = [];
  const load = async (file) => {
    loaded.push(file);
    return {
      startAgent: async (options) => {
        starts.push(options.held);
        return {};
      },
      createAgentModel: () => ({}),
    };
  };
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  assert.equal(await startable(), true);
  files[AGENT] = installed('8.4.2')[AGENT];
  await assert.rejects(chatWith(), (error) => {
    assert.equal(error.older, true);
    assert.equal(error.plain, BELOW_FLOOR('8.4.2'));
    return true;
  });
  delete files[AGENT];
  await assert.rejects(chatWith(), (error) => {
    assert.deepEqual([error.message, error.absent, error.older], [ABSENT, true, undefined]);
    return true;
  });
  assert.deepEqual([loaded, starts], [[], []]);
  assert.deepEqual(held, [project.lock, project.lock]);
  files[AGENT] = installed(STARTS_FROM)[AGENT];
  await chatWith();
  assert.equal(starts.length, 1);
  files[AGENT] = installed('8.4.2')[AGENT];
  assert.equal(await check(), false);
  await chatWith();
  assert.equal(starts.length, 2);
  assert.deepEqual(held, Array(5).fill(project.lock));
  await assert.rejects(startChat({}, { vault: null, load }), { message: UNLOCKED });
  assert.equal(starts.length, 2);
});

test(`an update check vouches only for the agent version, install receipt and resolved lock it left: another install between that check and the start brings the ${STARTS_FROM} floor back under the start lock, and an identical reinstall doesn't`, async () => {
  const files = checking(installed('8.4.2'));
  opfs(files);
  const { load, starts } = agents();
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  const refused = (version) => (error) => {
    assert.equal(error.plain, UNCHECKED(version));
    assert.equal(error.older, true);
    return true;
  };
  assert.equal(await check(), false);
  await chatWith();
  assert.equal(starts.length, 1, "the rollback this tab's check left didn't start");
  files[RECEIPT] = OTHER_LOCK;
  await assert.rejects(chatWith(), refused('8.4.2'));
  files[RECEIPT] = LOCK;
  files['var/lib/slicc/agent/applied.json'] = '{}';
  await assert.rejects(chatWith(), refused('8.4.2'));
  delete files['var/lib/slicc/agent/applied.json'];
  files[AGENT] = installed('8.4.1')[AGENT];
  await assert.rejects(chatWith(), refused('8.4.1'));
  delete files[RECEIPT];
  files[AGENT] = installed('8.4.2')[AGENT];
  await assert.rejects(chatWith(), refused('8.4.2'));
  files[RECEIPT] = OTHER_LOCK;
  files[AGENT] = installed(STARTS_FROM)[AGENT];
  await chatWith();
  assert.equal(starts.length, 2);
  files[AGENT] = installed('8.4.2')[AGENT];
  files[RECEIPT] = LOCK;
  await chatWith();
  assert.equal(starts.length, 3, "the same rollback after the other install didn't start");
  files[RESOLVED] = `${LOCK}\npackages:\n  other@1.0.0: {}\n`;
  await assert.rejects(chatWith(), refused('8.4.2'));
  delete files[RESOLVED];
  await assert.rejects(chatWith(), refused('8.4.2'));
  files[RESOLVED] = String(LOCK);
  await chatWith();
  assert.equal(starts.length, 4, "the identical reinstall's rollback didn't start");
  assert.equal(await check(), false);
  await chatWith();
  assert.equal(starts.length, 5, "the rollback the next check left didn't start");
});

test('an install whose resolved /opt/agent/pnpm-lock.yaml is gone needs repair: the update check reinstalls it, so the rollback that check leaves starts, and Retry after the lock goes again repairs it once more', async () => {
  const files = checking(installed('8.4.2'));
  delete files[RESOLVED];
  opfs(files, true);
  const { load, starts } = agents();
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  const repaired = kernel();
  const repair = () =>
    installAgent(repaired.started, { read: deployedAgent(LOCK), report: () => undefined });
  assert.equal(await repair(), true);
  assert.equal(files[RESOLVED], LOCK);
  assert.deepEqual(
    repaired.ran.map(({ argv, cwd }) => [argv.split(' ').slice(0, 3).join(' '), cwd]),
    [
      ['pnpm install --frozen-lockfile', '/opt/agent'],
      ['find /opt/agent (', '/'],
    ]
  );
  await chatWith();
  assert.equal(starts.length, 1, "the rollback the repairing check left didn't start");
  delete files[RESOLVED];
  await assert.rejects(chatWith(), (error) => {
    assert.equal(error.plain, UNCHECKED('8.4.2'));
    assert.match(error.plain, /Retry runs the check again\.$/);
    return true;
  });
  assert.equal(await repair(), true);
  assert.equal(files[RESOLVED], LOCK);
  await chatWith();
  assert.equal(starts.length, 2, "Retry's check didn't repair the missing lock");
  assert.equal(await check(), false, 'a check with the lock in place reinstalled the agent');
});

test('a repair that fails offline stays pending until pnpm succeeds: the lock it restored vouches for nothing, not even for the rollback an earlier check left, and Retry runs pnpm again instead of recording the unrepaired tree', async () => {
  const files = checking(installed('8.4.2'));
  opfs(files, true);
  const { load, starts } = agents();
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  const network = { up: false };
  const repaired = kernel(network);
  const repair = () =>
    installAgent(repaired.started, { read: deployedAgent(LOCK), report: () => undefined });
  const installs = () => repaired.ran.filter(({ argv }) => argv.startsWith('pnpm install')).length;
  const refused = (error) => {
    assert.deepEqual([error.plain, error.older], [UNCHECKED('8.4.2'), true]);
    return true;
  };
  assert.equal(await check(), false);
  await chatWith();
  assert.equal(starts.length, 1, "the rollback the check left didn't start");
  delete files[RESOLVED];
  await assert.rejects(repair(), { message: OFFLINE });
  assert.deepEqual(
    [files[RESOLVED], JSON.parse(files[INSTALLING]), installs()],
    [LOCK, NO_LAYER, 1]
  );
  await assert.rejects(chatWith(), refused);
  await assert.rejects(repair(), { message: OFFLINE });
  assert.equal(installs(), 2, "Retry didn't run pnpm again after the failed repair");
  assert.deepEqual(JSON.parse(files[INSTALLING]), NO_LAYER);
  await assert.rejects(chatWith(), refused);
  assert.equal(starts.length, 1, 'the unrepaired tree started');
  network.up = true;
  assert.equal(await repair(), true);
  assert.deepEqual([installs(), files[INSTALLING], files[RESOLVED]], [3, undefined, LOCK]);
  await chatWith();
  assert.equal(starts.length, 2, "the rollback the repair left didn't start");
  assert.equal(await check(), false, 'a check after the repair reinstalled the agent');
});

test("an interrupted deployment doesn't become a user pin: when an 8.4.2 deployment wrote its manifest and pnpm failed, and the deployment is 8.4.3 again, Retry installs 8.4.3 from the layer the marker saved, with no user pin", async () => {
  const files = completed(STARTS_FROM);
  opfs(files, true);
  const network = { up: false };
  const ran = kernel(network);
  const deploy = (version) =>
    installAgent(ran.started, { read: deployment(version), report: () => undefined });
  const installs = () => ran.ran.filter(({ argv }) => argv.startsWith('pnpm install'));
  await assert.rejects(deploy('8.4.2'), { message: OFFLINE });
  assert.deepEqual(
    [files['opt/agent/package.json'], files[RECEIPT], JSON.parse(files[INSTALLING])],
    [manifestAt('8.4.2'), lockAt(STARTS_FROM), NO_LAYER]
  );
  network.up = true;
  assert.equal(await deploy(STARTS_FROM), true);
  assert.deepEqual(
    installs().map(({ argv }) => argv.split(' ').slice(0, 3).join(' ')),
    ['pnpm install --frozen-lockfile', 'pnpm install --frozen-lockfile']
  );
  assert.deepEqual(
    [files['opt/agent/package.json'], files[RESOLVED], files[RECEIPT], files[INSTALLING]],
    [manifestAt(STARTS_FROM), lockAt(STARTS_FROM), lockAt(STARTS_FROM), undefined]
  );
  assert.deepEqual(JSON.parse(files[USER]), { add: {}, pin: {} }, 'Retry recorded a user pin');
});

test("a first install that fails offline leaves the marker with the layer from user.json, and Retry installs it, with an empty layer when there is no user.json yet, even if the marker can't be read", async (t) => {
  t.after(() => faults.clear());
  const files = {};
  opfs(files, true);
  const network = { up: false };
  const ran = kernel(network);
  const first = () =>
    installAgent(ran.started, { read: deployment(STARTS_FROM), report: () => undefined });
  await assert.rejects(first(), { message: OFFLINE });
  assert.deepEqual(
    [files[RECEIPT], JSON.parse(files[INSTALLING]), files['opt/agent/package.json']],
    [undefined, NO_LAYER, manifestAt(STARTS_FROM)]
  );
  network.up = true;
  faults.set(INSTALLING, { read: 'NotReadableError' });
  assert.equal(await first(), true);
  faults.clear();
  assert.deepEqual(
    [files[RECEIPT], files[INSTALLING], JSON.parse(files[USER])],
    [lockAt(STARTS_FROM), undefined, { add: {}, pin: {} }]
  );
});

const PAD = 'opt/agent/node_modules/left-pad/package.json';
const padAt = (spec) => ({ 'left-pad': { spec, field: 'dependencies' } });
const withPad = (version, spec) => ({
  ...JSON.parse(manifestAt(version)),
  dependencies: { ...JSON.parse(manifestAt(version)).dependencies, 'left-pad': spec },
});

function pendingPad() {
  const files = completed(STARTS_FROM, { add: padAt('1.1.0'), pin: {} });
  files[INSTALLING] = `${JSON.stringify({ layer: { add: padAt('1.3.0'), pin: {} } })}\n`;
  files['opt/agent/package.json'] = manifestAt('8.4.2');
  files[PAD] = JSON.stringify({ name: 'left-pad', version: '1.1.0' });
  opfs(files, true);
  return files;
}

const retry = (version = STARTS_FROM) =>
  installAgent(kernel().started, { read: deployment(version), report: () => undefined });

test('an interrupted receipt write is recovered from the deployment, not from the half-committed base: 8.4.7, then an 8.4.8 update cut off before its receipt, then the deployment back at 8.4.7, and Retry installs the 8.4.7 manifest with the 8.4.7 lock', async (t) => {
  t.after(() => faults.clear());
  const files = completed('8.4.7');
  opfs(files, true);
  faults.set(RECEIPT, { write: 'AbortError' });
  await assert.rejects(retry('8.4.8'), { name: 'AbortError' });
  faults.clear();
  assert.deepEqual(
    [
      files['var/lib/slicc/agent/package.json'],
      files[RECEIPT],
      files['opt/agent/package.json'],
      JSON.parse(files[INSTALLING]),
    ],
    [manifestAt('8.4.8'), lockAt('8.4.7'), manifestAt('8.4.8'), NO_LAYER]
  );
  assert.equal(await retry('8.4.7'), true);
  assert.deepEqual(
    [
      files['opt/agent/package.json'],
      files[RESOLVED],
      files['var/lib/slicc/agent/package.json'],
      files['var/lib/slicc/agent/applied.json'],
      files[RECEIPT],
      files[INSTALLING],
    ],
    [
      manifestAt('8.4.7'),
      lockAt('8.4.7'),
      manifestAt('8.4.7'),
      manifestAt('8.4.7'),
      lockAt('8.4.7'),
      undefined,
    ]
  );
  assert.deepEqual(JSON.parse(files[USER]), { add: {}, pin: {} });
});

test("a pending install whose saved layer and user.json both can't be read isn't repaired with an empty layer: the check fails with Retry and leaves the marker, and once user.json reads again Retry installs its layer", async (t) => {
  t.after(() => faults.clear());
  const files = completed(STARTS_FROM, { add: padAt('1.1.0'), pin: {} });
  files[INSTALLING] = `${JSON.stringify(NO_LAYER)}\n`;
  files[RESOLVED] = lockAt('8.4.8');
  opfs(files, true);
  const ran = kernel();
  const check = () =>
    installAgent(ran.started, { read: deployment(STARTS_FROM), report: () => undefined });
  faults.set(INSTALLING, { read: 'NotReadableError' });
  for (const [at, name] of [
    ['read', 'NotReadableError'],
    ['read', 'InvalidStateError'],
    ['lookup', 'NotReadableError'],
  ]) {
    faults.set(USER, { [at]: name });
    await assert.rejects(check(), (error) => {
      assert.equal(error.plain, UNREAD(project), `${name} on ${at}`);
      return true;
    });
  }
  faults.delete(USER);
  const user = files[USER];
  files[USER] = '{ "add": ';
  await assert.rejects(check(), { message: UNREAD(project) });
  files[USER] = user;
  assert.deepEqual([ran.ran, files[INSTALLING]], [[], `${JSON.stringify(NO_LAYER)}\n`]);
  assert.deepEqual(JSON.parse(files[USER]), { add: padAt('1.1.0'), pin: {} });
  assert.equal(await check(), true);
  assert.deepEqual(
    [
      JSON.parse(files['opt/agent/package.json']),
      files[RESOLVED],
      files[INSTALLING],
      JSON.parse(files[USER]),
    ],
    [
      withPad(STARTS_FROM, '1.1.0'),
      lockAt(STARTS_FROM),
      undefined,
      { add: padAt('1.1.0'), pin: {} },
    ]
  );
});

test("a pending install trusts only a layer with a layer's shape, add and pin both present: a marker whose layer isn't one, {\"unrelated\":42} or {} included, falls back to user.json, and a user.json that is empty or isn't a layer leaves the install pending, where only a missing user.json is an empty layer", async (t) => {
  t.after(() => faults.clear());
  const files = completed(STARTS_FROM, { add: padAt('1.1.0'), pin: {} });
  opfs(files, true);
  const ran = kernel();
  const check = () =>
    installAgent(ran.started, { read: deployment(STARTS_FROM), report: () => undefined });
  const user = files[USER];
  const unrelated = [true, { unrelated: 42 }, {}, { add: {} }, { pin: {} }];
  for (const layer of [
    ...unrelated,
    [],
    'layer',
    { add: [] },
    { add: { 'left-pad': '1.3.0' } },
    { pin: { 'left-pad': { spec: 1 } } },
    { add: { 'left-pad': { spec: '1.3.0', field: 'peerDependencies' } } },
  ]) {
    files[INSTALLING] = `${JSON.stringify({ layer })}\n`;
    for (const shape of [
      '[]',
      '',
      'null',
      '"layer"',
      '{}',
      '{"unrelated":42}',
      '{"add":{}}',
      '{"add":{"left-pad":"1.3.0"}}',
      '{"add":{"left-pad":null},"pin":{}}',
    ]) {
      files[USER] = shape;
      await assert.rejects(check(), (error) => {
        assert.equal(error.plain, UNREAD(project), `${JSON.stringify(layer)} with ${shape}`);
        return true;
      });
    }
  }
  assert.deepEqual(ran.ran, []);
  for (const layer of unrelated) {
    files[INSTALLING] = `${JSON.stringify({ layer })}\n`;
    files[USER] = user;
    files['opt/agent/package.json'] = manifestAt('8.4.2');
    assert.equal(await check(), true, JSON.stringify(layer));
    assert.deepEqual(
      [JSON.parse(files['opt/agent/package.json']), files[INSTALLING], JSON.parse(files[USER])],
      [withPad(STARTS_FROM, '1.1.0'), undefined, { add: padAt('1.1.0'), pin: {} }],
      `the marker's ${JSON.stringify(layer)} was taken over user.json`
    );
  }
  files[INSTALLING] = `${JSON.stringify(NO_LAYER)}\n`;
  faults.set(INSTALLING, { read: 'NotReadableError' });
  files[USER] = '[]';
  await assert.rejects(check(), { message: UNREAD(project) });
  assert.equal(files[USER], '[]');
  assert.deepEqual(JSON.parse(files[INSTALLING]), NO_LAYER);
});

test("a user.json with an entry that isn't one never stops the rows or the recovery: userRows lists only the usable entries, the check fails naming the file and the way out, and once the user moves the file aside Retry installs without it", async () => {
  const damaged = `${JSON.stringify({
    add: { 'left-pad': null, 'is-odd': 'x', 'is-even': { spec: '1.0.0', field: 'dependencies' } },
    pin: { 'left-pad': { spec: 7 } },
  })}\n`;
  const files = completed(STARTS_FROM);
  files[USER] = damaged;
  opfs(files, true);
  const root = await navigator.storage.getDirectory();
  const shown = async () =>
    (await userRows(root, project)).map(({ id, state, actions }) => [id, state, actions]);
  assert.deepEqual(await shown(), [['user:agent:is-even', 'installed', ['remove']]]);
  files[USER] = '{"add":{"left-pad":null},"pin":{}}';
  assert.deepEqual(await shown(), []);
  for (const value of ['{"add":"x","pin":null}', '{"add":[null],"pin":5}', '[]', '7', '"x"', '{']) {
    files[USER] = value;
    assert.deepEqual(await shown(), [], value);
  }
  files[USER] = '{"add":{"left-pad":null},"pin":{}}';
  files[INSTALLING] = `${JSON.stringify({ layer: { unrelated: 42 } })}\n`;
  assert.deepEqual(await shown(), []);
  const ran = kernel();
  const check = () =>
    installAgent(ran.started, { read: deployment(STARTS_FROM), report: () => undefined });
  await assert.rejects(check(), (error) => {
    assert.equal(
      error.plain,
      "Seven can't read /var/lib/slicc/agent/user.json, the list of packages you added to /opt/agent, so it left the install in /opt/agent pending. Fix or move that file in the terminal, then press Retry."
    );
    return true;
  });
  assert.deepEqual([ran.ran, files[USER]], [[], '{"add":{"left-pad":null},"pin":{}}']);
  files[`${USER}.moved`] = files[USER];
  delete files[USER];
  assert.equal(await check(), true);
  assert.deepEqual(
    [
      files['opt/agent/package.json'],
      files[INSTALLING],
      JSON.parse(files[USER]),
      files[`${USER}.moved`],
    ],
    [manifestAt(STARTS_FROM), undefined, { add: {}, pin: {} }, '{"add":{"left-pad":null},"pin":{}}']
  );
});

test("a pending repair doesn't replace the deployed workspace with an empty one when it can't read it: the read error fails the check with Retry before it changes any file, so the marker and /opt/agent's workspace stay, and Retry then writes the deployed workspace", async () => {
  const files = completed(STARTS_FROM);
  files[INSTALLING] = `${JSON.stringify(NO_LAYER)}\n`;
  files[WORKSPACE_FILE] = 'minimumReleaseAge: 60\n';
  files['opt/agent/package.json'] = manifestAt('8.4.8');
  opfs(files, true);
  const before = { ...files };
  const ran = kernel();
  const offline = Object.assign(new Error(`${OFFLINE} pnpm-workspace.yaml`), { transient: true });
  const read = (name) =>
    name === 'pnpm-workspace.yaml' ? Promise.reject(offline) : deployment(STARTS_FROM)(name);
  await assert.rejects(
    installAgent(ran.started, { read, report: () => undefined }),
    (error) => error === offline
  );
  assert.deepEqual(files, before, 'a repair that could not read the workspace changed a file');
  assert.deepEqual(ran.ran, []);
  assert.equal(
    await installAgent(ran.started, { read: deployment(STARTS_FROM), report: () => undefined }),
    true
  );
  assert.deepEqual(
    [
      files[WORKSPACE_FILE],
      files[INSTALLING],
      ran.ran.map(({ argv }) => argv.split(' ').slice(0, 3).join(' '))[0],
    ],
    [WORKSPACE, undefined, 'pnpm install --frozen-lockfile']
  );
});

test('while an install is pending, Remove and Unpin are refused with Retry first, and the rows offer only Retry, so a Remove can neither be undone by the saved layer nor report success; after Retry, Remove sticks', async () => {
  const files = pendingPad();
  const root = await navigator.storage.getDirectory();
  const before = { ...files };
  await assert.rejects(edit(root, project, 'left-pad'), (error) => {
    assert.deepEqual([error.plain, error.pending], [PENDING('opt/agent'), true]);
    return true;
  });
  await edit(root, project, null);
  assert.deepEqual(files, before, 'a refused Remove, or the Retry row, changed a file');
  assert.deepEqual(
    (await userRows(root, project)).map(({ id, state, error, actions }) => ({
      id,
      state,
      error,
      actions,
    })),
    [
      {
        id: 'user:agent:left-pad',
        state: 'failed',
        error: PENDING('opt/agent'),
        actions: ['retry'],
      },
    ]
  );
  assert.equal(await retry(), true);
  assert.deepEqual(
    [JSON.parse(files['opt/agent/package.json']), JSON.parse(files[USER]), files[INSTALLING]],
    [withPad(STARTS_FROM, '1.3.0'), { add: padAt('1.3.0'), pin: {} }, undefined]
  );
  assert.deepEqual(
    (await userRows(root, project)).map(({ state, actions }) => [state, actions]),
    [['installed', ['remove']]]
  );
  await edit(root, project, 'left-pad');
  assert.equal(await retry(), true);
  assert.deepEqual(
    [files['opt/agent/package.json'], JSON.parse(files[USER])],
    [manifestAt(STARTS_FROM), { add: {}, pin: {} }]
  );
});

test("while an install is pending, the /opt/user move waits: it copies nothing and changes no layer, and after Retry it moves the spec Retry installed, 1.3.0, not user.json's older 1.1.0", async () => {
  const files = pendingPad();
  const root = await navigator.storage.getDirectory();
  const before = { ...files };
  assert.deepEqual(await adopt(root, project, { move: true, strict: true }), {
    moved: [],
    pins: [],
    adds: [],
  });
  assert.deepEqual(files, before, 'the move changed a file while the install was pending');
  assert.equal(await retry(), true);
  assert.deepEqual(await adopt(root, project, { move: true, strict: false }), {
    moved: ['left-pad'],
    pins: [],
    adds: [],
  });
  assert.deepEqual(JSON.parse(files['opt/user/package.json']).dependencies, {
    'left-pad': '1.3.0',
  });
  assert.deepEqual(JSON.parse(files[USER]), { add: {}, pin: {}, pending: true });
});

test("a marker seven can't read is pending, not absent: only NotFoundError means there is none, so an earlier check's rollback doesn't start, and Retry takes the layer from user.json, not from the interrupted manifest", async (t) => {
  t.after(() => faults.clear());
  const files = completed('8.4.2');
  opfs(files, true);
  const { load, starts } = agents();
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  const root = () => navigator.storage.getDirectory();
  assert.equal(
    await installAgent(kernel().started, { read: deployment('8.4.2'), report: () => undefined }),
    false
  );
  await chatWith();
  assert.equal(starts.length, 1, "the rollback the check left didn't start");
  assert.equal(await unfinished(await root(), project), false);
  files[INSTALLING] = `${JSON.stringify(NO_LAYER)}\n`;
  files['opt/agent/package.json'] = manifestAt('8.4.1');
  for (const [path, at, name] of [
    [INSTALLING, 'read', 'NotReadableError'],
    [INSTALLING, 'lookup', 'NotReadableError'],
    [INSTALLING, 'lookup', 'InvalidStateError'],
    ['var/lib/slicc/agent', 'lookup', 'NotReadableError'],
  ]) {
    faults.set(path, { [at]: name });
    assert.equal(await unfinished(await root(), project), true, `${name} on ${at} of ${path}`);
    await assert.rejects(chatWith(), (error) => {
      assert.equal(error.plain, UNCHECKED('8.4.2'), `${name} on ${at} of ${path}`);
      return true;
    });
    faults.clear();
  }
  faults.set(INSTALLING, { read: 'NotReadableError' });
  const ran = kernel();
  assert.equal(
    await installAgent(ran.started, { read: deployment('8.4.2'), report: () => undefined }),
    true
  );
  faults.clear();
  assert.deepEqual(
    ran.ran
      .filter(({ argv }) => argv.startsWith('pnpm install'))
      .map(({ argv }) => argv.split(' ').slice(0, 3).join(' ')),
    ['pnpm install --frozen-lockfile']
  );
  assert.deepEqual(
    [files['opt/agent/package.json'], files[INSTALLING], JSON.parse(files[USER])],
    [manifestAt('8.4.2'), undefined, { add: {}, pin: {} }]
  );
  assert.equal(await unfinished(await root(), project), false);
  await chatWith();
  assert.equal(starts.length, 2, "the rollback the repair left didn't start");
});

test(`only a valid SemVer below ${STARTS_FROM} can be the rollback an update check left: after the check, a missing version is no agent at all, which starts nothing and fails nothing, and a malformed one is refused with its own reason, even when it is the one the check recorded`, async () => {
  const { load, starts } = agents();
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  for (const [manifest, plain] of [
    [{}, null],
    [{ version: null }, null],
    [{ version: 842 }, UNVERSIONED(842)],
    [{ version: 'v8.4.2' }, UNVERSIONED('v8.4.2')],
    [{ version: '8.4.2.1' }, UNVERSIONED('8.4.2.1')],
    [{ version: '' }, UNVERSIONED('')],
  ]) {
    const files = checking({
      [RECEIPT]: LOCK,
      [AGENT]: JSON.stringify({ name: '@ai-ecoverse/slicc-agent', ...manifest }),
    });
    opfs(files);
    assert.equal(await check(), false);
    await assert.rejects(chatWith(), (error) => {
      const seen = plain
        ? [error.plain, error.older, error.absent]
        : [error.message, error.older, error.absent];
      assert.deepEqual(
        seen,
        plain ? [plain, true, undefined] : [ABSENT, undefined, true],
        JSON.stringify(manifest)
      );
      return true;
    });
  }
  assert.equal(starts.length, 0);
  assert.equal(
    UNVERSIONED(''),
    `The installed agent's version "" isn't one seven can check against ${STARTS_FROM}, so seven didn't start it.`
  );
});

test('Restart agent admits the replacement before it imports anything: a refused replacement loads no module and leaves the running agent running and judging, and an admitted one imports, releases the old agent once and starts', async () => {
  const files = checking(installed('8.99.0'));
  opfs(files);
  files[RECEIPT] = OTHER_LOCK;
  made.length = 0;
  const loaded = [];
  const { load: plain, starts } = agents();
  const load = async (file) => {
    loaded.push(file);
    return plain(file);
  };
  const running = await whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
    ms: 1000,
    locks: navigator.locks,
  });
  assert.equal(judges(), true);
  loaded.length = 0;
  starts.length = 0;
  made.length = 0;
  let releases = 0;
  const release = running.release;
  running.release = async () => {
    releases += 1;
    await release();
  };
  const restart = () =>
    whileStarting(() => restartChat({}, running, { vault: null, load }), {
      ms: 1000,
      locks: navigator.locks,
    });
  files[AGENT] = installed('8.4.1')[AGENT];
  await assert.rejects(restart(), (error) => {
    assert.deepEqual([error.plain, error.kept], [`${UNCHECKED('8.4.1')} ${KEEPS}`, true]);
    return true;
  });
  delete files[AGENT];
  await assert.rejects(restart(), (error) => {
    assert.deepEqual(
      [error.absent, error.kept, error.plain],
      [true, true, `${NO_REPLACEMENT} ${KEEPS}`]
    );
    return true;
  });
  assert.deepEqual([loaded, releases, starts.length, made.length], [[], 0, 0, 0]);
  assert.equal(judges(), true, 'a refused restart stopped the running agent judging');
  files[AGENT] = installed('8.99.0')[AGENT];
  await restart();
  assert.equal(loaded.length > 0, true);
  assert.deepEqual([releases, starts.length, made.length], [1, 1, 1]);
  assert.equal(judges(), true);
});

test('host version routing, not either release: judges() follows the version the start admitted, so an agent the update check left at 7.16.1 starts without the judge and one it left at 7.17.0 with it, each from a fresh profile and a stub loader', async (t) => {
  const kept = new Map(stored);
  t.after(() => {
    stored.clear();
    for (const [key, value] of kept) stored.set(key, value);
  });
  for (const [version, judging] of [
    ['7.16.1', false],
    ['7.17.0', true],
  ]) {
    stored.clear();
    const files = checking(installed(version));
    opfs(files);
    const { load, starts } = agents();
    assert.equal(await check(), false, version);
    await whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
    assert.equal(starts.length, 1, version);
    assert.equal(judges(), judging, version);
    assert.equal(stored.get('slicc-os.agent-schema'), '2', version);
  }
});

const PROFILE = '.slicc/agent-profile.json';
const TEN = `${JSON.stringify({ durableSchema: 3, profile: 1, agent: '10.0.0' })}\n`;
const NINE = `${JSON.stringify({ durableSchema: 3, agent: '9.0.0' })}\n`;

function freshRecord(t) {
  const kept = new Map(stored);
  stored.clear();
  t.after(() => {
    stored.clear();
    for (const [key, value] of kept) stored.set(key, value);
  });
}

test('startChat refuses an installed 9.x before it loads anything on the marker 10.0.0 writes, schema 3 with profile 1, leaving marker and record as they were, and starts it on a valid schema 3 marker without the field, as 9.0.0 writes it', async (t) => {
  freshRecord(t);
  const files = { ...checking(installed('9.0.0')), [PROFILE]: TEN };
  opfs(files);
  stored.set('slicc-os.agent-schema', '3');
  stored.set('slicc-os.agent-schema-by', JSON.stringify({ schema: 3, agent: '10.0.0' }));
  const record = new Map(stored);
  const loaded = [];
  const { load: plain, starts } = agents();
  const load = async (file) => {
    loaded.push(file);
    return plain(file);
  };
  const chatWith = () =>
    whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
      ms: 1000,
      locks: navigator.locks,
    });
  await assert.rejects(chatWith(), (error) => {
    assert.deepEqual([error.plain, error.older], [OLDER, true]);
    assert.equal(error.message, 'agent 9.0.0 is older than this profile');
    return true;
  });
  assert.deepEqual([loaded, starts.length], [[], 0]);
  assert.equal(files[PROFILE], TEN);
  assert.deepEqual(stored, record);
  stored.clear();
  files[PROFILE] = NINE;
  await chatWith();
  assert.deepEqual([loaded.length > 0, starts.length], [true, 1]);
  assert.equal(files[PROFILE], NINE);
  assert.equal(stored.get('slicc-os.agent-schema'), '3');
});

test('Restart agent onto a 9.x on a marker with profile 1 is refused before it imports anything, and the running 10.0.0 keeps its worker, keeps judging and is never released', async (t) => {
  freshRecord(t);
  const files = { ...checking(installed('10.0.0')), [PROFILE]: TEN };
  opfs(files);
  files[RECEIPT] = OTHER_LOCK;
  made.length = 0;
  const loaded = [];
  const { load: plain, starts } = agents();
  const load = async (file) => {
    loaded.push(file);
    return plain(file);
  };
  const running = await whileStarting(() => startChat({}, { vault: null, load, fresh: true }), {
    ms: 1000,
    locks: navigator.locks,
  });
  assert.equal(judges(), true);
  const [worker] = made;
  assert.equal(made.length, 1);
  loaded.length = 0;
  starts.length = 0;
  let releases = 0;
  const release = running.release;
  running.release = async () => {
    releases += 1;
    await release();
  };
  files[AGENT] = installed('9.0.0')[AGENT];
  await assert.rejects(
    whileStarting(() => restartChat({}, running, { vault: null, load }), {
      ms: 1000,
      locks: navigator.locks,
    }),
    (error) => {
      assert.deepEqual([error.plain, error.kept], [`${OLDER} ${KEEPS}`, true]);
      return true;
    }
  );
  assert.deepEqual([loaded, releases, starts.length, made.length], [[], 0, 0, 1]);
  assert.equal(worker.terminated, false, 'the refused restart stopped the running worker');
  assert.equal(judges(), true, 'a refused restart stopped the running agent judging');
  assert.equal(files[PROFILE], TEN);
});

test("with Node's own Web Locks, a start that runs past its deadline keeps no worker once the lock goes, and seven starts again from a fresh lock and a fresh version read", async (t) => {
  const files = checking(installed(STARTS_FROM));
  opfs(files, true);
  files[RECEIPT] = OTHER_LOCK;
  const ms = 100;
  const next = (change) => {
    const seen = {};
    const holding = LOCKS.request(project.lock, async () => {
      seen.workers = made.map((worker) => worker.terminated);
      change();
    });
    return { seen, holding };
  };
  const tracked = (attempts, run) => () => {
    const attempt = run(attempts.length);
    attempts.push(attempt);
    return attempt;
  };
  const chat = (load) => startChat({}, { vault: null, load, fresh: true });
  t.beforeEach(() => {
    made.length = 0;
    files[AGENT] = installed(STARTS_FROM)[AGENT];
  });

  await t.test(
    "the agent's modules are still loading at the deadline: that attempt never makes a worker, and the retry reads the version another install left and refuses it",
    async () => {
      const gate = Promise.withResolvers();
      const loading = Promise.withResolvers();
      let loads = 0;
      const load = async (file) => {
        loads += 1;
        if (loads === 1) {
          loading.resolve();
          await gate.promise;
        }
        return agents().load(file);
      };
      const attempts = [];
      const running = whileStarting(
        tracked(attempts, () => chat(load)),
        { ms, locks: LOCKS }
      );
      await loading.promise;
      const other = next(() => {
        files[AGENT] = installed('8.4.1')[AGENT];
      });
      await assert.rejects(running, (error) => {
        assert.equal(error.plain, UNCHECKED('8.4.1'));
        return true;
      });
      await other.holding;
      gate.resolve();
      const [late, retry] = await Promise.allSettled(attempts);
      assert.equal(late.reason?.stale, true, String(late.reason));
      assert.equal(retry.reason?.plain, UNCHECKED('8.4.1'));
      assert.deepEqual([other.seen.workers, made.length, loads], [[], 0, 2]);
    }
  );

  await t.test(
    'startAgent waits past the deadline before it makes its worker: its late worker() is refused, and the retry starts one worker',
    async () => {
      const gate = Promise.withResolvers();
      const first = agents({ before: gate.promise });
      const second = agents();
      const attempts = [];
      const running = whileStarting(
        tracked(attempts, (tried) => chat(tried ? second.load : first.load)),
        { ms, locks: LOCKS }
      );
      await first.entered;
      const other = next(() => {
        files[AGENT] = installed('8.99.0')[AGENT];
      });
      const owner = await running;
      await other.holding;
      gate.resolve();
      const [late] = await Promise.allSettled(attempts);
      assert.equal(late.reason?.stale, true, String(late.reason));
      assert.deepEqual(other.seen.workers, []);
      assert.equal(owner.worker, made[0]);
      assert.deepEqual(
        made.map((worker) => worker.terminated),
        [false]
      );
    }
  );

  await t.test(
    'startAgent made its worker but returns after the deadline: that worker is terminated before the lock goes, the late return is released, and the retry starts a new one',
    async () => {
      const gate = Promise.withResolvers();
      const first = agents({ after: gate.promise });
      const second = agents();
      const attempts = [];
      const running = whileStarting(
        tracked(attempts, (tried) => chat(tried ? second.load : first.load)),
        { ms, locks: LOCKS }
      );
      await first.entered;
      const other = next(() => undefined);
      const owner = await running;
      await other.holding;
      assert.deepEqual(other.seen.workers, [true]);
      gate.resolve();
      const [late] = await Promise.allSettled(attempts);
      assert.equal(late.reason?.stale, true, String(late.reason));
      assert.deepEqual(first.released, [made[0]]);
      assert.equal(owner.worker, made[1]);
      assert.deepEqual(
        made.map((worker) => worker.terminated),
        [true, false]
      );
    }
  );

  await t.test(
    "the worker connects only after the deadline: the owner made before it is released before the lock goes, and the retry's owner is the one that resolves",
    async () => {
      const gate = Promise.withResolvers();
      const { load, released, entered } = agents({ failing: true });
      const attempts = [];
      const running = whileStarting(
        tracked(attempts, async (tried) => {
          const owner = await chat(load);
          if (!tried) await gate.promise;
          return owner;
        }),
        { ms, locks: LOCKS }
      );
      await entered;
      const other = next(() => undefined);
      const owner = await running;
      await other.holding;
      assert.deepEqual(other.seen.workers, [true]);
      gate.resolve();
      await Promise.allSettled(attempts);
      assert.deepEqual(released, [made[0]]);
      assert.equal(owner.worker, made[1]);
      assert.deepEqual(
        made.map((worker) => worker.terminated),
        [true, false]
      );
    }
  );

  await t.test(
    "Restart agent's start runs past its deadline while it imports the new agent: that attempt makes no worker and leaves the old agent to the retry, which releases it once and starts the new one",
    async () => {
      const gate = Promise.withResolvers();
      const loading = Promise.withResolvers();
      const { load: plain, starts } = agents();
      let loads = 0;
      const load = async (file) => {
        loads += 1;
        if (loads === 1) {
          loading.resolve();
          await gate.promise;
        }
        return plain(file);
      };
      const old = { releases: 0 };
      old.release = async () => {
        old.releases += 1;
      };
      const attempts = [];
      const running = whileStarting(
        tracked(attempts, () => restartChat({}, old, { vault: null, load })),
        { ms, locks: LOCKS }
      );
      await loading.promise;
      const other = next(() => undefined);
      const owner = await running;
      await other.holding;
      gate.resolve();
      const [late] = await Promise.allSettled(attempts);
      assert.equal(late.reason?.stale, true, String(late.reason));
      assert.equal(old.releases, 1);
      assert.deepEqual(other.seen.workers, []);
      assert.deepEqual([starts.length, owner.worker, made.length], [1, made[0], 1]);
      await assert.rejects(restartChat({}, old, { vault: null, load }), { message: UNLOCKED });
    }
  );

  await t.test(
    "Restart agent's first attempt is admitted and releases the old agent, then runs past its deadline, and the retry is refused: the old agent is stopped, so the refusal neither keeps it nor says it keeps running",
    async () => {
      const refusals = [
        {
          change: () => {
            files[AGENT] = installed('8.4.1')[AGENT];
          },
          wanted: [true, undefined, UNCHECKED('8.4.1')],
        },
        {
          change: () => {
            delete files[AGENT];
          },
          wanted: [undefined, true, undefined],
        },
      ];
      for (const { change, wanted } of refusals) {
        files[AGENT] = installed(STARTS_FROM)[AGENT];
        made.length = 0;
        const gate = Promise.withResolvers();
        const first = agents({ before: gate.promise });
        const old = { releases: 0, terminated: false };
        old.release = async () => {
          old.releases += 1;
          old.terminated = true;
        };
        const attempts = [];
        const running = whileStarting(
          tracked(attempts, () => restartChat({}, old, { vault: null, load: first.load })),
          { ms, locks: LOCKS }
        );
        await first.entered;
        const other = next(change);
        await assert.rejects(running, (error) => {
          assert.deepEqual([error.older, error.absent, error.plain], wanted);
          assert.equal(error.kept, undefined);
          assert.equal(String(error.plain ?? '').includes(KEEPS), false, error.plain);
          return true;
        });
        await other.holding;
        gate.resolve();
        const [late, retry] = await Promise.allSettled(attempts);
        assert.equal(late.reason?.stale, true, String(late.reason));
        assert.equal(retry.reason?.kept, undefined);
        assert.deepEqual([old.releases, old.terminated, first.starts.length], [1, true, 1]);
        assert.equal(judges(), false, 'a stopped agent still judged');
        assert.equal(made.length, 0);
      }
    }
  );

  await t.test(
    'every attempt runs past its deadline: the start fails after its tries with no worker left, and a start callback that throws frees the lock at once',
    async () => {
      const { load } = agents({ after: new Promise(() => {}) });
      const attached = new Set();
      const vault = {
        attach(worker) {
          attached.add(worker);
          return () => attached.delete(worker);
        },
      };
      await assert.rejects(
        whileStarting(() => startChat({}, { vault, load, fresh: true }), {
          ms,
          locks: LOCKS,
          tries: 2,
        }),
        { message: `the agent didn't connect within ${ms / 1000} s, 2 times` }
      );
      assert.deepEqual([...attached], [], 'a discarded worker stayed attached to the vault');
      assert.deepEqual(
        made.map((worker) => worker.terminated),
        [true, true]
      );
      const boom = new Error('boom');
      await assert.rejects(
        whileStarting(
          () => {
            throw boom;
          },
          { ms, locks: LOCKS }
        ),
        boom
      );
      assert.equal(
        await LOCKS.request(project.lock, { ifAvailable: true }, (lock) => lock !== null),
        true
      );
    }
  );
});

test("the agent seven ships is at or above the oldest agent its boot starts, so the scrub hold's floor never holds back the pinned agent", async () => {
  const pinned = JSON.parse(
    await readFile(new URL('../../src/packages/agent/package.json', import.meta.url), 'utf8')
  ).dependencies['@ai-ecoverse/slicc-agent'];
  assert.equal(atFloor(pinned), true, `seven pins ${pinned}, below ${STARTS_FROM}`);
});

test("a Tailscale install whose pnpm fails keeps the lock saved before it, and the same install run again runs pnpm in /opt/tailscale once more and saves the deployment's lock only once pnpm succeeds", {
  timeout: 10000,
}, async (t) => {
  const shipped = (name) =>
    readFile(new URL(`../../src/packages/tailscale/${name}`, import.meta.url), 'utf8');
  const manifest = await shipped('package.json');
  const desired = await shipped('pnpm-lock.yaml');
  const pinned = JSON.parse(manifest).dependencies['@ai-ecoverse/wasm-tailscale'];
  const from = 'https://seven.example.test/packages/tailscale/';
  const served = { [`${from}pnpm-lock.yaml`]: desired, [`${from}package.json`]: manifest };
  const fetched = t.mock.method(globalThis, 'fetch', async (url) =>
    Object.hasOwn(served, String(url))
      ? new Response(served[String(url)])
      : new Response(`the fixture serves nothing at ${url}`, { status: 404 })
  );
  const asked = () => fetched.mock.calls.map(({ arguments: [url] }) => String(url));
  const receipt = 'var/lib/slicc/tailscale/pnpm-lock.yaml';
  const notes = 'home/notes.txt';
  const files = { [receipt]: OTHER_LOCK, [notes]: 'the user’s own notes\n' };
  opfs(files, true);
  const network = { up: false };
  const { ran, started } = kernel(network);
  const install = () => installTailscale(started, { root: directory(files), from, locks: LOCKS });
  const pnpm = { argv: 'pnpm install --frozen-lockfile --trust-lockfile', cwd: '/opt/tailscale' };
  const project = () => [
    files['opt/tailscale/package.json'],
    files['opt/tailscale/pnpm-lock.yaml'],
  ];

  await assert.rejects(install(), { message: OFFLINE, to: pinned });
  assert.deepEqual(asked(), [`${from}pnpm-lock.yaml`, `${from}package.json`]);
  assert.deepEqual(ran, [pnpm]);
  assert.equal(files[receipt], OTHER_LOCK, 'the failed install changed the saved lock');
  assert.deepEqual(project(), [manifest, desired], "/opt/tailscale isn't the deployed project");
  assert.equal(files[notes], 'the user’s own notes\n');

  network.up = true;
  assert.equal(await install(), true);
  assert.deepEqual(asked().slice(2), [`${from}pnpm-lock.yaml`, `${from}package.json`]);
  assert.deepEqual(ran, [pnpm, pnpm], "the second install didn't run pnpm in /opt/tailscale");
  assert.equal(files[receipt], desired, "the install pnpm finished didn't save the deployed lock");
  assert.deepEqual(project(), [manifest, desired]);
  assert.equal(files[notes], 'the user’s own notes\n');
});
