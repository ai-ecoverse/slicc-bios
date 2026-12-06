import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import vectors from '@ai-ecoverse/slicc-browsers/protected.json' with { type: 'json' };
import { engine } from '@ai-ecoverse/slicc-browsers/protected.mjs';
import { guardProtected, protection, signsIn } from '../../src/seed/guard.js';
import { guardOf } from '../../src/seed/held.js';
import { frozenProtection } from './fixtures/guard-before-engine-146.mjs';

test('an unrepresentable configured HTTP origin refuses guard setup instead of dropping its cookie or storage protection', () => {
  for (const { extraOrigins: origins, error } of [
    { extraOrigins: ['https://xn--a.example.com'], error: 'invalid extraOrigins[0]' },
    {
      extraOrigins: ['https://own.test', 'https://xn--a.example.com'],
      error: 'invalid extraOrigins[1]',
    },
    ...vectors.configErrors,
    { extraOrigins: ['https://own.test', null], error: 'extraOrigins entries must be strings' },
    { extraOrigins: [''], error: 'invalid extraOrigins[0]' },
    { extraOrigins: [false], error: 'extraOrigins entries must be strings' },
  ]) {
    let closed = 0,
      published = 0,
      sent = 0;
    const raw = {
      send() {
        sent++;
      },
      close() {
        closed++;
      },
      captureGuard() {
        published++;
      },
    };
    assert.throws(() => protection(origins), { message: error });
    assert.throws(
      () => guardProtected(raw, origins),
      (failure) =>
        failure.message === catalog.refusals['engine.failure'] && failure.cause?.message === error
    );
    if (origins.length === 1) assert.throws(() => guardOf(origins[0]), { message: error });
    assert.equal(closed, 1);
    assert.equal(published, 0);
    assert.equal(sent, 0);
  }
  assert.equal(guardOf().url('https://ordinary.invalid/'), false);
  const next = protection(['https://own.test']);
  assert.ok(next.cookieDomain('own.test'));
  assert.ok(next.storageKey('https://own.test/'));
  assert.equal(next.url('https://ordinary.invalid/'), false);
});

for (const [name, origins, cut] of [
  ['catalog', [], false],
  ['BIOS', vectors.origins, false],
  ['link', vectors.origins, true],
  ['extension', ['chrome-extension://id', 'https://own.example.test'], false],
]) {
  test('the G2 guard retains the verdict-neutral URL slice from #2029: ' + name, () => {
    const old = frozenProtection(origins, (url) => signsIn(url, { cut }));
    const current = protection(origins, { cut });
    const released = engine({ extraOrigins: origins });
    const same = (op, ...args) =>
      assert.equal(current[op](...args), old[op](...args), JSON.stringify([op, ...args]));
    for (const { domain } of vectors.cookieDomains) same('cookieDomain', domain);
    for (const { url } of vectors.urls) {
      same('extensionFrame', url);
      same('kept', url);
    }
    for (const host of [
      'seven.sliccy.ai',
      'get.sliccy.ai',
      'deep.seven.sliccy.ai',
      'localhost',
      '127.0.0.1',
      'elsewhere.test',
      'own.example.test',
    ]) {
      for (const scheme of ['http', 'https', 'ws', 'wss']) {
        for (const path of [
          '',
          ':5710/path',
          '/page?redirect_uri=https%3A%2F%2Fwww.sliccy.ai%2Fauth%2Fcallback',
        ]) {
          const url = scheme + '://' + host + path;
          same('url', url);
          same('url', url, { readOnly: true });
          if (scheme === 'https' || scheme === 'http')
            assert.equal(current.storageKey(url), released.storageKey(url).protected, url);
          const partition = 'https://widget.example/^0' + url;
          assert.equal(
            current.storageKey(partition),
            released.storageKey(partition).protected || old.cookieDomain(host),
            partition
          );
        }
      }
    }
  });
}
