import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('devtools', { group: 'seven', except: ['lagging'] }, (...row) => test(...row));
