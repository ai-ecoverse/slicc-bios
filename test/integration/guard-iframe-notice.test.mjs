import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardProtected, PROTECTED } from '../../src/seed/guard.js';
import { eventually } from './bios.mjs';
import { plainFrame, protocol } from './guard-ordering-fixture.mjs';

const current = 'https://frame.invalid/inner?n=mover';
const other = 'https://frame.invalid/other';
const attached = 'Target.attachedToTarget';
const changed = 'Target.targetInfoChanged';
const root = (id, loaderId, url, parentId) => ({
  ...plainFrame(id, parentId),
  loaderId,
  url,
  securityOrigin: new URL(url).origin,
});
const wait = (label, check) =>
  eventually(() => {
    const value = check();
    assert.ok(value, label);
    return value;
  });

async function subscribed(t) {
  const arriving = [];
  let actor;
  const p = protocol(t, (raw, own) => {
    actor = guardProtected(raw, own, new Map(), undefined, undefined, { kind: 'device' });
    const receive = raw.onmessage;
    raw.onmessage = (text) => {
      arriving.push(JSON.parse(text));
      return receive(text);
    };
    return actor;
  });
  const publicInput = new Map();
  const deliver = actor.onmessage;
  actor.onmessage = (text) => {
    deliver(text);
    publicInput.set(p.delivered.at(-1), arriving.length);
  };
  p.distinctSessions();
  const subscribe = async (session, filter, expected) => {
    const reply = await p.send(
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter },
      session
    );
    assert.equal(reply.error, undefined);
    assert.deepEqual(
      p.clients().find((m) => m.id === reply.id && m.sessionId === session)?.params.filter,
      expected
    );
  };
  const event = (method, targetId, session) =>
    p.delivered.find(
      (m) =>
        m.method === method && m.params.targetInfo?.targetId === targetId && m.sessionId === session
    );
  await subscribe(undefined, [{ type: 'page', exclude: true }, {}], [{ type: 'tab' }]);
  const tab = p.target('host-tab', 'tab');
  tab.info.url = '';
  const tabSession = p.attached('host-tab');
  await wait('the client received its tab session', () => event(attached, 'host-tab'));
  await subscribe(tabSession, [{}], [{ type: 'page' }, { type: 'iframe' }]);
  const top = p.target(
    'host',
    'page',
    root('host', 'host-loader', 'https://ordinary.invalid/host')
  );
  top.info.browserContextId = 'ordinary-context';
  const parent = p.attached('host', tabSession);
  await wait('the same tab received its host page', () => event(attached, 'host', tabSession));
  await subscribe(parent, [{}], [{ type: 'page' }, { type: 'iframe' }]);
  const child = p.target('child', 'iframe', root('child', 'first', current, 'host'), 'host');
  const neighbor = p.target(
    'neighbor',
    'iframe',
    root('neighbor', 'neighbor-loader', other, 'host'),
    'host'
  );
  for (const target of [child, neighbor])
    Object.assign(target.info, {
      attached: true,
      title: '',
      parentFrameId: 'host',
      browserContextId: 'ordinary-context',
    });
  top.tree.childFrames = [
    { frame: { ...child.tree.frame } },
    { frame: { ...neighbor.tree.frame } },
  ];
  return { p, event, parent, top, child, neighbor, arriving, publicInput };
}

function parentConfirmation(events, guardian, session) {
  assert.ok(guardian, 'the child guardian was consulted');
  const index = events.findIndex((m) => m.id === guardian.id && m.sessionId === guardian.session);
  assert.notEqual(index, -1, 'the guardian returned its conflicting parent frame');
  const reply = events.slice(index + 1).find((m) => m.sessionId === session && m.result?.frameTree);
  return reply?.result.frameTree;
}

const confirmed = ['before placement', 'with root echo', 'with sibling update'];
const guardianDifferences = new Map([
  ['guardian on different loader', { loaderId: 'other-ordinary-loader' }],
  ['guardian on different root', { id: 'other-ordinary-root' }],
  ['guardian on different parent frame', { parentId: 'other-ordinary-parent' }],
  ['parent tree omits disputed child', { parentId: 'other-ordinary-parent' }],
  ['guardian on different ordinary URL', { url: other }],
  ['guardian reply on issued session', {}],
]);
const unconfirmed = [
  ...guardianDifferences.keys(),
  'lookup and guardian without scoped update',
  'changed document',
  'root update alone',
  'later update on a different session',
  'arrival on mismatched parent frame',
  'unscoped identity reply expected',
  'read still blank',
  'recreated target',
  'parent reloaded',
  'different context',
  'different parent frame',
  'commit during watch',
];
for (const timing of [
  'timely',
  ...confirmed,
  'after notice',
  'other target',
  ...unconfirmed,
  'detached before placement',
])
  test('native ordinary iframe attachment metadata: ' + timing, { timeout: 15000 }, async (t) => {
    const { p, parent, event, top, child, neighbor, arriving, publicInput } = await subscribed(t);
    const set = (target, url) => Object.assign(target.info, { url, title: url });
    const change = (target, atRoot = false) =>
      p.emit({
        method: changed,
        sessionId: atRoot ? undefined : parent,
        params: { targetInfo: { ...target.info } },
      });
    set(child, timing === 'timely' ? current : '');
    if (timing === 'arrival on mismatched parent frame')
      child.info.parentFrameId = 'different-root';
    let gate, placement;
    const guardianReads = [];
    p.hold((m) => {
      const nav = p.inner().navs.get('child');
      if (nav?.done && nav.session === m.sessionId && m.method === 'Page.getFrameTree') {
        const frame = { ...child.tree.frame, ...guardianDifferences.get(timing) };
        const scope = timing === 'guardian reply on issued session' ? issued : m.sessionId;
        guardianReads.push({ id: m.id, nav, session: m.sessionId, scope, frame });
        if (guardianDifferences.has(timing)) {
          queueMicrotask(() =>
            p.release(m, { sessionId: scope, result: { frameTree: { frame } } })
          );
          return true;
        }
      }
      if (
        timing === 'commit during watch' &&
        !placement &&
        m.method === 'Page.getFrameTree' &&
        m.sessionId === 'guard-child'
      ) {
        placement = m;
        return true;
      }
      if (gate || m.method !== 'Target.getTargetInfo' || m.params.targetId !== 'child')
        return false;
      gate = m;
      return true;
    });
    const issued = p.attached('child', parent);
    await wait('watch requested the child identity on this route', () => gate);
    assert.equal(event(attached, 'child', parent), undefined);
    if (confirmed.includes(timing) || unconfirmed.includes(timing)) {
      set(child, current);
      if (timing === 'arrival on mismatched parent frame') child.info.parentFrameId = 'host';
      if (timing === 'different context') child.info.browserContextId = 'other-context';
      if (timing === 'different parent frame') child.info.parentFrameId = 'different-root';
      if (timing === 'recreated target')
        p.emit({ method: 'Target.targetCreated', params: { targetInfo: { ...child.info } } });
      if (timing !== 'lookup and guardian without scoped update')
        change(child, timing === 'root update alone');
      if (timing === 'with root echo') change(child, true);
      if (timing === 'later update on a different session')
        p.emit({
          method: changed,
          sessionId: 'client-host-tab',
          params: { targetInfo: { ...child.info } },
        });
      if (timing === 'parent reloaded') {
        top.tree.frame = { ...top.tree.frame, loaderId: 'new-host' };
        p.emit({
          sessionId: parent,
          method: 'Page.frameNavigated',
          params: { frame: top.tree.frame },
        });
      }
    }
    if (timing === 'other target' || timing === 'with sibling update') change(neighbor);
    if (timing === 'changed document') {
      child.tree.frame = root('child', 'second', other, 'host');
      top.tree.childFrames[0] = { frame: { ...child.tree.frame } };
    }
    if (timing === 'detached before placement')
      p.emit({
        method: 'Target.detachedFromTarget',
        sessionId: parent,
        params: { sessionId: issued, targetId: 'child' },
      });
    if (timing === 'parent tree omits disputed child') top.tree.childFrames = [neighbor.tree];
    const raw = { ...child.info, ...(timing === 'read still blank' ? { url: '' } : {}) };
    p.release(gate, {
      result: { targetInfo: raw },
      ...(timing === 'unscoped identity reply expected' ? { sessionId: parent } : {}),
    });
    if (timing === 'commit during watch') {
      await wait('guardian read dispatched after the child session proof', () => placement);
      child.tree.frame = { ...child.tree.frame, loaderId: 'replacement-loader' };
      p.emit({
        method: 'Page.frameNavigated',
        sessionId: issued,
        params: { frame: child.tree.frame },
      });
      p.release(placement);
    }
    if (timing === 'detached before placement') {
      assert.equal((await p.send('Browser.getVersion', {}, parent)).error, undefined);
      assert.equal(p.inner().gone.has(issued) || p.inner().detachedSessions.has(issued), true);
      assert.equal(event(attached, 'child', parent), undefined);
      return;
    }
    if (timing === 'parent tree omits disputed child') {
      await wait('the guard requested detachment of the child missing from its parent’s tree', () =>
        p.sent.find((m) => m.method === 'Target.detachFromTarget' && m.params.sessionId === issued)
      );
      assert.deepEqual(parentConfirmation(arriving, guardianReads.at(-1), parent), top.tree);
      assert.equal(event(attached, 'child', parent), undefined);
      return;
    }
    const notice = await wait('actor received the issued child on its subscribed host', () =>
      event(attached, 'child', parent)
    );
    assert.equal(notice.params.sessionId, issued);
    assert.equal(p.sessions.get(issued), 'child');
    const before = arriving.slice(0, publicInput.get(notice));
    if (timing === 'guardian on different parent frame')
      assert.deepEqual(parentConfirmation(before, guardianReads.at(-1), parent), top.tree);
    assert.ok(before.some((m) => m.id === gate.id && m.result?.targetInfo?.url === raw.url));
    const initialLoader = timing === 'changed document' ? 'second' : 'first';
    assert.ok(
      before.some(
        (m) =>
          m.sessionId === issued &&
          m.result?.frameTree?.frame?.id === 'child' &&
          m.result.frameTree.frame.parentId === 'host' &&
          m.result.frameTree.frame.url === child.tree.frame.url &&
          m.result.frameTree.frame.loaderId === initialLoader
      )
    );
    const witness = guardianReads.at(-1);
    assert.ok(witness, 'verification requested a tree on the ready child guardian');
    assert.notEqual(witness.session, issued);
    assert.equal(witness.nav, p.inner().navs.get('child'));
    assert.equal(witness.session, witness.nav.session);
    assert.equal(p.inner().navSessions.get(witness.session), witness.nav);
    const answer = before.find((m) => m.id === witness.id);
    assert.equal(answer?.sessionId, witness.scope);
    assert.deepEqual(answer.result?.frameTree.frame, witness.frame);
    if (confirmed.includes(timing)) assert.deepEqual(witness.frame, child.tree.frame);
    if (confirmed.includes(timing))
      assert.ok(
        before.some(
          (m) =>
            m.method === changed &&
            m.sessionId === parent &&
            m.params.targetInfo.targetId === 'child' &&
            m.params.targetInfo.url === current
        )
      );
    const ownTree = await p.send('Page.getFrameTree', {}, issued);
    if (timing === 'guardian on different loader') {
      assert.equal(ownTree.result, undefined);
      assert.equal(ownTree.error?.message, PROTECTED);
    } else assert.deepEqual(ownTree.result?.frameTree.frame, child.tree.frame);
    if (timing === 'after notice' || timing === 'lookup and guardian without scoped update') {
      set(child, current);
      change(child);
    }
    if (timing === 'other target')
      await wait('separate sibling update', () => event(changed, 'neighbor', parent));
    if (
      [
        'after notice',
        'lookup and guardian without scoped update',
        'before placement',
        'changed document',
      ].includes(timing)
    ) {
      const update = await wait('separate child update', () => event(changed, 'child', parent));
      assert.equal(update.params.targetInfo.url, current);
      assert.ok(p.delivered.indexOf(update) > p.delivered.indexOf(notice));
    }
    assert.equal(
      p.delivered.filter((m) => m.method === attached && m.params.sessionId === issued).length,
      1
    );
    assert.equal(notice.params.targetInfo.parentId, 'host');
    assert.equal(notice.params.targetInfo.title, timing === 'timely' ? current : '');
    assert.equal(
      notice.params.targetInfo.url,
      timing === 'timely' || confirmed.includes(timing) ? current : '',
      'initial public child URL, not a later update'
    );
  });
