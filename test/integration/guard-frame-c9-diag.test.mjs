import { test } from 'node:test';

process.env.GUARD_IDS = 'C9.frame-shown';
process.env.FRAME_C9_DIAG = '1';
const { shared } = await import('./guard-set.mjs');

shared('link', { group: 'rest', except: ['lagging'] }, (...row) => test(...row));
