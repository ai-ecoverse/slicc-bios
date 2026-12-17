import { registerHooks } from 'node:module';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { LOADER } from '../../src/seed/entry.js';
import { notSevenText } from '../../src/seed/seven-host.js';
import { AGENT } from '../../src/sw/seven-agent.js';

const START = new URL('../../src/seed/start.js', import.meta.url).href;

export const SEVEN_HOST = new URL('../../src/seed/seven-host.js', import.meta.url).href;

const CATALOG = import.meta.resolve('@ai-ecoverse/slicc-browsers/catalog.json');

export const PILOT = [
  'https://lease-pilot.sliccy.ai/',
  'https://LEASE-PILOT.SLICCY.AI/',
  'https://lease-pilot.sliccy.ai./',
  'https://Lease-Pilot.Sliccy.Ai../',
  'https://lease-pilot.sliccy.ai:443/',
  'https://lease-pilot.sliccy.ai:8443/',
  'https://a.lease-pilot.sliccy.ai/',
  'https://A.B.LEASE-PILOT.SLICCY.AI.:8443/',
];

export const EXCLUDED = [
  ...catalog.seven.excludedLabels.flatMap((label) => [
    `https://${label}.sliccy.ai/`,
    `https://${label.toUpperCase()}.sliccy.ai./`,
    `https://x.${label}.sliccy.ai/`,
  ]),
  ...catalog.seven.excludedLabelPrefixes.flatMap((prefix) => [
    `https://${prefix}x.sliccy.ai/`,
    `https://y.${prefix}x.sliccy.ai:8443/`,
  ]),
];

export const SEVEN = [
  'https://seven.sliccy.ai/',
  'https://www.sliccy.ai/',
  'https://bb-x.sliccy.ai/',
  'https://preview-seven.sliccy.ai/',
  'https://seven.sliccy.ai:8443/',
  'https://a.seven.sliccy.ai/',
  'https://lease-pilot-x.sliccy.ai/',
  'https://xlease-pilot.sliccy.ai/',
  'https://lease-pilots.sliccy.ai/',
  'https://lease.sliccy.ai/',
  'https://pilot.sliccy.ai/',
  'https://lease-pilot.x.sliccy.ai/',
  'https://vaultx.sliccy.ai/',
  'https://xn--fsq.sliccy.ai/',
];

export const APEX = ['https://sliccy.ai/', 'https://SLICCY.AI./', 'https://sliccy.ai:8443/'];

export const ELSEWHERE = [
  'https://lease-pilot.sliccy.ai.example.test/',
  'https://lease-pilot-sliccy.ai/',
  'https://seven.sliccy.aix/',
  'http://127.0.0.1:8080/',
  'http://localhost:8080/',
  'https://example.test/',
];

export const PLAIN = [
  'http://seven.sliccy.ai/',
  'http://bb-x.sliccy.ai/',
  'http://lease-pilot.sliccy.ai/',
];

export const at = (href) => new URL(href);

export function fakeDocument() {
  const body = {
    children: [],
    replaceChildren(...nodes) {
      this.children = nodes;
    },
  };
  const createElement = (tag) => ({
    tag,
    dataset: {},
    children: [],
    textContent: '',
    listeners: {},
    append(...nodes) {
      this.children.push(...nodes);
    },
    addEventListener(type, listener) {
      this.listeners[type] = listener;
    },
  });
  return { body, createElement, location: { hash: '', reload() {} } };
}

export function shown(doc) {
  const [box] = doc.body.children;
  if (!box) return null;
  return {
    refused: box.dataset.refused,
    text: box.children.map((node) => `${node.tag}: ${node.textContent}`),
  };
}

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
    keys: () => [...map.keys()],
  };
}

export const POLICIES = {
  missing: undefined,
  null: null,
  empty: {},
  'no labels': { excludedLabels: [] },
  'an empty label': { excludedLabels: [''] },
  'labels as a string': { excludedLabels: 'lease-pilot' },
  'a number label': { excludedLabels: [7] },
  'a null label': { excludedLabels: ['lease-pilot', null] },
  'no prefixes': { excludedLabels: ['lease-pilot'], excludedLabelPrefixes: [] },
  'an empty prefix': { excludedLabels: ['lease-pilot'], excludedLabelPrefixes: [''] },
  'prefixes as a string': { excludedLabels: ['lease-pilot'], excludedLabelPrefixes: 'vault-' },
  'null prefixes': { excludedLabels: ['lease-pilot'], excludedLabelPrefixes: null },
};

export const VALID = {
  pinned: catalog.seven,
  'labels only': { excludedLabels: ['lease-pilot'] },
};

export const imported = [];

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === START) imported.push(specifier);
    const resolved = next(specifier, context);
    const policy = URL.parse(context.parentURL ?? '')?.searchParams.get('policy');
    if (!policy || !context.parentURL.startsWith(SEVEN_HOST) || resolved.url !== CATALOG)
      return resolved;
    return { ...resolved, url: `${CATALOG}?policy=${encodeURIComponent(policy)}` };
  },
  load(url, context, next) {
    if (!url.startsWith(`${CATALOG}?policy=`)) return next(url, context);
    const policy = new URL(url).searchParams.get('policy');
    if (policy === 'rejected') throw new Error('the catalog didn’t load');
    const seven = policy in POLICIES ? POLICIES[policy] : VALID[policy];
    const { seven: _, ...rest } = catalog;
    const source = JSON.stringify(seven === undefined ? rest : { ...rest, seven });
    return { format: 'json', source, shortCircuit: true };
  },
});

export const requests = [];

globalThis.fetch = (...args) => {
  requests.push(String(args[0]));
  return Promise.reject(new TypeError('no network in this test'));
};

globalThis.addEventListener = () => {};

globalThis.location = new URL('https://lease-pilot.sliccy.ai/os/');

globalThis.document = fakeDocument();

for (const name of ['localStorage', 'sessionStorage'])
  Object.defineProperty(globalThis, name, { value: memory(), configurable: true });

const loaded = await import(START);

export const refusal = (origin) => ({
  refused: 'not-seven',
  text: ['h1: SLICC doesn’t run here', `p: ${notSevenText(origin)}`],
});

export const loader = {
  refused: 'loader',
  text: ['h1: SLICC couldn’t open this page', `p: ${LOADER}`, 'button: Reload'],
};

export function boot(href, { host = () => import(SEVEN_HOST), ...overrides } = {}) {
  const calls = [];
  const doc = fakeDocument();
  const kept = memory();
  const called =
    (name, value) =>
    (...args) => {
      calls.push(name);
      return value?.(...args);
    };
  const run = loaded.start({
    at: at(href),
    doc,
    worker: () => true,
    storage: called('storage', () => kept),
    go: called('go'),
    target: called('target', async () => 'https://bios.test/'),
    host: called('host', host),
    seat: called('seat', () => null),
    handoff: called('handoff', async () => ({
      clearHandOff: called('clearHandOff'),
      dropped: called('dropped', () => null),
      droppedLine: () => '',
      forgetHandOffs: called('forgetHandOffs'),
    })),
    follow: called('follow', async () => ({ takeFollow: () => false })),
    follower: called('follower', async () => {}),
    os: called('os', async () => {}),
    fail: called('fail', (_doc, _go, why) =>
      doc.body.replaceChildren({ dataset: {}, children: [{ tag: 'p', textContent: why }] })
    ),
    check: called('check', async () => null),
    ...overrides,
  });
  return run.then(() => ({ calls, shown: shown(doc), kept }));
}

export const AGENT_CALLBACK = `${AGENT}node_modules/@ai-ecoverse/slicc-agent/dist/oauth/mcp-callback.html`;
