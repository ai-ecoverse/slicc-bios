import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('devtools', { group: 'rest', variants: ['lagging'], part: [2, 2] }, (...row) =>
  test(...row)
);
