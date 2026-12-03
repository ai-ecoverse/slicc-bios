import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('link', { group: 'apex', except: ['lagging'] }, (...row) => test(...row));
