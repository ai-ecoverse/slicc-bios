import assert from 'node:assert/strict';
import { test } from 'node:test';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import foreignWorld from './fixtures/foreign-world/manifest.json' with { type: 'json' };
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

for (const [asset, matches] of [
  ['world.js', foreignWorld.content_scripts.filter(({ js }) => js.includes('world.js'))],
  [
    'frame.html',
    foreignWorld.web_accessible_resources.filter(({ resources }) =>
      resources.includes('frame.html')
    ),
  ],
]) {
  test(`the C9 extension fixture permits ${asset} on the ordinary page`, () => {
    for (const scheme of ['http', 'https']) {
      const { ordinary } = fixtureTargets((host) => `${scheme}://${host}:43210`);
      const { hostname } = new URL(ordinary);
      const pattern = `${scheme}://${hostname}/*`;
      assert.ok(
        matches.some((entry) => entry.matches.includes(pattern)),
        `${asset}: ${pattern}`
      );
    }
  });
}

test('the historical apex shard runs the active apex or preview target, never an empty substitute', () => {
  const target = set.targets.preview ? 'preview' : 'apex';
  assert.ok(groupTargets('apex').includes(target), target);
  assert.ok(set.vectors.some((vector) => vector.targets.includes(target)));
});

test('target titles cannot disclose a protected URL even when the target URL is masked', () => {
  const { seven, ordinary } = fixtureTargets((host) => `http://${host}:43210`);
  const { host, hostname } = new URL(seven);
  const nest = `${ordinary}/nest/path-secret-1?query-secret=1#fragment-secret-1`;
  for (const url of ['chrome-error://chromewebdata/', '', 'about:blank', nest]) {
    for (const [title, leaked] of [
      [`${seven}/failed`, true],
      [`${seven}?query-secret=1`, true],
      [`Failed to load <${seven}#fragment-secret-1>`, true],
      [`${ordinary}/?failed=${seven}/failed`, true],
      [`${host}/failed`, true],
      [`${host}?query-secret=1`, true],
      [`${host}#fragment-secret-1`, true],
      [`//${hostname}/failed`, true],
      [`http:\\\\${host}\\failed`, true],
      [host, false],
      [hostname, false],
      [seven, false],
      [nest, false],
      [nest.replace('http://', ''), false],
    ]) {
      const info = { url, title };
      for (const message of [
        { result: { targetInfo: info } },
        { result: { targetInfos: [{ url: nest, title: nest }, info] } },
        { params: { targetInfo: info } },
      ]) {
        const text = JSON.stringify(message);
        assert.equal(listedWrong(text), leaked, text);
      }
    }
  }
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
    ['ordinary.test', false],
  ]) {
    assert.equal(wrong(host), protectedPage, host);
    if (Object.values(set.targets).some((target) => target.host === host))
      assert.equal(protectedFixtureHosts.includes(host), protectedPage, host);
  }
});
