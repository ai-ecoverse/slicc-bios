import { test } from 'node:test';
import { held, loop } from './agent-downgrade-probe.mjs';

test('held', { timeout: 10 * 60 * 1000 }, held);

test('loop', { timeout: 14 * 60 * 1000 }, (t) => loop(t, { pairs: 45, throttle: 1 }));
