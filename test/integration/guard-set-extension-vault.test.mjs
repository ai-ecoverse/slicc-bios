import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'vault', except: ['lagging'] }, (...row) => test(...row));
