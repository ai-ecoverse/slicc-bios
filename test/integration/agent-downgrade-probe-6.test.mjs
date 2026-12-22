import { test } from 'node:test';
import { loop } from './agent-downgrade-probe.mjs';

test('loop', { timeout: 14 * 60 * 1000 }, (t) => loop(t, { pairs: 45, throttle: 1 }));
