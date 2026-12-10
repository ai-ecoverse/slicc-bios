import assert from 'node:assert/strict';
import test from 'node:test';
import { guardProtected, PROTECTED, UNGUARDED } from '../../src/seed/guard.js';
import { flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';

const route = { kind: 'extension', version: '7.15.0' };
const PROBE_WAIT = 2000;

const dom = (ids) => ({
  nodeId: 1,
  nodeName: '#document',
  children: ids.map((frameId, index) => ({
    nodeName: 'IFRAME',
    frameId,
    backendNodeId: index + 2,
    attributes: ['src', 'http://nonexistent.invalid/'],
  })),
});

const snapshot = (ids, entry = { kind: 'error', errorProtected: false }, revision = 0) => ({
  version: 2,
  rootFrameId: 'root',
  rootLoaderId: 'root-loader',
  revision,
  localFrames: ['root'],
  remoteOwners: ids.map((frameId, index) => ({ frameId, backendNodeId: index + 2 })),
  frames: [
    { frameId: 0, parentFrameId: -1, kind: 'ordinary' },
    ...ids.map((_, index) => ({
      frameId: index + 1,
      parentFrameId: 0,
      ...(typeof entry === 'string' ? { kind: entry } : entry),
    })),
  ],
});

async function settle() {
  for (let i = 0; i < 20; i += 1) await flush();
}

const bump = (p) =>
  p.emit({
    method: 'Target.targetInfoChanged',
    params: { targetInfo: p.targets.get('root').info },
  });

function fixture(t, reader) {
  const p = protocol(t, (raw, own) => guardProtected(raw, own, new Map(), route, reader));
  const root = p.target('root', 'page', { ...plainFrame('root'), loaderId: 'root-loader' });
  root.dom = dom([]);
  return { p, root };
}

for (const method of ['Page.captureScreenshot', 'Page.startScreencast', 'Input.dispatchKeyEvent']) {
  for (const next of ['ordinary', 'unknown', 'protected']) {
    test(`${method} requires a fresh ordinary owner after a revision changes to ${next}`, {
      timeout: 5000,
    }, async (t) => {
      let current = snapshot(['remote'], 'ordinary');
      let reads = 0;
      const { p, root } = fixture(t, () => {
        reads++;
        return structuredClone(current);
      });
      root.dom = dom(['remote']);
      const session = await p.attach('root');
      const guard = p.inner();
      const scope = guard.scopes.get('root');
      assert.equal(scope.privatePlaced, true);
      assert.equal(scope.privatePlacement.tabRevision, guard.revisions.get('root'));
      current = snapshot(['remote'], next, 1);
      bump(p);
      assert.notEqual(scope.privatePlacement.tabRevision, guard.revisions.get('root'));
      const before = reads;
      const start = p.sent.length;
      const answer = await p.send(
        method,
        method.startsWith('Input.') ? { type: 'keyUp' } : {},
        session
      );
      assert.ok(reads > before, 'placement was read again, not promoted to a new revision');
      assert.equal(scope.privatePlacement.tabRevision, guard.revisions.get('root'));
      assert.equal(
        p.clients(start).some(({ id }) => id === answer.id),
        next === 'ordinary'
      );
      if (next === 'ordinary') assert.equal(answer.error, undefined);
      else assert.equal(answer.error?.message, PROTECTED);
    });
  }
}

for (const method of ['Input.dispatchMouseEvent', 'Page.captureScreenshot']) {
  test(`${method} works on the ordinary root but cannot reach its protected remote child`, {
    timeout: 5000,
  }, async (t) => {
    let kind = 'ordinary';
    const { p, root } = fixture(t, () => snapshot(['remote'], kind));
    const session = await p.attach('root');
    const params = method === 'Input.dispatchMouseEvent' ? { type: 'mouseMoved', x: 1, y: 1 } : {};
    const check = async (id, allowed) => {
      const start = p.sent.length;
      const answer = await p.send(method, params, id);
      assert.equal(
        p.clients(start).some((m) => m.id === answer.id && m.sessionId === id),
        allowed
      );
      if (!allowed) {
        assert.equal(answer.error?.message, PROTECTED);
        assert.equal(answer.result, undefined);
      } else {
        assert.equal(answer.error, undefined);
        if (method === 'Page.captureScreenshot') assert.ok(answer.result.data);
      }
    };
    await check(session, true);
    kind = 'protected';
    root.dom = dom(['remote']);
    p.emit({
      sessionId: session,
      method: 'Page.frameAttached',
      params: { frameId: 'remote', parentFrameId: 'root' },
    });
    await check(session, false);
    assert.equal(p.inner().scopes.get('root').privateProtected, true);
    p.target('other', 'page', { ...plainFrame('other'), loaderId: 'independent' });
    await check(await p.attach('other'), true);
  });
}

async function openLate(t, entry) {
  let resolve;
  let hold = false;
  let reads = 0;
  let list = snapshot([]);
  const { p, root } = fixture(t, async () => {
    reads += 1;
    if (hold)
      return new Promise((done) => {
        resolve = done;
      });
    return structuredClone(list);
  });
  const session = await p.attach('root');
  await settle();
  assert.equal((await p.send('DOM.getDocument', { depth: 1 }, session)).error, undefined);
  const placedReads = reads;
  list = entry;
  hold = true;
  root.dom = dom(['remote']);
  p.emit({
    sessionId: session,
    method: 'Page.frameAttached',
    params: { frameId: 'remote', parentFrameId: 'root' },
  });
  await settle();
  assert.ok(reads > placedReads, 'late owner must start a frames() placement');
  assert.ok(resolve, 'frames() must be waiting on the late placement');
  return {
    p,
    session,
    reads: () => reads,
    release: (value = list) => {
      hold = false;
      resolve?.(structuredClone(value));
    },
  };
}

test('a page read that arrives while frames() is open waits for the revision retry and gets #document', async (t) => {
  const { p, session, reads, release } = await openLate(
    t,
    snapshot(['remote'], { kind: 'error', errorProtected: false }, 1)
  );
  const pending = p.request('DOM.getDocument', { depth: 1 }, session);
  await settle();
  assert.equal(
    p.delivered.some(({ id }) => id === pending.id),
    false,
    'the page read must not answer while placement is open'
  );
  bump(p);
  release();
  await settle();
  const answer = await pending.answer;
  assert.equal(answer.error, undefined, JSON.stringify(answer));
  assert.equal(answer.result?.root?.nodeName, '#document');
  assert.ok(reads() >= 2, 'frames() must run again after the revision moved');
});

test('when frames() settles just before the page read, the read gets #document after the revision retry', async (t) => {
  const { p, session, reads, release } = await openLate(
    t,
    snapshot(['remote'], { kind: 'error', errorProtected: false }, 1)
  );
  bump(p);
  release();
  await settle();
  const answer = await p.send('DOM.getDocument', { depth: 1 }, session);
  assert.equal(answer.error, undefined, JSON.stringify(answer));
  assert.equal(answer.result?.root?.nodeName, '#document');
  assert.ok(reads() >= 2, 'frames() must run again after the revision moved');
});

test('the same revision race with a confirmed protected iframe refuses the whole-page read after placement', async (t) => {
  const { p, session, release } = await openLate(t, snapshot(['remote'], 'protected', 1));
  const pending = p.request('DOM.getDocument', { depth: 1 }, session);
  await settle();
  assert.equal(
    p.delivered.some(({ id }) => id === pending.id),
    false,
    'must not forward while the protected placement is open'
  );
  bump(p);
  release();
  await settle();
  const answer = await pending.answer;
  assert.equal(answer.error?.message, PROTECTED);
  assert.equal(answer.result, undefined);
});

test('the same revision race with an unproven iframe answers the page read after placement', async (t) => {
  const { p, session, release } = await openLate(t, snapshot(['remote'], 'unknown', 1));
  const pending = p.request('DOM.getDocument', { depth: 1 }, session);
  await settle();
  assert.equal(
    p.delivered.some(({ id }) => id === pending.id),
    false,
    'must not forward while the unproven placement is open'
  );
  bump(p);
  release();
  await settle();
  const answer = await pending.answer;
  assert.equal(answer.error, undefined, JSON.stringify(answer));
  assert.equal(answer.result?.root?.nodeName, '#document');
});

test('when every frames() answers after the PROBE_WAIT envelope the page read is refused inside the bound', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let hold = false;
  let reads = 0;
  let list = snapshot([]);
  const { p, root } = fixture(t, async () => {
    reads += 1;
    const body = structuredClone(list);
    if (!hold) return body;
    return new Promise((done) => {
      setTimeout(() => done(body), PROBE_WAIT + 1);
    });
  });
  const session = await p.attach('root');
  await settle();
  const placedReads = reads;
  hold = true;
  list = snapshot(['remote'], { kind: 'error', errorProtected: false }, 1);
  root.dom = dom(['remote']);
  p.emit({
    sessionId: session,
    method: 'Page.frameAttached',
    params: { frameId: 'remote', parentFrameId: 'root' },
  });
  await settle();
  assert.ok(reads > placedReads, 'late owner must open a frames() placement');
  const started = Date.now();
  const pending = p.request('DOM.getDocument', { depth: 1 }, session);
  await settle();
  assert.equal(
    p.delivered.some(({ id }) => id === pending.id),
    false,
    'must not forward while placement is open'
  );
  t.mock.timers.tick(PROBE_WAIT);
  await settle();
  const answer = await pending.answer;
  const elapsed = Date.now() - started;
  assert.equal(answer.result?.root?.nodeName, undefined, 'must never forward #document');
  assert.match(answer.error?.message ?? '', /^slicc: refused:/);
  assert.ok(
    answer.error?.message === PROTECTED || answer.error?.message === UNGUARDED,
    `refused as today, got ${answer.error?.message}`
  );
  assert.ok(
    elapsed <= PROBE_WAIT,
    `placement must give up within one PROBE_WAIT envelope (2 s), elapsed ${elapsed} ms`
  );
  assert.ok(
    reads - placedReads <= 3,
    `at most three placeOne attempts inside the envelope, got ${reads - placedReads}`
  );
});

test('a debugger lease taken before a protected cross-process frame appears is revoked while its ordinary page stays readable', async (t) => {
  let list = snapshot([]);
  const { p, root } = fixture(t, async () => structuredClone(list));
  const session = await p.attach('root');
  await settle();
  assert.equal((await p.send('Debugger.enable', {}, session)).error, undefined);
  list = snapshot(['remote'], 'protected', 1);
  root.dom = dom(['remote']);
  p.emit({
    sessionId: session,
    method: 'Page.frameAttached',
    params: { frameId: 'remote', parentFrameId: 'root' },
  });
  await settle();
  bump(p);
  await settle();
  const before = p.clients().filter(({ method }) => method === 'Debugger.enable').length;
  const answer = await p.send('Debugger.enable', {}, session);
  assert.equal(answer.error?.message, PROTECTED);
  assert.equal(
    p.clients().filter(({ method }) => method === 'Debugger.enable').length,
    before,
    'the revoked lease keeps the debugger command off the page'
  );
  const read = await p.send('DOM.getDocument', { depth: 1 }, session);
  assert.equal(read.error?.message, PROTECTED);
  assert.equal(read.result, undefined);
  list = snapshot(['remote'], 'ordinary', 2);
  p.emit({
    sessionId: session,
    method: 'Page.frameNavigated',
    params: {
      frame: {
        id: 'remote',
        parentId: 'root',
        loaderId: 'child-loader',
        url: 'https://ordinary-cross.test/',
        securityOrigin: 'https://ordinary-cross.test',
      },
    },
  });
  await settle();
  assert.equal((await p.send('Debugger.enable', {}, session)).error?.message, PROTECTED);
  assert.equal(
    p.clients().filter(({ method }) => method === 'Debugger.enable').length,
    before,
    'an ordinary re-placement of the same document does not lift a revoked lease'
  );
});
