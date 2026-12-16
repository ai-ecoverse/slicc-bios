import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardProtected, PROTECTED } from '../../src/seed/guard.js';
import { flush, plainFrame, protectedOrigin, protocol } from './guard-ordering-fixture.mjs';

const picture = 'Page.captureScreenshot';
const privateChild = 'placement-child',
  issued = 'stock-child';
const ordinary = 'https://frame.invalid/inner';
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAkUlEQVR4nAXBMRIAEAwEwENEYbQpdCpNSjNqevlA/v8PuwDQEDriRFqgg2xgRwFqaBW9plnjqvlUslq8MiCxSeqCKWEJHykm5JKBkdqIfYQ5sEY5g21kHwQoNc1deWpZiqPBNLomYOe2qe8yN68dzobt5DsCl9st/dK8ed14brILvwF4pT3uL89H66Xzor3gDx/7AhXhXIYNOwAAAABJRU5ErkJggg==';

async function attachedPage(t, route, options = {}) {
  const w = protocol(t, (raw, own) =>
    guardProtected(raw, own, new Map(), { kind: route }, undefined, { kind: 'device' })
  );
  w.distinctSessions();
  const root = w.target('page', 'page', { ...plainFrame('page'), loaderId: 'outer-doc' });
  const page = await w.attach('page');
  await w.send('Page.enable', {}, page);
  root.dom = {
    nodeId: 1,
    nodeName: '#document',
    ...(options.reacquire && { documentURL: root.tree.frame.url }),
    children: [
      { nodeName: 'IFRAME', backendNodeId: 17, frameId: 'kid', attributes: ['src', ordinary] },
    ],
  };
  const child = w.target(
    'kid',
    'iframe',
    {
      ...plainFrame('kid', 'page'),
      loaderId: 'inner-doc',
      url: ordinary,
      securityOrigin: new URL(ordinary).origin,
    },
    'page'
  );
  const frame = child.tree.frame;
  const guard = w.inner();
  const outer = guard.navs.get('page').session;
  child.info.parentFrameId = options.parentFrame ?? 'page';
  child.info.url = '';
  w.emit({ method: 'Target.targetCreated', params: { targetInfo: child.info } });
  function attach(sessionId, childSession) {
    w.sessions.set(childSession, 'kid');
    w.emit({
      method: 'Target.attachedToTarget',
      sessionId,
      params: { sessionId: childSession, targetInfo: child.info, waitingForDebugger: false },
    });
  }
  attach(outer, privateChild);
  await flush();
  if (options.reacquire) {
    attach(page, 'earlier');
    w.emit({
      method: 'Target.detachedFromTarget',
      sessionId: page,
      params: { sessionId: 'earlier', targetId: options.wrongDetach ? 'other-child' : 'kid' },
    });
    await flush();
    child.info.url = ordinary;
    w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
    await flush();
  }
  w.hold((m) => m.id >= 2 ** 30 && m.method === 'Page.getFrameTree' && m.sessionId === issued);
  attach(page, issued);
  child.info.url = ordinary;
  w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
  await flush();
  const read = w.held.find((m) => m.sessionId === issued);
  assert.ok(read, 'the actual public-child verification is waiting for its frame tree');
  const revision = guard.revisions.get('kid');
  child.info.title = 'inner';
  w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
  assert.notEqual(guard.revisions.get('kid'), revision);
  w.hold(() => false);
  for (const m of [...w.held]) w.release(m);
  await flush();
  const nav = guard.navs.get('kid');
  assert.ok(nav?.session && ![issued, privateChild].includes(nav.session));
  if (!options.reacquire) {
    w.emit({ method: 'Page.frameNavigated', sessionId: nav.session, params: { frame } });
    await flush();
  }
  assert.ok(
    w.delivered.some(
      (m) =>
        m.method === 'Target.attachedToTarget' &&
        m.sessionId === page &&
        m.params.sessionId === issued
    )
  );
  const start = w.sent.length;
  w.hold((m) => {
    if (m.sessionId !== issued || m.id >= 2 ** 30 || m.method !== 'Runtime.evaluate') return false;
    queueMicrotask(() => w.release(m, { result: { result: { type: 'string', value: 'inner' } } }));
    return true;
  });
  assert.equal(
    (
      await w.send(
        'Runtime.evaluate',
        { expression: 'document.querySelector("#inner").textContent', returnByValue: true },
        issued
      )
    ).result?.result?.value,
    'inner'
  );
  assert.ok(
    w.clients(start).some((m) => m.sessionId === issued && m.method === 'Runtime.evaluate')
  );
  w.hold(() => false);
  const peers = [...guard.aggregateByChild.get('kid')];
  assert.equal(peers.length, options.reacquire ? 3 : 2);
  if (options.reacquire) {
    assert.ok(peers.find((e) => e.session === 'earlier' && e.required && e.retired));
    assert.ok(!guard.proofCommits.get('kid') && peers.every((e) => !e.placed));
    assert.equal(peers.find((e) => e.session === issued)?.required, route === 'extension');
  } else assert.ok(peers.every((e) => e.required && !e.retired));
  assert.ok(peers.find((e) => e.outer === page && e.session === issued)?.parent?.published);
  assert.ok(peers.find((e) => e.outer === outer && e.session === privateChild));
  child.info.title = 'filled after reading';
  w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
  await flush();
  return { w, child, nav, page, guard };
}

for (const route of ['devtools', 'extension'])
  test('the parent captures the ordinary document seen on both child sessions on ' + route, {
    timeout: 8000,
  }, async (t) => {
    const { w, page, guard, child } = await attachedPage(t, route);
    const start = w.sent.length;
    const answer = await w.send(picture, {}, page);
    assert.deepEqual(answer.result, { data: 'c3ludGhldGlj' });
    assert.equal(
      w
        .clients(start)
        .filter((m) => m.id === answer.id && m.sessionId === page && m.method === picture).length,
      1
    );
    const peers = [...guard.aggregateByChild.get('kid')];
    assert.ok(peers.every((e) => e.placed && guard.currentAggregate(e)));
    for (const id of [guard.navs.get('kid').session, privateChild, issued])
      assert.ok(
        w.sent
          .slice(start)
          .some((m) => m.id >= 2 ** 30 && m.method === 'Page.getFrameTree' && m.sessionId === id)
      );
    const proof = peers.map((e) => e.placed);
    child.info.title = 'another benign title';
    w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
    await flush();
    assert.ok(
      peers.every((e, i) => e.placed === proof[i] && guard.currentAggregate(e)),
      'title is not a new document'
    );
  });

for (const [route, outcome] of [
  ['extension', 'ordinary'],
  ['devtools', 'ordinary'],
  ['devtools', 'ordinary parent title'],
  ['extension', 'ordinary parent title'],
  ['devtools', 'parent metadata changed'],
  ['extension', 'parent title on another recipient'],
  ['extension', 'parent title then owner lost'],
  ['devtools', 'protected tree'],
  ['devtools', 'owner gone'],
  ['extension', 'another physical owner'],
  ['extension', 'changed document'],
  ['devtools', 'missing reply'],
  ['devtools', 'unmatched detach'],
  ['devtools', 'held child at reply'],
  ['devtools', 'owner absent before'],
  ['extension', 'malformed snapshot'],
  ['extension', 'different physical owner at reply'],
  ['devtools', 'different child in parent tree'],
  ['devtools', 'nested embed'],
  ['devtools', 'oversized owner snapshot'],
  ['extension', 'ordinary with guardian commit'],
])
  test(`a parent screenshot verifies its single still-attached child after a session detach: ${route} ${outcome}`, {
    timeout: 8000,
  }, async (t) => {
    const { w, page, child, nav, guard } = await attachedPage(t, route, {
      reacquire: true,
      wrongDetach: outcome === 'unmatched detach',
    });
    const root = w.targets.get('page');
    const parentUpdate = [
      'ordinary parent title',
      'parent metadata changed',
      'parent title on another recipient',
      'parent title then owner lost',
    ].includes(outcome);
    if (parentUpdate) {
      root.info = { ...root.info, title: 'original parent title' };
      w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: root.info } });
      await flush();
      assert.equal(guard.targets.get(root.info.targetId).info.title, root.info.title);
    }
    if (outcome === 'ordinary with guardian commit') {
      w.emit({
        method: 'Page.frameNavigated',
        sessionId: nav.session,
        params: { frame: child.tree.frame },
      });
      await flush();
      assert.equal(guard.proofCommits.get('kid')?.guardian, nav);
    }
    const mark = w.sent.length;
    const positive = outcome.startsWith('ordinary');
    const needed = guard.proofNeeded.has('kid');
    let shot;
    w.hold((m) => {
      if (m.method === 'DOM.getFrameOwner') {
        const backendNodeId = shot && outcome === 'different physical owner at reply' ? 18 : 17;
        queueMicrotask(() => w.release(m, { result: { backendNodeId } }));
        return true;
      }
      if (m.method === picture && m.id < 2 ** 30) {
        shot = m;
        return true;
      }
      if (m.method === 'DOMSnapshot.captureSnapshot' && outcome === 'malformed snapshot') {
        queueMicrotask(() => w.release(m, { result: { documents: [{}] } }));
        return true;
      }
      if (m.method !== 'Page.getFrameTree' || m.sessionId !== privateChild) return false;
      if (outcome === 'missing reply') return true;
      if (outcome !== 'protected tree') return false;
      queueMicrotask(() =>
        w.release(m, {
          result: {
            frameTree: { frame: { ...child.tree.frame, securityOrigin: protectedOrigin } },
          },
        })
      );
      return true;
    });
    if (outcome === 'another physical owner')
      root.dom.children.push({ ...root.dom.children[0], backendNodeId: 18 });
    if (outcome === 'owner absent before') root.dom.children = [];
    if (outcome === 'oversized owner snapshot')
      root.dom.children.push(...Array.from({ length: 10000 }, () => ({ nodeName: 'DIV' })));
    if (outcome === 'different child in parent tree')
      root.tree.childFrames = [{ frame: { ...child.tree.frame, id: 'other-child' } }];
    if (outcome === 'nested embed')
      child.dom = {
        documentURL: ordinary,
        nodeName: '#document',
        children: [{ nodeName: 'embed' }],
      };
    const cmd = w.request(picture, { format: 'png' }, page);
    await flush();
    if (
      positive ||
      [
        'owner gone',
        'changed document',
        'held child at reply',
        'different physical owner at reply',
        'parent metadata changed',
        'parent title on another recipient',
        'parent title then owner lost',
      ].includes(outcome)
    ) {
      assert.ok(
        shot && shot.id === cmd.id,
        'current owner and three live child trees precede dispatch'
      );
      if (parentUpdate) {
        root.info = {
          ...root.info,
          title: 'updated parent title',
          ...(outcome === 'parent metadata changed' && { attached: !root.info.attached }),
        };
        w.emit({
          method: 'Target.targetInfoChanged',
          ...(outcome === 'parent title on another recipient' && { sessionId: page }),
          params: { targetInfo: root.info },
        });
        await flush();
      }
      if (outcome === 'owner gone' || outcome === 'parent title then owner lost')
        root.dom.children = [];
      if (outcome === 'held child at reply') {
        const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          value: { getItem: (key) => (key === 'slicc-os.held-targets' ? '["kid"]' : null) },
        });
        t.after(() => {
          if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
          else delete globalThis.localStorage;
        });
      }
      if (outcome === 'changed document') {
        child.tree.frame = { ...child.tree.frame, loaderId: 'changed' };
        w.emit({
          method: 'Page.frameNavigated',
          sessionId: nav.session,
          params: { frame: child.tree.frame },
        });
      }
      w.release(shot, { result: { data: png } });
    } else assert.ok(!shot);
    const answer = await cmd.answer;
    if (positive) {
      assert.ok(answer.result?.data === png, 'client received exactly the synthetic backend PNG');
      const before = w.sent.slice(mark, w.sent.indexOf(shot)),
        after = w.sent.slice(w.sent.indexOf(shot) + 1);
      for (const receipts of [before, after]) {
        for (const sid of [issued, privateChild, nav.session])
          assert.equal(
            receipts.filter((m) => m.method === 'Page.getFrameTree' && m.sessionId === sid).length,
            1
          );
        assert.ok(receipts.some((m) => m.method === 'DOM.getFrameOwner'));
      }
      assert.equal(
        guard.proofNeeded.has('kid'),
        needed,
        'capture did not resolve the general child proof'
      );
      assert.equal((await w.send('Page.startScreencast', {}, page)).error?.message, PROTECTED);
    } else {
      assert.equal(answer.error?.message, PROTECTED);
      assert.ok(!answer.result, 'no image delivered');
    }
    assert.ok(
      [...guard.aggregateByChild.get('kid')].every((e) => !e.placed),
      'no durable placement for a later cast or capture'
    );
    w.hold(() => false);
    for (const m of [...w.held]) w.release(m);
    await flush();
    assert.equal(w.clients(mark).filter((m) => m.id === cmd.id).length, shot ? 1 : 0);
    assert.equal(w.delivered.filter((m) => m.id === cmd.id && m.sessionId === page).length, 1);
  });

for (const [phase, change] of [
  ['proof', 'other tab'],
  ['reply', 'other tab'],
  ['proof', 'own child'],
  ['reply', 'own parent'],
  ['reply', 'unknown target'],
  ['reply', 'extra physical owner'],
  ['reply', 'unattributed then other tab'],
])
  test(`an attached screenshot keeps its own document across an ordinary commit: ${phase}, ${change}`, {
    timeout: 5000,
  }, async (t) => {
    const route = phase === 'proof' ? 'extension' : 'devtools';
    const { w, page } = await attachedPage(t, route, { reacquire: true });
    const root = w.targets.get('page');
    const sibling = w.target('sibling', 'page', {
      ...plainFrame('sibling'),
      loaderId: 'sibling-doc',
    });
    const other = await w.attach('sibling');
    const mark = w.sent.length;
    const pause = phase === 'proof' ? 'DOM.getFrameOwner' : picture;
    w.hold((m) => {
      if (m.method === pause) return true;
      if (m.method !== 'DOM.getFrameOwner') return false;
      queueMicrotask(() => w.release(m, { result: { backendNodeId: 17 } }));
      return true;
    });
    const shot = w.request(picture, { format: 'png' }, page);
    await flush();
    const pending = w.held.find((m) => m.method === pause);
    assert.ok(pending, `the original ${phase} is outstanding`);
    const count = () =>
      w.clients(mark).filter((m) => m.id === shot.id && m.sessionId === page).length;
    assert.equal(count(), phase === 'proof' ? 0 : 1);
    if (change === 'unattributed then other tab') {
      w.emit({
        method: 'Page.frameNavigated',
        sessionId: 'unknown',
        params: { frame: { ...plainFrame('unplaced'), loaderId: 'unplaced-doc' } },
      });
      await flush();
    }
    const [sessionId, frame] =
      change === 'own child'
        ? [issued, w.targets.get('kid').tree.frame]
        : change === 'own parent'
          ? [page, root.tree.frame]
          : change === 'unknown target'
            ? ['unknown', { ...plainFrame('unplaced'), loaderId: 'unplaced-doc' }]
            : [other, { ...sibling.tree.frame, loaderId: 'sibling-next' }];
    if (sessionId === other) sibling.tree.frame = frame;
    w.emit({ method: 'Page.frameNavigated', sessionId, params: { frame } });
    await flush();
    if (change === 'extra physical owner')
      root.dom.children.push({ ...root.dom.children[0], backendNodeId: 18 });
    w.hold((m) => {
      if (m.method !== picture && m.method !== 'DOM.getFrameOwner') return false;
      queueMicrotask(() =>
        w.release(m, { result: m.method === picture ? { data: png } : { backendNodeId: 17 } })
      );
      return true;
    });
    w.release(pending, { result: phase === 'proof' ? { backendNodeId: 17 } : { data: png } });
    const answer = await shot.answer;
    if (change === 'other tab') {
      assert.ok(
        answer.result?.data === png,
        'the caller gets the original backend PNG, not a retry or an error'
      );
      assert.equal(count(), 1);
      const receipts = w.sent.slice(mark),
        dispatch = receipts.findIndex((m) => m.id === shot.id);
      for (const side of [receipts.slice(0, dispatch), receipts.slice(dispatch + 1)]) {
        assert.equal(side.filter((m) => m.method === 'DOM.getFrameOwner').length, 1);
        for (const sid of [page, issued])
          assert.equal(
            side.filter((m) => m.method === 'DOMSnapshot.captureSnapshot' && m.sessionId === sid)
              .length,
            1
          );
      }
    } else {
      assert.equal(answer.error?.message, PROTECTED);
      assert.equal(answer.result, undefined);
      assert.equal(count(), phase === 'proof' ? 0 : 1);
    }
  });

for (const [phase, change] of [
  ['proof', 'worker ends'],
  ['reply', 'worker ends'],
  ['reply', 'iframe ends'],
  ['reply', 'page ends'],
  ['reply', 'unknown target ends'],
  ['reply', 'unattributed then worker ends'],
  ['reply', 'worker ends then other tab'],
  ['proof', 'two workers end'],
  ['reply', 'two workers end'],
  ['reply', 'worker ends, unattributed, worker ends'],
])
  test(`an attached screenshot keeps its own document when an unrelated target ends: ${phase}, ${change}`, {
    timeout: 5000,
  }, async (t) => {
    const route = phase === 'proof' ? 'extension' : 'devtools';
    const { w, page } = await attachedPage(t, route, { reacquire: true });
    const sibling = w.target('sibling', 'page', {
      ...plainFrame('sibling'),
      loaderId: 'sibling-doc',
    });
    const other = await w.attach('sibling');
    const type = { 'iframe ends': 'iframe', 'page ends': 'page' }[change] ?? 'worker';
    const ends =
      change === 'unknown target ends'
        ? ['unannounced']
        : change.startsWith('two') || change.includes(', ')
          ? ['ended', 'ended-next']
          : ['ended'];
    for (const id of ends) {
      if (id === 'unannounced') continue;
      const { info } = w.target(
        id,
        type,
        plainFrame(id, type === 'iframe' ? 'sibling' : undefined)
      );
      w.emit({
        method: 'Target.targetCreated',
        params: { targetInfo: { ...info, attached: false } },
      });
    }
    await flush();
    const unattributed = async () => {
      w.emit({
        method: 'Page.frameNavigated',
        sessionId: 'unknown',
        params: { frame: { ...plainFrame('unplaced'), loaderId: 'unplaced-doc' } },
      });
      await flush();
    };
    const mark = w.sent.length;
    const pause = phase === 'proof' ? 'DOM.getFrameOwner' : picture;
    w.hold((m) => {
      if (m.method === pause) return true;
      if (m.method !== 'DOM.getFrameOwner') return false;
      queueMicrotask(() => w.release(m, { result: { backendNodeId: 17 } }));
      return true;
    });
    const shot = w.request(picture, { format: 'png' }, page);
    await flush();
    const pending = w.held.find((m) => m.method === pause);
    assert.ok(pending, `the original ${phase} is outstanding`);
    const count = () =>
      w.clients(mark).filter((m) => m.id === shot.id && m.sessionId === page).length;
    assert.equal(count(), phase === 'proof' ? 0 : 1);
    if (change === 'unattributed then worker ends') await unattributed();
    for (const [i, targetId] of ends.entries()) {
      if (i && change.includes(', ')) await unattributed();
      w.emit({ method: 'Target.targetDestroyed', params: { targetId } });
      await flush();
    }
    if (change === 'worker ends then other tab') {
      const frame = { ...sibling.tree.frame, loaderId: 'sibling-next' };
      sibling.tree.frame = frame;
      w.emit({ method: 'Page.frameNavigated', sessionId: other, params: { frame } });
      await flush();
    }
    w.hold((m) => {
      if (m.method !== picture && m.method !== 'DOM.getFrameOwner') return false;
      queueMicrotask(() =>
        w.release(m, { result: m.method === picture ? { data: png } : { backendNodeId: 17 } })
      );
      return true;
    });
    w.release(pending, { result: phase === 'proof' ? { backendNodeId: 17 } : { data: png } });
    const answer = await shot.answer;
    if (change !== 'worker ends' && change !== 'two workers end') {
      assert.equal(answer.error?.message, PROTECTED);
      assert.equal(answer.result, undefined);
      return assert.equal(count(), phase === 'proof' ? 0 : 1);
    }
    assert.ok(
      answer.result?.data === png,
      'the caller gets the original backend PNG, not a retry or an error'
    );
    assert.equal(count(), 1);
    const receipts = w.sent.slice(mark),
      dispatch = receipts.findIndex((m) => m.id === shot.id);
    for (const side of [receipts.slice(0, dispatch), receipts.slice(dispatch + 1)]) {
      assert.equal(side.filter((m) => m.method === 'DOM.getFrameOwner').length, 1);
      for (const sid of [page, issued])
        assert.equal(
          side.filter((m) => m.method === 'DOMSnapshot.captureSnapshot' && m.sessionId === sid)
            .length,
          1
        );
    }
  });

for (const change of [
  'loader',
  'URL',
  'origin',
  'protected',
  'second document',
  'wrong recipient',
  'enable acknowledgement',
  'changed parent during read',
  'parent receipt',
  'child ancestry',
  'wrong child identity',
  'detached private',
])
  test('refuses a composite with an unmatched child document: ' + change, {
    timeout: 8000,
  }, async (t) => {
    const { w, page, child, guard } = await attachedPage(t, 'devtools');
    const mark = w.sent.length;
    if (change === 'second document') {
      const other = w.target(
        'other-child',
        'iframe',
        { ...plainFrame('other-child', 'page'), loaderId: 'second' },
        'page'
      );
      other.info.url = '';
      w.sessions.set('other-placement', 'other-child');
      w.emit({
        method: 'Target.attachedToTarget',
        sessionId: guard.navs.get('page').session,
        params: { sessionId: 'other-placement', targetInfo: other.info },
      });
      await flush();
    } else {
      const parent = change === 'parent receipt',
        info = parent || change === 'child ancestry' || change === 'wrong child identity';
      const predicate = info
        ? (m) =>
            m.method === 'Target.getTargetInfo' && m.params.targetId === (parent ? 'page' : 'kid')
        : (m) =>
            m.method ===
              (change === 'enable acknowledgement' ? 'Page.enable' : 'Page.getFrameTree') &&
            m.sessionId === privateChild;
      w.hold((m) => m.id >= 2 ** 30 && predicate(m));
      const command = w.request(picture, {}, page);
      await flush();
      const held = w.held.filter(predicate);
      assert.equal(held.length, 1, 'exactly one awaited proof; no caller send');
      w.hold(() => false);
      if (info)
        w.release(held[0], {
          result: {
            targetInfo: parent
              ? { ...w.targets.get('page').info, url: 'https://other.invalid' }
              : change === 'wrong child identity'
                ? { ...child.info, targetId: 'other-child' }
                : { ...child.info, parentFrameId: 'different' },
          },
        });
      else if (change === 'enable acknowledgement')
        w.release(held[0], { result: { unexpected: 1 } });
      else {
        const frame = { ...child.tree.frame };
        if (change === 'changed parent during read') {
          const root = w.targets.get('page');
          root.tree.frame = { ...root.tree.frame, loaderId: 'changed-parent' };
          w.emit({
            method: 'Page.frameNavigated',
            sessionId: guard.navs.get('page').session,
            params: { frame: root.tree.frame },
          });
        }
        if (change === 'loader') frame.loaderId = 'other-loader';
        if (change === 'URL') frame.url = ordinary + '?new';
        if (change === 'origin') frame.securityOrigin = 'https://other.invalid';
        if (change === 'protected') {
          frame.url = protectedOrigin;
          frame.securityOrigin = protectedOrigin;
        }
        if (change === 'detached private')
          w.emit({
            method: 'Target.detachedFromTarget',
            sessionId: guard.navs.get('page').session,
            params: { sessionId: privateChild, targetId: 'kid' },
          });
        w.release(held[0], {
          ...(change === 'wrong recipient' && { sessionId: issued }),
          result: { frameTree: { frame } },
        });
      }
      assert.equal((await command.answer).error?.message, PROTECTED);
    }
    if (change === 'second document')
      assert.equal((await w.send(picture, {}, page)).error?.message, PROTECTED);
    assert.deepEqual(
      w.clients(mark).filter((m) => m.method === picture),
      []
    );
  });

for (const mismatch of ['other caller', 'private session reused', 'wrong parent frame'])
  test('each shared-document acquisition keeps its own placement: ' + mismatch, {
    timeout: 8000,
  }, async (t) => {
    const { w, page, guard } = await attachedPage(
      t,
      'devtools',
      mismatch === 'wrong parent frame' ? { parentFrame: 'absent-frame' } : {}
    );
    let caller = page;
    if (mismatch === 'other caller') caller = await w.attach('page');
    if (mismatch === 'private session reused') {
      const other = w.target('other');
      w.sessions.set(privateChild, other.info.targetId);
      w.emit({
        method: 'Target.attachedToTarget',
        params: { sessionId: privateChild, targetInfo: other.info },
      });
      await flush();
      assert.ok(guard.sessions.has(privateChild));
    }
    const mark = w.sent.length,
      answer = await w.send(picture, {}, caller);
    assert.equal(answer.error?.message, PROTECTED);
    assert.deepEqual(
      w.clients(mark).filter((m) => m.method === picture),
      []
    );
  });

test('an owner can be lost after the last real tree reply but before installing shared placement', {
  timeout: 8000,
}, async (t) => {
  const { w, page, guard } = await attachedPage(t, 'devtools');
  const prove = guard.proveSharedDocument.bind(guard);
  let checked = false;
  t.mock.method(guard, 'proveSharedDocument', async (...args) => {
    const result = await prove(...args);
    assert.equal(result, true);
    checked = true;
    w.emit({
      method: 'Target.detachedFromTarget',
      sessionId: page,
      params: { sessionId: issued, targetId: 'kid' },
    });
    return result;
  });
  const mark = w.sent.length,
    answer = await w.send(picture, {}, page);
  assert.ok(checked);
  assert.equal(answer.error?.message, PROTECTED);
  assert.deepEqual(
    w.clients(mark).filter((m) => m.method === picture),
    []
  );
  assert.ok(![...guard.aggregateByChild.get('kid')].some((e) => e.placed?.shared));
});

test('the same placement session reassigned under another guardian cannot prove the old child document', {
  timeout: 8000,
}, async (t) => {
  const { w, page, guard } = await attachedPage(t, 'devtools');
  const root = w.target('other-page', 'page', {
    ...plainFrame('other-root'),
    loaderId: 'other-parent-doc',
  });
  const caller = await w.attach(root.info.targetId);
  assert.ok(caller);
  const other = w.target(
    'other-kid',
    'iframe',
    { ...plainFrame('other-kid', 'other-root'), loaderId: 'other-doc' },
    root.info.targetId
  );
  const pin = guard.sharedDocumentPin([...guard.aggregateByChild.get('kid')][0], page);
  assert.ok(pin);
  const before = guard.navs.get(root.info.targetId).session;
  w.sessions.set(privateChild, other.info.targetId);
  w.emit({
    method: 'Target.attachedToTarget',
    sessionId: before,
    params: { sessionId: privateChild, targetInfo: other.info, waitingForDebugger: false },
  });
  assert.equal(guard.placements.get(privateChild), other.info.targetId);
  assert.equal(guard.sharedDocumentCurrent(pin), false);
  await flush();
  const mark = w.sent.length;
  assert.equal((await w.send(picture, {}, page)).error?.message, PROTECTED);
  assert.deepEqual(
    w.clients(mark).filter((m) => m.method === picture),
    []
  );
});

test('a different origin on the same loader invalidates a shared running cast', {
  timeout: 8000,
}, async (t) => {
  const { w, page, child, guard, nav } = await attachedPage(t, 'devtools');
  const start = await w.send('Page.startScreencast', {}, page);
  assert.deepEqual(start.result, {});
  const frame = { ...child.tree.frame, securityOrigin: 'https://different.invalid' };
  child.tree.frame = frame;
  await guard.call('Page.getFrameTree', {}, nav.session);
  await flush();
  assert.ok(!guard.casts.has(page));
  const mark = w.sent.length;
  w.emit({
    method: 'Page.screencastFrame',
    sessionId: page,
    params: { sessionId: 1, metadata: { timestamp: 17 }, data: 'c3ludGhldGlj' },
  });
  await flush();
  assert.ok(
    !w.delivered.some(
      (m) => m.method === 'Page.screencastFrame' && m.params?.metadata?.timestamp === 17
    )
  );
  const answer = await w.send(picture, {}, page);
  assert.equal(answer.error?.message, PROTECTED);
  assert.deepEqual(
    w.clients(mark).filter((m) => m.method === picture),
    []
  );
});

for (const event of [
  'refresh',
  'changed loader',
  'protected child',
  'wrong session',
  'still missing',
  'retired',
  'new descendant',
  'no reply',
])
  test('a dispatched parent picture checks a child loader gap before delivery: ' + event, {
    timeout: 8000,
  }, async (t) => {
    const { w, page, child, guard, nav } = await attachedPage(t, 'devtools');
    w.hold((m) => m.id < 2 ** 30 && m.method === picture);
    const command = w.request(picture, {}, page);
    await flush();
    const sent = w.held.find((m) => m.id === command.id);
    assert.ok(sent, 'caller dispatched once');
    const mark = w.sent.length;
    w.hold(
      (m) => m.id >= 2 ** 30 && m.method === 'Page.getFrameTree' && m.sessionId === nav.session
    );
    const refresh = guard.call('Page.getFrameTree', {}, nav.session);
    const pending = w.held.find((m) => m !== sent);
    assert.ok(pending);
    const partial = { ...child.tree.frame };
    delete partial.loaderId;
    w.release(pending, { result: { frameTree: { frame: partial } } });
    await refresh;
    await flush();
    assert.equal(
      guard.scopes.get('kid').loader,
      undefined,
      'the loader is absent on the actual scope refresh'
    );
    w.release(sent, { result: { data: 'pending-image' } });
    await flush();
    const reads = w.held.filter(
      (m) => m.method === 'Page.getFrameTree' && m.sessionId === nav.session
    );
    assert.equal(reads.length, 1, 'one bounded confirmation on the original guardian');
    assert.ok(
      !w.delivered.some((m) => m.id === command.id),
      'nothing published before the confirmation'
    );
    if (event === 'retired')
      w.emit({
        method: 'Target.detachedFromTarget',
        sessionId: page,
        params: { sessionId: issued, targetId: 'kid' },
      });
    w.hold(() => false);
    const frame = { ...child.tree.frame };
    if (event === 'changed loader') frame.loaderId = 'new-doc';
    if (event === 'protected child') frame.securityOrigin = protectedOrigin;
    if (event === 'still missing') delete frame.loaderId;
    const tree = { frame };
    if (event === 'new descendant')
      tree.childFrames = [{ frame: { ...frame, id: 'later', parentId: frame.id } }];
    if (event !== 'no reply')
      w.release(reads[0], {
        ...(event === 'wrong session' && { sessionId: issued }),
        result: { frameTree: tree },
      });
    const answer = await command.answer;
    if (event === 'no reply') {
      w.release(reads[0], { result: { frameTree: tree } });
      await flush();
    }
    if (event === 'refresh') assert.deepEqual(answer.result, { data: 'pending-image' });
    else {
      assert.equal(answer.error?.message, PROTECTED);
      assert.equal(answer.result, undefined);
    }
    assert.equal(w.clients(mark).filter((m) => m.method === picture).length, 0, 'no resend');
  });

for (const phase of [
  'same location',
  'scope refresh',
  'refresh deadline',
  'new refresh',
  'throwing transport',
  'change at delivery',
  'second gap',
  'protected after dispatch',
  'replaced parent',
])
  test('a pending picture retains only its original document: ' + phase, {
    timeout: 8000,
  }, async (t) => {
    const { w, page, guard, child, nav } = await attachedPage(t, 'extension');
    w.hold((m) => m.id < 2 ** 30 && m.method === picture);
    const command = w.request(picture, {}, page);
    await flush();
    const sent = w.held.find((m) => m.id === command.id);
    assert.ok(sent);
    if (phase === 'protected after dispatch') {
      child.tree.frame = { ...child.tree.frame, securityOrigin: protectedOrigin };
      w.emit({
        method: 'Page.frameNavigated',
        sessionId: nav.session,
        params: { frame: child.tree.frame },
      });
    } else if (phase === 'replaced parent') {
      const root = w.targets.get('page');
      root.tree.frame = { ...root.tree.frame, loaderId: 'different-parent' };
      w.emit({
        method: 'Page.frameNavigated',
        sessionId: guard.navs.get('page').session,
        params: { frame: root.tree.frame },
      });
    } else if (phase === 'change at delivery') {
      const deliver = guard.deliver.bind(guard);
      t.mock.method(guard, 'deliver', (m, ...rest) => {
        if (m.id === sent.id && m.result)
          w.emit({
            method: 'Page.frameStartedLoading',
            sessionId: nav.session,
            params: { frameId: 'kid' },
          });
        return deliver(m, ...rest);
      });
    } else if (phase === 'scope refresh' || phase === 'refresh deadline') {
      w.hold((m) => m.method === 'Page.getFrameTree' && m.sessionId === nav.session);
      const refresh = guard.place('kid', nav.session);
      await flush();
      const tree = w.held.find((m) => m.method === 'Page.getFrameTree');
      assert.ok(tree);
      w.release(sent, { result: { data: 'pending-image' } });
      await flush();
      assert.ok(!w.delivered.some((m) => m.id === command.id));
      if (phase === 'refresh deadline')
        assert.equal((await command.answer).error?.message, PROTECTED);
      w.hold(() => false);
      w.release(tree);
      await refresh;
    } else {
      w.hold((m) => m.method === 'Page.getFrameTree' && m.sessionId === nav.session);
      w.emit({
        method: 'Page.navigatedWithinDocument',
        sessionId: nav.session,
        params: { frameId: 'kid', url: child.tree.frame.url },
      });
      await flush();
      assert.ok(!guard.proofCommits.has('kid'));
      const read = w.held.find((m) => m.method === 'Page.getFrameTree');
      assert.ok(read, 'a missing commit is independently checked');
      if (phase === 'new refresh') {
        const next = guard.place('kid', nav.session);
        await flush();
        w.hold(() => false);
        for (const m of [...w.held].filter((m) => m !== sent)) w.release(m);
        await next;
      } else {
        w.hold((m) => {
          if (
            phase === 'throwing transport' &&
            m.method === 'Page.enable' &&
            m.sessionId === privateChild
          )
            throw new Error('closed fixture transport');
          return false;
        });
        w.release(read);
        await flush();
      }
      if (phase === 'second gap') {
        const frame = { ...child.tree.frame };
        delete frame.loaderId;
        w.hold((m) => m.method === 'Page.getFrameTree' && m.sessionId === nav.session);
        const another = guard.call('Page.getFrameTree', {}, nav.session);
        w.release(
          w.held.find((m) => m.method === 'Page.getFrameTree'),
          { result: { frameTree: { frame } } }
        );
        await another;
      }
    }
    if (w.held.includes(sent)) {
      w.hold(() => false);
      w.release(sent, { result: { data: 'pending-image' } });
    }
    const answer = await command.answer;
    if (['same location', 'scope refresh'].includes(phase))
      assert.deepEqual(answer.result, { data: 'pending-image' });
    else {
      assert.equal(answer.error?.message, PROTECTED);
      assert.equal(answer.result, undefined);
    }
    assert.equal(w.delivered.filter((m) => m.id === command.id).length, 1);
    assert.equal(w.clients().filter((m) => m.id === command.id).length, 1);
  });

test('a replaced document cannot deliver the old picture; the next request verifies all child sessions once', {
  timeout: 8000,
}, async (t) => {
  const { w, page, child, guard, nav } = await attachedPage(t, 'devtools');
  assert.ok((await w.send(picture, {}, page)).result?.data);
  const mark = w.sent.length;
  w.hold((m) => m.id < 2 ** 30 && m.method === picture);
  const old = w.request(picture, {}, page);
  await flush();
  const sent = w.held.find((m) => m.id === old.id);
  assert.ok(sent);
  child.tree.frame = { ...child.tree.frame, loaderId: 'replacement', url: ordinary + '?new' };
  child.info.url = child.tree.frame.url;
  w.emit({ method: 'Target.targetInfoChanged', params: { targetInfo: child.info } });
  w.emit({
    method: 'Page.frameNavigated',
    sessionId: nav.session,
    params: { frame: child.tree.frame },
  });
  w.hold(() => false);
  w.release(sent, { result: { data: 'previous' } });
  await flush();
  assert.ok((await old.answer).error);
  const next = w.sent.length;
  const reply = await w.send(picture, {}, page);
  assert.deepEqual(reply.result, { data: 'c3ludGhldGlj' });
  assert.equal(w.clients(mark).filter((m) => m.method === picture).length, 2);
  for (const id of [guard.navs.get('kid').session, privateChild, issued])
    assert.equal(
      w.sent
        .slice(next)
        .filter((m) => m.id >= 2 ** 30 && m.method === 'Page.getFrameTree' && m.sessionId === id)
        .length,
      1,
      'one verification on ' + id
    );
});
