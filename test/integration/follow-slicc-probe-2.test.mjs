import { test } from 'node:test';
import { probeRounds } from './follow-slicc-probe-fixture.mjs';

test(
  'probe 2: a cone’s slicc prompt through the link facade answers within seconds, round after round, also right after a vault put',
  {
    timeout: 40 * 60 * 1000,
  },
  (t) => probeRounds(t)
);
