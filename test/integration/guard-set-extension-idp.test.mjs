import { test } from 'node:test';
import { shared } from './guard-set.mjs';

shared('extension', { group: 'idp', except: ['lagging'] }, (...row) => test(...row));
