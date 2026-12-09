import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  checkedBytes,
  loadFixtureRunner,
  readRunnerInputs,
  requireRunnerPin,
} from './guard-runner-inputs.mjs';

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

test('both fixture imports apply offline with the published module already cached', async () => {
  const stock = await import('@ai-ecoverse/slicc-browsers/guard-runner');
  const standard = await loadFixtureRunner('standard');
  const link = await loadFixtureRunner('link');
  assert.notEqual(standard.run, stock.run);
  assert.notEqual(link.run, stock.run);
  assert.notEqual(link.run, standard.run);
  assert.equal(await import('@ai-ecoverse/slicc-browsers/guard-runner'), stock);
  readRunnerInputs();
  await assert.rejects(
    loadFixtureRunner('standard'),
    /cached or bypassed standard fixture: guard-runner\.mjs/
  );
});

test('the overlay is neither a standalone import nor a BIOS runtime or package input', () => {
  const root = new URL('../../', import.meta.url);
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const probe = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', "await import('./test/integration/guard-runner-inputs.mjs')"],
    { cwd: root, encoding: 'utf8', env, timeout: 10_000 }
  );
  assert.equal(probe.status, 1);
  assert.match(probe.stderr, /BIOS runner overlay is a node:test fixture/);
  const refs = spawnSync(
    'git',
    [
      'grep',
      '-IlE',
      'test/integration|guard-runner-inputs|overlay-chrome159-1.46.0',
      '--',
      'src',
      'edge',
    ],
    { cwd: root, encoding: 'utf8', timeout: 10_000 }
  );
  assert.equal(
    refs.status,
    1,
    `unexpected test fixture reference in ${refs.stdout || refs.stderr}`
  );
  const { files } = JSON.parse(readFileSync(new URL('package.json', root)));
  assert.ok(
    files.every((file) => file.startsWith('src/packages/') && !file.includes('..')),
    'published files must stay inside the package manifests'
  );
});
