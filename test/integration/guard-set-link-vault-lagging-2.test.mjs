import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('link', { group: 'vault', variants: ['lagging'], part: [2, 3] }, (...row) => test(...row));
