import { test } from 'node:test';
import { paintWithoutFrames } from './guard-paint.mjs';

paintWithoutFrames((...row) => test(...row));
