import assert from 'node:assert/strict';
import test from 'node:test';
import vectors from '@ai-ecoverse/slicc-browsers/protected.json' with { type: 'json' };
import { guardProtected, protection, signsIn } from '../../src/seed/guard.js';
import { frozenProtection } from './fixtures/guard-before-engine-146.mjs';

test('an unrepresentable configured HTTP origin refuses guard setup instead of dropping its cookie or storage protection', () => {
  for (const origins of [
    ['https://xn--a.example.com'],
    ['https://own.test', 'https://xn--a.example.com'],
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
    assert.throws(() => guardProtected(raw, origins), /slicc: refused:/);
    assert.equal(closed, 1);
    assert.equal(published, 0);
    assert.equal(sent, 0);
  }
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
          if (scheme === 'https' || scheme === 'http') same('storageKey', url);
          same('storageKey', 'https://widget.example/^0' + url);
        }
      }
    }
  });
}
