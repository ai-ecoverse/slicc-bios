import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('devtools', { group: 'idp', variants: ['lagging'] }, (...row) => test(...row));
