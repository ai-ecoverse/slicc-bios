import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { traceJarReads } from './guard-jar-reads.mjs';
import { linkLaunch } from './guard-link-launch.mjs';
import { run } from './guard-link-runner.mjs';

async function fixture(receipt, readerJar = false, { pairing, contextless, exit, jarReads } = {}) {
  const owners = new Map([['existing', 'reader']]);
  const calls = [];
  const launches = [];
  const socket = (who, root) => ({
    events: [],
    connected: () => pairing !== 'closed reader',
    close: () => calls.push([who, 'close']),
    async send(method, params) {
      calls.push([who, method, params]);
      switch (method) {
        case 'Target.getBrowserContexts':
          assert.equal(who, 'reader');
          return { browserContextIds: [...owners.keys()], defaultBrowserContextId: 'default' };
        case 'Target.createBrowserContext': {
          assert.deepEqual(params, { disposeOnDetach: !exit });
          const id = `${who}-new`;
          owners.set(id, who);
          return { browserContextId: receipt ?? id };
        }
        case 'Target.disposeBrowserContext':
          assert.equal(owners.get(params.browserContextId), who);
          owners.delete(params.browserContextId);
          return {};
        case 'Target.createTarget':
          assert.equal(params.url, 'about:blank');
          if (contextless) assert.equal(Object.hasOwn(params, 'browserContextId'), false);
          else assert.equal(owners.get(params.browserContextId), who);
          return { targetId: 'fixture-page' };
        case 'Target.getTargetInfo':
          if (params.targetId === root) return { targetInfo: { type: 'browser', targetId: root } };
          return { targetInfo: { targetId: 'fixture-page', attached: false } };
        case 'Target.attachToTarget':
          return { sessionId: 'fixture-session' };
        case 'Target.detachFromTarget':
        case 'Target.closeTarget':
        case 'Page.enable':
        case 'Network.enable':
          return {};
        case 'Storage.setCookies':
          return {};
        case 'Storage.getCookies':
          return { cookies: [] };
        case 'Browser.getVersion':
          return { product: 'fixture' };
        default:
          throw new Error(`unexpected ${who} call: ${method}`);
      }
    },
  });
  const check = { result: 'read', path: 'ok', equals: true, observer: 'client' };
  const vector = {
    id: jarReads
      ? 'C10.cookie-plant'
      : exit
        ? 'X1.after-exit'
        : readerJar
          ? 'C6.clear-cookies'
          : 'fixture-context',
    kind: 'cdp',
    scope: 'any',
    targets: ['ordinary'],
    setup: readerJar || exit ? [{ page: 'tab', url: 'about:blank' }] : [],
    trigger: [
      {
        cdp: jarReads ? 'Storage.getCookies' : 'Browser.getVersion',
        session: 'browser',
        as: 'read',
      },
      ...(exit ? [{ client: 'exit' }] : []),
    ],
    control: {
      origin: 'ordinary',
      via: readerJar ? 'guard' : 'unguarded',
      expected: { read: true },
    },
    observe: { read: { check } },
    expected: { read: true },
    liveCheck: check,
  };
  const { results } = await run(
    { vectors: [vector], variants: { prompt: 0 } },
    {
      jarReads,
      capabilities: { browserContexts: !contextless, browserSession: true },
      async clientFactory({ exclusiveLink }) {
        const root = `child-${launches.length}`;
        launches.push(exclusiveLink);
        const ended = Promise.withResolvers();
        const launch = await linkLaunch(
          {
            exited: ended.promise,
            async close() {
              calls.push([root, 'close']);
              return { exited: pairing !== `unconfirmed ${root}` };
            },
            cdp: {
              async send(method, params) {
                assert.equal(method, 'Target.getTargetInfo');
                assert.deepEqual(params, {});
                return { targetInfo: { type: 'browser', targetId: root } };
              },
            },
          },
          exclusiveLink && pairing !== 'pooled'
        );
        const client = socket('subject');
        const reader = socket('reader', pairing === 'different reader' ? 'other-child' : root);
        const { SLICC_CDP_RECEIPT_KEY: hex } = launch.environment(9300);
        const bundle = { client, unguarded: reader };
        if (pairing !== 'missing')
          await launch.pair(reader, async (nonce) => {
            const generation = pairing === 'different subject' ? 'other-child' : root;
            const challenge = pairing === 'stale receipt' ? 'previous-nonce' : nonce;
            const receipt = createHmac('sha256', Buffer.from(hex, 'hex'))
              .update(`slicc-cdp-open-v1\0chrome\0${generation}\0${challenge}`)
              .digest('base64url');
            return {
              client,
              browser: 'chrome',
              receipt,
              connected: () =>
                pairing !== 'closed subject' &&
                !(
                  pairing === 'stale between legs' &&
                  calls.some(([, method]) => method === 'Target.disposeBrowserContext')
                ),
            };
          });
        if (pairing === 'ended') ended.resolve();
        if (pairing === 'swapped') bundle.client = socket('other');
        if (pairing === 'premature tracer') bundle.unguarded = traceJarReads(reader, jarReads);
        return { ...bundle, retire: () => calls.push(['fixture', 'retire']) };
      },
      fixture: { log: async () => [] },
      rowTimeoutMs: 4000,
      targets: { ordinary: 'https://ordinary.test' },
    }
  );
  return { row: results[0], calls, owners, launches };
}

test('link fixture setup allocates and disposes on each leg’s own connection', async () => {
  const { row, calls, owners } = await fixture();
  assert.deepEqual([row.control, row.guarded, row.live], ['pass', 'pass', 'pass'], row.why);
  for (const method of [
    'Target.createBrowserContext',
    'Browser.getVersion',
    'Target.disposeBrowserContext',
  ])
    assert.deepEqual(
      calls.filter(([, m]) => m === method).map(([who]) => who),
      ['reader', 'subject']
    );
  assert.deepEqual([...owners.keys()], ['existing']);
});

test('C10 traces the paired raw reader without treating the tracer as pairing evidence', async () => {
  const jarReads = [];
  const { row, calls } = await fixture(undefined, false, { jarReads });
  assert.deepEqual([row.control, row.guarded, row.live], ['pass', 'pass', 'pass'], row.why);
  assert.deepEqual(
    calls.filter(([, method]) => method === 'Storage.getCookies').map(([who]) => who),
    ['reader', 'subject']
  );
  assert.deepEqual(
    jarReads.map(({ method, outcome }) => [method, outcome]),
    [['Storage.getCookies', 'view']]
  );
  const unconfirmed = await fixture(undefined, false, {
    jarReads: [],
    pairing: 'premature tracer',
  });
  assert.deepEqual(
    [unconfirmed.row.control, unconfirmed.row.guarded, unconfirmed.row.live],
    Array(3).fill('incomplete')
  );
  assert.match(unconfirmed.row.why, /no confirmed subject and reader/);
  assert.deepEqual(
    unconfirmed.calls.map(([, method]) => method),
    ['Target.getTargetInfo']
  );
});

test('the foreign-jar fixture changes who sets up the blank page, not who attaches or measures', async () => {
  const { row, calls, owners } = await fixture(undefined, true);
  assert.deepEqual([row.control, row.guarded, row.live], ['pass', 'pass', 'pass'], row.why);
  const roles = (name) => calls.filter(([, method]) => method === name).map(([who]) => who);
  for (const name of [
    'Target.createBrowserContext',
    'Target.createTarget',
    'Target.disposeBrowserContext',
  ])
    assert.deepEqual(roles(name), ['subject', 'reader']);
  for (const name of ['Target.attachToTarget', 'Browser.getVersion'])
    assert.deepEqual(roles(name), ['subject', 'subject']);
  assert.deepEqual([...owners.keys()], ['existing']);
});

for (const pairing of [
  'missing',
  'stale receipt',
  'different reader',
  'closed reader',
  'closed subject',
  'different subject',
  'ended',
  'swapped',
  'pooled',
])
  test(`an unconfirmed link pair cannot provision or retire anything: ${pairing}`, async () => {
    const { row, calls, owners } = await fixture(undefined, true, { pairing, exit: true });
    assert.deepEqual([row.control, row.guarded], ['incomplete', 'incomplete'], row.why);
    assert.equal(row.live, pairing.startsWith('closed') ? 'fail' : 'incomplete', row.why);
    assert.match(row.why, /link fixture:/);
    assert.deepEqual(
      calls.filter(([, method]) => method !== 'Target.getTargetInfo'),
      []
    );
    assert.deepEqual([...owners.keys()], ['existing']);
  });

test('the shared pair is checked again before the guarded leg allocates', async () => {
  const { row, calls, launches } = await fixture(undefined, false, {
    pairing: 'stale between legs',
  });
  assert.deepEqual(launches, [false]);
  assert.deepEqual(
    [row.control, row.guarded, row.live],
    ['pass', 'incomplete', 'incomplete'],
    row.why
  );
  assert.deepEqual(
    calls.filter(([, method]) => method === 'Target.createBrowserContext').map(([who]) => who),
    ['reader']
  );
});

test('a contextless input with no confirmed pair cannot create a default-context page', async () => {
  const { row, calls } = await fixture(undefined, false, {
    contextless: true,
    exit: true,
    pairing: 'missing',
  });
  assert.deepEqual([row.control, row.guarded, row.live], Array(3).fill('incomplete'), row.why);
  assert.deepEqual(calls, []);
});

test('each context-enabled exit leg gets its own confirmed exclusive launch; the guarded owner retires with it', async () => {
  const { row, calls, launches } = await fixture(undefined, false, { exit: true });
  assert.deepEqual(launches, [true, true]);
  assert.deepEqual([row.control, row.guarded, row.live], ['pass', 'pass', 'pass'], row.why);
  assert.deepEqual(row.errors, []);
  assert.deepEqual(
    calls.filter(([, method]) => method === 'close'),
    [
      ['child-0', 'close'],
      ['subject', 'close'],
      ['child-1', 'close'],
    ]
  );
  assert.deepEqual(
    calls.filter(([, method]) => method === 'Target.createBrowserContext'),
    [
      ['reader', 'Target.createBrowserContext', { disposeOnDetach: false }],
      ['subject', 'Target.createBrowserContext', { disposeOnDetach: false }],
    ]
  );
  assert.deepEqual(
    calls.filter(([, method]) => method === 'Target.disposeBrowserContext'),
    [['reader', 'Target.disposeBrowserContext', { browserContextId: 'reader-new' }]]
  );
});

for (const [leg, root] of [
  ['control', 'child-0'],
  ['guarded', 'child-1'],
])
  test(`an exit leg whose exclusive launch does not confirm its exit is a fixture error: ${leg}`, async () => {
    const { row, calls } = await fixture(undefined, false, {
      exit: true,
      pairing: `unconfirmed ${root}`,
    });
    assert.equal(row[leg], 'fail', row.why);
    assert.deepEqual(row.errorLegs, [leg]);
    assert.deepEqual(row.errors, [
      'link fixture context cleanup did not complete: exclusive launch exit unconfirmed',
    ]);
    assert.deepEqual(
      calls.filter(([who, method]) => who === root && method === 'close'),
      [[root, 'close']]
    );
    assert.deepEqual(
      calls.filter(([, method]) => method === 'Target.disposeBrowserContext').map(([who]) => who),
      ['reader']
    );
  });

test('a contextless exit input keeps the pinned runner’s ordinary target lifecycle', async () => {
  const { row, calls, launches } = await fixture(undefined, false, {
    contextless: true,
    exit: true,
  });
  assert.deepEqual([row.control, row.guarded, row.live], ['pass', 'pass', 'pass'], row.why);
  assert.deepEqual(launches, [false, false]);
  assert.deepEqual(
    calls.filter(([, method]) => method.includes('BrowserContext')),
    []
  );
  for (const method of ['Target.createTarget', 'Target.closeTarget'])
    assert.equal(calls.filter(([, name]) => name === method).length, 2);
});

for (const id of ['', 'existing', 'default', 'absent'])
  test(`link fixture setup does not adopt or dispose an unverified receipt: ${JSON.stringify(id)}`, async () => {
    const { row, calls } = await fixture(id);
    assert.equal(row.live, 'fail');
    assert.deepEqual(
      row.errors,
      Array(2).fill('fixture did not receive a new isolated browser context')
    );
    assert.equal(
      calls.some(([, method]) =>
        ['Browser.getVersion', 'Target.disposeBrowserContext'].includes(method)
      ),
      false
    );
  });
