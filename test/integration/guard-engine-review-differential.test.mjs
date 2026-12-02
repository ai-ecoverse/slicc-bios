import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { hold, isHeld, sweep } from '../../src/seed/held.js';
import { frozenHeldListing } from './fixtures/guard-before-engine-146.mjs';
import { plainFrame, protocol } from './guard-ordering-fixture.mjs';

const reservedText = catalog.refusals['signin.held'];

for (const depth of [2, 6])
  test(`guard differential: the first reverse-ordered listing withholds all ${depth} generations of an explicit hold`, async (t) => {
    const wire = protocol(t);
    wire.hold((m) => m.method === 'Target.getTargets');
    const root = `held-root-${depth}`;
    hold(root);
    const order = [];
    for (let i = depth; i >= 0; i--) {
      const id = i ? `${root}-${i}` : root;
      const entry = wire.target(id);
      if (i) entry.info[i % 2 ? 'openerId' : 'parentId'] = i === 1 ? root : `${root}-${i - 1}`;
      order.push(entry.info);
    }
    const unheld = wire.target(`ordinary-${depth}`);
    const batch = [...order, unheld.info];
    const baseline = frozenHeldListing(batch, isHeld);
    assert.deepEqual(baseline, [unheld.info.targetId]);
    const req = wire.request('Target.getTargets');
    await new Promise((resolve) => setImmediate(resolve));
    wire.release(
      wire.held.find((m) => m.id === req.id),
      { result: { targetInfos: batch } }
    );
    assert.deepEqual(
      (await req.answer).result.targetInfos.map((i) => i.targetId),
      baseline
    );
    for (const { targetId } of order) {
      assert.ok(isHeld(targetId));
      assert.equal(
        (await wire.send('Target.attachToTarget', { targetId, flatten: true })).error?.message,
        reservedText
      );
    }
  });

test('an engine error in the sign-in watcher reserves the candidate and its descendants rather than skipping them', async () => {
  const infos = [
    { targetId: 'watch-grandchild', type: 'page', parentId: 'watch-child', url: 'about:blank' },
    { targetId: 'watch-child', type: 'page', openerId: 'watch-opener', url: 'about:blank' },
    { targetId: 'watch-opener', type: 'page', url: 'https://example.org' },
  ];
  const open = async () => ({
    send() {
      this.onmessage(JSON.stringify({ id: 1, result: { targetInfos: infos } }));
    },
    close() {},
  });
  await sweep({
    hosts: () => ({ test: open }),
    is: {
      url() {
        throw new Error('engine unavailable');
      },
    },
  });
  assert.equal(isHeld('watch-child'), true);
  assert.equal(isHeld('watch-grandchild'), true);
  assert.equal(isHeld('watch-opener'), false);
});

test('a URL-less dedicated worker on the browser session uses an identified opening document, not an unidentified one', async (t) => {
  const wire = protocol(t),
    g = wire.inner();
  const owner = wire.target('owner', 'page', {
    ...plainFrame('owner'),
    url: 'https://example.org',
  });
  g.learn(owner.info);
  g.ownDocument(
    undefined,
    {
      id: 'inside',
      url: 'about:blank',
      securityOrigin: 'https://vault.sliccy.ai',
      loaderId: 'one',
    },
    true,
    true
  );
  for (const [id, openerFrameId, blocked] of [
    ['protected', 'inside', true],
    ['ordinary', undefined, false],
    ['unknown', 'absent', false],
  ]) {
    const w = wire.target(id, 'worker', { id, url: '', securityOrigin: '://' });
    Object.assign(w.info, { openerId: 'owner', openerFrameId });
    g.learn(w.info);
    assert.equal(await g.target(id), blocked, id);
  }
});
