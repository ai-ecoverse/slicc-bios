import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { guardProtected } from '../../src/seed/guard.js';
import { errorFrame, flush, plainFrame, protocol } from './guard-ordering-fixture.mjs';

function observe(t, guard) {
  const passes = [];
  let pass;
  const taint = guard.taintContent.bind(guard);
  const error = guard.errorDocument.bind(guard);
  const mixed = guard.mixedRead.bind(guard);
  const root = guard.mixedRoot.bind(guard);
  t.mock.method(guard, 'mixedRoot', (s) => {
    if (pass) pass.roots.push(s);
    return root(s);
  });
  const add = guard.unsafe.add.bind(guard.unsafe);
  t.mock.method(guard, 'errorDocument', (s, m) => {
    if (pass) pass.checks.push([s, m]);
    return error(s, m);
  });
  t.mock.method(guard, 'mixedRead', (command, ...args) => {
    if (pass) pass.mixed.push(command.id);
    return mixed(command, ...args);
  });
  t.mock.method(guard.unsafe, 'add', (command) => {
    if (pass) pass.marked.push(command.id);
    return add(command);
  });
  t.mock.method(guard, 'taintContent', () => {
    const current = { checks: [], roots: [], mixed: [], marked: [] };
    const pending = [...guard.pendingContent];
    const expected = pending
      .filter((m) => error(m.sessionId, m.method) || mixed(m))
      .map((m) => m.id);
    pass = current;
    try {
      taint();
    } finally {
      pass = undefined;
    }
    assert.deepEqual(
      current.marked,
      expected,
      'mark exactly the affected receipts in arrival order'
    );
    passes.push(current);
  });
  return passes;
}

test('interleaved sessions check each error predicate once per pass and still stamp a child arriving mid-burst', {
  timeout: 5000,
}, async (t) => {
  const wire = protocol(t);
  const first = wire.target('editor', 'page', { ...plainFrame('editor'), loaderId: 'left' });
  wire.target('notes', 'page', { ...plainFrame('notes'), loaderId: 'right' });
  const a = await wire.attach('editor'),
    b = await wire.attach('notes');
  const methods = ['DOM.describeNode', 'DOM.getDocument'];
  const order = [
    [a, 0],
    [b, 0],
    [a, 1],
    [b, 0],
    [a, 0],
    [b, 1],
    [a, 1],
  ];
  const reached = Promise.withResolvers();
  let count = 0;
  wire.hold((m) => {
    if (m.id >= 2 ** 30 || !methods.includes(m.method)) return false;
    if (++count === order.length) reached.resolve();
    return true;
  });
  const reads = order.map(([s, k]) => wire.request(methods[k], k ? {} : { nodeId: 1 }, s));
  const release = () => {
    wire.hold(() => false);
    for (const m of [...wire.held]) wire.release(m);
  };
  t.after(release);
  await reached.promise;
  const guard = wire.inner(),
    passes = observe(t, guard);
  guard.taintContent();
  assert.deepEqual(passes.at(-1).roots, [a, b], 'compute the mixed root once per session per pass');
  assert.deepEqual(passes.at(-1).checks, [
    [a, methods[0]],
    [b, methods[0]],
    [a, methods[1]],
    [b, methods[1]],
  ]);
  assert.deepEqual(
    passes.at(-1).mixed,
    reads.map((r) => r.id),
    'per-command checks are not memoized'
  );
  assert.deepEqual(passes.at(-1).marked, []);
  const child = { ...errorFrame('inserted', 'editor'), loaderId: 'child-error' };
  first.tree.childFrames = [{ frame: child }];
  wire.emit({ method: 'Page.frameNavigated', sessionId: 'guard-editor', params: { frame: child } });
  const left = reads.filter((_, i) => order[i][0] === a).map((r) => r.id);
  assert.ok(
    passes.some(
      (p) => p.marked.length === left.length && p.marked.every((id, i) => id === left[i])
    ),
    'all four pending editor receipts are marked together, not the other session'
  );
  release();
  for (const [i, r] of reads.entries()) {
    const reply = await r.answer;
    if (order[i][0] === a) {
      assert.match(reply.error?.message ?? '', /^slicc: refused:/);
      assert.equal(reply.result, undefined);
    } else assert.equal(reply.error, undefined);
  }
});

test('pending receipts with the same session and method still check their individual frame selectors', {
  timeout: 5000,
}, async (t) => {
  const wire = protocol(t);
  const page = wire.target('editor', 'page', { ...plainFrame('editor'), loaderId: 'root' });
  const sessionId = await wire.attach('editor');
  await wire.send('Page.enable', {}, sessionId);
  const child = { ...errorFrame('child', 'editor'), loaderId: 'child-error' };
  page.tree.childFrames = [{ frame: child }];
  wire.emit({ method: 'Page.frameNavigated', sessionId: 'guard-editor', params: { frame: child } });
  await flush();
  const guard = wire.inner();
  const method = 'Page.createIsolatedWorld';
  const receipts = ['editor', 'child', 'editor', 'unplaced'].map((frameId, i) => ({
    id: 900 + i,
    sessionId,
    method,
    params: { frameId },
  }));
  for (const receipt of receipts) guard.pendingContent.add(receipt);
  const passes = observe(t, guard);
  guard.taintContent();
  assert.deepEqual(
    passes.at(-1).mixed,
    receipts.map((m) => m.id)
  );
  assert.deepEqual(passes.at(-1).roots, [sessionId]);
  assert.deepEqual(passes.at(-1).marked, [901, 903]);
  assert.deepEqual(
    receipts.map((m) => guard.unsafe.has(m)),
    [false, true, false, true]
  );
  for (const receipt of receipts) guard.pendingContent.delete(receipt);
  page.tree.childFrames = [];
  wire.emit({
    method: 'Page.frameDetached',
    sessionId: 'guard-editor',
    params: { frameId: 'child', reason: 'remove' },
  });
  await flush();
  const fresh = { ...receipts[1], id: 904 };
  guard.pendingContent.add(fresh);
  guard.taintContent();
  assert.equal(guard.unsafe.has(fresh), false, 'the next pass rechecks the mixed-frame root');
  assert.equal(guard.unsafe.has(receipts[1]), true, 'the original child receipt stays marked');
  guard.pendingContent.delete(fresh);
});

async function replacement(t, protect) {
  const wire = protocol(t, protect),
    guard = wire.inner();
  const page = wire.target('return', 'page', { ...plainFrame('return'), loaderId: 'initial' });
  const sessionId = await wire.attach('return');
  const commit = (frame) => {
    page.tree = { frame };
    page.info.url = frame.url;
    wire.emit({ method: 'Page.frameNavigated', sessionId: 'guard-return', params: { frame } });
  };
  commit({ ...errorFrame('return'), loaderId: 'sealed' });
  await flush();
  const first = { id: 900, method: 'DOM.describeNode', sessionId, params: { nodeId: 1 } };
  guard.pendingContent.add(first);
  guard.taintContent();
  assert.equal(guard.unsafe.has(first), true, 'a sealed document stamps the old receipt');
  guard.pendingContent.delete(first);
  commit({ ...plainFrame('return'), loaderId: 'replacement' });
  await flush();
  const fresh = { ...first, id: 901 };
  guard.pendingContent.add(fresh);
  assert.equal(guard.errorDocument(sessionId, fresh.method), false);
  guard.taintContent();
  assert.equal(guard.unsafe.has(first), true, 'do not clear the old stamp');
  assert.equal(guard.unsafe.has(fresh), false, 'a new pass must not inherit the old error verdict');
  guard.pendingContent.delete(fresh);
}

test('a new receipt on a verified ordinary replacement is checked afresh without upgrading the old one', {
  timeout: 5000,
}, async (t) => {
  await replacement(t, guardProtected);
});

test('retaining even just a positive error memo across passes breaks ordinary recovery', {
  timeout: 5000,
}, async (t) => {
  const url = new URL('../../src/seed/guard.js?retained-positive-memo', import.meta.url).href;
  const hook = registerHooks({
    load(at, context, next) {
      const loaded = next(at, context);
      if (at !== url) return loaded;
      const text = String(loaded.source),
        site = 'const errors = new Map();';
      assert.equal(text.split(site).length, 2);
      return {
        ...loaded,
        source: text.replace(
          site,
          'const errors = (this.retainedPositiveErrors ??= new Map()); for (const methods of errors.values()) for (const [method,value] of methods) if (!value) methods.delete(method);'
        ),
      };
    },
  });
  try {
    const mutant = await import('../../src/seed/guard.js?retained-positive-memo');
    await assert.rejects(
      replacement(t, mutant.guardProtected),
      (e) =>
        e.code === 'ERR_ASSERTION' &&
        e.message.includes('a new pass must not inherit the old error verdict')
    );
  } finally {
    hook.deregister();
  }
});
