import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '@ai-ecoverse/slicc-browsers/guard-runner';
import vectors from '@ai-ecoverse/slicc-browsers/guard-vectors.json' with { type: 'json' };
import { scopeFixture } from './guard-scope-fixture.mjs';

for (const route of ['devtools', 'extension', 'link']) {
  test(`the published offline command-scope row observes the ${route} guard on its own transport`, {
    timeout: 10000,
  }, async () => {
    const vector = vectors.vectors.find((v) => v.id === 'E8.scope-escape');
    const { results } = await run(
      { ...vectors, vectors: [vector] },
      {
        targets: { ordinary: 'https://ordinary.example', plain: 'https://plain.example' },
        clientFactory: () => assert.fail('the offline scope row requested a live transport'),
        variant: 'prompt',
        plannedTransport: route,
        fixture: {
          log: () => [],
          commandScopeTransport: route,
          openCommandScopeReplay: scopeFixture(route),
        },
      }
    );
    const [row] = results;
    assert.equal(results.length, 1);
    assert.deepEqual(
      [row.transport, row.control, row.guarded, row.live],
      [route, 'pass', 'pass', 'pass'],
      JSON.stringify(row)
    );
  });
}
