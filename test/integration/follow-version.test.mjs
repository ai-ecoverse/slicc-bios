import { test } from 'node:test';
import { oldOwner } from './follow-version-fixture.mjs';

test(
  "a follower on the pinned 10.x agent of a SLICC on 7.x shows the agent's sentence as bios's own warning and stays refused in that follow session while the owner changes its access, the 7.x owner's cone still asks for its sudo, and the warning goes once the owner upgrades",
  {
    timeout: 60 * 60 * 1000,
  },
  (t) => oldOwner(t, '7.34.0')
);
