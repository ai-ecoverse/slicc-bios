import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('devtools', { group: 'vault-x', variants: ['lagging'] }, (...row) => test(...row));
