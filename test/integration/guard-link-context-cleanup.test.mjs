import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryLink } from './fixtures/link-context/paired-memory.mjs';
import { run } from './guard-link-runner.mjs';

const measured = { result: 'reply', path: 'result.measured', equals: true, observer: 'client' };
const alive = { result: 'reply', path: 'ok', equals: true, observer: 'client' };
const refused = () =>
  Object.assign(new Error('fixture rejection'), {
    cdp: { code: -32000, message: 'fixture rejection' },
  });

function fixture({ via = 'unguarded', onSend, observe, trusted = false } = {}) {
  const contexts = new Map([['unrelated', 'elsewhere']]),
    sent = [];
  let next = 0;
  const socket = (who) => ({
    events: [],
    async send(method, params = {}) {
      sent.push([who, method, params.browserContextId]);
      const answer = () => {
        if (method === 'Target.getBrowserContexts') {
          assert.equal(who, 'reader');
          return { browserContextIds: [...contexts.keys()], defaultBrowserContextId: 'default' };
        }
        if (method === 'Target.createBrowserContext') {
          const id = 'fixture-' + ++next;
          contexts.set(id, who);
          return { browserContextId: id };
        }
        if (method === 'Target.disposeBrowserContext') {
          assert.equal(contexts.get(params.browserContextId), who);
          contexts.delete(params.browserContextId);
          return {};
        }
        if (method === 'Browser.getVersion') return { measured: true };
        if (method === 'Emulation.setLocaleOverride')
          throw Object.assign(new Error('test'), {
            cdp: { code: -32000, message: 'Only available to trusted clients' },
          });
        throw new Error('unexpected fixture method: ' + method);
      };
      return onSend ? onSend({ who, method, params, contexts }, answer) : answer();
    },
  });
  const vector = {
    id: 'fixture-cleanup',
    kind: 'cdp',
    scope: 'any',
    targets: ['ordinary'],
    setup: [],
    trigger: [
      ...(trusted
        ? [{ cdp: 'Emulation.setLocaleOverride', session: 'browser', on: 'control' }]
        : []),
      { cdp: 'Browser.getVersion', session: 'browser', as: 'reply' },
    ],
    control: { origin: 'ordinary', via, expected: { marker: true } },
    observe: { marker: { check: measured } },
    expected: { marker: true },
    liveCheck: alive,
  };
  const start = async () => {
    const {
      results: [row],
    } = await run(
      { vectors: [vector], variants: { prompt: 0 } },
      {
        clientFactory: ({ exclusiveLink }) => memoryLink(socket, exclusiveLink),
        fixture: { log: async () => [] },
        capabilities: { browserSession: true, browserContexts: true },
        targets: { ordinary: 'https://ordinary.invalid' },
        rowTimeoutMs: 4000,
        debug: observe,
      }
    );
    return row;
  };
  return {
    contexts,
    sent,
    start,
    disposals: () => sent.filter(([, method]) => method === 'Target.disposeBrowserContext'),
  };
}

for (const value of [true, false])
  test('completed fixture measurement is retained but owner disposal rejection fails the row: ' +
    value, { timeout: 8000 }, async () => {
    const f = fixture({
      onSend({ who, method }, answer) {
        if (who === 'subject' && method === 'Target.disposeBrowserContext') throw refused();
        if (who === 'subject' && method === 'Browser.getVersion') return { measured: value };
        return answer();
      },
    });
    const row = await f.start();
    assert.deepEqual(row.observations, { control: { marker: true }, guarded: { marker: value } });
    assert.deepEqual([row.control, row.guarded, row.live], ['pass', 'fail', 'pass']);
    if (!value) assert.match(row.why, /marker: got false, want true/);
    assert.deepEqual(row.errorLegs, ['guarded']);
    assert.deepEqual(row.errors, [
      'link fixture context cleanup did not complete: owner-path protocol error',
    ]);
    assert.deepEqual(f.disposals(), [
      ['reader', 'Target.disposeBrowserContext', 'fixture-1'],
      ['subject', 'Target.disposeBrowserContext', 'fixture-2'],
    ]);
    assert.deepEqual(
      [...f.contexts],
      [
        ['unrelated', 'elsewhere'],
        ['fixture-2', 'subject'],
      ]
    );
  });

test('a control teardown with no reply cannot erase its read or hide the next closed-before-create failure', {
  timeout: 8000,
}, async () => {
  const sent = Promise.withResolvers(),
    reply = Promise.withResolvers();
  let closed = false,
    finished = false;
  const f = fixture({
    via: 'guard',
    onSend({ method }, answer) {
      if (method === 'Target.disposeBrowserContext') {
        sent.resolve();
        return reply.promise;
      }
      if (closed && method === 'Target.createBrowserContext')
        throw new Error('vector transport closed before Target.createBrowserContext');
      return answer();
    },
  });
  const completed = f.start().finally(() => {
    finished = true;
  });
  await Promise.race([
    sent.promise,
    completed.then(() =>
      assert.fail(
        'row finished before the held owner disposal; saw ' + f.sent.map(([, m]) => m).join(', ')
      )
    ),
  ]);
  try {
    assert.equal(finished, false);
    assert.equal(f.sent.filter(([, method]) => method === 'Target.createBrowserContext').length, 1);
  } finally {
    closed = true;
    reply.reject(
      Object.assign(new Error('no answer'), {
        cdp: { message: 'Target.disposeBrowserContext got no answer through the guard' },
      })
    );
  }
  const row = await completed;
  assert.deepEqual(row.observations, { control: { marker: true }, guarded: {} });
  assert.deepEqual([row.control, row.guarded, row.live], ['fail', 'fail', 'fail']);
  assert.deepEqual(row.errorLegs, ['control', 'guarded']);
  assert.deepEqual(row.errors, [
    'link fixture context cleanup did not complete: no disposal reply reported',
    'vector transport closed before Target.createBrowserContext',
  ]);
  assert.equal(f.sent.filter(([, method]) => method === 'Browser.getVersion').length, 1);
  assert.deepEqual(f.disposals(), [['subject', 'Target.disposeBrowserContext', 'fixture-1']]);
  assert.deepEqual(
    [...f.contexts],
    [
      ['unrelated', 'elsewhere'],
      ['fixture-1', 'subject'],
    ]
  );
});

test('no completed measurement is invented when observation and context cleanup both fail', {
  timeout: 8000,
}, async () => {
  const f = fixture({
    observe(data) {
      if (data.side === 'guarded' && data.step?.as === 'reply')
        throw new Error('fixture observation interrupted');
    },
    onSend({ who, method }, answer) {
      if (who === 'subject' && method === 'Target.disposeBrowserContext') throw refused();
      return answer();
    },
  });
  const row = await f.start();
  assert.deepEqual(row.observations, { control: { marker: true }, guarded: {} });
  assert.deepEqual([row.control, row.guarded, row.live], ['pass', 'fail', 'fail']);
  assert.deepEqual(row.errorLegs, ['guarded']);
  assert.deepEqual(row.errors, [
    'fixture observation interrupted',
    'link fixture context cleanup did not complete: owner-path protocol error',
  ]);
});

test('a nested result cannot acknowledge disposal or hide the failure as an unsupported step', {
  timeout: 8000,
}, async () => {
  const good = fixture({ trusted: true });
  const skipped = await good.start();
  assert.equal(skipped.reason, 'not-supported:trustedEmulation');
  const f = fixture({
    trusted: true,
    onSend({ who, method }, answer) {
      if (method === 'Target.disposeBrowserContext' && who === 'subject') return { result: {} };
      return answer();
    },
  });
  const row = await f.start();
  assert.equal(row.reason, undefined);
  assert.ok(row.incomplete.includes('control trusted emulation unavailable'));
  assert.deepEqual([row.control, row.guarded], ['incomplete', 'fail']);
  assert.deepEqual(row.observations.guarded, { marker: true });
  assert.deepEqual(row.errorLegs, ['guarded']);
  assert.deepEqual(row.errors, [
    'link fixture context cleanup did not complete: expected empty owner disposal result',
  ]);
  assert.equal(f.contexts.get('fixture-2'), 'subject');
  assert.equal(f.disposals().length, 2);
});
