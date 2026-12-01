import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import catalog from '@ai-ecoverse/slicc-browsers/catalog.json' with { type: 'json' };
import { protectedOrigins } from '@ai-ecoverse/slicc-browsers/protected.mjs';
import { protection } from '../../src/seed/guard.js';

const vectors = JSON.parse(
  await readFile(new URL(import.meta.resolve('@ai-ecoverse/slicc-browsers/protected.json')))
);

test('bios agrees with every released domain-premise URL and page verdict', () => {
  const matcher = protectedOrigins(catalog.protectedOrigins);
  const guard = protection('https://own.example.test');
  const cases = vectors.urls.filter((vector) => vector.url.endsWith('/cdp-premise'));
  assert.equal(cases.length, catalog.protectedOrigins.zones ? 12 : 10);
  for (const { url, protected: expected } of cases) {
    assert.equal(matcher.url(url), expected, url);
    assert.equal(guard.url(url), expected, url);
    assert.equal(guard.target({ url, type: 'page' }), expected, url);
  }
});
