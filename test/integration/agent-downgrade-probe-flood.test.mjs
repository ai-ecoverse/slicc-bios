import { test } from 'node:test';
import * as fixture from './agent-downgrade-main-fixture.mjs';
import { flood } from './agent-downgrade-probe.mjs';

test('flood', { timeout: 14 * 60 * 1000 }, (t) => flood(t, fixture, 60));
