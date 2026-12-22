import { test } from 'node:test';
import * as fixture from './agent-downgrade-main-fixture.mjs';
import { broken } from './agent-downgrade-probe.mjs';

test('broken', { timeout: 14 * 60 * 1000 }, (t) => broken(t, 'main', fixture, 20));
