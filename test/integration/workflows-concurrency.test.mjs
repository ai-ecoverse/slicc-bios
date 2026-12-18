import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const ci = await read('.github/workflows/ci.yml');
const pkg = JSON.parse(await read('package.json'));
const input = (name) =>
  ci.slice(ci.indexOf('\n  ci:\n')).match(new RegExp(`\\n {6}${name}: (.+)\\n`))?.[1];
const SHARED =
  'node --test --test-concurrency=3 --test-timeout=900000 --test-global-setup=test/integration/global.mjs';
const SOLO = `SLICC_TEST_SOLO=1 ${SHARED.replace('=3', '=1')} 'test/integration/capture*.test.mjs'`;

test('each shard runs three files at a time as the split plans, then the capture files one at a time after them, as the split plans with test-solo, keeping what the others left, and a lane runs one at a time', () => {
  assert.equal(input('test-concurrency'), '3');
  assert.equal(input('test-solo'), 'test/integration/capture*.test.mjs');
  const shared = "'test/integration/!(capture*).test.mjs'";
  assert.equal(pkg.scripts.test, `${SHARED} ${shared}; shared=$?; ${SOLO} && exit $shared`);
  const cwd = fileURLToPath(new URL('../../', import.meta.url));
  const files = (glob) => globSync(glob, { cwd }).sort();
  const parts = [shared.slice(1, -1), 'test/integration/capture*.test.mjs'].map(files);
  assert.ok(parts[1].length > 0);
  assert.deepEqual(parts.flat().sort(), files('test/integration/*.test.mjs'));
  const kept = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { mkdirSync, writeFileSync, existsSync } from 'node:fs'; mkdirSync('artifacts'); writeFileSync('artifacts/x', ''); await (await import(${JSON.stringify(fileURLToPath(new URL('global.mjs', import.meta.url)))})).globalSetup(); console.log(existsSync('artifacts/x'))`,
    ],
    {
      cwd: mkdtempSync(join(tmpdir(), 'solo-')),
      encoding: 'utf8',
      env: { ...process.env, SLICC_TEST_SOLO: '1' },
    }
  );
  assert.equal(kept.stdout.trim(), 'true', kept.stderr);
  assert.equal(pkg.scripts['test:lane'], SHARED.replace('=3', '=1'));
});
