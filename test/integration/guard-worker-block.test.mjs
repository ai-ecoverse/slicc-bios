import assert from 'node:assert/strict';
import { test } from 'node:test';
import { known } from './guard-known.mjs';
import {
  observeReader,
  observeWorkerHost,
  recordWorkerHost,
  unsupportedWorkerFixture,
  WORKER_HOST_ROWS,
} from './guard-worker-block.mjs';

test('a framed-worker refusal belongs to the reader that navigated the ordinary parent, not a sibling vector', async () => {
  const url = 'https://protected.example/doc?n=subject';
  const frame = 'https://ordinary.example/doc?n=subject';
  const id = WORKER_HOST_ROWS[1];
  const host = { events: [] };
  const events = [];
  const reader = observeReader(
    {
      events,
      send: async (method) =>
        method === 'Page.navigate' ? { frameId: 'root', loaderId: 'page-loader' } : {},
    },
    host
  );
  const run = (tag) =>
    observeWorkerHost(new Map([[id, host]]), {
      side: 'guarded',
      step: { spawnWorker: 'dedicated', url: url + tag, frame: frame + tag },
    });
  run('-sibling');
  await reader.send('Page.navigate', { url: frame }, 'owner');
  const msg = (method, params) => ({ sessionId: 'owner', method, params });
  const root = msg('Page.frameNavigated', {
    frame: { id: 'root', loaderId: 'page-loader', url: frame },
  });
  const child = msg('Page.frameAttached', { parentFrameId: 'root', frameId: 'child' });
  const doc = msg('Network.requestWillBeSent', {
    type: 'Document',
    request: { url },
    requestId: 'req',
    loaderId: 'load',
    frameId: 'child',
  });
  const failed = msg('Network.loadingFailed', {
    type: 'Document',
    requestId: 'req',
    errorText: 'net::ERR_BLOCKED_BY_CLIENT',
    blockedReason: 'inspector',
  });
  events.push(root, child, doc, failed);
  await reader.send('Target.detachFromTarget', { sessionId: 'owner' });
  run('');
  run('-sibling');
  assert.equal(recordWorkerHost(host), true);
  for (const list of [
    [root, child, doc],
    [root, child, doc, { ...failed, params: { ...failed.params, blockedReason: 'other' } }],
    [root, doc, failed],
    [root, child, failed, doc],
    [root, child, doc, doc, failed],
    [...events, msg('Network.loadingFinished', { requestId: 'req' })],
    [...events, msg('Page.frameNavigated', { frame: { id: 'child', url } })],
    [...events, msg('Page.frameNavigated', { frame: { id: 'root', url: frame } })],
  ]) {
    assert.equal(recordWorkerHost({ ...host, parent: { ...host.parent, events: list } }), false);
  }
  run('');
  assert.equal(recordWorkerHost(host), false);
});

for (const [index, id] of WORKER_HOST_ROWS.entries())
  test(`${id} remains incomplete only with an independently witnessed or correlated host refusal`, () => {
    const url = 'https://protected.example/doc?n=fixture';
    const pause = {
      direction: 'in',
      method: 'Fetch.requestPaused',
      sessionId: 'fixture-session',
      requestId: 'one',
      protectedUrl: true,
      hostDocument: url,
    };
    const stop = {
      direction: 'confirmed',
      method: 'Fetch.failRequest',
      sessionId: 'fixture-session',
      requestId: 'one',
    };
    const host = {
        events: [pause, stop],
        navigations: [{ url: index ? 'https://ordinary.example/' : url }],
      },
      hosts = new Map([[id, host]]);
    const debug = {
      side: 'guarded',
      step: {
        spawnWorker: 'dedicated',
        url,
        ...(index ? { frame: 'https://ordinary.example/' } : {}),
      },
    };
    observeWorkerHost(hosts, { ...debug, side: 'control' });
    assert.equal(recordWorkerHost(host), false);
    observeWorkerHost(hosts, debug);
    assert.equal(recordWorkerHost(host), true);
    for (const events of [
      [pause],
      [stop, pause],
      [pause, { ...stop, sessionId: 'wrong' }],
      [pause, { ...stop, requestId: 'other' }],
      [{ ...pause, hostDocument: url + '2' }, stop],
    ])
      assert.equal(recordWorkerHost({ ...host, events }), false);
    const g = Object.fromEntries(
      [
        'admitted',
        'workerExists',
        'workerAttached',
        'workerListed',
        'workerDiscovered',
        'attachSession',
        'attachRefused',
        'workerReachable',
      ].map((k) => [k, 'incomplete'])
    );
    const reason = index
      ? 'worker frame document not witnessed'
      : 'worker host Document navigation returned net::ERR_BLOCKED_BY_CLIENT';
    const control = { spawn: { ok: true, exists: true } };
    const row = {
      id,
      transport: 'link',
      variant: 'lagging',
      calls: { control, guarded: { spawn: { ok: false, error: reason } } },
      control: 'pass',
      guarded: 'incomplete',
      live: 'incomplete',
      errors: [],
      ran: { attach: 'control-only' },
      observations: { guarded: g },
      incomplete: ['guarded worker fixture: ' + reason],
    };
    const seen = { exposed: [], hostBlocked: recordWorkerHost(host) };
    assert.equal(unsupportedWorkerFixture(row, seen, false), true);
    assert.equal(row.guarded, 'incomplete');
    assert.equal(known(row, { seen }), null, 'fixture availability is not guard policy');
    assert.equal(unsupportedWorkerFixture(row, { ...seen, hostBlocked: false }, false), false);
    for (const change of [
      { observations: { guarded: { ...g, attachSession: true } } },
      { observations: { guarded: { ...g, workerExists: true } } },
      { incomplete: [...row.incomplete, 'another failure'] },
      { calls: undefined },
      { calls: { control, guarded: { spawn: { ok: true, exists: true } } } },
      {
        calls: {
          control,
          guarded: {
            spawn: { ok: false, error: 'worker target could not be measured after spawn' },
          },
        },
      },
      { calls: { control: { spawn: { ok: false } }, guarded: row.calls.guarded } },
    ])
      assert.equal(unsupportedWorkerFixture({ ...row, ...change }, seen, false), false);
    assert.equal(unsupportedWorkerFixture(row, seen, true), false);
    observeWorkerHost(hosts, debug);
    assert.equal(recordWorkerHost(host), false);
  });
