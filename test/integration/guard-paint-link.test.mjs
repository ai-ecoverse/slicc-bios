import { test } from 'node:test';
import { paint } from './guard-paint.mjs';

paint('link', (...row) => test(...row));
