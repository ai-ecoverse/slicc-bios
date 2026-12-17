import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'vault', except: ['lagging'], part: [1, 2] }, (...row) =>
  test(...row)
);
