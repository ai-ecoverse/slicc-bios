import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PINNED = ['src/packages/package.json', 'src/packages/agent/package.json'];
const root = new URL('../../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const config = JSON.parse(await read('renovate.json'));
const preset = JSON.parse(await read('node_modules/@ai-ecoverse/slicc-shared-web/default.json'));
const SIGN_IN_PIN = '.github/slicc-extension-sign-in.json';
const HARNESS = 'test/integration/real-extension.mjs';
const RECOMMENDED_IGNORES = [
  '**/node_modules/**',
  '**/bower_components/**',
  '**/vendor/**',
  '**/examples/**',
  '**/__tests__/**',
  '**/test/**',
  '**/tests/**',
  '**/__fixtures__/**',
  '**/.mise/locks/**',
  '**/.config/mise/locks/**',
];
const HOMESCOOP = /^@ai-ecoverse\/(wasi|wasix|wasm|py)-/;
const PYTHON = '@ai-ecoverse/wasix-python';
const DATA_TOOLS = 'src/packages/optional/projects/pydata/package.json';
const OWN = [
  '@ai-ecoverse/slicc-kernel',
  '@ai-ecoverse/slicc-agent',
  '@ai-ecoverse/slicc-spectrum',
];

const glob = (pattern) =>
  new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '\0')
      .replace(/\*/g, '[^/]*')
      .replace(/\0/g, '.*')}$`
  );

function effective(name, file, update = 'patch', packageName = name) {
  const result = {};
  for (const rule of config.packageRules) {
    if (rule.matchFileNames && !rule.matchFileNames.includes(file)) continue;
    if (rule.matchManagers && !rule.matchManagers.includes('npm')) continue;
    if (rule.matchDepNames && !rule.matchDepNames.some((p) => glob(p).test(name))) continue;
    if (rule.matchPackageNames && !rule.matchPackageNames.some((p) => glob(p).test(packageName)))
      continue;
    if (rule.matchUpdateTypes && !rule.matchUpdateTypes.includes(update)) continue;
    const { description, matchFileNames, matchPackageNames, matchUpdateTypes, ...rest } = rule;
    Object.assign(result, rest);
  }
  return result;
}

function ignoredBy(file, pattern) {
  const literal = /^\*\*\/([^*?[\]{}()!+@]+)\/\*\*$/.exec(pattern)?.[1];
  assert.ok(literal, `${pattern} is not a **/<path>/** ignore`);
  return file.includes(pattern) || `/${file}`.includes(`/${literal}/`);
}

function filePattern(pattern) {
  const regex = /^(!?)\/(.*)\/(i?)$/.exec(pattern);
  if (regex) {
    const compiled = new RegExp(regex[2], regex[3]);
    return (file) => compiled.test(file) !== (regex[1] === '!');
  }
  assert.doesNotMatch(pattern, /[*?[\]{}()!+@]/, `${pattern} is a glob with wildcards`);
  return (file) => file.toLowerCase() === pattern.toLowerCase();
}

function scanned() {
  return execFileSync('git', ['ls-files', '-s', '-z'], {
    cwd: fileURLToPath(root),
    encoding: 'utf8',
  })
    .split('\0')
    .filter((entry) => entry.startsWith('100'))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
    .filter((file) => !RECOMMENDED_IGNORES.some((pattern) => ignoredBy(file, pattern)));
}

async function extracted(files) {
  const deps = [];
  for (const manager of [...config.customManagers, ...preset.customManagers]) {
    assert.equal(manager.customType, 'regex');
    assert.equal(manager.matchStringsStrategy ?? 'any', 'any');
    const patterns = manager.managerFilePatterns.map(filePattern);
    for (const file of files.filter((one) => patterns.some((match) => match(one)))) {
      const text = await read(file);
      for (const source of manager.matchStrings)
        for (const { groups } of text.matchAll(new RegExp(source, 'g')))
          deps.push({
            file,
            depName: groups?.depName ?? manager.depNameTemplate,
            datasource: groups?.datasource ?? manager.datasourceTemplate,
            currentValue: groups?.currentValue,
            currentDigest: groups?.currentDigest,
          });
    }
  }
  return deps;
}

async function pins() {
  const found = [];
  for (const file of PINNED)
    for (const name of Object.keys(JSON.parse(await read(file)).dependencies ?? {}))
      if (name.startsWith('@ai-ecoverse/')) found.push([name, file]);
  return found;
}

test('renovate.json parses, extends the shared preset and names the two pinned package files; the optional catalog pins nothing', async () => {
  assert.deepEqual(config.extends, ['github>ai-ecoverse/slicc-shared-web']);
  assert.ok(!JSON.stringify(config).includes('src/packages/optional/package.json'));
  await assert.rejects(read('src/packages/optional/package.json'), { code: 'ENOENT' });
  await assert.rejects(read('src/packages/optional/package-lock.json'), { code: 'ENOENT' });
  assert.equal(config.ignoreDeps, undefined, 'holds are packageRules with a description');
  for (const rule of config.packageRules)
    assert.ok(rule.description?.length > 20, JSON.stringify(rule));
});

test('every @ai-ecoverse pin in the base set and /opt/agent bumps by itself and automerges its patches and minors; a new slicc-agent major requires manual review', async () => {
  const found = await pins();
  assert.ok(found.length >= 9, `${found.length} pins`);
  for (const file of PINNED)
    assert.ok(
      found.some(([, at]) => at === file),
      file
    );
  for (const [name, file] of found.filter(([name]) => name !== PYTHON)) {
    for (const update of ['patch', 'minor', 'major']) {
      const rule = effective(name, file, update);
      const held = name === '@ai-ecoverse/slicc-agent' && update === 'major';
      assert.equal(rule.automerge, !held, `${name} ${update} in ${file}`);
      assert.equal(rule.dependencyDashboardApproval, false, `${name} ${update} in ${file}`);
      assert.notEqual(rule.enabled, false, `${name} ${update} in ${file}`);
    }
  }
  assert.ok(found.some(([name]) => name === '@ai-ecoverse/slicc-agent'));
});

test('homescoop packages but Python are one daily PR; the kernel, slicc-agent and spectrum each get their own', async () => {
  const found = await pins();
  for (const [name, file] of found.filter(([name]) => HOMESCOOP.test(name) && name !== PYTHON)) {
    const rule = effective(name, file);
    assert.equal(rule.groupName, 'homescoop packages', name);
    assert.deepEqual(rule.schedule, ['* 0-5 * * *'], name);
  }
  for (const name of OWN) {
    const at = found.filter(([pinned]) => pinned === name);
    assert.ok(at.length, `${name} is pinned`);
    for (const [, file] of at) {
      const { groupName } = effective(name, file);
      assert.ok(
        groupName === undefined || groupName === name.split('/')[1],
        `${name}: ${groupName}`
      );
    }
  }
  assert.ok(found.some(([name]) => name === '@ai-ecoverse/wasi-pnpm'));
  assert.equal(effective('@ai-ecoverse/wasi-pnpm', PINNED[0]).groupName, 'homescoop packages');
});

test('every py-* of the Python data tools is one PR, opened from the dependency dashboard and never automerged, so 3.14 and 3.15 builds never mix; the catalog’s Python follows its range', async () => {
  const catalog = JSON.parse(await read('src/packages/optional/catalog.json'));
  assert.equal(catalog[PYTHON].range, '3.15.3');
  assert.equal(catalog[PYTHON].abi, 'cp315');
  const tools = Object.keys(JSON.parse(await read(DATA_TOOLS)).dependencies);
  assert.ok(
    tools.length >= 4 && tools.every((name) => name.startsWith('@ai-ecoverse/py-')),
    tools.join()
  );
  for (const [name, file] of tools.map((name) => [name, DATA_TOOLS])) {
    const rule = effective(name, file);
    assert.equal(rule.groupName, 'python and py-*', `${name} in ${file}`);
    assert.equal(rule.groupSlug, 'python', name);
    assert.equal(rule.automerge, false, name);
    assert.equal(rule.dependencyDashboardApproval, true, name);
    assert.deepEqual(rule.schedule, ['at any time'], name);
  }
  assert.equal(effective('@ai-ecoverse/wasm-bash', PINNED[0]).groupName, 'homescoop packages');
});

test('known breaks are holds with a reason and an issue: wasi-pnpm at 12.9.1 without -11 and -12, wasm-bash without 5.3.0-26, slicc-agent below 10.16.0', () => {
  const holds = config.packageRules.filter(
    (rule) => 'allowedVersions' in rule || rule.enabled === false || 'ignoreVersions' in rule
  );
  for (const rule of holds)
    assert.match(
      rule.description,
      /\b[\w-]+\/[\w-]+#\d+/,
      `${rule.matchPackageNames} names its issue`
    );
  const refused = (name, versions) => {
    const { allowedVersions } = effective(name, PINNED[0]);
    const [, not, pattern] = allowedVersions.match(/^(!?)\/(.+)\/$/);
    assert.doesNotMatch(pattern, /\(\?<?[=!]/, 'Renovate’s RE2 has no lookaround');
    return versions.map((version) => new RegExp(pattern).test(version) === (not === '!'));
  };
  assert.deepEqual(
    refused('@ai-ecoverse/wasi-pnpm', [
      '12.9.1-10',
      '12.9.1-11',
      '12.9.1-12',
      '12.9.1-13',
      '12.9.1-23',
      '12.9.1-24',
      '12.9.1-111',
      '12.29.0-1',
      '12.30.0-1',
    ]),
    [false, true, true, false, false, false, false, true, true]
  );
  assert.deepEqual(
    refused('@ai-ecoverse/wasm-bash', ['5.3.0-25', '5.3.0-26', '5.3.0-27', '5.3.0-260']),
    [false, true, false, false]
  );
  for (const update of ['patch', 'minor', 'major'])
    assert.equal(
      effective('@ai-ecoverse/slicc-agent', PINNED[1], update).allowedVersions,
      '<10.16.0',
      update
    );
});

test('the slicc-shared-web npm package and the pipeline ref in ci.yml move together in one PR, so the harness and the pipeline stay one release', () => {
  const rule = config.packageRules.find((rule) => rule.groupSlug === 'slicc-shared-web');
  assert.deepEqual(rule?.matchPackageNames, [
    '@ai-ecoverse/slicc-shared-web',
    'ai-ecoverse/slicc-shared-web',
  ]);
  assert.equal(rule.groupName, 'slicc-shared-web');
  assert.doesNotMatch(JSON.stringify(config), /cert-review|release-state|ci \/ test/);
});

test('Renovate scans what config:recommended leaves it: neither renovate.json nor the shared preset changes the ignored paths, the included paths or the managers', () => {
  assert.deepEqual(preset.extends, ['config:recommended']);
  for (const one of [config, preset])
    for (const key of ['ignorePaths', 'includePaths', 'ignorePresets', 'enabledManagers'])
      assert.equal(one[key], undefined, key);
  const files = scanned();
  assert.ok(files.includes(SIGN_IN_PIN));
  assert.ok(files.includes('src/installer.js'));
  assert.ok(!files.includes(HARNESS));
  assert.ok(!files.some((file) => file.startsWith('test/')));
  assert.deepEqual(files.filter(filePattern(HARNESS)), []);
});

test('Renovate finds one slicc-extension pin, the released sign-in tag and zip digest in .github/slicc-extension-sign-in.json, and tracks it with github-release-attachments', async () => {
  const manager = config.customManagers.find(
    (one) => one.datasourceTemplate === 'github-release-attachments'
  );
  assert.deepEqual(manager.managerFilePatterns, [SIGN_IN_PIN]);
  assert.equal(manager.versioningTemplate, 'semver');
  const pin = JSON.parse(await read(SIGN_IN_PIN));
  assert.deepEqual(Object.keys(pin), ['tag', 'sha256']);
  assert.match(pin.tag, /^v\d+\.\d+\.\d+$/);
  assert.match(pin.sha256, /^[a-f0-9]{64}$/);
  const found = (await extracted(scanned())).filter(
    (dep) =>
      dep.depName === 'ai-ecoverse/slicc-extension' ||
      dep.datasource === 'github-release-attachments'
  );
  assert.deepEqual(found, [
    {
      file: SIGN_IN_PIN,
      depName: 'ai-ecoverse/slicc-extension',
      datasource: 'github-release-attachments',
      currentValue: pin.tag,
      currentDigest: pin.sha256,
    },
  ]);
});

test('SIGN_IN_RELEASE comes only from the pin file; the fixed baseline and guard fixtures stay literal in real-extension.mjs, and Renovate reads none of them', async () => {
  const source = await read(HARNESS);
  assert.match(
    source,
    /^import signInRelease from '\.\.\/\.\.\/\.github\/slicc-extension-sign-in\.json' with \{ type: 'json' \};$/m
  );
  assert.match(
    source,
    /^export const SIGN_IN_RELEASE = tagged\(signInRelease\.tag, signInRelease\.sha256\);$/m
  );
  const fixed = [
    ...source.matchAll(
      /^export const (\w+) = (?:release|tagged)\(\s*'[^']+',\s*'[a-f0-9]{64}'\s*\);$/gm
    ),
  ].map((match) => match[1]);
  assert.deepEqual(fixed, [
    'SIGN_IN_BASELINE',
    'CURRENT_EXTENSION',
    'FRAME_EXTENSION',
    'FRAMEBUSTER_EXTENSION',
    'OLDER_FRAMEBUSTER_EXTENSION',
  ]);
  assert.deepEqual(await extracted([HARNESS]), []);
  for (const manager of [...config.customManagers, ...preset.customManagers])
    for (const pattern of manager.matchStrings)
      assert.deepEqual([...source.matchAll(new RegExp(pattern, 'g'))], [], pattern);
});

test('a bump of a jsDelivr pin in seven’s sources is a fix: commit, so it releases and reaches seven', async () => {
  const source = await read('src/installer.js');
  assert.match(source, /https:\/\/cdn\.jsdelivr\.net\/npm\/modern-tar@\d/);
  const rules = config.packageRules.filter(
    (rule) =>
      rule.matchManagers?.includes('custom.regex') &&
      rule.matchFileNames?.some((pattern) => glob(pattern).test('src/installer.js'))
  );
  assert.deepEqual(
    rules.map((rule) => rule.semanticCommitType),
    ['fix']
  );
  assert.equal(rules[0].matchPackageNames, undefined);
});

test('Renovate finds both modules the installer loads from jsDelivr, and moves its slicc-kernel in the PR that moves the base set’s and /opt/agent’s', async () => {
  const found = await extracted(['src/installer.js']);
  assert.deepEqual(
    found.map(({ depName, datasource }) => [depName, datasource]),
    [
      ['modern-tar', 'npm'],
      ['@ai-ecoverse/slicc-kernel', 'npm'],
    ]
  );
  const rules = config.packageRules.filter((rule) => rule.groupSlug === 'slicc-kernel');
  assert.deepEqual(
    rules.map((rule) => [rule.matchPackageNames, rule.matchFileNames, rule.matchManagers]),
    [[['@ai-ecoverse/slicc-kernel'], undefined, undefined]]
  );
});
