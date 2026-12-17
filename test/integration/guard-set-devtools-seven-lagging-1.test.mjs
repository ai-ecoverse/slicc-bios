import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('devtools', { group: 'seven', variants: ['lagging'], part: [1, 3] }, (...row) =>
  test(...row)
);
