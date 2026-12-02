import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import live from '@ai-ecoverse/slicc-browsers/protected.json' with { type: 'json' };
import { protectedOrigins as legacyOrigins } from '@ai-ecoverse/slicc-browsers/protected.mjs';
import next from '@ai-ecoverse/slicc-browsers-engine/protected.json' with { type: 'json' };
import { protection, signsIn } from '../../src/seed/guard.js';

function baseline(origins, cut) {
  const matcher = legacyOrigins(catalog.protectedOrigins, origins);
  const url = (value, options) =>
    typeof value === 'string' &&
    (matcher.url(value.replace(/^ws(s?):/i, 'http$1:'), options) || signsIn(value, { cut }));
  const domain = (value) =>
    typeof value === 'string' && matcher.cookieDomain(URL.parse(value)?.hostname ?? '');
  const contextOrigin = (value) =>
    value !== '://' &&
    value !== 'about://' &&
    ((typeof value === 'string' && value.toLowerCase().startsWith('about:')) || url(value));
  return {
    ...matcher,
    url,
    contextOrigin,
    site: (v, o) => url(v, o) || domain(v),
    target: (f) => matcher.target(f) || (!f.type?.endsWith('worker') && signsIn(f.url, { cut })),
    storageKey: (k) =>
      matcher.storageKey(k) ||
      k
        .split('^')
        .slice(1)
        .some((p) => p.startsWith('0') && domain(p.slice(1))),
  };
}

const urls = new Set([...live.urls, ...next.urls].map((row) => row.url));
for (const host of [
  'seven.sliccy.ai',
  'get.sliccy.ai',
  'deep.seven.sliccy.ai',
  'xn--a.example.com',
  '%73even.sliccy.ai',
  'localhost',
  '127.0.0.1',
  '[::1]',
  'elsewhere.test',
])
  for (const scheme of ['http', 'https', 'ws', 'wss'])
    for (const path of [
      '',
      ':5710/path',
      '/page?redirect_uri=https%3A%2F%2Fwww.sliccy.ai%2Fauth%2Fcallback',
    ])
      urls.add(scheme + '://' + host + path);
for (const v of [
  '',
  'about:blank',
  'about://',
  'chrome-extension://id',
  'https://seven.sliccy.ai:65536/',
  'wss://x.sliccy.ai:65536/',
  'http://127.1/',
  'blob:https://seven.sliccy.ai/uuid',
  'https://例子.invalid/doc',
  'https://ordinary.example/?client_id=experience-catalyst-prod',
  null,
  undefined,
])
  urls.add(v);
const keys = new Set([...live.storageKeys, ...next.storageKeys].map((row) => row.key));
for (const u of urls)
  if (typeof u === 'string') {
    keys.add(u);
    keys.add('https://widget.example/^0' + u);
  }
const domains = new Set([...live.cookieDomains, ...next.cookieDomains].map((r) => r.domain));
for (const d of [
  '.SeVeN.SLICCY.AI.',
  '..seven.sliccy.ai',
  'sliccy.ai..',
  '..',
  'localhost',
  '::1',
  'Kernel.test',
  'xn--a.example.com',
  'example.com',
  '',
])
  domains.add(d);

for (const [name, origins, cut] of [
  ['catalog', [], false],
  ['BIOS', next.origins, false],
  ['link', live.origins, true],
  ['invalid A-label extra alone', ['https://xn--a.example.com'], false],
  [
    'other origins',
    ['chrome-extension://id', 'https://例子.invalid', 'https://xn--a.example.com'],
    false,
  ],
])
  test('zero guard verdict changes versus the pinned 1.46 matcher: ' + name, () => {
    const old = baseline(origins, cut),
      current = protection(origins, { cut });
    const same = (op, ...args) =>
      assert.equal(current[op](...args), old[op](...args), JSON.stringify([op, ...args]));
    for (const u of urls) {
      same('url', u);
      same('url', u, { readOnly: true });
      same('site', u);
      same('site', u, { readOnly: true });
      same('contextOrigin', u);
      same('extensionFrame', u);
      same('unparseable', u);
      same('kept', u);
    }
    for (const k of keys) same('storageKey', k);
    for (const d of domains) same('cookieDomain', d);
    for (const group of [live.targets, next.targets, next.frames])
      for (const facts of group) {
        same('target', facts);
        same('keptTarget', facts);
      }
  });
