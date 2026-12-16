import assert from 'node:assert/strict';
import test from 'node:test';
import { hold, isHeld } from '../../src/seed/held.js';
import { plainFrame, protocol } from './guard-ordering-fixture.mjs';

const { guardProtected } = await import(process.env.GUARD_SOURCE ?? '../../src/seed/guard.js');

const route = { kind: 'link', version: '1.94.5' };
const CROSS = 'https://cross.invalid/inner';
const GONE = { error: { code: -32000, message: 'No session with given id' } };
const NAV_MS = 10000;

const settle = async (rounds = 200) => {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const iframe = (p, id) =>
  p.target(
    id,
    'iframe',
    {
      id,
      parentId: 'root',
      loaderId: `${id}-loader`,
      url: CROSS,
      securityOrigin: new URL(CROSS).origin,
    },
    'root'
  );

async function removed(t, frames = ['child']) {
  const p = protocol(t, (raw, own) => guardProtected(raw, own, undefined, route));
  p.distinctSessions();
  p.target('root', 'page', { ...plainFrame('root'), loaderId: 'root-loader' });
  for (const id of frames) iframe(p, id);
  const root = await p.attach('root');
  const clients = {};
  const guardians = {};
  for (const id of frames) {
    const attached = await p.send('Target.attachToTarget', { targetId: id, flatten: true });
    assert.equal(attached.error, undefined, `the ordinary cross-site ${id} attaches`);
    clients[id] = attached.result.sessionId;
    await settle();
    guardians[id] = [...p.sessions].find(
      ([session, target]) => target === id && session.startsWith('guard-')
    )?.[0];
    assert.ok(guardians[id], `the guard holds a private session on ${id}`);
  }
  const [primary] = frames;
  const guardian = guardians[primary];
  const detaching = (session) => (m) =>
    m.method === 'Target.detachFromTarget' && m.id >= 2 ** 30 && m.params?.sessionId === session;
  const detach = detaching(guardian);
  p.hold((m) => frames.some((id) => detaching(guardians[id])(m)));
  return {
    p,
    root,
    guardian,
    guardians,
    client: clients[primary],
    detach,
    remove(reason = 'remove', frameId = primary) {
      for (const sessionId of [root, ...p.sessions.keys()].filter(
        (s, i, all) => all.indexOf(s) === i && p.sessions.get(s) === 'root'
      ))
        p.emit({ sessionId, method: 'Page.frameDetached', params: { frameId, reason } });
    },
    retire(sessionId, on) {
      p.emit({
        ...(on ? { sessionId: on } : {}),
        method: 'Target.detachedFromTarget',
        params: { sessionId, targetId: primary },
      });
    },
    async pending(match = detach) {
      for (let i = 0; i < 20 && !p.held.some(match); i += 1) await settle(50);
      assert.ok(p.held.some(match), `the guard sent its private detach (${p.held.length} held)`);
      return p.held.find(match);
    },
    open: () => p.inner().disconnected !== true,
  };
}

test('link: a private child detach that fails after the exact session retired keeps the connection', {
  timeout: 15000,
}, async (t) => {
  const r = await removed(t);
  r.remove();
  const pending = await r.pending();
  r.retire(r.guardian);
  r.retire(r.client, r.root);
  await settle();
  r.p.release(pending, GONE);
  await settle();
  assert.ok(r.open(), 'the exact retirement answers the failed private detach');
  const read = await r.p.send('Runtime.evaluate', { expression: 'document.title' }, r.root);
  assert.equal(read.error, undefined, 'the ordinary parent stays readable');
  const mark = r.p.sent.length;
  const stale = await r.p.send('Runtime.evaluate', { expression: 'document.title' }, r.client);
  assert.ok(stale.error, 'the removed child session answers nothing');
  assert.ok(
    !r.p.sent.slice(mark).some((m) => m.sessionId === r.client),
    'nothing reaches the removed child session'
  );
});

for (const [name, act] of [
  ['no retirement', async () => {}],
  ['a retirement of an unknown session', async (r) => r.retire('guard-other')],
  ['a retirement of a client session', async (r) => r.retire(r.client)],
  ['a retirement delivered inside a session', async (r) => r.retire(r.guardian, r.root)],
])
  test(`link: a failed private child detach with ${name} still closes the connection`, {
    timeout: 15000,
  }, async (t) => {
    const r = await removed(t);
    r.remove();
    const pending = await r.pending();
    await act(r);
    await settle();
    r.p.release(pending, GONE);
    await settle();
    assert.equal(r.open(), false, 'an unwitnessed private detach failure stays fatal');
  });

test('link: a sibling private session retirement does not answer the failed child detach', {
  timeout: 15000,
}, async (t) => {
  const r = await removed(t, ['child', 'sibling']);
  assert.notEqual(r.guardians.sibling, r.guardian);
  r.remove();
  const pending = await r.pending();
  r.retire(r.guardians.sibling);
  await settle();
  r.p.release(pending, GONE);
  await settle();
  assert.equal(r.open(), false, 'a different private session is no witness');
});

test('link: a retirement that arrives only after the failed detach was judged does not reopen it', {
  timeout: 15000,
}, async (t) => {
  const r = await removed(t);
  r.remove();
  const pending = await r.pending();
  r.p.release(pending, GONE);
  await settle();
  r.retire(r.guardian);
  await settle();
  assert.equal(r.open(), false, 'a late retirement is not an acknowledgement');
});

test('link: a swap detach is no retirement witness for a later failed private detach', {
  timeout: 15000,
}, async (t) => {
  const r = await removed(t);
  r.remove('swap');
  await settle();
  assert.ok(r.open(), 'a process swap alone keeps the connection');
  r.remove();
  const pending = await r.pending();
  r.p.release(pending, GONE);
  await settle();
  assert.equal(r.open(), false, 'swap plus removal without the exact retirement stays fatal');
});

test('link: a malformed detach error after the exact retirement still closes the connection', {
  timeout: 15000,
}, async (t) => {
  const r = await removed(t);
  r.remove();
  const pending = await r.pending();
  r.retire(r.guardian);
  await settle();
  r.p.release(pending, { error: 'No session with given id' });
  await settle();
  assert.equal(r.open(), false, 'only a well-formed protocol error can be answered');
});

test('link: an unanswered private detach after the exact retirement is not released and times out fatally', {
  timeout: 15000,
}, async (t) => {
  const r = await removed(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  r.remove();
  await r.pending();
  r.retire(r.guardian);
  await settle();
  assert.ok(r.open(), 'waiting for the detach answer');
  assert.ok(
    r.p.inner().privateSessions.has(r.guardian),
    'the retirement alone does not release the private session'
  );
  t.mock.timers.tick(NAV_MS + 1);
  await settle();
  assert.equal(r.open(), false, 'a timed-out private detach stays fatal');
});

for (const [caller, release] of [
  ['a cancelled-attach style detach', () => undefined],
  ['an inspection release', () => ({ detachedAt: Date.now() })],
])
  test(`link: ${caller} of the same session is not answered by the guardian's retirement`, {
    timeout: 15000,
  }, async (t) => {
    const r = await removed(t);
    r.remove();
    const guardianDetach = await r.pending();
    r.retire(r.guardian);
    await settle();
    const inspection = release();
    const other = r.p.inner().detachPrivate(r.guardian, undefined, inspection);
    await settle();
    const second = r.p.held.find((m) => r.detach(m) && m !== guardianDetach);
    assert.ok(second, 'the second private detach was sent');
    r.p.release(second, GONE);
    assert.equal(await other, false, 'only the guardian retirement can be answered');
    assert.equal(inspection?.confirmed, undefined, 'no inspection release is confirmed');
    assert.equal(r.open(), false, 'the other caller stays fatal');
  });

test('link: a retirement that arrives before removal leaves no private detach to answer', {
  timeout: 15000,
}, async (t) => {
  const r = await removed(t);
  r.retire(r.guardian);
  await settle();
  r.remove();
  await settle(1000);
  assert.equal(r.p.held.filter(r.detach).length, 0, 'no later private detach reuses the session');
  assert.ok(r.open(), 'a retired guardian session needs no answered failure');
  const mark = r.p.sent.length;
  await r.p.send('Runtime.evaluate', { expression: 'document.title' }, r.client);
  assert.ok(
    !r.p.sent.slice(mark).some((m) => m.sessionId === r.guardian),
    'nothing reaches the retired private session'
  );
});

test('link: a witnessed failed detach of a sign-in-held child keeps the hold and sends nothing to it', {
  timeout: 15000,
}, async (t) => {
  const r = await removed(t, ['held-child']);
  hold('held-child');
  r.remove();
  const pending = await r.pending();
  r.retire(r.guardian);
  await settle();
  r.p.release(pending, GONE);
  await settle();
  assert.ok(r.open(), 'the witnessed guardian retirement is answered');
  assert.ok(isHeld('held-child'), 'the sign-in hold is not released');
  const mark = r.p.sent.length;
  const read = await r.p.send('Runtime.evaluate', { expression: 'document.title' }, r.client);
  assert.ok(read.error, 'the held child answers nothing');
  assert.ok(
    !r.p.sent.slice(mark).some((m) => m.sessionId === r.client || m.sessionId === r.guardian),
    'nothing reaches the held child'
  );
});

test('link: an acknowledged private child detach after removal keeps the connection', {
  timeout: 15000,
}, async (t) => {
  const r = await removed(t);
  r.remove();
  const pending = await r.pending();
  r.p.release(pending);
  await settle();
  assert.ok(r.open(), 'an acknowledged private detach keeps the connection');
});
