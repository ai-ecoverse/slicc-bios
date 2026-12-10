import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually } from './bios.mjs';
import { guardProtected, plainFrame, protocol } from './guard-state-fixture.mjs';

const ATTACH = 'Target.attachToTarget';
const NOTICE = 'Target.attachedToTarget';
const DETACHED = 'Target.detachedFromTarget';
const params = (targetId) => ({ targetId, flatten: true });
const limit = { timeout: 8000 };

async function fixture(t, type = 'worker') {
  let guard;
  const p = protocol(t, (raw, own) => {
    raw.captureGuard = (g) => {
      guard = g;
    };
    return guardProtected(raw, own);
  });
  for (const id of ['page', 'neighbor'])
    p.target(id, 'page', { ...plainFrame(id), loaderId: 'loader-' + id });
  for (const [id, kind] of [
    ['worker', type],
    ['leaf', 'worker'],
    ['separate', 'worker'],
  ])
    p.target(id, kind).tree = undefined;
  const page = await p.attach('page'),
    neighbor = await p.attach('neighbor');
  const notices = (session, from = 0) =>
    p.delivered.slice(from).filter((m) => m.method === NOTICE && m.params.sessionId === session)
      .length;
  const cuts = (session, from = 0) =>
    p.sent
      .slice(from)
      .filter((m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === session)
      .length;
  async function place(id, parent, session) {
    const start = p.sent.length,
      from = p.delivered.length;
    p.attached(id, parent, session);
    await eventually(() =>
      assert.ok(
        notices(session, from) || cuts(session, start),
        'waiting for disposition of ' + session
      )
    );
    return notices(session, from);
  }
  async function retire(id, session) {
    p.emit({ method: DETACHED, params: { sessionId: session, targetId: id } });
    await eventually(() =>
      assert.ok(!guard.sessions.has(session), 'waiting for session retirement: ' + id)
    );
  }
  function holdPublication(method, match) {
    const publish = guard.publish.bind(guard);
    let resume;
    t.mock.method(guard, 'publish', (m, ...tail) => {
      if (m.method === method && match(m)) {
        resume = () => publish(m, ...tail);
        return;
      }
      return publish(m, ...tail);
    });
    return async () =>
      eventually(() => {
        assert.ok(resume, 'waiting for checked ' + method + ' at publication');
        return resume;
      });
  }
  function request(id = 'worker') {
    const start = p.sent.length,
      from = p.delivered.length;
    const sent = p.request(ATTACH, params(id));
    const counts = async () => {
      await sent.answer;
      return [
        p.clients(start).filter((m) => m.method === ATTACH && m.id === sent.id).length,
        p.delivered.slice(from).filter((m) => m.id === sent.id && !!m.result?.sessionId).length,
      ];
    };
    return { id: sent.id, counts };
  }
  return { p, guard, page, neighbor, place, retire, request, notices, cuts, holdPublication };
}

function check(t, label, actual, expected) {
  t.diagnostic(label + ': ' + actual.join('/'));
  assert.deepEqual(actual, expected, label);
}

test(
  'a first named acquisition can consume a checked placement before the child notice is delivered',
  limit,
  async (t) => {
    const h = await fixture(t);
    const waiting = h.holdPublication(NOTICE, (m) => m.params.sessionId === 'initial');
    h.p.attached('worker', h.page, 'initial');
    const publish = await waiting();
    const before = h.notices('initial');
    const counts = await h.request().counts();
    publish();
    check(
      t,
      'first: prior notice / named sends / session replies / nested notice',
      [before, ...counts, h.notices('initial')],
      [0, 1, 1, 1]
    );
  }
);

test(
  'creator retirement withdraws issued aliases and rejects a new named acquisition',
  limit,
  async (t) => {
    const h = await fixture(t);
    assert.equal(await h.place('worker', h.page, 'initial'), 1);
    const first = await h.request().counts();
    const from = h.p.delivered.length;
    await h.retire('page', h.page);
    const counts = await h.request().counts();
    const withdrawn = (id) =>
      h.p.delivered.slice(from).filter((m) => m.method === DETACHED && m.params.sessionId === id)
        .length;
    check(
      t,
      'cut: initial sends/replies; later sends/replies; nested/named alias detach notices',
      [...first, ...counts, withdrawn('initial'), withdrawn('client-worker')],
      [1, 1, 0, 0, 1, 1]
    );
  }
);

test('a stale named reply cannot use the replacement creator generation', limit, async (t) => {
  const h = await fixture(t);
  assert.equal(await h.place('worker', h.page, 'initial'), 1);
  h.p.hold((m) => m.id < 2 ** 30 && m.method === ATTACH && m.params.targetId === 'worker');
  const pending = h.request();
  const old = await eventually(() => {
    const m = h.p.held.find((v) => v.id === pending.id);
    assert.ok(m, 'waiting for old named request');
    return m;
  });
  await h.retire('page', h.page);
  const page = await h.p.attach('page');
  assert.equal(page, h.page, 'session string is reused on a different creator entry');
  assert.equal(await h.place('worker', page, 'restored'), 1);
  h.p.hold(() => false);
  h.p.release(old, { result: { sessionId: 'old-reply' } });
  check(
    t,
    'pending: sends/session replies; fresh sends/session replies',
    [...(await pending.counts()), ...(await h.request().counts())],
    [1, 0, 1, 1]
  );
});

test('a stale root notice cannot borrow the restored worker binding', limit, async (t) => {
  const h = await fixture(t);
  assert.equal(await h.place('worker', h.page, 'initial'), 1);
  const wait = h.holdPublication(NOTICE, (m) => m.params.sessionId === 'old-notice');
  h.p.attached('worker', undefined, 'old-notice');
  const publish = await wait();
  await h.retire('page', h.page);
  const page = await h.p.attach('page');
  const fresh = await h.place('worker', page, 'restored');
  publish();
  check(t, 'notice: stale / restored publications', [h.notices('old-notice'), fresh], [0, 1]);
});

test(
  'only independent placement under the readmitted creator restores its worker',
  limit,
  async (t) => {
    const h = await fixture(t);
    assert.equal(await h.place('worker', h.page, 'initial'), 1);
    await h.retire('page', h.page);
    const page = await h.p.attach('page');
    const premature = await h.request().counts();
    const other = await h.place('worker', h.neighbor, 'foreign');
    const fresh = await h.place('worker', page, 'restored');
    check(
      t,
      'restore: premature sends/replies; foreign/fresh notices; restored sends/replies',
      [...premature, other, fresh, ...(await h.request().counts())],
      [0, 0, 0, 1, 1, 1]
    );
  }
);

test(
  'a worker-session detach leaves the independently live creator binding intact',
  limit,
  async (t) => {
    const h = await fixture(t);
    const initial = await h.place('worker', h.page, 'initial');
    await h.retire('worker', 'initial');
    check(
      t,
      'worker-only: placement / sends / replies',
      [initial, ...(await h.request().counts())],
      [1, 1, 1]
    );
  }
);

test(
  'retirement withdraws the nested chain but not an independently placed worker',
  limit,
  async (t) => {
    const h = await fixture(t);
    const mid = await h.place('worker', h.page, 'middle');
    const leaf = await h.place('leaf', 'middle', 'leaf-session');
    const separate = await h.place('separate', h.neighbor, 'peer');
    await h.retire('page', h.page);
    check(
      t,
      'chain: middle/leaf/peer placements; leaf sends/replies; peer sends/replies',
      [
        mid,
        leaf,
        separate,
        ...(await h.request('leaf').counts()),
        ...(await h.request('separate').counts()),
      ],
      [1, 1, 1, 0, 0, 1, 1]
    );
  }
);

test('a surviving older creator alias is not a newly admitted creator', limit, async (t) => {
  const h = await fixture(t);
  assert.equal(await h.place('page', undefined, 'spare-page'), 1);
  assert.equal(await h.place('worker', h.page, 'initial'), 1);
  await h.retire('page', h.page);
  const wrong = await h.place('worker', 'spare-page', 'old-alias');
  const counts = await h.request().counts();
  const renewed = await h.p.attach('page');
  check(
    t,
    'old creator alias: notices; sends/replies; newly placed',
    [wrong, ...counts, await h.place('worker', renewed, 'restored')],
    [0, 0, 0, 1]
  );
});

test(
  'moving just the creator loader invalidates a checked notice before delivery',
  limit,
  async (t) => {
    const h = await fixture(t);
    const wait = h.holdPublication(NOTICE, (m) => m.params.sessionId === 'early');
    h.p.attached('worker', h.page, 'early');
    const publish = await wait();
    const current = { ...plainFrame('page'), loaderId: 'second-ordinary-loader' };
    h.p.targets.get('page').tree = { frame: current };
    h.p.emit({
      method: 'Page.frameNavigated',
      sessionId: 'guard-page',
      params: { frame: current },
    });
    publish();
    check(
      t,
      'loader: stale notices / named sends / named replies',
      [h.notices('early'), ...(await h.request().counts())],
      [0, 0, 0]
    );
  }
);

test('a delayed root notice cannot take over a reused child session', limit, async (t) => {
  const h = await fixture(t);
  assert.equal(await h.place('worker', h.page, 'initial'), 1);
  const wait = h.holdPublication(
    NOTICE,
    (m) => m.params.targetInfo.targetId === 'worker' && m.params.sessionId === 'reused'
  );
  h.p.attached('worker', undefined, 'reused');
  const publish = await wait();
  await h.retire('worker', 'reused');
  assert.equal(await h.place('separate', h.neighbor, 'reused'), 1);
  const start = h.p.sent.length;
  publish();
  check(
    t,
    'child reuse: total notices on reused string / wrong cleanup / unrelated sends / replies',
    [h.notices('reused'), h.cuts('reused', start), ...(await h.request('separate').counts())],
    [1, 0, 1, 1]
  );
});

test(
  'destroying a worker target retires its checked notice despite reuse of the ID',
  limit,
  async (t) => {
    const h = await fixture(t);
    assert.equal(await h.place('worker', h.page, 'initial'), 1);
    const wait = h.holdPublication(NOTICE, (m) => m.params.sessionId === 'old');
    h.p.attached('worker', undefined, 'old');
    const publish = await wait();
    h.p.emit({ method: 'Target.targetDestroyed', params: { targetId: 'worker' } });
    h.p.target('worker', 'worker').tree = undefined;
    h.p.emit({
      method: 'Target.targetCreated',
      params: { targetInfo: h.p.targets.get('worker').info },
    });
    publish();
    check(t, 'destroyed target: stale notices', [h.notices('old')], [0]);
  }
);

test('a cyclic child placement cannot cut the valid worker chain', limit, async (t) => {
  const h = await fixture(t);
  assert.equal(await h.place('worker', h.page, 'middle'), 1);
  assert.equal(await h.place('leaf', 'middle', 'leaf-session'), 1);
  const cyclic = await h.place('worker', 'leaf-session', 'cycle');
  check(
    t,
    'cycle: notices / valid leaf sends / replies',
    [cyclic, ...(await h.request('leaf').counts())],
    [0, 1, 1]
  );
});

test(
  'a named receipt taken before the worker is known cannot borrow a later placement',
  limit,
  async (t) => {
    const h = await fixture(t);
    const id = 'previously-unknown';
    h.p.target(id, 'worker').tree = undefined;
    h.p.hold((m) => m.method === 'Target.getTargetInfo' && m.params?.targetId === id);
    const early = h.request(id);
    const lookup = await eventually(() => {
      const m = h.p.held.find((v) => v.params?.targetId === id);
      assert.ok(m, 'waiting for first target classification');
      return m;
    });
    h.p.hold(() => false);
    const placed = await h.place(id, h.neighbor, 'proved');
    h.p.release(lookup);
    check(
      t,
      'unknown at arrival: placement; old sends/replies; fresh sends/replies',
      [placed, ...(await early.counts()), ...(await h.request(id).counts())],
      [1, 0, 0, 1, 1]
    );
  }
);

for (const kind of ['description', 'inventory', 'discovery'])
  test('queued ' + kind + ' omits an obsolete dedicated-worker binding', limit, async (t) => {
    const h = await fixture(t);
    assert.equal(await h.place('worker', h.page, 'initial'), 1);
    const method = kind === 'discovery' ? 'Target.targetInfoChanged' : undefined;
    const wait = h.holdPublication(method, (m) =>
      kind === 'inventory'
        ? m.result?.targetInfos?.some((i) => i.targetId === 'worker')
        : (m.params ?? m.result)?.targetInfo?.targetId === 'worker'
    );
    let pending;
    if (method) h.p.emit({ method, params: { targetInfo: h.p.targets.get('worker').info } });
    else
      pending = h.p.request(
        kind === 'inventory' ? 'Target.getTargets' : 'Target.getTargetInfo',
        kind === 'inventory' ? {} : { targetId: 'worker' }
      );
    const publish = await wait();
    await h.retire('page', h.page);
    const renewed = await h.p.attach('page');
    assert.equal(await h.place('worker', renewed, 'restored'), 1);
    const from = h.p.delivered.length;
    publish();
    if (pending) await pending.answer;
    const named = h.p.delivered
      .slice(from)
      .filter(
        (m) =>
          (pending ? m.id === pending.id : m.method === method) &&
          (m.result?.targetInfos?.some((i) => i.targetId === 'worker') ||
            (m.params ?? m.result)?.targetInfo?.targetId === 'worker')
      ).length;
    check(t, 'late ' + kind + ': obsolete publications', [named], [0]);
  });

for (const named of ['pending on the same session', 'already answered'])
  test(
    'named attach evidence ' + named + ' is not an independent first placement',
    limit,
    async (t) => {
      const h = await fixture(t);
      const g = h.guard;
      const notice = {
        method: NOTICE,
        sessionId: h.page,
        params: { sessionId: 'candidate-slot', targetInfo: h.p.targets.get('worker').info },
      };
      const command = { id: 50, method: ATTACH, params: params('worker'), sessionId: h.page };
      if (named === 'already answered') {
        g.learn(notice.params.targetInfo);
        g.workerReceipts.set(command, g.workerAuthority('worker'));
        g.receivedEvidence(
          { id: 50, sessionId: h.page, result: { sessionId: 'candidate-slot' } },
          command
        );
      } else g.wireAttaches.set('model-flight', { command });
      try {
        g.workerNotice(notice);
      } finally {
        g.wireAttaches.delete('model-flight');
      }
      assert.equal(g.noticeOwner(notice, true), false);
      assert.equal(
        g.dedicatedOwners.has('worker'),
        false,
        'no creator edge installed by a named acquisition'
      );
      assert.equal(
        await h.place('worker', h.page, 'independent'),
        1,
        'an independently placed child still qualifies'
      );
    }
  );

for (const type of ['service_worker', 'shared_worker'])
  test('retiring an observer is not an ownership cut for an ordinary ' + type, limit, async (t) => {
    const h = await fixture(t, type);
    const initial = await h.place('worker', h.page, 'first');
    await h.retire('page', h.page);
    check(
      t,
      type + ' placement/sends/replies',
      [initial, ...(await h.request().counts())],
      [1, 1, 1]
    );
  });
