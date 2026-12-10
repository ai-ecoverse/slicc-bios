import { test } from 'node:test';
import { paintWithLease } from './guard-paint.mjs';

paintWithLease((...row) => test(...row));
