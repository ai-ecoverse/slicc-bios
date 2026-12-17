import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { notSevenText } from '../../src/seed/seven-host.js';

const SEED = new URL('../../src/seed/', import.meta.url);

export const HOME = 'https://home.test';

export const STORED = 'https://hub.test';

export const STOP = 'the test stops the module here';

const handler = {
  get(_target, key) {
    if (key === 'then') return undefined;
    if (key === Symbol.iterator) return function* () {};
    if (key === Symbol.asyncIterator) return async function* () {};
    if (key === Symbol.toPrimitive) return () => '';
    if (typeof key === 'symbol') return undefined;
    return universal;
  },
  apply: () => {
    seen.called = (seen.called ?? 0) + 1;
    return universal;
  },
  construct: () => {
    seen.called = (seen.called ?? 0) + 1;
    return universal;
  },
  set: () => true,
  has: () => false,
};

const universal = new Proxy(() => {}, handler);

export const seen = {};

globalThis.sevenHostSites = { universal, seen, STOP };

const real = (file) => new URL(file, SEED).href;

const PRELUDE =
  'const U = globalThis.sevenHostSites.universal; const seen = globalThis.sevenHostSites.seen; const STOP = globalThis.sevenHostSites.STOP;';

const SITE = `export const home = () => '${HOME}'; export const BIOS = '${HOME}/'; export const sharesOrigin = () => false; export const neverCached = () => {};`;

const own = {
  'os.js': {
    '@ai-ecoverse/slicc-kernel':
      'export const attachKernel = U; export const createKernel = U; export const serveHostfsPort = U;',
    '@ai-ecoverse/slicc-spectrum/ui': 'export const confirm = U; export const surfaces = [];',
    './site.js': SITE,
    './leaders.js': 'export const proxyOf = (hub) => { seen.hub = hub; return U; };',
    './tray.js': `export { TRAY_HUB_KEY } from '${real('tray.js')}';`,
    './serve.js': `export { serveHubBase } from '${real('serve-hub.js')}'; export const publicPreviews = ({ base }) => { seen.base = base; throw new Error(STOP); };`,
  },
  'follower.js': {
    './site.js': SITE,
    './follow.js': 'export const takeFollow = () => { seen.took = true; return null; };',
  },
  'join.js': {
    '@ai-ecoverse/slicc-spectrum/ui': '',
    './site.js': SITE,
    './follow.js':
      'export const hubClient = ({ origin }) => { seen.origin = origin; throw new Error(STOP); };',
  },
};

const unrefused = `export { notSeven, notSevenText, sevenHost } from '${real('seven-host.js')}'; export const refusesBoot = () => false;`;

function importsOf(file) {
  const source = readFileSync(new URL(file, SEED), 'utf8');
  const names = new Map();
  for (const [, clause, from] of source.matchAll(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';/gm)) {
    const list = /\{([\s\S]*)\}/.exec(clause)?.[1] ?? '';
    names.set(
      from,
      list
        .split(',')
        .map((part) => part.trim().split(/\s+as\s+/)[0])
        .filter(Boolean)
    );
  }
  return names;
}

const imports = Object.fromEntries(Object.keys(own).map((file) => [file, importsOf(file)]));

function target(parentURL) {
  const url = URL.parse(parentURL ?? '');
  if (!url?.href.startsWith(SEED.href) || !url.searchParams.has('sites')) return null;
  const file = url.pathname.split('/').at(-1);
  return file in own ? { file, url } : null;
}

registerHooks({
  resolve(specifier, context, next) {
    const from = target(context.parentURL);
    if (!from) return next(specifier, context);
    if (specifier === './seven-host.js') {
      if (from.url.searchParams.get('refusal') !== 'off') return next(specifier, context);
      return { url: `stub:${from.file}:unrefused`, shortCircuit: true };
    }
    return { url: `stub:${from.file}:${encodeURIComponent(specifier)}`, shortCircuit: true };
  },
  load(url, context, next) {
    if (!url.startsWith('stub:')) return next(url, context);
    const [, file, encoded] = url.split(':');
    if (encoded === 'unrefused') return { format: 'module', source: unrefused, shortCircuit: true };
    const specifier = decodeURIComponent(encoded);
    const given = own[file][specifier] ?? '';
    const names = (imports[file].get(specifier) ?? []).filter(
      (name) =>
        name !== 'default' &&
        !given.includes(`const ${name} `) &&
        !given.includes(` ${name} }`) &&
        !given.includes(`{ ${name},`)
    );
    const source = [
      PRELUDE,
      'export default U;',
      given,
      ...names.map((name) => `export const ${name} = U;`),
    ].join('\n');
    return { format: 'module', source, shortCircuit: true };
  },
});

export function memory(entries = {}) {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

export function page() {
  const elements = new Map();
  const element = () => ({ hidden: false, className: '', textContent: '', setAttribute() {} });
  const body = {
    children: [],
    replaceChildren(...nodes) {
      this.children = nodes;
    },
  };
  return {
    documentElement: { style: {}, dataset: {} },
    body,
    location: { hash: '' },
    createElement: (tag) => ({
      tag,
      dataset: {},
      children: [],
      textContent: '',
      append(...nodes) {
        this.children.push(...nodes);
      },
      addEventListener() {},
    }),
    getElementById: (id) => elements.get(`#${id}`) ?? null,
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, element());
      return elements.get(selector);
    },
    addEventListener() {},
    said: () => elements.get('[data-seat-state]')?.textContent ?? null,
    shown() {
      const [box] = body.children;
      if (!box) return null;
      return {
        refused: box.dataset.refused,
        text: box.children.map((node) => `${node.tag}: ${node.textContent}`),
      };
    },
  };
}

export const refusal = (origin) => ({
  refused: 'not-seven',
  text: ['h1: SLICC doesn’t run here', `p: ${notSevenText(origin)}`],
});

export function place(href, stored = {}) {
  for (const key of Object.keys(seen)) delete seen[key];
  globalThis.location = new URL(href);
  globalThis.document = page();
  globalThis.history = { state: null, replaceState() {} };
  for (const [name, value] of [
    ['localStorage', memory(stored)],
    ['sessionStorage', memory()],
    ['navigator', universal],
  ])
    Object.defineProperty(globalThis, name, { value, configurable: true });
}

let run = 0;

export let module = null;

export const load = (file, query = '') =>
  import(`${new URL(file, SEED).href}?sites=${++run}${query}`).then(
    (loaded) => {
      module = loaded;
      return null;
    },
    (error) => error.message
  );

const START = new URL('../../src/seed/start.js', import.meta.url).href;

place('https://lease-pilot.sliccy.ai/os/');

globalThis.addEventListener = () => {};

export const started = await import(START);

assert.deepEqual(document.shown(), refusal('https://lease-pilot.sliccy.ai'));

export const PILOT = [
  'https://lease-pilot.sliccy.ai/os/',
  'https://LEASE-PILOT.SLICCY.AI/os/',
  'https://lease-pilot.sliccy.ai./os/',
  'https://lease-pilot.sliccy.ai:443/os/',
  'https://lease-pilot.sliccy.ai:8443/os/',
  'https://a.lease-pilot.sliccy.ai/os/',
  'https://vault.sliccy.ai/os/',
  'https://x.vault-preview.sliccy.ai/os/',
  'https://echo.sliccy.ai/os/',
  'https://vault-x.sliccy.ai/os/',
  'http://seven.sliccy.ai/os/',
];

export const SEVEN = [
  'https://seven.sliccy.ai/os/',
  'https://www.sliccy.ai/7/os/',
  'https://bb-x.sliccy.ai/os/',
  'https://seven.sliccy.ai:8443/os/',
  'https://a.seven.sliccy.ai/os/',
  'https://lease-pilot-x.sliccy.ai/os/',
  'https://xlease-pilot.sliccy.ai/os/',
];

export const ELSEWHERE = ['http://127.0.0.1:8080/os/', 'https://example.test/os/'];

export const LISTED = ['vault', 'vault-preview', 'get', 'mcpcat', 'echo', 'lease-pilot'];

export const LABELS = [
  ...catalog.seven.excludedLabels.map((label) => [label, label]),
  ...catalog.seven.excludedLabelPrefixes.map((prefix) => [`${prefix}*`, `${prefix}x`]),
];
