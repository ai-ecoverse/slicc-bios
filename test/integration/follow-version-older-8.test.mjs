import { test } from 'node:test';
import { oldFollower } from './follow-version-fixture.mjs';

test(
  'a follower still on the genuine 8.13.0 agent of a SLICC on the pinned 10.x agent shows the agent’s EVERSION sentence as bios’s own warning, makes no further attempt in that follow session while the owner changes its access, and follows once it takes the pin',
  {
    timeout: 60 * 60 * 1000,
  },
  (t) => oldFollower(t, '8.13.0')
);
