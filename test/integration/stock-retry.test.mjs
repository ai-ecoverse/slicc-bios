import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

test('JUnit names the runnable stock route file when a client subtest fails', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'stock-retry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = ['devtools', 'extension', 'link', 'local'].map(
    (route) => `remote-cdp-stock-${route}.test.mjs`
  );
  for (const file of files) copyFileSync(new URL(file, import.meta.url), join(dir, file));
  writeFileSync(
    join(dir, 'remote-cdp-stock.mjs'),
    `export function stockChain(route) {
      const fail = () => { throw new Error('fixture failure'); };
      return { title: route, options: {}, run: (_, row) => row('Playwright', fail) };
    }`
  );
  const report = spawnSync(process.execPath, ['--test', '--test-reporter=junit', ...files], {
    cwd: dir,
    env: { ...process.env, NODE_OPTIONS: '', NODE_TEST_CONTEXT: undefined },
    timeout: 10000,
    encoding: 'utf8',
  });
  assert.ifError(report.error);
  assert.equal(report.status, 1, report.stderr || report.stdout);
  const failures = [
    ...report.stdout.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g),
  ].filter(
    ([, attrs, body = '']) =>
      / failure="fixture failure"/.test(attrs) ||
      /<failure\b[^>]* message="fixture failure"/.test(body)
  );
  const cwd = realpathSync(dir);
  assert.deepEqual(
    failures.map(([, attrs]) => resolve(cwd, / file="([^"]+)"/.exec(attrs)?.[1] ?? '')).sort(),
    files.map((file) => join(cwd, file)),
    report.stdout
  );
});
