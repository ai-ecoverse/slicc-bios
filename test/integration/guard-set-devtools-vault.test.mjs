import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('devtools', { group: 'vault', except: ['lagging'] }, (...row) => test(...row));
