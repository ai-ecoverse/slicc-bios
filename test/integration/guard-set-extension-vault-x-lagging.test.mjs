import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'vault-x', variants: ['lagging'] }, (...row) => test(...row));
