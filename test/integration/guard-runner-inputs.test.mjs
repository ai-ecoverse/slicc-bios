import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkedBytes, readRunnerInputs, requireRunnerPin } from './guard-runner-inputs.mjs';

test('the 1.46.0 fixture inputs match the published runner export and its helper', () => {
  const inputs = readRunnerInputs();
  const runner = new URL(import.meta.resolve('@ai-ecoverse/slicc-browsers/guard-runner'));
  assert.ok(inputs['guard-runner.mjs'].equals(readFileSync(runner)), 'runner export differs');
  const helper = new URL('unparseable-url.mjs', runner);
  assert.ok(inputs['unparseable-url.mjs'].equals(readFileSync(helper)), 'helper differs');
});

test('another release of the same package is not the fixture pin', () => {
  assert.throws(
    () => requireRunnerPin({ name: '@ai-ecoverse/slicc-browsers', version: '1.46.1' }),
    /requires .*@1\.46\.0, got .*@1\.46\.1/
  );
});

test('a checksum mismatch names the file and both digests, not the source', () => {
  const expected = '0'.repeat(64);
  assert.throws(
    () => checkedBytes('fixture', Buffer.from('changed bytes'), expected),
    /^Error: fixture: expected SHA-256 0{64}, got [\da-f]{64}$/
  );
});
