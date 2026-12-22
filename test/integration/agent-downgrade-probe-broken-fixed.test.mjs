import { test } from 'node:test';
import * as fixture from './agent-downgrade-fixture.mjs';
import { broken } from './agent-downgrade-probe.mjs';

test('broken', { timeout: 14 * 60 * 1000 }, (t) => broken(t, 'fixed', fixture, 20));
