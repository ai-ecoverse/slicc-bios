import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionConnection as stockConnection } from '../../src/seed/cdp.js';
import { loadConnection, ROUND, ROUND_MUTANTS } from './extension-connection-sessions-fixture.mjs';

for (const [name, run] of Object.entries(ROUND))
  test(`extension sessions: ${name}`, { timeout: 30000 }, async (t) => {
    (await run(t, stockConnection))();
  });

for (const [mutant, name, reason] of ROUND_MUTANTS)
  test(`extension sessions mutant: ${mutant}`, { timeout: 30000 }, async (t) => {
    const check = await ROUND[name](t, await loadConnection(mutant));
    assert.throws(check, reason);
  });
