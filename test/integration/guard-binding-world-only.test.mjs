import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually } from './bios.mjs';
import { flush, ORDINARY, refused, VAULT } from './guard-fake.mjs';
import { context } from './guard-mixed-fixture.mjs';
import { rig } from './guard-startup-fixture.mjs';

const bind = 'Runtime.addBinding';
const called = 'Runtime.bindingCalled';
const site = new URL(ORDINARY).origin;
const name = 'stockWorldOnly';
const frames = () => [
  { id: 'page', loaderId: 'l1', url: ORDINARY, securityOrigin: site },
  { id: 'child', parentId: 'page', loaderId: 'l2', url: ORDINARY, securityOrigin: site },
];

test('link only sends a numbered binding for an isolated world the requesting session created', async (t) => {
  const { b, doc, call, mark, session } = await rig(t, 'link');
  const worldName = 'client-world';
  doc(3, 'page', '', { isDefault: false, name: worldName });
  await flush();
  const p = { name, executionContextId: 3 };
  await refused(b, bind, p, session);
  b.replies.set('Page.createIsolatedWorld', () => ({ executionContextId: 3 }));
  assert.equal(
    (await mark('Page.createIsolatedWorld', { frameId: 'page', worldName })).result
      .executionContextId,
    3
  );
  assert.deepEqual((await mark(bind, p)).result, {});
  call(1, 'default', name);
  call(3, 'owned', name);
  await flush();
  assert.deepEqual(
    b.events(called).map((e) => e.params.payload),
    ['owned']
  );
  assert.deepEqual(
    b.internal(bind).map((m) => m.params),
    [p]
  );
  assert.deepEqual(b.forwarded(bind), []);
});

for (const mode of ['private first', 'public first', 'wrong id', 'replaced', 'revoked'])
  test(`link places the registered named world on its owning session before binding: ${mode}`, async (t) => {
    const { b, host, session, mark, call, funcs } = await rig(t, 'link');
    const worldName = 'registered-world';
    const create = 'Page.createIsolatedWorld';
    const script = 'Page.addScriptToEvaluateOnNewDocument';
    const identifier = 'inert-world';
    b.replies.set(script, () => ({ identifier }));
    assert.deepEqual((await mark(script, { worldName, source: '' })).result, { identifier });
    assert.deepEqual((await mark(bind, { name, executionContextName: worldName })).result, {});
    b.navigate('page', ORDINARY + '?next');
    const id = 4;
    const announce = (sessionId) =>
      b.emit({
        method: 'Runtime.executionContextCreated',
        sessionId,
        params: context(id, 'page', '', { name: worldName, isDefault: false }),
      });
    const [first, last] = mode === 'public first' ? [session, host] : [host, session];
    b.replies.set(create, 'hold');
    announce(first);
    await flush();
    assert.deepEqual(b.internal(create), []);
    announce(last);
    await eventually(() =>
      assert.equal(b.internal(create).length, 1, JSON.stringify(b.internal(create)))
    );
    const placed = b.internal(create)[0];
    assert.equal(placed.sessionId, session);
    assert.deepEqual(placed.params, { worldName, frameId: 'page' });
    announce(session);
    call(id, 'pending', name);
    await flush();
    assert.deepEqual(b.events(called), []);
    assert.deepEqual(b.internal(bind), []);
    if (mode === 'replaced') b.navigate('page', ORDINARY + '?replaced');
    if (mode === 'revoked') await mark('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    b.emit({
      id: placed.id,
      sessionId: session,
      result: { executionContextId: mode === 'wrong id' ? id + 1 : id },
    });
    await flush();
    const installed = mode.endsWith('first');
    assert.equal(funcs.get(`u-${id}`)?.has(name) ?? false, installed);
    call(id, 'named', name);
    call(1, 'main', name);
    await flush();
    assert.deepEqual(
      b.events(called).map((e) => e.params.payload),
      installed ? ['named'] : []
    );
    assert.deepEqual(
      b.internal(bind).map((m) => [m.sessionId, m.params]),
      installed ? [[session, { name, executionContextId: id }]] : []
    );
    assert.equal(b.internal(create).length, 1);
    assert.deepEqual(b.forwarded(bind), []);
  });

for (const route of ['devtools', 'extension', 'link']) {
  test(`${route}: a numbered default-world binding never lands or reports outside that document and realm`, async (t) => {
    const { b, doc, call, mark, session } = await rig(t, route, frames());
    doc(2, 'child');
    doc(3, 'page', '', { isDefault: false, name: 'observer-owned' });
    await flush();
    const p = { name, executionContextId: 1 };
    const answer = await mark(bind, p);
    if (route === 'link') assert.match(answer.error?.message ?? '', /^slicc: refused:/);
    else assert.deepEqual(answer.result, {});
    await refused(b, bind, { name: 'foreign', executionContextId: 3 }, session);
    call(1, 'top', name);
    call(2, 'child', name);
    call(3, 'foreign', name);
    await flush();
    b.navigate('page', ORDINARY + '?replacement');
    doc(4);
    doc(5, 'child');
    call(4, 'next', name);
    call(1, 'retired', name);
    await flush();
    assert.deepEqual(
      b.events(called).map((e) => e.params.payload),
      route === 'link' ? [] : ['top']
    );
    assert.deepEqual(
      b.internal(bind).map((m) => m.params),
      route === 'link' ? [] : [p]
    );
    assert.deepEqual(b.forwarded(bind), []);
  });

  test(`${route}: an explicitly empty world name requests the same scoped installations as an omitted name`, async (t) => {
    const { b, doc, mark, call } = await rig(t, route, frames());
    doc(2, 'child');
    await flush();
    const [omitted, empty] = ['wide', 'empty'];
    for (const p of [{ name: omitted }, { name: empty, executionContextName: '' }]) {
      const answer = await mark(bind, p);
      if (route === 'link') assert.match(answer.error?.message ?? '', /^slicc: refused:/);
      else assert.deepEqual(answer.result, {});
    }
    b.navigate('page', ORDINARY + '?new');
    doc(4);
    if (route !== 'link')
      await eventually(() =>
        assert.deepEqual(
          b
            .internal(bind)
            .filter((m) => m.params.executionContextId === 4)
            .map((m) => m.params.name),
          [omitted, empty]
        )
      );
    await flush();
    call(4, 'ok', empty);
    await flush();
    b.navigate('page', VAULT);
    doc(5, 'page', new URL(VAULT).origin);
    call(5, 'protected', empty);
    await flush();
    const copies = (n) =>
      b
        .internal(bind)
        .filter((m) => m.params.name === n)
        .map((m) => m.params.executionContextId);
    assert.deepEqual(copies(empty), copies(omitted));
    assert.deepEqual(copies(empty), route === 'link' ? [] : [1, 2, 4]);
    assert.deepEqual(
      b.events(called).map((e) => e.params.payload),
      route === 'link' ? [] : ['ok']
    );
    assert.deepEqual(b.forwarded(bind), []);
  });
}
