import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'vault', variants: ['lagging'], part: [1, 3] }, (...row) =>
  test(...row)
);
