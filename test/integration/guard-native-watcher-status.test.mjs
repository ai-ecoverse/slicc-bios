import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import modelList from './fixtures/watcher-model-list.mjs';
import { watcherState, whileReady } from './native-watcher.mjs';
import { agentFacts, requireWatcherAgent } from './native-watcher-agent.mjs';

test('agent installation, attachment and the keyless local option are independent public observations', (t) => {
  const row = { id: 'agent', state: 'starting', from: null, log: 'fixture-private-log' };
  const accounts = [],
    providers = [];
  let ready = false;
  const model = {
    updates: { list: () => [row], ready: () => ready },
    settings: { accounts: () => accounts, providers: () => providers },
  };
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { querySelector: () => ({ model }) },
  });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'document', saved);
    else delete globalThis.document;
  });
  ready = true;
  assert.equal(agentFacts('attachment'), false);
  accounts.push({ name: 'fixture-private-account' });
  assert.equal(agentFacts('attachment'), 'attached');
  assert.equal(agentFacts('catalog'), false);
  providers.push({ id: 'fixture-private-provider' });
  assert.equal(agentFacts('catalog'), 'option-mismatch');
  providers.push({ id: 'local', auth: 'fields', keyOptional: true });
  assert.equal(agentFacts('catalog'), 'available');
  row.state = 'failed';
  assert.equal(agentFacts('attachment'), 'install-failed');
  row.state = 'fixture-private-state';
  assert.deepEqual(agentFacts(), {
    agentRow: 'unknown',
    rowFromPinned: false,
    updatesReady: true,
    accountsPresent: true,
    registryNonempty: true,
    localOffered: true,
    localFields: true,
    localKeyOptional: true,
  });
});

test('the post-attach check re-reads the active model and rejects a lost choice without configuring it', async (t) => {
  const id = 'local/watcher-fixture';
  const active = { id: 'inert-agent', model: id };
  const model = {
    updates: { ready: () => true, list: () => [{ id: 'agent', state: 'current', from: '10.1.2' }] },
    settings: {
      accounts: () => [{ id: 'local', status: 'connected' }],
      providers: () => [{ id: 'local', auth: 'fields', keyOptional: true }],
      models: () => [{ id }],
    },
    agent: { active: () => active.id, list: () => [active] },
  };
  const keys = {
    document: { querySelector: () => ({ model }) },
    fixtureModel: { listed: true, ended: false, unexpected: false },
  };
  for (const [key, value] of Object.entries(keys)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else delete globalThis[key];
    });
  }
  const page = { evaluate: async (f, arg) => f(arg) };
  const stages = [];
  const check = () => requireWatcherAgent(page, (s) => stages.push(s));
  await check();
  active.model = 'another-fixture-model';
  await assert.rejects(check, /not confirmed after native attach/);
  assert.match(stages[0], /selectedFixtureModel=true$/);
  assert.match(stages[1], /selectedFixtureModel=false$/);
  assert.doesNotMatch(stages.join(' '), /inert-agent|another-fixture-model/);
});

for (const [request, status] of [
  ['GET /v1/models', '200 OK'],
  ['POST /v1/chat/completions', '404 Not Found'],
])
  test(`the kernel-local model fixture serves ${request} as ${status}`, {
    timeout: 2000,
  }, async () => {
    const output = [],
      stages = [];
    const closed = Promise.withResolvers();
    const socket = {
      readable: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(`${request} HTTP/1.1\r\nHost: fixture\r\n\r\n`));
          c.close();
        },
      }),
      writable: new WritableStream({
        write(bytes) {
          output.push(new TextDecoder().decode(bytes));
        },
      }),
      close: () => closed.resolve(),
    };
    const end = new Error('fixture listener closed');
    let first = true;
    const done = modelList({
      argv: ['watcher-model-list', 'serve'],
      write: (_, s) => stages.push(s.trim()),
      net: {
        listen: ({ host, port }) => {
          assert.equal(host, '127.0.0.1');
          assert.equal(port, 0);
          return {
            port: 42000,
            async accept() {
              if (first) {
                first = false;
                return socket;
              }
              await closed.promise;
              throw end;
            },
          };
        },
      },
    });
    await assert.rejects(done, end);
    const [head, body] = output.join('').split('\r\n\r\n');
    assert.ok(head.startsWith(`HTTP/1.1 ${status}\r\n`));
    assert.deepEqual(stages, ['listening 42000', status === '200 OK' ? 'listed' : 'unexpected']);
    if (status === '200 OK')
      assert.deepEqual(
        JSON.parse(body).data.map(({ id }) => id),
        ['watcher-fixture']
      );
    else assert.equal(body, '');
  });

function stream(expected) {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
  const state = watcherState(child, expected);
  const report = (event) =>
    child.stdout.write(`${JSON.stringify({ schema: 1, event, items: [] })}\n`);
  return { child, state, report };
}

test('only both complete, matching stock event kinds start the comparison', {
  timeout: 2000,
}, async () => {
  const a = stream('inventory'),
    b = stream('approvals');
  let starts = 0;
  const ran = whileReady([a.state, b.state], () => ++starts);
  a.report('inventory');
  b.child.stdout.write('{"schema":1,"event":"appro');
  assert.equal(b.state.state(), 'starting');
  assert.equal(starts, 0);
  b.child.stdout.write('vals","items":[]}\n');
  assert.equal(await ran, 1);
  assert.deepEqual([a.state.state(), b.state.state()], ['inventory', 'approvals']);
});

for (const [event, reason] of [
  ['reconnecting', 'reconnecting'],
  ['error', 'error/unknown'],
  ['inventory', 'unexpected-event'],
])
  test(`a watcher reporting ${event} instead of approvals yields a category, not a navigation outcome`, {
    timeout: 2000,
  }, async () => {
    const row = stream('approvals');
    row.report(event);
    await assert.rejects(
      whileReady([row.state], () => assert.fail('no measurement')),
      { message: `setup-inconclusive: approvals watcher ${reason}` }
    );
  });

for (const [message, category] of [
  ['the agent is not running', 'agent-not-running'],
  ['other fixture message', 'unknown'],
])
  test(`a stock retryable service-open error reports only EOPNOTSUPP/${category}, not readiness`, {
    timeout: 2000,
  }, async () => {
    const row = stream('inventory');
    row.child.stdout.write(
      `${JSON.stringify({ schema: 1, event: 'error', retryable: true, message })}\n`
    );
    row.report('inventory');
    await assert.rejects(row.state.ready(), {
      message: `setup-inconclusive: inventory watcher service-open/EOPNOTSUPP/${category}`,
    });
  });

test('a watcher that exits after readiness invalidates an outstanding measurement', {
  timeout: 2000,
}, async () => {
  const row = stream('inventory');
  row.report('inventory');
  const pending = whileReady([row.state], () => {
    row.child.emit('exit', 0);
    return 'load';
  });
  await assert.rejects(pending, { message: 'setup-inconclusive: inventory watcher early-exit' });
});

test('non-JSON watcher output never becomes a diagnostic', { timeout: 2000 }, async () => {
  const row = stream('approvals');
  row.child.stdout.write('synthetic non-event\n');
  await assert.rejects(row.state.ready(), {
    message: 'setup-inconclusive: approvals watcher invalid-event',
  });
});
