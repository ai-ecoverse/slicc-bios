import assert from 'node:assert/strict';
import test from 'node:test';
import vectors from '@ai-ecoverse/slicc-browsers/protected.json' with { type: 'json' };
import { protection, signsIn } from '../../src/seed/guard.js';
import { frozenProtection } from './fixtures/guard-before-engine-146.mjs';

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
