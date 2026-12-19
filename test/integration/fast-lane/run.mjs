import { spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { argv, env, execPath, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

export const SOLO = /(^|\/)capture[^/]*\.test\.mjs$/;
const COMMON = ['--test-timeout=900000', '--test-global-setup=test/integration/global.mjs'];

export function passes(patterns, cwd = process.cwd()) {
  const files = [...new Set(globSync(patterns, { cwd }))].sort();
  return [
    { files: files.filter((file) => !SOLO.test(file)), concurrency: 3, solo: false },
    { files: files.filter((file) => SOLO.test(file)), concurrency: 1, solo: true },
  ].filter((pass) => pass.files.length > 0);
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  const patterns = argv.slice(2);
  if (patterns.length === 0) {
    console.error('test:lane: give the lane’s test files or globs');
    exit(2);
  }
  const planned = passes(patterns);
  if (planned.length === 0) {
    console.error(`test:lane: ${patterns.join(' ')} matches no test file`);
    exit(2);
  }
  let status = 0;
  for (const pass of planned) {
    const run = spawnSync(
      execPath,
      ['--test', `--test-concurrency=${pass.concurrency}`, ...COMMON, ...pass.files],
      {
        stdio: 'inherit',
        env: pass.solo && planned.length > 1 ? { ...env, SLICC_TEST_SOLO: '1' } : env,
      }
    );
    const code = run.status ?? 1;
    if (code !== 0 && status === 0) status = code;
  }
  exit(status);
}
