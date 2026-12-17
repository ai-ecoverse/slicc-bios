import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'apex', variants: ['lagging'], part: [2, 2] }, (...row) =>
  test(...row)
);
