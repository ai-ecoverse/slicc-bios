import { test } from 'node:test';
import { oldFollower } from './follow-version-fixture.mjs';

test(
  'a follower still on the genuine 8.13.0 agent of a SLICC on the pinned 10.x agent shows the agent’s EVERSION sentence as bios’s own warning, and follows once it takes the pin',
  {
    timeout: 30 * 60 * 1000,
  },
  (t) => oldFollower(t, '8.13.0')
);
