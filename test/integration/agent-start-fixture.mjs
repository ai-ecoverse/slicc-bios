import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { IDBFactory } from 'fake-indexeddb';
import {
  AGENT,
  completed,
  deployment,
  manifestAt,
  opfs,
  RESOLVED,
  stored,
} from './scrub-boot-fixture.mjs';

const OS = new URL('../../src/seed/os.js', import.meta.url);
const DIST = '/opt/agent/node_modules/@ai-ecoverse/slicc-agent/dist/';
const PAGE = 'https://seven.test/os/';
export const BIOS = 'https://seven.test/';
export const STUCK = "Couldn't start the agent. Retry, or reload the page.";
export const REFUSED = {
  id: 'agent:start',
  tone: 'warning',
  title: 'SLICC couldn’t start the agent',
  actions: [{ id: 'reload', label: 'Reload' }],
  session: true,
};

const anything = new Proxy(() => {}, {
  get(_target, key) {
    if (key === 'then') return undefined;
    if (key === Symbol.iterator) return function* () {};
    if (key === Symbol.toPrimitive) return () => '';
    return typeof key === 'symbol' ? undefined : anything;
  },
  apply: () => anything,
  construct: () => anything,
  has: () => false,
});

const but = (own) =>
  new Proxy(own, { get: (target, key) => (key in target ? target[key] : anything[key]) });

const GIVEN = {
  '@ai-ecoverse/slicc-spectrum/ui': 'export const confirm = U; export const surfaces = [];',
  './beta.js': 'export const createBetas = () => W.betas;',
  './browser.js': 'export const createBrowser = () => W.browser;',
  './cutover.js': 'export const storageCutover = () => async () => W.kernel;',
  './packages.js': 'export const loadCatalog = async () => U;',
  './runtimes.js': 'export const kernelConnect = () => async () => U;',
  './seven-host.js':
    'export const refusesBoot = () => false; export const sevenHost = () => false;',
  './storage.js': 'export const onSend = (agent) => agent;',
};

const REAL = {
  './agent.js': '',
  './durable.js': '',
  './notices.js': '',
  './present.js': '',
  './refused-start.js': '',
  './site.js': '',
  './storage-loss.js': '',
  './tabs.js':
    'export const claim = async () => ({ owner: true }); export const supported = () => false;',
  './update.js':
    'export const update = async () => null; export const kernelFiles = U; export const useKernelFiles = U; export const versions = async () => ({});',
  './updates.js': '',
};

const names = new Map(
  [...readFileSync(OS, 'utf8').matchAll(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';/gm)].map(
    ([, clause, from]) => [
      from,
      (/\{([\s\S]*)\}/.exec(clause)?.[1] ?? '')
        .split(',')
        .map((part) => part.trim().split(/\s+as\s+/)[0])
        .filter(Boolean),
    ]
  )
);

const worlds = new Map();
globalThis.agentStarts = { worlds, anything };

const run = (url) => URL.parse(url ?? '')?.searchParams.get('start');

function source(specifier, id) {
  const head = `const U = agentStarts.anything; const W = agentStarts.worlds.get('${id}');`;
  if (specifier === 'agent')
    return `${head} export const { startAgent, connectAgent, createAgentModel } = W.agent;`;
  if (specifier === 'panel') return `${head} export const panelCommand = U;`;
  const given = GIVEN[specifier] ?? REAL[specifier] ?? '';
  const rest = (names.get(specifier) ?? []).filter((name) => !given.includes(`const ${name} `));
  const from = JSON.stringify(new URL(`${specifier}?start=${id}`, OS).href);
  const others = Object.hasOwn(REAL, specifier)
    ? `export { ${rest.join(', ')} } from ${from};`
    : rest.map((name) => `export const ${name} = U;`).join('\n');
  return `${head}\nexport default U;\n${given}\n${others}`;
}

registerHooks({
  resolve(specifier, context, next) {
    const id = run(context.parentURL);
    if (!id) return next(specifier, context);
    const stub = (what) => ({
      url: `stub:${encodeURIComponent(what)}?start=${id}&${crypto.randomUUID()}`,
      shortCircuit: true,
    });
    if (specifier.includes(DIST)) return stub('agent');
    if (context.parentURL.startsWith(OS.href)) return stub(specifier);
    if (specifier === '@ai-ecoverse/slicc-spectrum/ui') return stub('panel');
    const found = next(specifier, context);
    if (!specifier.startsWith('.')) return found;
    const url = new URL(found.url);
    url.searchParams.set('start', id);
    return { ...found, url: url.href };
  },
  load(url, context, next) {
    if (!url.startsWith('stub:')) return next(url, context);
    const specifier = decodeURIComponent(url.slice('stub:'.length, url.indexOf('?')));
    return { format: 'module', source: source(specifier, run(url)), shortCircuit: true };
  },
});

export const told = (message) => Object.assign(new Error(message), { code: 'ESTART' });

function standIn({ files, fails, starts, released }) {
  return {
    startAgent: async () => {
      const at = JSON.parse(files[AGENT]).version;
      starts.push(at);
      return {
        port: async () => ({ at }),
        release: async () => void released.push(at),
      };
    },
    connectAgent: async ({ at }) => {
      const why = fails[at]?.();
      if (why) throw why;
      return { at, close: async () => {} };
    },
    createAgentModel: ({ at }) => ({
      agent: { version: at, busy: () => false, active: () => 'cone', on: () => () => {} },
    }),
  };
}

function kernel(world) {
  return but({
    run: async (argv) => {
      if (argv[0] === 'pnpm') {
        const { files, deployed } = world;
        files[AGENT] = JSON.stringify({ name: '@ai-ecoverse/slicc-agent', version: deployed });
        files[RESOLVED] ??= manifestAt(deployed);
      }
      return { status: 0, stdout: '', stderr: '' };
    },
  });
}

let opened = 0;

export function browser(version) {
  const world = {
    files: { ...completed(version), 'os/index.html': '' },
    fails: {},
    starts: [],
    released: [],
    went: [],
    deployed: version,
    offline: false,
    checks: 0,
  };
  stored.clear();
  return world;
}

export async function open(t, world) {
  const page = new EventTarget();
  const app = { updateComplete: Promise.resolve(), show() {} };
  opfs(world.files);
  Object.assign(world, {
    app,
    agent: standIn(world),
    kernel: kernel(world),
    browser: but({ stopping: (agent) => agent }),
    betas: but({
      apply: (install) =>
        install({
          read: async (name) => {
            if (world.offline) throw new TypeError('Failed to fetch');
            return deployment(world.deployed)(name);
          },
        }),
      check: async () => void (world.checks += 1),
    }),
  });
  globalThis.name = '';
  globalThis.indexedDB = new IDBFactory();
  globalThis.location = Object.assign(new URL(PAGE), { replace: (to) => world.went.push(to) });
  globalThis.document = Object.assign(page, {
    visibilityState: 'visible',
    documentElement: { dataset: {} },
    querySelector: () => app,
  });
  t.mock.reset();
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(console, 'warn', () => {});
  worlds.set(String(++opened), world);
  await import(`${OS.href}?start=${opened}`);
  return world;
}

export async function checked(world, begin) {
  const before = world.checks;
  begin();
  const until = Date.now() + 5000;
  while (world.checks === before) {
    if (Date.now() > until)
      throw new Error(`no check ended within 5 s: ${JSON.stringify(row(world))}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export const returns = () => document.dispatchEvent(new Event('visibilitychange'));

export const row = ({ app }) => {
  const { state, error, actions, to } = app.model.updates.get('agent');
  return { state, error, actions, to };
};

export const shown = ({ app }) => app.model.notices.list();
