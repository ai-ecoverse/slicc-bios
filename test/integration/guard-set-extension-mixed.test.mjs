import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'mixed', except: ['lagging'] }, (...row) => test(...row));
