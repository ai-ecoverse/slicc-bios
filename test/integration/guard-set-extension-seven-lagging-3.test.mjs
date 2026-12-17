import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'seven', variants: ['lagging'], part: [3, 3] }, (...row) =>
  test(...row)
);
