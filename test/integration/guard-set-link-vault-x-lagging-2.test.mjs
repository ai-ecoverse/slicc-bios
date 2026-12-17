import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('link', { group: 'vault-x', variants: ['lagging'], part: [2, 2] }, (...row) => test(...row));
