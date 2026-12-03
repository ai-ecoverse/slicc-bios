import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'rest', except: ['lagging'] }, (...row) => test(...row));
