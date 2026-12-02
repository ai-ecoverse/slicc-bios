import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'idp', variants: ['lagging'] }, (...row) => test(...row));
