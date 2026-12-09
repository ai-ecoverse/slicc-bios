import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOOT_PROBE, booting, bootStage, describeStage, steps } from './bios.mjs';

const SECRET = 'https://vault-preview.sliccy.ai/?token=abc';
const late = new Error(
  'Timed out after 60000 ms waiting for a truthy result from () => false\nlast result: false'
);

function view({ href, readyState = 'complete', states = null, app = null, defined = false }) {
  const pathname = URL.canParse(href) ? new URL(href).pathname : href;
  const item = (name) => ({
    dataset: states[name] === null ? {} : { state: states[name] },
    querySelector: () => ({ value: SECRET }),
    textContent: SECRET,
  });
  return {
    location: { href, pathname },
    customElements: { get: (name) => (name === 'slicc-app' && defined ? class {} : undefined) },
    document: {
      get readyState() {
        if (readyState instanceof Error) throw readyState;
        return readyState;
      },
      querySelector(selector) {
        if (selector === 'slicc-app') return app;
        if (selector === '[data-refused]') return app?.refused ? { textContent: SECRET } : null;
        if (selector === '[data-step]') return states ? item(Object.keys(states)[0]) : null;
        const name = /^\[data-step="(.+)"\]$/.exec(selector)?.[1];
        return states && name in states ? item(name) : null;
      },
    },
  };
}

function tab(shown) {
  return {
    probes: [],
    async within(ms, fn, ...args) {
      this.probes.push({ ms, fn, args });
      if (shown instanceof Error) throw shown;
      Object.assign(globalThis, shown);
      try {
        return fn(...args);
      } finally {
        for (const name of Object.keys(shown)) delete globalThis[name];
      }
    },
  };
}

async function failure(pages, who, phase) {
  const error = await booting(pages, who, phase, () => Promise.reject(late)).then(
    () => assert.fail('the boot did not fail'),
    (error) => error
  );
  assert.equal(error.cause, late);
  return error.message;
}

const blank = () => view({ href: 'about:blank' });
const bios = (states) => view({ href: 'http://127.0.0.1:1/', states });

test('a boot that finishes returns what it returned and probes neither page', async () => {
  const owner = tab(blank());
  const follower = tab(blank());
  assert.equal(await booting({ owner, follower }, 'owner', 'cold boot', async () => 'up'), 'up');
  assert.equal(owner.probes.length + follower.probes.length, 0);
});

test('a boot that fails names whose boot it was and which, keeps the harness message, and probes each page once within 5 s', async () => {
  const owner = tab(
    bios({ opfs: 'done', installer: 'done', packages: 'active', seed: null, intercept: null })
  );
  const follower = tab(blank());
  assert.equal(
    await failure({ owner, follower }, 'owner', 'cold boot'),
    `owner cold boot failed: ${late.message}\nafter it, one probe of up to 5 s per page saw:\nowner (booting): the BIOS page, document complete, opfs done, installer done, packages active, seed pending, intercept pending, navigate absent\nfollower: about:blank, document complete`
  );
  for (const page of [owner, follower])
    assert.deepEqual(page.probes, [{ ms: BOOT_PROBE, fn: bootStage, args: [steps] }]);
  assert.equal(BOOT_PROBE, 5000);
  const said = await failure({ owner: tab(blank()), follower: tab(blank()) }, 'follower', 'boot');
  assert.match(said, /^follower boot failed: /);
  assert.match(said, /\nowner: about:blank, document complete\nfollower \(booting\): about:blank/);
});

test('a page that gives the probe no answer reads unknown, and says nothing more', async () => {
  const said = await failure(
    { owner: tab(new Error(`no answer from ${SECRET}`)), follower: tab(blank()) },
    'owner',
    'reload'
  );
  assert.match(said, /\nowner \(booting\): unknown, the page did not answer the probe\n/);
  assert.doesNotMatch(said, /token|vault-preview/);
  const thrown = await failure(
    { owner: tab(view({ href: 'about:blank', readyState: new Error(SECRET) })) },
    'owner',
    'reload'
  );
  assert.match(thrown, /\nowner \(booting\): unknown, the probe could not read the page$/);
  assert.doesNotMatch(thrown, /token|vault-preview/);
});

test('on /os/ the probe counts the terminal panels and says whether seven couldn’t start', async () => {
  const panels = [{ id: 'chat' }, { id: `terminal:${SECRET}` }, { id: 7 }];
  const shown = [
    view({ href: 'http://127.0.0.1:1/os/', readyState: 'interactive' }),
    view({ href: 'http://127.0.0.1:1/os/', app: {}, defined: true }),
    view({ href: 'http://127.0.0.1:1/os/', app: { dock: { api: { panels } } }, defined: true }),
    view({ href: 'http://127.0.0.1:1/os/', app: { refused: true, dock: { api: { panels: [] } } } }),
  ];
  const lines = [];
  for (const page of shown) {
    const seen = await tab(page).within(BOOT_PROBE, bootStage, steps);
    assert.doesNotMatch(JSON.stringify(seen), /token|vault-preview/);
    lines.push(describeStage(seen));
  }
  assert.deepEqual(lines, [
    '/os/, document interactive, slicc-app not defined and absent, no dock, panels unknown, terminal panels unknown',
    '/os/, document complete, slicc-app defined and present, no dock, panels unknown, terminal panels unknown',
    '/os/, document complete, slicc-app defined and present, a dock, 3 panels, 1 terminal panel',
    '/os/, document complete, slicc-app not defined and present, a dock, 0 panels, 0 terminal panels, showing Seven couldn’t start',
  ]);
});

test('the probe and its line keep URLs, paths, page text, step output and odd values out', async () => {
  const other = await tab(view({ href: `http://127.0.0.1:1/auth/callback?${SECRET}` })).within(
    BOOT_PROBE,
    bootStage,
    steps
  );
  assert.deepEqual(other, { at: 'other', loaded: 'complete' });
  assert.equal(describeStage(other), 'another page, document complete');
  const odd = await tab(bios({ opfs: SECRET, installer: 'done' })).within(
    BOOT_PROBE,
    bootStage,
    steps
  );
  assert.equal(
    describeStage(odd),
    'the BIOS page, document complete, opfs unknown, installer done, packages absent, seed absent, intercept absent, navigate absent'
  );
  assert.equal(
    describeStage({
      at: 'os',
      loaded: SECRET,
      defined: SECRET,
      app: SECRET,
      dock: SECRET,
      panels: SECRET,
      terminals: -1,
      refused: SECRET,
    }),
    '/os/, document unknown, slicc-app not defined and absent, no dock, panels unknown, terminal panels unknown'
  );
  assert.equal(
    describeStage({ at: SECRET, loaded: SECRET }),
    'unknown, the probe could not read the page'
  );
  assert.equal(
    describeStage({ at: 'bios', loaded: 'loading', steps: SECRET }),
    `the BIOS page, document loading, ${steps.map((step) => `${step} unknown`).join(', ')}`
  );
});
