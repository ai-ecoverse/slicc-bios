import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready, run, shows } from './bios.mjs';
import { CANDIDATE, PINS, PUBLISHED } from './candidate.mjs';
import { session } from './candidate-session.mjs';
import { deployed } from './older-packages.mjs';
import { chrome } from './shell-fixture.mjs';

const seen = {};

for (const version of [PUBLISHED, CANDIDATE])
  test(`a longer session in the terminal with bash ${version}`, {
    timeout: 30 * 60 * 1000,
  }, async (t) => {
    const page = await chrome.page(t);
    deployed(chrome.overrides, PINS[version]);
    await boot(page, ['slicc:/home# ']);
    seen[version] = await session(page);
    await page.reload();
    await ready(page, ['slicc:/home# ']);
    await run(page, 'echo "after-reload=$RC."');
    await shows(page, 'after-reload=rc-42.');
    assert.deepEqual(
      Object.entries(seen[version]).filter(([, said]) => /^FAILED/.test(said)),
      []
    );
    console.log(`candidate: errors ${JSON.stringify(page.errors)}`);
    assert.deepEqual(page.errors, []);
  });

test('both builds behaved the same', () => assert.deepEqual(seen[CANDIDATE], seen[PUBLISHED]));
