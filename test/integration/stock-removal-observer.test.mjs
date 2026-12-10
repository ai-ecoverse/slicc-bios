import assert from 'node:assert/strict';
import { test } from 'node:test';
import { removalResult, removalTraffic } from './stock-removal-client.mjs';
import { removalWire } from './stock-removal-wire.mjs';

const url = 'https://ordinary.invalid/fixture',
  inner = 'https://frame.invalid/inner';
const image = Buffer.alloc(128);
image.set([137, 80, 78, 71, 13, 10, 26, 10]);
const pixels = { data: image.toString('base64') },
  refused = { code: -32000, message: 'slicc: refused: fixture' };
const c = {
  targetId: 'child',
  type: 'iframe',
  url: inner,
  parentId: 'page',
  parentFrameId: 'root',
};
const tree = {
  frameTree: {
    frame: {
      id: 'child',
      url: inner,
      parentId: 'root',
      loaderId: 'cl',
      securityOrigin: new URL(inner).origin,
    },
  },
};
const req = (id, method, params, sessionId) => ({ id, method, params, sessionId });
const ans = (m, result, error) => ({
  id: m.id,
  sessionId: m.sessionId,
  ...(error ? { error } : { result }),
});
function observer() {
  const actor = 1,
    wire = removalWire(url, inner),
    client = removalTraffic(url);
  wire.open(actor);
  const raw = wire.socket();
  wire.opened();
  let next = 2 ** 30;
  const upper = (m, out) => client.packet(actor, m, out);
  const event = (method, params, sessionId) => raw({ method, sessionId, params }, false);
  const request = (method, params, session) => {
    const m = req(++next, method, params, session);
    raw(m, true);
    return m;
  };
  const finish = (m, result) => raw(ans(m, result), false);
  const arm = (target, session) => {
    finish(request('Target.attachToTarget', { targetId: target, flatten: true }), {
      sessionId: session,
    });
    finish(request('Page.enable', {}, session), {});
    finish(
      request(
        'Fetch.enable',
        { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] },
        session
      ),
      {}
    );
  };
  event('Target.attachedToTarget', {
    targetInfo: { targetId: 'page', type: 'page' },
    sessionId: 'public',
  });
  arm('page', 'pg');
  const nav = req(10, 'Page.navigate', { url }, 'public');
  upper(nav, true);
  raw(nav, true);
  const reply = ans(nav, { frameId: 'root', loaderId: 'pl' }),
    commit = {
      method: 'Page.frameNavigated',
      sessionId: 'public',
      params: { frame: { id: 'root', url, loaderId: 'pl' } },
    };
  for (const m of [reply, commit]) {
    raw(m, false);
    upper(m, false);
  }
  function child() {
    const m = {
      method: 'Target.attachedToTarget',
      sessionId: 'public',
      params: { targetInfo: { ...c, url: '' }, sessionId: 'issued' },
    };
    raw(m, false);
    upper(m, false);
    arm('child', 'cg');
  }
  const read = (role) =>
    role === 'info'
      ? request('Target.getTargetInfo', { targetId: 'child' })
      : request('Page.getFrameTree', {}, role === 'issued' ? 'issued' : 'cg');
  function place(late) {
    const pending = late && read(late);
    child();
    for (const k of ['info', 'issued', 'guardian'])
      finish(k === late ? pending : read(k), k === 'info' ? { targetInfo: c } : tree);
  }
  function capture(which) {
    const m = req(
      which === 'before' ? 20 : 21,
      'Page.captureScreenshot',
      { format: 'png' },
      'public'
    );
    client.begin(which);
    wire.mark(actor, m, upper(m, true));
    return m;
  }
  function deliver(m, error) {
    const response = ans(m, pixels, error);
    wire.delivered(actor, response);
    upper(response, false);
    if (error) client.failed(m.id === 20 ? 'before' : 'after', new Error(error.message));
    else assert.ok(client.match(m.id === 20 ? 'before' : 'after', image));
  }
  function before() {
    const m = capture('before');
    raw(m, true);
    finish(m, pixels);
    deliver(m);
  }
  const remove = (session) =>
    event('Page.frameDetached', { frameId: 'child', reason: 'remove' }, session);
  const detach = () =>
    event('Target.detachedFromTarget', { sessionId: 'issued', targetId: 'child' }, 'public');
  const alias = () =>
    event('Target.attachedToTarget', { sessionId: 'placement-copy', targetInfo: c }, 'pg');
  function result(workflow = 'ordinary fixture result') {
    return removalResult(workflow, client.summary(), wire.report());
  }
  return {
    wire,
    raw,
    client,
    event,
    child,
    read,
    place,
    finish,
    before,
    capture,
    deliver,
    remove,
    detach,
    alias,
    result,
  };
}
function completed(w) {
  const m = w.capture('after');
  w.raw(m, true);
  w.finish(m, pixels);
  w.deliver(m);
  return m;
}

test('a completed matched capture survives later ordinary teardown without implying an internal decision', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('pg');
  completed(w);
  const r = w.result();
  assert.deepEqual(
    [
      r.publicImageMatches,
      r.emptyAtAcquisition,
      r.priorPlacementInputs,
      r.postNativeCalls,
      r.postNativeReply,
    ],
    [true, true, true, 1, 'data']
  );
  assert.deepEqual(r.firstNoticesThroughPublicReply, ['parent guardian remove']);
  assert.equal(r.internalRequiredPlacedRetired, 'unmeasured');
  w.client.end();
  w.detach();
  w.client.packet(
    1,
    { method: 'Target.detachedFromTarget', params: { sessionId: 'public' } },
    false
  );
  w.event('Target.targetDestroyed', { targetId: 'page' });
  w.wire.end(1);
  assert.deepEqual(w.result(), r);
});
for (const role of ['info', 'issued', 'guardian'])
  test('a pre-acquisition ' + role + ' request cannot earn placement at its later reply', () => {
    const w = observer();
    w.place(role);
    w.before();
    w.remove('pg');
    completed(w);
    const r = w.result();
    assert.equal(r.publicImageMatches, true);
    assert.equal(r.emptyAtAcquisition, true);
    assert.equal(r.priorPlacementInputs, false);
  });
test('a tree request on the preceding child generation does not describe the new loader', () => {
  const w = observer();
  w.child();
  const old = w.read('issued');
  w.event('Page.frameNavigated', { frame: tree.frameTree.frame }, 'issued');
  w.finish(old, tree);
  w.finish(w.read('guardian'), tree);
  w.finish(w.read('info'), { targetInfo: c });
  w.before();
  w.remove('pg');
  completed(w);
  assert.equal(w.result().priorPlacementInputs, false);
});
for (const [first, order] of [
  ['public', ['public parent remove', 'parent guardian remove']],
  ['cg', ['child guardian remove', 'parent guardian remove']],
  ['detach', ['issued child session detach', 'parent guardian remove']],
  ['destroy', ['child target destroyed', 'parent guardian remove']],
])
  test('the observer separates ' + first + ' first from the guardian receipt', () => {
    const w = observer();
    w.place();
    w.before();
    if (first === 'detach') w.detach();
    else if (first === 'destroy') w.event('Target.targetDestroyed', { targetId: 'child' });
    else w.remove(first);
    w.remove('pg');
    const m = w.capture('after');
    w.deliver(m, refused);
    const r = w.result('refused');
    assert.deepEqual(r.firstNoticesThroughPublicReply, order);
    assert.equal(r.postNativeCalls, 0);
    assert.equal(r.publicImageMatches, false);
  });
test('no guardian report in a completed observation is not a guardian-first receipt', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('public');
  const m = w.capture('after');
  w.deliver(m, refused);
  const r = w.result();
  assert.equal(r.parentGuardianRemove, 'not observed through matched reply');
  assert.deepEqual(r.firstNoticesThroughPublicReply, ['public parent remove']);
});
test('a nested placement-session attach for the same child is a competing entry', () => {
  const w = observer();
  w.place();
  w.alias();
  w.before();
  w.remove('public');
  completed(w);
  const r = w.result();
  assert.equal(r.competingEntries, true);
  assert.equal(r.priorPlacementInputs, null);
  assert.equal(r.postNativeCalls, null);
  assert.equal(r.publicImageMatches, true);
});
for (const when of ['before raw reply', 'after raw reply'])
  test('child loss ' + when + ' during the post capture withholds exact wire attribution', () => {
    const w = observer();
    w.place();
    w.before();
    w.remove('pg');
    const m = w.capture('after');
    w.raw(m, true);
    if (when === 'before raw reply') w.detach();
    w.finish(m, pixels);
    if (when === 'after raw reply') w.detach();
    w.deliver(m);
    const r = w.result();
    assert.equal(r.publicImageMatches, true);
    assert.equal(r.postNativeCalls, null);
    assert.equal(r.lossDuringPost, true);
    assert.deepEqual(r.firstNoticesThroughPublicReply, [
      'parent guardian remove',
      'issued child session detach',
    ]);
  });
test('replacement during a post request cannot become a measured zero on refusal', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('pg');
  const m = w.capture('after');
  w.alias();
  w.deliver(m, refused);
  assert.equal(w.result().postNativeCalls, null);
});
test('missing raw reply or missing public completion cannot become a native success or zero', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('pg');
  const m = w.capture('after');
  w.raw(m, true);
  assert.equal(w.wire.report(), null);
  assert.equal(w.result('timed out').postNativeCalls, null);
  w.deliver(m);
  assert.equal(w.result().publicImageMatches, true);
  assert.equal(w.result().postNativeCalls, null);
});
test('a timed-out client does not adopt a late backend/public result', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('pg');
  const m = w.capture('after');
  w.raw(m, true);
  w.client.failed('after', new Error('fixture deadline'));
  w.client.end();
  w.finish(m, pixels);
  w.wire.delivered(1, ans(m, pixels));
  const r = w.result('timed out');
  assert.equal(r.publicImageMatches, false);
  assert.equal(r.postNativeCalls, null);
});
test('a mismatching returned image cannot turn a wire reply into a stock success', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('pg');
  const m = w.capture('after');
  w.raw(m, true);
  w.finish(m, pixels);
  w.wire.delivered(1, ans(m, pixels));
  w.client.packet(1, ans(m, pixels), false);
  const different = Buffer.from(image);
  different[12]++;
  assert.equal(w.client.match('after', different), false);
  assert.equal(w.result('not matched').postNativeCalls, null);
});
test('an unjoined second socket during capture cannot certify a zero', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('pg');
  const m = w.capture('after');
  assert.equal(w.wire.socket(), undefined);
  w.deliver(m, refused);
  assert.equal(w.wire.report(), null);
  assert.equal(w.result().postNativeCalls, null);
});
test('a gap in the observed stream does not qualify a later raw or public reply', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('pg');
  const m = w.capture('after');
  w.raw(m, true);
  w.wire.incomplete();
  w.finish(m, pixels);
  w.deliver(m);
  assert.equal(w.result().postNativeCalls, null);
  assert.equal(w.result().publicImageMatches, true);
});
test('a duplicate raw reply invalidates even a completed correlation', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('pg');
  const m = completed(w);
  assert.equal(w.result().postNativeCalls, 1);
  w.finish(m, pixels);
  assert.equal(w.result().postNativeCalls, null);
  assert.equal(w.result().publicImageMatches, true);
});
test('a report from another actor or document cannot qualify the client result', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('pg');
  completed(w);
  const pub = w.client.summary(),
    raw = w.wire.report();
  for (const patch of [
    { complete: false },
    { capture: { calls: 0, reply: 'not forwarded' } },
    { actor: 2 },
    { loader: 'old' },
    { id: 20 },
    { parent: 'elsewhere' },
    { child: { session: 'alias', target: 'child' } },
  ]) {
    const r = removalResult('returned', pub, { ...raw, ...patch });
    assert.equal(r.postNativeCalls, null);
    assert.equal(r.publicImageMatches, true);
  }
});
test('observation ending before the public reply cannot qualify a refusal as zero', () => {
  const w = observer();
  w.place();
  w.before();
  w.remove('pg');
  const m = w.capture('after');
  w.wire.end(1);
  w.deliver(m, refused);
  assert.equal(w.wire.report(), null);
  assert.equal(w.result().postNativeCalls, null);
});
