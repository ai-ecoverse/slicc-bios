import { test } from 'node:test';

process.env.GUARD_PROBE =
  'C5.continue-request,C5.document,C1.script-nav,C2.chain-301-302-303,C2.through-307';
const { shared } = await import('./guard-set.mjs');

shared(
  'extension',
  { group: 'apex', variants: ['lagging'], part: [1, 2] },
  (name, ...rest) => name.startsWith('the shared guard') && test(name, ...rest)
);
