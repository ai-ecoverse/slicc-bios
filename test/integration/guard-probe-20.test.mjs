import { test } from 'node:test';

process.env.GUARD_PROBE = 'C5.continue-request';
process.env.GUARD_BURN = '0';
process.env.GUARD_DELAY = '1200-1350';
const { shared } = await import('./guard-set.mjs');

shared(
  'extension',
  { group: 'apex', variants: ['prompt'], part: [2, 2] },
  (name, ...rest) => name.startsWith('the shared guard') && test(name, ...rest)
);
