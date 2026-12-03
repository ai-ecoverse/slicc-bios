import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('link', { group: 'rest', variants: ['lagging'] }, (...row) => test(...row));
