import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootOpens, createUpdates } from '../../src/seed/updates.js';

const opensFor = (tab) => createUpdates({ opens: bootOpens(tab) }).opensAtBoot();

test('the Updates panel opens at boot for the tab that boots SLICC, unless it starts an agent at once', () => {
  assert.equal(opensFor({ owner: true, launching: false, shared: true }), true);
  assert.equal(opensFor({ owner: true, launching: true, shared: true }), false);
  assert.equal(opensFor({ owner: true, launching: false, shared: false }), true);
});

test('a tab that follows a shared kernel, and later takes it over, has already booted, so the Updates panel doesn’t open for it at boot', () => {
  assert.equal(opensFor({ owner: false, launching: false, shared: true }), false);
});

test('a tab that can’t share a kernel and waits its turn boots when the turn comes, so the Updates panel opens for it then', () => {
  assert.equal(opensFor({ owner: false, launching: false, shared: false }), true);
});
