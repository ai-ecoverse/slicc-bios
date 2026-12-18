import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionConnection as stockConnection } from '../../src/seed/cdp.js';
import {
  GUARDED,
  GUARDED_MUTANTS,
  loadConnection,
} from './extension-connection-sessions-fixture.mjs';

for (const [name, run] of Object.entries(GUARDED))
  test(`extension sessions: ${name}`, { timeout: 30000 }, async (t) => {
    (await run(t, stockConnection))();
  });

for (const [mutant, name, reason] of GUARDED_MUTANTS)
  test(`extension sessions guarded mutant: ${mutant}`, { timeout: 30000 }, async (t) => {
    const check = await GUARDED[name](t, await loadConnection(mutant));
    assert.throws(check, reason);
  });
