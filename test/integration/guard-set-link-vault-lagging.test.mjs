import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('link', { group: 'vault', variants: ['lagging'] }, (...row) => test(...row));
