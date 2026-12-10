import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';

const { guardProtected } = await import(process.env.GUARD_SOURCE ?? '../../src/seed/guard.js');

const CONTEXT_SETTLE_MS = 1000;
const CONTEXT_SETTLE_POLL_MS = 100;
const CONTEXT_SETTLE_ATTEMPTS = Math.ceil(CONTEXT_SETTLE_MS / CONTEXT_SETTLE_POLL_MS);

async function advance(t, ms) {
  for (let left = ms; left > 0; left -= 25) {
    t.mock.timers.tick(Math.min(25, left));
    await flush();
  }
}

async function readyProof(t, refuses, { mock = true } = {}) {
  const p = protocol(t, (raw, own) =>
    guardProtected(raw, own, new Map(), { kind: 'extension', version: '7.12.0' }, async () => null)
  );
  const root = p.target('root', 'page', { ...plainFrame('root'), loaderId: 'old' });
  const session = await p.attach('root');
  assert.equal((await p.send('Runtime.enable', {}, session)).error, undefined);
  root.tree.frame.loaderId = 'new';
  p.emit({ sessionId: session, method: 'Page.frameNavigated', params: { frame: root.tree.frame } });
  await flush();
  const context = {
    id: 61,
    uniqueId: 'ready-root-context',
    name: '',
    origin: 'https://ordinary.invalid',
    auxData: { frameId: 'root', isDefault: true, type: 'default' },
  };
  let attempts = 0;
  p.hold((message) => {
    if (
      message.id < 2 ** 30 ||
      message.method !== 'Runtime.evaluate' ||
      message.params.uniqueContextId !== context.uniqueId
    )
      return false;
    attempts += 1;
    if (!refuses(attempts)) return false;
    queueMicrotask(() =>
      p.release(message, {
        error: { code: -32000, message: "slicc: refused: target is on seven's origin" },
      })
    );
    return true;
  });
  return {
    p,
    session,
    attempts: () => attempts,
    start() {
      if (mock) t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
      p.emit({
        sessionId: session,
        method: 'Runtime.executionContextCreated',
        params: { context },
      });
    },
  };
}

test('a ready frame tree does not turn a transient default-context proof refusal into a terminal Runtime.enable refusal', async (t) => {
  const { p, session, attempts, start } = await readyProof(t, (attempt) => attempt === 1);
  start();
  const before = p.clients().length;
  const runtime = p.request('Runtime.enable', {}, session);
  await flush();
  assert.equal(
    p
      .clients()
      .slice(before)
      .some(({ method }) => method === 'Runtime.enable'),
    false
  );
  assert.equal(attempts(), 1);
  assert.equal(Date.now(), 0);
  await advance(t, 50);
  assert.equal(
    p
      .clients()
      .slice(before)
      .some(({ method }) => method === 'Runtime.enable'),
    false
  );
  assert.equal(attempts(), 1);
  assert.equal(Date.now(), 50);
  await advance(t, 50);
  assert.equal((await runtime.answer).error, undefined);
  assert.equal(attempts(), 2);
  assert.equal(Date.now(), 100);
  assert.equal((await p.send('Debugger.enable', {}, session)).error, undefined);
});

test('a permanently refused ready default context stays terminal within the same one-second proof budget', async (t) => {
  const { p, session, attempts, start } = await readyProof(t, () => true);
  start();
  const before = p.clients().length;
  const runtime = p.request('Runtime.enable', {}, session);
  let settled = false;
  void runtime.answer.then(() => {
    settled = true;
  });
  await flush();
  await advance(t, CONTEXT_SETTLE_MS - CONTEXT_SETTLE_POLL_MS);
  assert.equal(Date.now(), CONTEXT_SETTLE_MS - CONTEXT_SETTLE_POLL_MS);
  assert.equal(attempts(), CONTEXT_SETTLE_ATTEMPTS);
  assert.equal(settled, false);
  assert.equal(
    p
      .clients()
      .slice(before)
      .some(({ method }) => method === 'Runtime.enable'),
    false
  );
  await advance(t, CONTEXT_SETTLE_POLL_MS);
  assert.equal(Date.now(), CONTEXT_SETTLE_MS);
  assert.equal(settled, true);
  assert.equal((await runtime.answer).error?.message, catalog.refusals['surface.protected']);
  assert.equal(
    p
      .clients()
      .slice(before)
      .some(({ method }) => method === 'Runtime.enable'),
    false
  );
  assert.equal(attempts(), CONTEXT_SETTLE_ATTEMPTS);
  await advance(t, CONTEXT_SETTLE_POLL_MS);
  assert.equal(attempts(), CONTEXT_SETTLE_ATTEMPTS);
  assert.equal(Date.now(), CONTEXT_SETTLE_MS + CONTEXT_SETTLE_POLL_MS);
  assert.equal(
    (await p.send('Debugger.enable', {}, session)).error?.message,
    catalog.refusals['world.profile']
  );
});

test('real-clock smoke: a permanently refused ready default context stays terminal within the one-second proof budget', {
  timeout: 5000,
}, async (t) => {
  const RUNNER_SCHEDULING_TOLERANCE_MS = 600;
  const { p, session, attempts, start } = await readyProof(t, () => true, { mock: false });
  const before = p.clients().length;
  const began = performance.now();
  start();
  const runtime = await p.send('Runtime.enable', {}, session);
  assert.equal(runtime.error?.message, catalog.refusals['surface.protected']);
  const runtimeMs = performance.now() - began;
  assert.ok(
    runtimeMs >= CONTEXT_SETTLE_MS - CONTEXT_SETTLE_POLL_MS,
    `Runtime.enable refused after ${runtimeMs} ms`
  );
  await t
    .waitFor(
      async () =>
        assert.equal(
          (await p.send('Debugger.enable', {}, session)).error?.message,
          catalog.refusals['world.profile']
        ),
      { interval: CONTEXT_SETTLE_POLL_MS, timeout: RUNNER_SCHEDULING_TOLERANCE_MS }
    )
    .catch((cause) => {
      throw new Error(
        `Debugger.enable did not reach terminal refusal; ${attempts()} proof attempts`,
        { cause }
      );
    });
  const spent = performance.now() - began;
  assert.ok(
    spent < CONTEXT_SETTLE_MS + RUNNER_SCHEDULING_TOLERANCE_MS,
    `terminal refusal after ${spent} ms`
  );
  const terminalAttempts = attempts();
  assert.ok(terminalAttempts > 0, 'no context proof attempted');
  await new Promise((resolve) => setTimeout(resolve, CONTEXT_SETTLE_POLL_MS));
  assert.equal(attempts(), terminalAttempts, 'context proof retried after refusal');
  assert.equal(
    p
      .clients()
      .slice(before)
      .some(({ method }) => method === 'Runtime.enable' || method === 'Debugger.enable'),
    false
  );
});
