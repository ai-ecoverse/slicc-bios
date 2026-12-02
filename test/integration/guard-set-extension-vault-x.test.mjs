import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'vault-x', except: ['lagging'] }, (...row) => test(...row));
