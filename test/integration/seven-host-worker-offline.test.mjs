import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { MCP_CALLBACK } from '../../src/sw/seven-agent.js';
import {
  checkOfflineObservation,
  observeNetwork,
  offlineRestart,
  serveUntilDisposed,
  watchVersions,
} from './seven-host-observation.mjs';
import {
  ASSET,
  PROBED_FILES,
  RELEASED_FILES,
  ROUTES,
  SCRIPT,
} from './seven-host-worker-fixture.mjs';

function workerEvents() {
  const events = new EventEmitter();
  const cdp = {
    on: (listener) => {
      events.on('event', listener);
      return () => events.off('event', listener);
    },
  };
  const emit = (method, params) => events.emit('event', { method, params });
  const state = (runningStatus, targetId) => {
    const versions = [
      { versionId: '0', scriptURL: SCRIPT, status: 'activated', runningStatus, targetId },
    ];
    emit('ServiceWorker.workerVersionUpdated', { versions });
  };
  return { cdp, state, emit };
}

function releaseContext() {
  const overrides = new Map([['/packages/agent/package.json', 'agent']]);
  const bytes = () =>
    JSON.stringify(
      Object.keys(RELEASED_FILES).map((path) => overrides.get(path) ?? RELEASED_FILES[path])
    );
  const seen = { installs: [], disposal: null };
  const open = (t) => {
    let active = bytes();
    const update = (when) => {
      const fetched = bytes();
      if (fetched !== active) seen.installs.push(when);
      active = fetched;
    };
    t.after(() => {
      update('disposal');
      seen.disposal = Object.fromEntries(overrides);
    });
    return { update };
  };
  return { overrides, open, seen };
}

test('offline observation reports all failures and requires Seven service-worker observation', async (t) => {
  const origin = new URL(SCRIPT).origin;
  const setup = () => {
    const { cdp, emit } = workerEvents();
    cdp.send = async (method) => {
      assert.equal(method, 'Network.enable');
      throw new Error('enable failed');
    };
    const { failures } = observeNetwork(cdp);
    const attach = (sessionId, type, url) =>
      emit('Target.attachedToTarget', { sessionId, targetInfo: { type, url } });
    const evidence = [];
    return {
      attach,
      detach: (sessionId) => emit('Target.detachedFromTarget', { sessionId }),
      evidence,
      check: () =>
        checkOfflineObservation(failures, origin, (line) => evidence.push(JSON.parse(line))),
    };
  };

  await t.test('a Seven service-worker observation failure fails the offline check', async () => {
    const { attach, check, evidence } = setup();
    attach('seven', 'service_worker', SCRIPT);
    await assert.rejects(check, /Seven service-worker network observation failed/);
    assert.deepEqual(evidence, [{ observationFailures: ['service_worker seven: enable failed'] }]);
  });

  await t.test(
    'a dedicated worker detaching before Network.enable is logged and the offline check passes',
    async () => {
      const { attach, detach, check, evidence } = setup();
      attach('dedicated', 'worker', SCRIPT);
      detach('dedicated');
      attach('other', 'service_worker', 'https://elsewhere.example/sw.js');
      await check();
      assert.deepEqual(evidence, [
        {
          observationFailures: [
            'worker dedicated detached before enabling: enable failed',
            'service_worker other: enable failed',
          ],
        },
      ]);
    }
  );
});

test('a worker stop is seen when the worker stops and starts again before the waiter checks', async (t) => {
  const { cdp, state } = workerEvents();
  const versions = watchVersions(cdp, new URL(SCRIPT).origin, { timeout: 100 });
  t.after(versions.off);
  const timer = setTimeout(() => {}, 1000);
  t.after(() => clearTimeout(timer));
  state('running');
  const sent = [];
  const { versionId, since } = await versions.stop(
    async (method, params) => {
      sent.push([method, params]);
      state('stopping');
      state('stopped');
      state('starting');
      setImmediate(() => state('running'));
    },
    'activated',
    SCRIPT
  );
  await tick();
  assert.deepEqual(
    {
      versionId,
      sent,
      statuses: versions.transitions
        .slice(since.transitions)
        .map(({ runningStatus }) => runningStatus),
    },
    {
      versionId: '0',
      sent: [['ServiceWorker.stopWorker', { versionId: '0' }]],
      statuses: ['stopping', 'stopped', 'starting', 'running'],
    }
  );
});

test('an offline restart requires a fresh stop even when the worker is already stopped', async (t) => {
  const { cdp, state } = workerEvents();
  const versions = watchVersions(cdp, new URL(SCRIPT).origin, { timeout: 100 });
  t.after(versions.off);
  state('stopped');
  const sent = [];
  const { since } = await versions.stop(
    async (method, params) => {
      sent.push([method, params]);
      state('running');
      state('stopped');
    },
    'activated',
    SCRIPT,
    { fresh: true }
  );
  assert.deepEqual(sent, [['ServiceWorker.stopWorker', { versionId: '0' }]]);
  assert.deepEqual(
    versions.transitions.slice(since.transitions).map(({ runningStatus }) => runningStatus),
    ['running', 'stopped']
  );
});

test('the restarted worker has a Network-enabled session', async (t) => {
  for (const reattach of [false, true]) {
    await t.test(reattach ? 'on a replacement target' : 'on the retained target', async () => {
      const { cdp, state, emit } = workerEvents();
      cdp.send = async (method) => assert.equal(method, 'Network.enable');
      const observation = observeNetwork(cdp);
      const attach = (sessionId, targetId) =>
        emit('Target.attachedToTarget', {
          sessionId,
          targetInfo: { type: 'service_worker', url: SCRIPT, targetId },
        });
      const versions = watchVersions(cdp, new URL(SCRIPT).origin);
      attach('first session', 'first target');
      state('running', 'first target');
      assert.equal(await observation.workerSession('first target'), 'first session');

      const since = versions.mark();
      state('stopped');
      const target = reattach ? 'second target' : 'first target';
      state('running', target);
      const observedTarget = await versions.restartedTarget('0', since);
      const session = observation.workerSession(observedTarget);
      if (reattach) {
        emit('Target.detachedFromTarget', { sessionId: 'first session' });
        attach('second session', target);
      }
      assert.equal(await session, reattach ? 'second session' : 'first session');
      assert.deepEqual(await observation.failures(), []);
    });
  }
});

test('an offline restart is proven by its transitions, offline, with zero network requests for the agent routes', async (t) => {
  const restart = ['running', 'stopping', 'stopped', 'starting', 'running'];
  const proof = (runningStatuses, extra = {}) => ({
    versionId: '0',
    transitions: runningStatuses.map((runningStatus) => ({ versionId: '0', runningStatus })),
    online: false,
    network: [],
    routes: ROUTES,
    ...extra,
  });
  await t.test('a stop then a start, offline, with no network request passes', () => {
    offlineRestart(
      proof(restart, {
        network: [{ path: '/packages/package-lock.json', line: 'network GET lock' }],
      })
    );
  });
  await t.test('a worker that never stopped since the mark fails', () => {
    assert.throws(() => offlineRestart(proof(['running'])), /version 0 didn't stop and run again/);
  });
  await t.test('a worker that stopped but never ran again fails', () => {
    assert.throws(
      () => offlineRestart(proof(['running', 'stopping', 'stopped'])),
      /version 0 didn't stop and run again/
    );
  });
  await t.test('an online page fails', () => {
    assert.throws(() => offlineRestart(proof(restart, { online: true })), /the page was online/);
  });
  await t.test('a network request for an agent route fails and is named', () => {
    assert.throws(
      () =>
        offlineRestart(
          proof(restart, {
            network: [
              { path: MCP_CALLBACK, line: `network GET ${MCP_CALLBACK}` },
              { path: ASSET, line: `service_worker GET ${ASSET}` },
            ],
          })
        ),
      (error) =>
        error.message.startsWith('2 network requests for the agent routes') &&
        error.message.includes(`network GET ${MCP_CALLBACK}`) &&
        error.message.includes(`service_worker GET ${ASSET}`)
    );
  });
});

test('a module release whose test body restores the served files has another worker installed by an update check while its browser context is disposed', async (t) => {
  const { overrides, open, seen } = releaseContext();
  await t.test('release', (t) => {
    const context = open(t);
    for (const [path, body] of Object.entries(PROBED_FILES)) overrides.set(path, body);
    try {
      context.update('release');
    } finally {
      for (const path of Object.keys(PROBED_FILES)) overrides.delete(path);
    }
  });
  assert.deepEqual(seen, {
    installs: ['release', 'disposal'],
    disposal: { '/packages/agent/package.json': 'agent' },
  });
});

test('serveUntilDisposed keeps a module release served until its browser context is disposed, so an update check then installs nothing, and removes only its own files after', async (t) => {
  const { overrides, open, seen } = releaseContext();
  await t.test('release', (t) => {
    const context = open(t);
    serveUntilDisposed(t, overrides, PROBED_FILES);
    context.update('release');
  });
  assert.deepEqual(
    { ...seen, after: Object.fromEntries(overrides) },
    {
      installs: ['release'],
      disposal: { '/packages/agent/package.json': 'agent', ...PROBED_FILES },
      after: { '/packages/agent/package.json': 'agent' },
    }
  );
});
