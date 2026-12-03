import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'apex', except: ['lagging'] }, (...row) => test(...row));
