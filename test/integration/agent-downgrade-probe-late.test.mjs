import { test } from 'node:test';
import * as fixture from './agent-downgrade-main-fixture.mjs';
import { late } from './agent-downgrade-probe.mjs';

test('late', { timeout: 14 * 60 * 1000 }, (t) =>
  late(
    t,
    fixture,
    Array.from({ length: 70 }, (_, at) => at % 10)
  )
);
