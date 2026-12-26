import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const FIXTURE = fileURLToPath(new URL('./security-dreams-live-fixture.mjs', import.meta.url));

for (const host of ['seven.sliccy.ai', 'www.sliccy.ai'])
  test(`${host} takes a dream: its user is added, its programs run and it reads the cone’s files`, async () => {
    const run = promisify(execFile)(process.execPath, [FIXTURE, host], { timeout: 120_000 });
    const { stdout } = await run;
    assert.deepEqual(JSON.parse(stdout.trim().split('\n').at(-1)), {
      name: 'dream-0123456789',
      runs: 'dream-0123456789',
      read: 'the cone’s note',
    });
  });
