import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('devtools', { group: 'apex', variants: ['lagging'] }, (...row) => test(...row));
