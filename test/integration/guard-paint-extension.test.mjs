import { test } from 'node:test';
import { paint } from './guard-paint.mjs';

paint('extension', (...row) => test(...row));
