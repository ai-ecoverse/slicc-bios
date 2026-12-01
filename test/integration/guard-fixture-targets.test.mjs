import assert from 'node:assert/strict';
import { test } from 'node:test';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import { fixtureTargets, protectedFixtureHosts } from './guard-fixture-targets.mjs';
import { groupTargets } from './guard-groups.mjs';
import { listedWrong } from './guard-known.mjs';

test('both fixtures bind the released target hosts and URLs, including placeholder-only origins', () => {
  for (const protocol of ['http', 'https']) {
    const origin = (host) => `${protocol}://${host}:43210`;
    const targets = fixtureTargets(origin);
    for (const [name, { host, url }] of Object.entries(set.targets)) {
      if (host || url) assert.equal(targets[name], host ? origin(host) : url, name);
    }
    assert.equal(targets.own, targets.client);
    assert.equal(targets.plain, targets.ordinary);
    for (const vector of set.vectors)
      for (const target of vector.targets)
        assert.ok(URL.canParse(targets[target]), `${vector.id}@${target}`);
  }
});

test('the historical apex shard runs the active apex or preview target, never an empty substitute', () => {
  const target = set.targets.preview ? 'preview' : 'apex';
  assert.ok(groupTargets('apex').includes(target), target);
  assert.ok(set.vectors.some((vector) => vector.targets.includes(target)));
});

test('target listings and protected-host evidence distinguish zone-protected pages from ordinary same-site pages', () => {
  const wrong = (host) =>
    listedWrong(
      JSON.stringify({
        params: { targetInfo: { url: `https://${host}/fixture`, title: 'fixture' } },
      })
    );
  const zones = Boolean(set.targets.preview);
  for (const [host, protectedPage] of [
    ['vault.sliccy.ai', true],
    ['sliccy.ai', !zones],
    ['echo.sliccy.ai', !zones],
    ['main--seven.sliccy.ai', true],
    ['ordinary.example.test', false],
  ]) {
    assert.equal(wrong(host), protectedPage, host);
    if (Object.values(set.targets).some((target) => target.host === host))
      assert.equal(protectedFixtureHosts.includes(host), protectedPage, host);
  }
});
