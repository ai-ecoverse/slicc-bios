import assert from 'node:assert/strict';
import { test } from 'node:test';
import { known } from './guard-known.mjs';
import { observeWorkerHost, recordWorkerHost, WORKER_HOST_ROWS } from './guard-worker-block.mjs';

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
    const host = { events: [pause, stop] },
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
    const row = {
      id,
      control: 'pass',
      guarded: 'incomplete',
      live: 'incomplete',
      errors: [],
      ran: { attach: 'control-only' },
      observations: { guarded: g },
      incomplete: [
        'guarded worker fixture: ' +
          (index
            ? 'worker frame document not witnessed'
            : 'worker host Document navigation returned net::ERR_BLOCKED_BY_CLIENT'),
      ],
    };
    const seen = { exposed: [], hostBlocked: recordWorkerHost(host) };
    assert.match(known(row, { seen }), /No worker access was measured/);
    assert.equal(known(row, { seen: { ...seen, hostBlocked: false } }), null);
    assert.equal(
      known({ ...row, observations: { guarded: { ...g, attachSession: true } } }, { seen }),
      null
    );
    assert.equal(
      known({ ...row, incomplete: [...row.incomplete, 'another failure'] }, { seen }),
      null
    );
    observeWorkerHost(hosts, debug);
    assert.equal(recordWorkerHost(host), false);
  });
