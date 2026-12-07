import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireLinkPair } from './guard-link-launch.mjs';
import { guardHost } from './guard-set.mjs';

test('the real linked stream and raw reader confirm shared and exclusive fixture launches', {
  timeout: 300000,
}, async (t) => {
  const open = (await guardHost(t, 'link'))('link');
  const shared = await open({});
  t.after(shared.close);
  assert.equal(await requireLinkPair(shared, false)(), true);
  assert.throws(() => requireLinkPair(shared, true), /no confirmed subject and reader/);
  for (const leg of ['control', 'guarded']) {
    const pair = await open({ exclusiveLink: true });
    t.after(pair.close);
    assert.throws(
      () => requireLinkPair({ ...pair, unguarded: shared.unguarded }, true),
      /no confirmed subject and reader/
    );
    const live = requireLinkPair(pair, true);
    assert.equal(await live(), true, leg);
    assert.equal((await pair.client.send('Browser.getVersion')).slicc.route, 'link');
    await pair.close();
    assert.equal(await live(), false, 'closing the proven stream invalidates the pair');
  }
});
