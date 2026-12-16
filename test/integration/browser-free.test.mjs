import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  browser,
  browserFree,
  changed,
  guarded,
  LINKS,
  link,
  outsideGit,
  PORTS,
  wrapper,
} from './browser-free.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'bios-browser-free-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const fixture = {
  'test/integration/chrome.mjs': "export const launch = () => 'chrome';\n",
  'test/integration/helper.mjs': "export { launch } from './chrome.mjs';\n",
  'test/integration/fake.mjs': 'export const fake = 1;\n',
  'src/seed/guard.js': 'export const guardProtected = 1;\n',
  'test/integration/through-helper.test.mjs': "import { launch } from './helper.mjs';\nlaunch();\n",
  'test/integration/playwright.test.mjs':
    "import { chromium } from 'playwright-core';\nchromium;\n",
  'test/integration/harness.test.mjs':
    "import { launch } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/index.mjs';\nlaunch;\n",
  'test/integration/relative-glob.test.mjs': 'const name = 1;\nawait import(`./${name}.mjs`);\n',
  'test/integration/node.test.mjs':
    "import { fake } from './fake.mjs';\nimport { serve } from '../../node_modules/@ai-ecoverse/slicc-shared-web/harness/server.mjs';\nconst { guardProtected } = await import(process.env.GUARD_SOURCE ?? '../../src/seed/guard.js');\nconst mutant = await import(`${new URL('guard.js', import.meta.url).href}?m=1`);\nfake; serve; guardProtected; mutant;\n",
};

test('a test file is browser-free only when nothing it imports launches Chrome', (t) => {
  const root = tree(t, fixture);
  assert.equal(
    browser(root, 'test/integration/through-helper.test.mjs'),
    'test/integration/helper.mjs imports test/integration/chrome.mjs'
  );
  assert.match(browser(root, 'test/integration/playwright.test.mjs'), /playwright-core$/);
  assert.match(browser(root, 'test/integration/harness.test.mjs'), /harness\/index\.mjs$/);
  assert.match(browser(root, 'test/integration/relative-glob.test.mjs'), /names at run time$/);
  assert.equal(browser(root, 'test/integration/node.test.mjs'), undefined);
  assert.deepEqual(browserFree(root), ['test/integration/node.test.mjs']);
});

test('a wrapper imports the fallback of a run-time import first, so the coverage hook sees the module it covers', (t) => {
  const root = tree(t, fixture);
  const { path, text } = wrapper(root, 'test/integration/node.test.mjs');
  assert.equal(path, join(root, LINKS, 'node.test.mjs'));
  assert.equal(
    text,
    "import '../../../src/seed/guard.js';\nimport '../../integration/node.test.mjs';\n"
  );
});

test('linking writes wrappers for the wanted browser-free files only, and leaves the rest of test/unit alone', (t) => {
  const root = tree(t, {
    ...fixture,
    'test/unit/mine.test.mjs': "import '../../src/seed/guard.js';\n",
    [`${LINKS}/stale.test.mjs`]: "import '../../integration/stale.test.mjs';\n",
  });
  const linked = link(
    root,
    new Set(['test/integration/node.test.mjs', 'test/integration/through-helper.test.mjs'])
  );
  assert.deepEqual(linked, ['test/integration/node.test.mjs']);
  assert.ok(existsSync(join(root, LINKS, 'node.test.mjs')));
  assert.ok(!existsSync(join(root, LINKS, 'stale.test.mjs')));
  assert.ok(!existsSync(join(root, LINKS, 'through-helper.test.mjs')));
  assert.equal(
    readFileSync(join(root, 'test/unit/mine.test.mjs'), 'utf8'),
    "import '../../src/seed/guard.js';\n"
  );
});

test('the changed files are the branch’s test files since origin/main, staged, unstaged or new, even from inside a git hook', (t) => {
  const root = tree(t, fixture);
  const decoy = tree(t, {});
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
  const git = (...args) =>
    execFileSync('git', [...identity, '-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: outsideGit(process.env),
    });
  execFileSync('git', ['init', '-q', decoy], { env: outsideGit(process.env) });
  const hook = { GIT_DIR: join(decoy, '.git'), GIT_INDEX_FILE: join(decoy, '.git', 'index') };
  Object.assign(process.env, hook);
  t.after(() => {
    for (const key of Object.keys(hook)) delete process.env[key];
  });
  git('init', '-q');
  git('add', '--', ...Object.keys(fixture));
  git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(join(root, 'test/integration/node.test.mjs'), 'export {};\n');
  git('commit', '-q', '-am', 'branch');
  writeFileSync(join(root, 'test/integration/playwright.test.mjs'), 'export {};\n');
  writeFileSync(join(root, 'test/integration/new.test.mjs'), 'export {};\n');
  writeFileSync(join(root, 'src/seed/guard.js'), 'export const guardProtected = 2;\n');
  assert.deepEqual([...changed(root)].sort(), [
    'test/integration/new.test.mjs',
    'test/integration/node.test.mjs',
    'test/integration/playwright.test.mjs',
  ]);
  const refs = execFileSync('git', ['-C', decoy, 'for-each-ref'], {
    encoding: 'utf8',
    env: outsideGit(process.env),
  });
  assert.equal(refs, '', 'the hook’s own repository is left alone');
});

test('a guarded run gets a CHROME_PATH that is not a file and the integration ports, so a stray launch fails at once', (t) => {
  const root = tree(t, {});
  const probe = join(root, 'probe.mjs');
  writeFileSync(
    probe,
    "import { existsSync } from 'node:fs';\nprocess.exit(process.env.CHROME_PATH && !existsSync(process.env.CHROME_PATH) && process.env.SLICC_CDP_PORTS === process.argv[2] ? 0 : 3);\n"
  );
  assert.equal(guarded(root, process.execPath, [probe, PORTS]), 0);
});

test('in this repository, no browser-free file reaches chrome.mjs, and the guard and repo-rule files are browser-free', () => {
  const free = browserFree(ROOT);
  for (const file of [
    'test/integration/guard-catalog-zones.test.mjs',
    'test/integration/workflows.test.mjs',
    'test/integration/pins.test.mjs',
    'test/integration/browser-free.test.mjs',
  ])
    assert.ok(free.includes(file), file);
  for (const file of ['test/integration/boot.test.mjs', 'test/integration/stock-clients.test.mjs'])
    assert.ok(!free.includes(file), file);
  for (const file of free) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    assert.doesNotMatch(text, /^import .* from '\.\/chrome\.mjs';$/m, file);
  }
});
