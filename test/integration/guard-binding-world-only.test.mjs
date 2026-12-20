import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventually } from './bios.mjs';
import { flush, ORDINARY, refused, VAULT } from './guard-fake.mjs';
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
