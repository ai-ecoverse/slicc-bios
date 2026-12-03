import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('link', { group: 'apex', variants: ['lagging'] }, (...row) => test(...row));
