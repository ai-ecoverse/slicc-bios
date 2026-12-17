import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { check, DETECTORS, monthAfter } from './compat-check.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DUE = fileURLToPath(new URL('compat-due.mjs', import.meta.url));
const node = promisify(execFile);
const scratch = mkdtempSync(join(tmpdir(), 'compat-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const SHA = (text) => createHash('sha256').update(text).digest('hex');
const NPM = ['https://registry.npmjs.org', '@ai-ecoverse'].join('/');
const OLD_ZIP = SHA('old extension');
const CLI_TGZ = SHA('old cli');
const ISOLATED = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: ISOLATED }).trimEnd();

function tree(name, files) {
  const root = join(scratch, name);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof body === 'string' ? body : JSON.stringify(body, null, 2)
    );
  }
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '--', ...Object.keys(files));
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base');
  return root;
}

const base = {
  'package.json': {
    scripts: { 'test:renovate': "node --test 'test/integration/{keep,old}.test.mjs'" },
    devDependencies: { '@ai-ecoverse/slicc-cdp': '2.17.2' },
  },
  'src/packages/package.json': { dependencies: { '@ai-ecoverse/slicc-kernel': '1.2.0' } },
  'src/packages/package-lock.json': {
    packages: { 'node_modules/@ai-ecoverse/slicc-kernel': { version: '1.2.0' } },
  },
  'src/packages/agent/package.json': { dependencies: { '@ai-ecoverse/slicc-agent': '10.0.0' } },
  'test/integration/fixtures/agent-9.0.0/package.json': {
    dependencies: { '@ai-ecoverse/slicc-agent': '9.0.0', '@ai-ecoverse/slicc-kernel': '1.2.0' },
  },
  'test/integration/fixtures/agent-10.0.0/package.json': {
    dependencies: { '@ai-ecoverse/slicc-agent': '10.0.0' },
  },
  'test/integration/shared.mjs': 'export const shared = 1;\n',
  'test/integration/old-fixture.mjs':
    "import { shared } from './shared.mjs';\nexport const files = (v) => new URL(`fixtures/agent-${v}/`, import.meta.url) && shared;\n",
  'test/integration/old.test.mjs':
    "import { files } from './old-fixture.mjs';\nimport { shared } from './shared.mjs';\nfiles('9.0.0', shared);\n",
  'test/integration/keep.test.mjs':
    "import { files } from './old-fixture.mjs';\nimport { shared } from './shared.mjs';\nfiles('10.0.0', shared);\n",
  'test/integration/kernel.test.mjs': `const URL = '${NPM}/slicc-kernel/-/slicc-kernel-1.1.0.tgz';\nconst NOW = '${NPM}/slicc-kernel/-/slicc-kernel-1.2.0.tgz';\n`,
  'test/integration/real-extension.mjs': `export const realExtension = () => {};\nexport const OLD_EXTENSION = release(\n  '7.0.0',\n  '${OLD_ZIP}'\n);\n`,
  'test/integration/frames.test.mjs':
    "import { OLD_EXTENSION, realExtension } from './real-extension.mjs';\nrealExtension({ extension: OLD_EXTENSION });\n",
  'test/integration/cli.mjs': `export const CLI = {\n  version: '2.16.3',\n  sha256: '${CLI_TGZ}',\n};\nconst archive = \`${NPM}/slicc-cdp/-/slicc-cdp-\${CLI.version}.tgz\`;\n`,
  'test/integration/cli.test.mjs': "import { CLI } from './cli.mjs';\nCLI;\n",
  'test/integration/lease/pins.json': { release: '1.0.0' },
  'test/integration/lease/pinned.test.mjs': 'export {};\n',
  'test/integration/real-clock/old-clock.test.mjs':
    "import { files } from '../old-fixture.mjs';\nfiles('9.0.0');\n",
  'test/integration/real-clock/cases.json': [
    { case: 'keep', file: 'test/integration/real-clock/keep.test.mjs', tests: 1, minutes: 5 },
    { case: 'old', file: 'test/integration/real-clock/old-clock.test.mjs', tests: 1, minutes: 5 },
  ],
  'test/integration/real-clock-alert.test.mjs':
    "['keep', `${DIR}/keep.test.mjs`, 1],\n['old', `${DIR}/old-clock.test.mjs`, 1],\n",
  '.github/workflows/ci.yml':
    "      test-glob: 'test/integration/{keep,old}.test.mjs'\n      strict-tests: |\n        **/keep.test.mjs\n        **/old.test.mjs\n",
  'README.md': 'See old.test.mjs.\n',
};

const entry = (file, uses, introduced, guards = null) => ({
  file: `test/integration/${file}`,
  pinned: uses.join(', '),
  uses,
  introduced,
  expires: monthAfter(introduced),
  guards,
});
const manifest = {
  compat: [
    entry(
      'old.test.mjs',
      ['fixtures/agent-9.0.0'],
      '2026-12-12',
      'the follow warning today’s releases show'
    ),
    entry('real-clock/old-clock.test.mjs', ['fixtures/agent-9.0.0'], '2026-12-12'),
    entry('kernel.test.mjs', ['slicc-kernel 1.1.0'], '2026-12-20'),
    entry('lease/pinned.test.mjs', ['lease/pins.json'], '2026-12-20'),
  ],
  baselines: [
    {
      pinned: 'slicc-extension 7.0.0',
      source: 'github:ai-ecoverse/slicc-extension',
      file: 'test/integration/real-extension.mjs',
      version: '7.0.0',
      sha256: OLD_ZIP,
      introduced: '2026-12-10',
      expires: '2027-01-10',
    },
    {
      pinned: 'slicc-cdp 2.16.3',
      source: 'npm:@ai-ecoverse/slicc-cdp',
      file: 'test/integration/cli.mjs',
      version: '2.16.3',
      sha256: CLI_TGZ,
      introduced: '2026-12-20',
      expires: '2027-01-20',
    },
  ],
  notCounted: [],
};

test('every test that runs against a pinned release seven does not ship has an entry in compat.json whose month ends at most one month after it was introduced', () => {
  assert.deepEqual(Object.keys(DETECTORS), ['fixture', 'pins', 'extension', 'tarball']);
  const { problems, found } = check(ROOT);
  assert.deepEqual(problems, []);
  assert.ok(found.size > 0, 'the detectors found no pinned release at all');
});

test('the check names each pinned use without an entry by its detector, and refuses an entry past its month, a use the test dropped, and a baseline whose pin moved', () => {
  const root = tree('check', { ...base, 'test/integration/compat.json': {} });
  const { problems } = check(root);
  const missing = (file, use, detector) =>
    problems.some(
      (one) =>
        one.startsWith(`test/integration/${file} uses ${use} (${detector}: `) &&
        one.endsWith(
          'but test/integration/compat.json has no compat, baseline or notCounted entry for it'
        )
    );
  assert.ok(missing('old.test.mjs', 'fixtures/agent-9.0.0', 'fixture'), problems.join('\n'));
  assert.ok(missing('kernel.test.mjs', 'slicc-kernel 1.1.0', 'tarball'), problems.join('\n'));
  assert.ok(missing('frames.test.mjs', 'slicc-extension 7.0.0', 'extension'), problems.join('\n'));
  assert.ok(missing('cli.test.mjs', 'slicc-cdp 2.16.3', 'tarball'), problems.join('\n'));
  assert.ok(missing('lease/pinned.test.mjs', 'lease/pins.json', 'pins'), problems.join('\n'));
  assert.ok(!problems.some((one) => one.includes('keep.test.mjs')), problems.join('\n'));
  assert.equal(problems.length, 6, problems.join('\n'));

  writeFileSync(join(root, 'test/integration/compat.json'), JSON.stringify(manifest));
  assert.deepEqual(check(root).problems, []);
  const wrong = structuredClone(manifest);
  wrong.compat[2].expires = '2027-01-21';
  wrong.compat[3].uses = ['lease/other.json'];
  wrong.baselines[0].sha256 = CLI_TGZ;
  wrong.compat.push({ ...manifest.compat[2], file: 'test/integration/keep.test.mjs', guards: '' });
  writeFileSync(join(root, 'test/integration/compat.json'), JSON.stringify(wrong));
  assert.deepEqual(check(root).problems, [
    'compat test/integration/kernel.test.mjs: expires 2027-01-21 is more than one month after introduced 2026-12-20 (at most 2027-01-20)',
    'compat test/integration/lease/pinned.test.mjs: uses ["lease/other.json"] but the test uses ["lease/pins.json"]',
    "compat test/integration/keep.test.mjs: guards must be null or say what today's releases still hit",
    'compat test/integration/keep.test.mjs: uses ["slicc-kernel 1.1.0"] but the test uses []',
    `baseline slicc-extension 7.0.0: test/integration/real-extension.mjs has no '7.0.0' next to '${CLI_TGZ}'`,
    'test/integration/lease/pinned.test.mjs uses lease/pins.json (pins: a pins.json in the test’s own directory, which pins the releases every test there runs against; found in test/integration/lease/pins.json) but test/integration/compat.json has no compat, baseline or notCounted entry for it',
  ]);
  assert.equal(monthAfter('2027-01-31'), '2027-02-28');
  assert.equal(monthAfter('2026-12-17'), '2027-01-17');
});

test('compat-due prints, for a date, the entries whose month is up and the baselines whose month ends within a week, and refuses a date that isn’t YYYY-MM-DD', async () => {
  const root = tree('due', { 'test/integration/compat.json': manifest });
  const tool = join(root, 'test/integration/compat-due.mjs');
  copyFileSync(DUE, tool);
  const due = async (...args) => JSON.parse((await node('node', [tool, ...args])).stdout);
  assert.deepEqual(await due('--date', '2027-01-02'), {
    date: '2027-01-02',
    expired: [],
    baselines: [],
  });
  const soon = await due('--date', '2027-01-03');
  assert.deepEqual(soon.expired, []);
  assert.deepEqual(soon.baselines, [manifest.baselines[0]]);
  const later = await due('--date', '2027-01-12');
  assert.deepEqual(
    later.expired.map(({ file, pinned, introduced, expires, guards }) => [
      file,
      pinned,
      introduced,
      expires,
      guards,
    ]),
    [
      [
        'test/integration/old.test.mjs',
        'fixtures/agent-9.0.0',
        '2026-12-12',
        '2027-01-12',
        'the follow warning today’s releases show',
      ],
      [
        'test/integration/real-clock/old-clock.test.mjs',
        'fixtures/agent-9.0.0',
        '2026-12-12',
        '2027-01-12',
        null,
      ],
    ]
  );
  assert.deepEqual(later.baselines, [manifest.baselines[0]]);
  assert.deepEqual((await due('--date', '2027-01-13')).baselines, manifest.baselines);
  for (const date of [[], ['--date', '12.01.2027'], ['--date', '2027-13-01']])
    await assert.rejects(node('node', [tool, ...date]), /--date must be YYYY-MM-DD/);
});
