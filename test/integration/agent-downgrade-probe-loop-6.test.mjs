import { test } from 'node:test';
import * as fixture from './agent-downgrade-fixture.mjs';
import { loop } from './agent-downgrade-probe.mjs';

test('loop', { timeout: 14 * 60 * 1000 }, (t) => loop(t, fixture, { pairs: 18, throttle: 4 }));
