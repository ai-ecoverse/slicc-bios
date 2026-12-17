import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('devtools', { group: 'vault', variants: ['lagging'], part: [3, 3] }, (...row) =>
  test(...row)
);
