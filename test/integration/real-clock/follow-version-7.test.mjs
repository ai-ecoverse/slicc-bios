import { test } from 'node:test';
import { oldOwner } from '../follow-version-fixture.mjs';

test('on the real clock, a follower on the pinned 10.x agent of a SLICC on the genuine 7.34.0 agent shows the agent’s sentence as bios’s own warning and stays refused in that follow session, the 7.34.0 owner’s cone still asks for its sudo, and once the owner upgrades to the pinned agent the warning goes and the follower follows it again', {
  timeout: 25 * 60 * 1000,
}, async (t) => {
  await oldOwner(t, '7.34.0');
});
