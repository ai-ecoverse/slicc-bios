import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('link', { group: 'mixed', except: ['lagging'] }, (...row) => test(...row));
