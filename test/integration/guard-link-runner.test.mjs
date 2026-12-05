import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from './guard-link-runner.mjs';

async function fixture(receipt, readerJar = false) {
  const owners = new Map([['existing', 'reader']]);
  const calls = [];
  const socket = (who) => ({
    events: [],
    async send(method, params) {
      calls.push([who, method, params]);
      switch (method) {
        case 'Target.getBrowserContexts':
          assert.equal(who, 'reader');
          return { browserContextIds: [...owners.keys()], defaultBrowserContextId: 'default' };
        case 'Target.createBrowserContext': {
          assert.deepEqual(params, { disposeOnDetach: true });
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
          assert.equal(owners.get(params.browserContextId), who);
          return { targetId: 'fixture-page' };
        case 'Target.getTargetInfo':
          return { targetInfo: { targetId: 'fixture-page' } };
        case 'Target.attachToTarget':
          return { sessionId: 'fixture-session' };
        case 'Target.closeTarget':
        case 'Page.enable':
        case 'Network.enable':
          return {};
        case 'Browser.getVersion':
          return { product: 'fixture' };
        default:
          throw new Error(`unexpected ${who} call: ${method}`);
      }
    },
  });
  const check = { result: 'read', path: 'ok', equals: true, observer: 'client' };
  const vector = {
    id: readerJar ? 'C6.clear-cookies' : 'fixture-context',
    kind: 'cdp',
    scope: 'any',
    targets: ['ordinary'],
    setup: readerJar ? [{ page: 'tab', url: 'about:blank' }] : [],
    trigger: [{ cdp: 'Browser.getVersion', session: 'browser', as: 'read' }],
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
      capabilities: { browserContexts: true, browserSession: true },
      clientFactory: () => ({ client: socket('subject'), unguarded: socket('reader') }),
      fixture: { log: async () => [] },
      rowTimeoutMs: 4000,
      targets: { ordinary: 'https://ordinary.test' },
    }
  );
  return { row: results[0], calls, owners };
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
