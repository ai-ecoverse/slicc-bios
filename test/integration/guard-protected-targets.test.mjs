import assert from 'node:assert/strict';
import test from 'node:test';
import vectors from '@ai-ecoverse/slicc-browsers/protected.json' with { type: 'json' };
import { PROTECTED, protection } from '../../src/seed/guard.js';
import { ordinary, plainFrame, protocol } from './guard-ordering-fixture.mjs';

for (const route of ['devtools', 'extension', 'link']) {
  test(`on ${route} the guard classifies every published target and frame from its own fields`, () => {
    const is = protection(vectors.origins, { cut: route === 'link' });
    for (const [group, method] of [
      ['targets', 'target'],
      ['frames', 'frame'],
    ]) {
      for (const { protected: expected, role, ...facts } of vectors[group]) {
        assert.equal(is[method](facts), expected, JSON.stringify(facts));
        if (role) assert.equal(is[`${method}Class`](facts).role, role, JSON.stringify(facts));
      }
    }
    console.log(
      `ROW-OBSERVED protected-targets ${JSON.stringify({ route, targets: vectors.targets.length, frames: vectors.frames.length })}`
    );
  });
}

test('only a URL-less dedicated worker inherits the observed origin of its attaching document', async (t) => {
  const p = protocol(t);
  const g = p.inner();
  g.learn({ targetId: 'owner', type: 'iframe', url: 'about:blank' });
  g.sessions.set('owner-session', { targetId: 'owner' });
  g.ownDocument(
    'owner',
    { id: 'doc', url: 'about:blank', securityOrigin: 'https://vault.sliccy.ai', loaderId: 'first' },
    true,
    true
  );
  for (const [id, type, url, expected] of [
    ['dedicated', 'worker', '', true],
    ['shared', 'shared_worker', '', false],
    ['service', 'service_worker', '', false],
    ['named', 'worker', ordinary, false],
  ]) {
    const targetInfo = { targetId: id, type, url };
    g.receiveAttachment({
      method: 'Target.attachedToTarget',
      sessionId: 'owner-session',
      params: { targetInfo, sessionId: `${id}-session` },
    });
    assert.equal(await g.target(id), expected, id);
  }
  g.ownDocument('owner', { ...plainFrame('doc'), loaderId: 'next' }, true, true);
  assert.equal(await g.target('dedicated'), true, 'the owner navigated, not the worker');
});

for (const relation of ['openerId', 'parentId']) {
  for (const type of ['page', 'iframe', 'worker']) {
    test(`a non-held ${type} with a protected ${relation} is ordinary`, async (t) => {
      const p = protocol(t);
      const guard = p.inner();
      const parent = p.target('non-held-vault', 'page', {
        ...plainFrame('non-held-vault'),
        url: 'https://vault.sliccy.ai',
        securityOrigin: 'https://vault.sliccy.ai',
      });
      const child = p.target('non-held-child', type, plainFrame('non-held-child'));
      child.info[relation] = parent.info.targetId;
      guard.learn(parent.info);
      guard.learn(child.info);
      assert.equal(await guard.target('non-held-vault'), true);
      assert.equal(await guard.target('non-held-child'), false);
      if (type !== 'worker') {
        const attached = await p.send('Target.attachToTarget', {
          targetId: child.info.targetId,
          flatten: true,
        });
        if (type === 'iframe' && relation === 'parentId') {
          assert.equal(attached.error?.message, PROTECTED);
          assert.equal(attached.result, undefined);
        } else assert.equal(attached.error, undefined, JSON.stringify(attached));
      }
      const root = plainFrame('non-held-child');
      assert.equal(guard.is.frame({ ...root, parentId: 'non-held-vault' }), false);
      assert.equal(
        guard.hinted({
          targetId: 'non-held-child',
          type,
          url: ordinary,
          [relation]: 'non-held-vault',
        }),
        false
      );
    });
  }
}
