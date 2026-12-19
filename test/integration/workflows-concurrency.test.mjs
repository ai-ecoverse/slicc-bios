import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { passes } from './fast-lane/run.mjs';

const bare = () => {
  const vars = { ...process.env, NODE_OPTIONS: '' };
  delete vars.NODE_TEST_CONTEXT;
  return vars;
};

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const ci = await read('.github/workflows/ci.yml');
const pkg = JSON.parse(await read('package.json'));
const input = (name) =>
  ci.slice(ci.indexOf('\n  ci:\n')).match(new RegExp(`\\n {6}${name}: (.+)\\n`))?.[1];
const SHARED =
  'node --test --test-concurrency=3 --test-timeout=900000 --test-global-setup=test/integration/global.mjs';
const SOLO = `SLICC_TEST_SOLO=1 ${SHARED.replace('=3', '=1')} 'test/integration/capture*.test.mjs'`;

test('each shard runs three files at a time as the split plans, then the capture files one at a time after them, as the split plans with test-solo, keeping what the others left', () => {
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
});

test('a lane runs like the full suite: its files three at a time, then its capture files one at a time, as the split plans them', () => {
  assert.equal(pkg.scripts['test:lane'], 'node test/integration/fast-lane/run.mjs');
  const cwd = fileURLToPath(new URL('../../', import.meta.url));
  const planned = passes(
    ['test/integration/{pins,capture-camera,link,capture-sound}.test.mjs'],
    cwd
  );
  assert.deepEqual(planned, [
    {
      files: ['test/integration/link.test.mjs', 'test/integration/pins.test.mjs'],
      concurrency: Number(input('test-concurrency')),
      solo: false,
    },
    {
      files: [
        'test/integration/capture-camera.test.mjs',
        'test/integration/capture-sound.test.mjs',
      ],
      concurrency: 1,
      solo: true,
    },
  ]);
  for (const { files, solo } of planned)
    for (const file of files)
      assert.equal(globSync(input('test-solo'), { cwd }).includes(file), solo, file);
  assert.deepEqual(
    passes(['test/integration/{pins,link}.test.mjs'], cwd).map((pass) => pass.concurrency),
    [3]
  );
});

test('test:lane runs the shared pass, then the capture pass with the setup kept, and fails when either fails, after both ran', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-run-'));
  const log = join(dir, 'log');
  mkdirSync(join(dir, 'test/integration'), { recursive: true });
  writeFileSync(
    join(dir, 'test/integration/global.mjs'),
    `import { appendFileSync } from 'node:fs';
export function globalSetup() { appendFileSync(${JSON.stringify(log)}, \`setup solo=\${process.env.SLICC_TEST_SOLO ?? ''}\n\`); }
`
  );
  const file = (name) =>
    writeFileSync(
      join(dir, `test/integration/${name}.test.mjs`),
      `import { appendFileSync } from 'node:fs';
import { test } from 'node:test';
test(${JSON.stringify(name)}, () => {
  appendFileSync(${JSON.stringify(log)}, \`${name} solo=\${process.env.SLICC_TEST_SOLO ?? ''}\n\`);
  if (process.env.FAIL === ${JSON.stringify(name)}) throw new Error('failed on purpose');
});
`
    );
  for (const name of ['alpha', 'beta', 'capture-gamma']) file(name);
  const run = (fail) => {
    writeFileSync(log, '');
    const done = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('fast-lane/run.mjs', import.meta.url)), 'test/integration/*.test.mjs'],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...bare(), FAIL: fail },
        timeout: 60000,
      }
    );
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    return { status: done.status, lines, out: `${done.stdout}${done.stderr}` };
  };
  const ok = run('');
  assert.equal(ok.status, 0, ok.out);
  assert.deepEqual(ok.lines.slice(0, 1), ['setup solo='], ok.out);
  assert.deepEqual(ok.lines.slice(1, 3).sort(), ['alpha solo=', 'beta solo='], ok.out);
  assert.deepEqual(ok.lines.slice(3), ['setup solo=1', 'capture-gamma solo=1'], ok.out);
  for (const fail of ['beta', 'capture-gamma']) {
    const failed = run(fail);
    assert.notEqual(failed.status, 0, failed.out);
    assert.ok(failed.lines.includes('capture-gamma solo=1'), failed.out);
  }
  const none = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('fast-lane/run.mjs', import.meta.url)),
      'test/integration/nothing-*.test.mjs',
    ],
    { cwd: dir, encoding: 'utf8', env: bare(), timeout: 60000 }
  );
  assert.equal(none.status, 2);
  assert.match(none.stderr, /matches no test file/);
  const empty = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('fast-lane/run.mjs', import.meta.url))],
    { cwd: dir, encoding: 'utf8', env: bare(), timeout: 60000 }
  );
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /give the lane/);
});
