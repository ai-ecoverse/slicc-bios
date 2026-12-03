import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'seven', variants: ['lagging'] }, (...row) => test(...row));
