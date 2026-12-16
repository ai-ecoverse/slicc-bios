import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownerUpgrades, PINNED, receipts } from './follow-version-fixture.mjs';

const EIGHT = '8.13.0';

test(
  'a follower on the pinned 10.x agent of a SLICC on the genuine 8.13.0 agent shows the agent’s EVERSION sentence and stays refused in that follow session, and follows once the owner upgrades; the owner’s profile marker and seven’s record go from 2 to 3, which shows what seven gates on, not how the agent’s data migrated',
  {
    timeout: 30 * 60 * 1000,
  },
  (t) =>
    ownerUpgrades(t, EIGHT, {
      before: async (owner) =>
        assert.deepEqual(await receipts(owner), {
          marker: { durableSchema: 2, agent: EIGHT },
          record: '2',
          by: { schema: 2, agent: EIGHT },
        }),
      after: async (owner) =>
        assert.deepEqual(await receipts(owner), {
          marker: { durableSchema: 3, profile: 1, agent: PINNED },
          record: '3',
          by: { schema: 3, agent: PINNED },
        }),
    })
);
