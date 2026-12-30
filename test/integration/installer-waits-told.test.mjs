import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installed, NO_PROGRESS, shorter, TWO } from './installer-waits-fixture.mjs';

shorter({ STUCK_MS: 200, INSTALL_WAIT_MS: 60000 });

test('when the update that got no answer from the browser’s storage replaces the installer, one that still waits for it ends with the same error', {
  timeout: 60000,
}, async () => {
  const { deploy, freeze, tab, v2, whole } = await installed();
  freeze(TWO);
  const both = await Promise.all([1, 2].map(() => tab('packages', deploy(v2))));
  for (const { error } of both) assert.match(error, NO_PROGRESS);
  assert.equal((await tab('packages', deploy(v2))).error, undefined);
  await whole(v2);
});
