import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('link', { group: 'idp', variants: ['lagging'] }, (...row) => test(...row));
