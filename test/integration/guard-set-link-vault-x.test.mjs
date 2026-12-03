import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('link', { group: 'vault-x', except: ['lagging'] }, (...row) => test(...row));
