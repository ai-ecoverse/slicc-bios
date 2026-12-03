import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('link', { group: 'seven', variants: ['lagging'] }, (...row) => test(...row));
