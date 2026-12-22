import { test } from 'node:test';
import * as fixture from './agent-downgrade-main-fixture.mjs';
import { late } from './agent-downgrade-probe.mjs';

test('late', { timeout: 14 * 60 * 1000 }, (t) =>
  late(
    t,
    fixture,
    [
      0, 5, 10, 15, 20, 25, 30, 35, 40, 50, 60, 80, 0, 5, 10, 15, 20, 25, 30, 35, 40, 50, 60, 80,
      -1, -1, -1,
    ]
  )
);
