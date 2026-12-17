import { test } from 'node:test';
import { refusingOwner } from './follow-version-fixture.mjs';

test(
  "a follower on the pinned 10.x agent of a SLICC on 7.x shows the agent's sentence as bios's own warning and stays refused in that follow session while the owner changes its access, and the 7.x owner's cone still asks for its sudo",
  {
    timeout: 30 * 60 * 1000,
  },
  (t) => refusingOwner(t, '7.34.0')
);
