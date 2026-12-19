import assert from 'node:assert/strict';
import { test } from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { isSevenLabel } from '@ai-ecoverse/slicc-browsers/seven.mjs';
import { biosUrl, enter } from '../../src/seed/entry.js';
import { forgetHandOffs, PREFIX } from '../../src/seed/handoff.js';
import { sevenHost } from '../../src/seed/seven-host.js';
import { agentRefused, MCP_CALLBACK } from '../../src/sw/seven-agent.js';
import * as rule from '../../src/sw/seven-rule.js';
import {
  APEX,
  at,
  boot,
  ELSEWHERE,
  EXCLUDED,
  fakeDocument,
  loader,
  memory,
  PILOT,
  POLICIES,
  refusal,
  SEVEN,
  SEVEN_HOST,
  shown,
  VALID,
} from './seven-host-fixture.mjs';

const withPolicy = (name) => import(`${SEVEN_HOST}?policy=${encodeURIComponent(name)}`);

test('the policy check agrees with the pinned catalog’s own isSevenLabel for every label it can meet', () => {
  const labels = [
    ...catalog.seven.excludedLabels,
    ...catalog.seven.excludedLabelPrefixes.flatMap((prefix) => [
      prefix,
      `${prefix}x`,
      `x${prefix}`,
    ]),
    ...catalog.seven.excludedLabels.flatMap((label) => [`${label}-x`, `x${label}`, `${label}s`]),
    'seven',
    'www',
    'bb-x',
    'bb',
    'preview-seven',
    'xn--fsq',
    'a',
    '',
  ];
  for (const label of labels) {
    const at = { protocol: 'https:', hostname: `${label}.sliccy.ai` };
    assert.equal(rule.sevenHost(catalog.seven, at), isSevenLabel(catalog.seven, label), label);
    assert.equal(sevenHost(at), isSevenLabel(catalog.seven, label), label);
  }
});

for (const [name, seven] of Object.entries(POLICIES)) {
  test(`a catalog whose seven policy is ${name} (${JSON.stringify(seven) ?? 'absent'}) fails closed through the real loader: no sliccy.ai host is seven and every one refuses`, async () => {
    const host = await withPolicy(name);
    for (const href of [
      'https://seven.sliccy.ai/',
      'https://www.sliccy.ai/',
      'https://bb-x.sliccy.ai/',
      'https://lease-pilot.sliccy.ai/',
      'https://sliccy.ai/',
    ]) {
      assert.equal(host.sevenHost(at(href)), false, href);
      assert.equal(host.refusesBoot(at(href)), true, href);
      assert.equal(rule.sevenHost(seven, at(href)), false, href);
    }
    for (const href of ELSEWHERE) assert.equal(host.refusesBoot(at(href)), false, href);
    const { calls, shown: page } = await boot('https://seven.sliccy.ai/', {
      host: () => withPolicy(name),
    });
    assert.deepEqual(calls, ['host', 'storage'], name);
    assert.deepEqual(page, refusal('https://seven.sliccy.ai'), name);
    const doc = fakeDocument();
    let opened = false;
    await enter(
      async () => {
        opened = true;
      },
      { at: at('https://seven.sliccy.ai/os/join.html'), doc, host: () => withPolicy(name) }
    );
    assert.deepEqual([opened, shown(doc)], [false, refusal('https://seven.sliccy.ai')], name);
    assert.equal(
      (await agentRefused(MCP_CALLBACK, at('https://seven.sliccy.ai/'), () => seven)).status,
      503
    );
  });
}

for (const [name, seven] of Object.entries(VALID)) {
  test(`a catalog whose seven policy is ${name} loads through the real loader and classifies as before`, async () => {
    const host = await withPolicy(name);
    assert.equal(host.sevenHost(at('https://seven.sliccy.ai/')), true);
    assert.equal(host.sevenHost(at('https://bb-x.sliccy.ai/')), true);
    assert.equal(host.refusesBoot(at('https://lease-pilot.sliccy.ai/')), true);
    assert.equal(host.sevenHost(at('https://vault-x.sliccy.ai/')), name === 'labels only');
    assert.equal(rule.validPolicy(seven), true);
    const { calls } = await boot('https://seven.sliccy.ai/', { host: () => withPolicy(name) });
    assert.deepEqual(calls, ['host', 'storage', 'handoff', 'dropped', 'seat', 'follow', 'os']);
  });
}

test('a catalog import the real loader rejects fails closed: start.js shows its refusal page, the guest page and the callback show theirs, and nothing starts', async (t) => {
  t.mock.method(console, 'error', () => {});
  await assert.rejects(withPolicy('rejected'), /the catalog didn’t load/);
  const trip = memory();
  const options = { host: () => withPolicy('rejected'), storage: () => trip };
  const href = 'https://seven.sliccy.ai/';
  assert.deepEqual((await boot(href, options)).calls, ['host', 'target', 'go']);
  const { calls, shown: page } = await boot(href, options);
  assert.deepEqual(calls, ['host', 'handoff', 'forgetHandOffs', 'check', 'fail']);
  assert.match(page.text[0], /^p: SLICC stopped while starting: Error: the catalog didn’t load/);
  const doc = fakeDocument();
  let opened = false;
  let forgotten = 0;
  await enter(
    async () => {
      opened = true;
    },
    {
      at: at('https://seven.sliccy.ai/os/join.html'),
      doc,
      host: () => withPolicy('rejected'),
      forget: () => {
        forgotten += 1;
      },
    }
  );
  assert.deepEqual([opened, forgotten, shown(doc)], [false, 1, loader]);
});

test('loader refusals for start, guest, and sign-in remove every hand-off before rendering', async (t) => {
  t.mock.method(console, 'error', () => {});
  const previousLocation = globalThis.location;
  const previousStorage = globalThis.localStorage;
  try {
    for (const page of ['start', 'uncontrolled start', 'guest', 'sign-in']) {
      const href = 'https://seven.sliccy.ai/os/#handoff=key&keep=1';
      globalThis.location = at(href);
      const replaced = [];
      globalThis.history = {
        state: null,
        replaceState: (_state, _title, url) => replaced.push(url),
      };
      Object.defineProperty(globalThis, 'localStorage', {
        value: memory({ [`${PREFIX}key`]: 'kept', other: 'other' }),
        configurable: true,
      });
      const clean = () => {
        assert.deepEqual(localStorage.keys(), ['other'], page);
        assert.deepEqual(replaced, ['/os/#keep=1'], page);
      };
      const host = () => withPolicy('rejected');
      if (page.endsWith('start')) {
        await boot(href, {
          host,
          worker: () => page === 'start',
          storage: () => memory({ 'slicc-os.uncontrolled': '1' }),
          handoff: async () => ({ forgetHandOffs }),
          fail: clean,
        });
      } else {
        const doc = fakeDocument();
        const render = doc.body.replaceChildren.bind(doc.body);
        doc.body.replaceChildren = (...children) => {
          clean();
          render(...children);
        };
        await enter(() => assert.fail('page code ran'), { at: at(href), doc, host });
        assert.deepEqual(shown(doc), loader);
      }
      clean();
    }
  } finally {
    globalThis.location = previousLocation;
    delete globalThis.history;
    Object.defineProperty(globalThis, 'localStorage', {
      value: previousStorage,
      configurable: true,
    });
  }
});

test('hand-off cleanup strips an empty fragment parameter and keeps other parameters', () => {
  const replaced = [];
  forgetHandOffs({
    location: at('https://seven.sliccy.ai/os/#handoff=&keep=1'),
    history: { state: null, replaceState: (_state, _title, url) => replaced.push(url) },
    storage: memory(),
  });
  assert.deepEqual(replaced, ['/os/#keep=1']);
});

test('start cleans up hand-offs on a dropped link or a failed app import and still refuses when cleanup cannot load', async (t) => {
  t.mock.method(console, 'error', () => {});
  let cleared = 0;
  const hand = {
    forgetHandOffs() {
      cleared += 1;
    },
    dropped: () => ['name'],
    droppedLine: () => 'The settings were dropped.',
  };
  const href = 'https://seven.sliccy.ai/os/';
  await boot(href, { handoff: () => hand });
  assert.equal(cleared, 1);
  const appFailed = await boot(href, {
    handoff: () => ({ ...hand, dropped: () => null }),
    storage: () => memory({ 'slicc-os.uncontrolled': 'os:os.js' }),
    os: async () => {
      throw new Error('app failed');
    },
  });
  assert.equal(cleared, 2);
  assert.match(appFailed.shown.text[0], /app failed/);
  for (const handoff of [() => Promise.reject(new Error('cleanup failed')), () => ({})]) {
    const trip = memory();
    const options = { host: () => withPolicy('rejected'), storage: () => trip, handoff };
    assert.deepEqual((await boot(href, options)).calls, ['host', 'target', 'go']);
    const cleanupFailed = await boot(href, options);
    assert.deepEqual(cleanupFailed.calls, ['host', 'check', 'fail']);
    assert.match(cleanupFailed.shown.text[0], /the catalog didn’t load/);
  }
});

test('entry wrappers: the check comes first, a refused host never loads the page’s code, an allowed one does, and a failed load shows a refusal with Reload, not a loading page', async (t) => {
  t.mock.method(console, 'error', () => {});
  const run = async (href, { host = () => import(SEVEN_HOST), app } = {}) => {
    const doc = fakeDocument();
    const order = [];
    let forgotten = 0;
    const result = await enter(
      async () => {
        order.push('app');
        return app?.();
      },
      {
        at: at(href),
        doc,
        host: async () => {
          order.push('host');
          return host();
        },
        forget: () => {
          forgotten += 1;
        },
      }
    );
    return { order, forgotten, shown: shown(doc), result, doc };
  };
  for (const href of [...PILOT, ...EXCLUDED, ...APEX]) {
    const { order, forgotten, shown: page } = await run(href);
    assert.deepEqual([order, forgotten, page], [['host'], 1, refusal(at(href).origin)], href);
  }
  for (const href of [...SEVEN, ...ELSEWHERE]) {
    const { order, forgotten, shown: page } = await run(href);
    assert.deepEqual([order, forgotten, page], [['host', 'app'], 0, null], href);
  }
  const broken = await run('https://seven.sliccy.ai/os/join.html', {
    app: () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')),
  });
  assert.deepEqual([broken.order, broken.forgotten, broken.shown], [['host', 'app'], 1, loader]);
  const replaced = [];
  broken.doc.location = { hash: '#seat=x', replace: (url) => replaced.push(url) };
  await broken.doc.body.children[0].children[2].listeners.click();
  assert.deepEqual(replaced, [
    `${new URL('../', new URL('../../src/seed/entry.js', import.meta.url)).href}#seat=x`,
  ]);
  const worker = { active: { scriptURL: 'https://www.sliccy.ai/7/sw.js' } };
  assert.equal(await biosUrl({ getRegistration: async () => worker }), 'https://www.sliccy.ai/7/');
  assert.equal(
    await biosUrl({ getRegistration: async () => null }),
    new URL('../', new URL('../../src/seed/entry.js', import.meta.url)).href
  );
  const unchecked = await run('https://seven.sliccy.ai/os/join.html', {
    host: () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')),
  });
  assert.deepEqual([unchecked.order, unchecked.forgotten, unchecked.shown], [['host'], 1, loader]);
});
