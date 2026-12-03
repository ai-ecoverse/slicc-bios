import assert from 'node:assert/strict';
import test from 'node:test';
import vectors from '@ai-ecoverse/slicc-browsers/protected.json' with { type: 'json' };
import { engine } from '@ai-ecoverse/slicc-browsers/protected.mjs';
import { protection, signsIn } from '../../src/seed/guard.js';
import { frozenProtection } from './fixtures/guard-before-engine-146.mjs';
import sealedChanges from './fixtures/guard-engine-2c-differences.json' with { type: 'json' };
import changes from './fixtures/guard-engine-differences.json' with { type: 'json' };

const before = frozenProtection(vectors.origins, signsIn);
const after = protection(vectors.origins);
const partitionDomains = new Set([
  'https://widget.example/^0ftp://sliccy.ai',
  'https://widget.example/^0https://127.0.0.1',
  'https://widget.example/^0http://example.test',
  'https://ordinary.example/^0wss://seven.example.test:444/',
  'https://ordinary.example/^0ws://seven.example.test:443/',
  'https://ordinary.example/^0ws://seven.example.test/',
  'https://ordinary.example/^0ws://127.0.0.1:5711/',
  'https://ordinary.example/^0wss://127.0.0.1:5710/',
  'https://ordinary.example/^0ws://127.0.0.1/',
]);

function compare(op, input, legacy, current, expected) {
  const id = JSON.stringify([op, input]);
  assert.equal(current, expected, id);
  if (legacy === current) return;
  const reason = changes.find(
    ({ op: method, rows }) =>
      method === op && rows.some((row) => JSON.stringify(row) === JSON.stringify(input))
  )?.reason;
  const sealed = sealedChanges.find(
    (r) =>
      r.op === op &&
      r.legacy === legacy &&
      r.current === current &&
      r.rows.some((row) => JSON.stringify(row) === JSON.stringify(input))
  );
  assert.ok(reason || sealed, `unlisted ${legacy} → ${current}: ${id}`);
  if (!current && !sealed) assert.match(reason, /^Lars: own origin/);
  console.log(`GUARD-DIFFERENCE ${id} ${legacy} → ${current}: ${reason ?? sealed.reason}`);
}

test('the shipped engine and the last JS matcher agree on the protected.json corpus apart from the named changes', () => {
  for (const { url, protected: expected, readOnly, unparseable = false } of vectors.urls) {
    compare('url', url, before.url(url), after.url(url), expected);
    const prior = before.url(url, { readOnly: true });
    compare('readOnly', url, prior, after.url(url, { readOnly: true }), readOnly ?? prior);
    compare('unparseable', url, before.unparseable(url), after.unparseable(url), unparseable);
    assert.equal(after.extensionFrame(url), before.extensionFrame(url), url);
    assert.equal(after.kept(url), before.kept(url), url);
  }
  for (const [group, op] of [
    ['targets', 'target'],
    ['frames', 'frame'],
  ]) {
    for (const { protected: expected, role, sealed, origin, ...facts } of vectors[group]) {
      compare(op, facts, before[op](facts), after[op](facts), expected);
      const classification = after[op + 'Class'](facts);
      if (role) assert.equal(classification.role, role, JSON.stringify(facts));
      if (sealed !== undefined) assert.equal(classification.sealed, sealed, JSON.stringify(facts));
      if (origin !== undefined) assert.equal(classification.origin, origin, JSON.stringify(facts));
    }
  }
  for (const { origin, foreign } of vectors.foreignWorlds) {
    const ownWorld = ['moz-extension://own.test', 'MOZ-EXTENSION://OWN.TEST.'].includes(origin);
    compare(
      'foreignWorld',
      origin,
      before.foreignWorld(origin),
      after.foreignWorld(origin),
      foreign || ownWorld
    );
  }
  for (const { domain, protected: expected } of vectors.cookieDomains)
    compare(
      'cookieDomain',
      domain,
      before.cookieDomain(domain),
      after.cookieDomain(domain),
      expected
    );
  const storage = engine({ extraOrigins: vectors.origins });
  for (const { key, role, protected: expected } of vectors.storageKeys) {
    const partition = partitionDomains.has(key);
    if (partition) assert.equal(before.storageKey(key), true, key);
    if (role) {
      const result = storage.storageKeyClass(key);
      assert.equal(result.role, role, key);
      assert.equal(result.protected, expected, key);
      assert.equal(after.storageKey(key), partition || expected, key);
    } else
      compare(
        'storageKey',
        key,
        before.storageKey(key),
        after.storageKey(key),
        partition || expected
      );
  }
  for (const { host, protected: expected } of vectors.zoneHosts)
    compare('zoneHost', host, before.zoneHost(host), after.zoneHost(host), expected);
  for (const { url, inheriting } of vectors.inheritingUrls)
    compare('inheriting', url, before.inheriting(url), after.inheriting(url), inheriting);
});

test('BIOS URL carriers: failed URL spellings, sockets with an extra origin, and Seven’s sign-in callback', () => {
  for (const [url, expected] of [
    ['https://%73even.sliccy.ai/doc?path=/private', true],
    ['https://seven.ｓｌｉｃｃｙ.ai/doc?path=/private', true],
    ['https://xn--fsq.sliccy.ai/doc?path=/private', true],
    ['https://%6frdinary.invalid/unreachable', false],
    ['https://例子.invalid/unreachable', false],
    ['wss://www.sliccy.ai/controller/C', true],
    ['wss://seven.example.test/controller/C', true],
    ['ws://seven.example.test/controller/C', false],
    ['ws://127.0.0.1:5710/path', true],
    ['wss://127.0.0.1:5710/path', false],
    ['ws://127.0.0.1:5711/path', false],
    ['https://ims-na1.adobelogin.com/signin', false],
    [
      'https://login.example/authorize?redirect_uri=https%3A%2F%2Fwww.sliccy.ai%2Fauth%2Fcallback',
      true,
    ],
  ])
    compare('url', url, before.url(url), after.url(url), expected);
});
