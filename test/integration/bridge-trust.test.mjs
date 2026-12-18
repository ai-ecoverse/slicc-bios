import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROWS } from './bridge-trust-fixture.mjs';

for (const [name, row] of Object.entries(ROWS)) {
  test(`bridge trust row: ${name}`, () => row(null));
  test(`bridge trust mutant: without the ${name} check, its row fails`, async () => {
    await assert.rejects(
      row(name),
      (error) => !String(error?.message).includes('is not in the source'),
      `the ${name} row passes without its check`
    );
  });
}
