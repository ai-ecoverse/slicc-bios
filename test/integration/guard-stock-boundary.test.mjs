import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '@ai-ecoverse/slicc-browsers/guard-runner';
import set from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import { run as linked } from './guard-link-runner.mjs';
import { fixture, guardHost, ROW_MS, targets } from './guard-set.mjs';

for (const path of ['devtools', 'extension', 'link'])
  for (const subject of ['navigation', 'frames'])
    test(`${path}: stock registrations reach ordinary documents but not a protected destination or child (${subject})`, {
      timeout: 2 * ROW_MS,
    }, async (t) => {
      const host = await guardHost(t, path);
      const id = `E7.touched-tab.${subject}`;
      const vector = set.vectors.find((row) => row.id === id);
      assert.ok(vector?.targets.includes('vault'), `the pinned engine supplies ${id}@vault`);
      const execute = path === 'link' ? linked : run;
      const { results } = await execute(
        { ...set, vectors: [{ ...vector, targets: ['vault'] }] },
        {
          fixture,
          targets,
          variant: 'prompt',
          parallel: 1,
          plannedTransport: path,
          rowTimeoutMs: ROW_MS,
          browserInstance: host.browserInstance,
          clientFactory: host(path),
          capabilities: { touchedTabsStayOrdinary: true, forwardAudit: true },
        }
      );
      assert.equal(results.length, 1);
      const [row] = results;
      assert.deepEqual(
        [row.id, row.transport, row.control, row.guarded, row.live],
        [id, path, 'pass', 'pass', 'pass'],
        JSON.stringify({ why: row.why, errors: row.errors, observed: row.observations })
      );
    });
