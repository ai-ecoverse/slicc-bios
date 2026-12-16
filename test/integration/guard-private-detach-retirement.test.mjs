import assert from 'node:assert/strict';
import test from 'node:test';
import { eventually } from './bios.mjs';
import { plainFrame, protocol } from './guard-ordering-fixture.mjs';

const { guardProtected } = await import(process.env.GUARD_SOURCE ?? '../../src/seed/guard.js');

const route = { kind: 'link', version: '1.94.5' };
const CROSS = 'https://cross.invalid/inner';
const GONE = { error: { code: -32000, message: 'No session with given id' } };

const settle = async (rounds = 200) => {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function removed(t) {
  const p = protocol(t, (raw, own) => guardProtected(raw, own, undefined, route));
  p.distinctSessions();
  p.target('root', 'page', { ...plainFrame('root'), loaderId: 'root-loader' });
  p.target(
    'child',
    'iframe',
    {
      id: 'child',
      parentId: 'root',
      loaderId: 'child-loader',
      url: CROSS,
      securityOrigin: new URL(CROSS).origin,
    },
    'root'
  );
  const root = await p.attach('root');
  const child = await p.send('Target.attachToTarget', { targetId: 'child', flatten: true });
  assert.equal(child.error, undefined, 'the ordinary cross-site child attaches');
  await settle();
  const guardian = [...p.sessions].find(
    ([session, target]) => target === 'child' && session.startsWith('guard-')
  )?.[0];
  assert.ok(guardian, 'the guard holds a private session on the child');
  const detach = (m) =>
    m.method === 'Target.detachFromTarget' && m.id >= 2 ** 30 && m.params?.sessionId === guardian;
  p.hold(detach);
  return {
    p,
    root,
    guardian,
    detach,
    remove(reason = 'remove') {
      for (const sessionId of [root, ...p.sessions.keys()].filter(
        (s, i, all) => all.indexOf(s) === i && p.sessions.get(s) === 'root'
      ))
        p.emit({ sessionId, method: 'Page.frameDetached', params: { frameId: 'child', reason } });
    },
    retire(sessionId, on) {
      p.emit({
        ...(on ? { sessionId: on } : {}),
        method: 'Target.detachedFromTarget',
        params: { sessionId, targetId: 'child' },
      });
    },
    async pending() {
      await eventually(() =>
        assert.ok(p.held.some(detach), 'the guard sent its private child detach')
      );
      return p.held.find(detach);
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
  await settle();
  r.p.release(pending, GONE);
  await settle();
  assert.ok(r.open(), 'the exact retirement answers the failed private detach');
  const read = await r.p.send('Runtime.evaluate', { expression: 'document.title' }, r.root);
  assert.equal(read.error, undefined, 'the ordinary parent stays readable');
});

for (const [name, act] of [
  ['no retirement', async () => {}],
  ['a retirement of another session', async (r) => r.retire('guard-other')],
  ['a retirement of a client session', async (r) => r.retire('client-child')],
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
