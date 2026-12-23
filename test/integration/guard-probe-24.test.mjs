import { test } from 'node:test';

process.env.GUARD_PROBE = 'all';
process.env.GUARD_BURN = '4';
const { shared } = await import('./guard-set.mjs');

shared(
  'devtools',
  { group: 'apex', variants: ['lagging'], part: [2, 2] },
  (name, ...rest) => name.startsWith('the shared guard') && test(name, ...rest)
);
