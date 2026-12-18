import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FULL_SHARDS } from './fast-lane/lane.mjs';

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const ci = await read('.github/workflows/ci.yml');
const pkg = JSON.parse(await read('package.json'));
const pipeline = ci.slice(ci.indexOf('\n  ci:\n'));
const input = (name) => pipeline.match(new RegExp(`\\n {6}${name}: (.+)\\n`))?.[1];
const block = (name) => pipeline.match(new RegExp(`\\n {6}${name}: \\|\\n((?: {8}.*\\n)+)`))?.[1];
const renovate =
  "github.event.pull_request.user.login == 'renovate[bot]' && !startsWith(github.head_ref, 'renovate/ai-ecoverse-slicc-browsers-') && !startsWith(github.head_ref, 'renovate/ai-ecoverse-slicc-1.') && !startsWith(github.head_ref, 'renovate/ai-ecoverse-slicc-extension-')";
const subset = `needs.lane.outputs.lane == 'full' && ${renovate}`;
const LANE = {
  test: "github.event_name == 'merge_group' && needs.lane.outputs.glob && format('npm run test:lane -- ''{0}''', needs.lane.outputs.glob) || ",
  'test-glob': "github.event_name == 'merge_group' && needs.lane.outputs.glob || ",
  shards:
    "github.event_name == 'merge_group' && needs.lane.outputs.glob && fromJSON(needs.lane.outputs.shards) || ",
};
const lane = (name) =>
  input(name)?.match(
    /^\$\{\{ (github\.event_name == 'merge_group' && needs\.lane\.[^|]+\|\| )/
  )?.[1];
const pick = (name) =>
  input(name)
    ?.replace(LANE[name], '')
    .match(/^\$\{\{ (.+) && (.+) \|\| (.+) \}\}$/)
    ?.slice(1) ?? [];
const secrets = ['AWS_BEARER_TOKEN_BEDROCK', 'PIPELINE_RELEASE_SECRET_1']
  .map((name) => `      ${name}: \${{ secrets.${name} }}\n`)
  .join('');

test('CI uses the pinned shared pipeline; the cutover candidate, lease interop, vault drift, uv drift and the real-clock limits have independent workflows', async () => {
  assert.deepEqual(await readdir(new URL('../../.github/workflows/', import.meta.url)), [
    'ci.yml',
    'cutover-candidate.yml',
    'lease-interop.yml',
    'real-clock.yml',
    'uv-drift.yml',
    'vault-drift.yml',
  ]);
  assert.deepEqual(await readdir(new URL('../../.github/', import.meta.url)), [
    'slicc-extension-sign-in.json',
    'workflows',
  ]);
  const version = pkg.devDependencies['@ai-ecoverse/slicc-shared-web'];
  assert.match(version, /^3\.\d+\.\d+$/);
  assert.ok(
    ci.includes(
      `\n  ci:\n    needs: lane\n    if: \${{ !cancelled() }}\n    uses: ai-ecoverse/slicc-shared-web/.github/workflows/pipeline.yml@v${version}\n    secrets:\n${secrets}    with:\n`
    ),
    'the ci job calls the pipeline at the package version and passes it only the reviewers’ Bedrock token and release slot 1, each under its own name'
  );
  assert.deepEqual(ci.split('\njobs:\n')[1].match(/^ {2}[a-z-]+:$/gm), ['  lane:', '  ci:']);
});

test('the broker row is required whenever its inputs change, on PRs and main merge groups', async () => {
  const row = await read('.github/workflows/lease-interop.yml');
  assert.match(row, /on:\n {2}pull_request:\n {2}merge_group:\n {4}branches: \[main\]/);
  assert.match(row, /permissions:\n {2}contents: read/);
  assert.match(row, /git diff --name-only --no-renames "\$BASE\.\.\.\$HEAD"/);
  for (const path of [
    '.github/workflows/lease-interop.yml',
    'src/seed/lease-*.js',
    'src/seed/tray.js',
    'src/seed/os.js',
    'src/seed/requests.js',
    'test/integration/lease-interop/',
    'test/integration/lease-*.mjs',
    'test/integration/fake-hub.mjs',
  ])
    assert.ok(row.includes(path), path);
  assert.match(row, /if: needs\.paths\.outputs\.selected == 'true'/);
  assert.match(
    row,
    /node --test --test-timeout=120000 test\/integration\/lease-interop\/broker\.test\.mjs/
  );
  assert.match(
    row,
    /--test-global-setup=test\/integration\/global\.mjs test\/integration\/lease-interop\/seven\.test\.mjs/
  );
  assert.doesNotMatch(
    row,
    /continue-on-error|pull_request_target|secrets:|id-token:|environment:|workflow_dispatch/
  );
  for (const line of row.split('\n'))
    if (line.includes('uses:')) assert.match(line, /uses: actions\/[\w-]+@[0-9a-f]{40}$/);
});

test('the cutover candidate row runs whenever its inputs change, builds only the pinned kernel commit, and never gets a secret', async () => {
  const row = await read('.github/workflows/cutover-candidate.yml');
  const pins = JSON.parse(await read('test/integration/cutover-candidate/pins.json'));
  assert.match(pins.candidate.commit, /^[0-9a-f]{40}$/);
  assert.equal(pins.candidate.repo, 'ai-ecoverse/slicc-kernel');
  assert.match(pins.release.integrity, /^sha512-[A-Za-z0-9+/]+=*$/);
  assert.match(row, /on:\n {2}pull_request:\n {2}merge_group:\n {4}branches: \[main\]/);
  assert.match(row, /permissions:\n {2}contents: read/);
  assert.match(row, /git diff --name-only --no-renames "\$BASE\.\.\.\$HEAD"/);
  for (const path of [
    '.github/workflows/cutover-candidate.yml',
    'src/seed/cutover.js',
    'src/seed/writers.js',
    'src/seed/os.js',
    'test/integration/cutover-candidate/',
  ])
    assert.ok(row.includes(path), path);
  assert.match(row, /if: needs\.paths\.outputs\.selected == 'true'/);
  assert.match(row, /test "\$\(git -C kernel-candidate rev-parse HEAD\)" = "\$COMMIT"/);
  assert.match(row, /SLICC_CUTOVER_CANDIDATE: kernel-candidate\/dist/);
  assert.match(
    row,
    /--test-global-setup=test\/integration\/global\.mjs test\/integration\/cutover-candidate\/candidate\.test\.mjs/
  );
  assert.doesNotMatch(
    row,
    /continue-on-error|pull_request_target|secrets:|id-token:|environment:|workflow_dispatch/
  );
  for (const line of row.split('\n'))
    if (line.includes('uses:')) assert.match(line, /uses: actions\/[\w-]+@[0-9a-f]{40}$/);
});

test('cutover PM evidence runs the real Chrome cases in four independent preselected environments and uploads only their eleven state captures', async () => {
  const row = await read('.github/workflows/cutover-candidate.yml');
  const photos = row.split('\n  photos:\n')[1];
  assert.ok(row.includes('test/integration/cutover.test.mjs test/integration/bios.mjs'));
  assert.ok(
    row.includes('test/integration/cutover-lease.test.mjs test/integration/cutover-fixture.mjs')
  );
  for (const line of [
    "github.event_name == 'pull_request'",
    'timeout-minutes: 25',
    'fail-fast: false',
    'color: [light, dark]',
    'width: [1280, 420]',
    'SLICC_CUTOVER_PHOTO: ${{ matrix.color }}-${{ matrix.width }}',
    'test/integration/cutover.test.mjs test/integration/cutover-lease.test.mjs',
    'find artifacts/cutover artifacts/cutover-lease -name',
    '-eq 11',
    'artifacts/cutover*/*/cutover-*-${{ matrix.color }}-${{ matrix.width }}.png',
    'if-no-files-found: error',
  ])
    assert.ok(photos.includes(line), line);
});

test('vault drift compares vault-preview to the root pin on main and on a schedule, never on a pull request or merge group', async () => {
  const drift = await read('.github/workflows/vault-drift.yml');
  assert.match(
    drift,
    /^name: vault drift\n\non:\n {2}push:\n {4}branches: \[main\]\n {2}schedule:\n {4}- cron: "0 \*\/6 \* \* \*"\n\npermissions:\n {2}contents: read\n {2}issues: write\n/
  );
  assert.match(drift, /\njobs:\n {2}vault-drift:\n/);
  assert.match(drift, /vault-preview\.sliccy\.ai\/config\.json/);
  assert.match(drift, /devDependencies\['@ai-ecoverse\/slicc-vault'\]/);
  assert.match(drift, /vault drift: live/);
  assert.match(drift, /node test\/integration\/vault-drift-check\.mjs/);
  assert.match(drift, /actions\/setup-node@820762786026740c76f36085b0efc47a31fe5020/);
  assert.match(
    drift,
    /\n {10}if ! \[\[ "\$LIVE" =~ \^\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$ \]\]; then\n {12}echo "::error::vault-preview reported a non-semver version"\n {12}exit 1\n {10}fi\n/
  );
  assert.match(
    drift,
    /\n {6}- uses: actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\n {8}with:\n {10}persist-credentials: false\n/
  );
  for (const line of drift.split('\n')) {
    if (/^\s*#/.test(line)) assert.match(line, /^\s*# renovate:/);
    const used = line.match(/^\s+- uses:\s+(\S+)\s*$/);
    if (used) assert.match(used[1], /^[^@]+@[0-9a-f]{40}$/);
  }
  const check = await read('test/integration/vault-drift-check.mjs');
  assert.match(check, /\/fonts\/AdobeClean-Regular\.woff2/);
  assert.match(check, /\.wasm/);
  assert.match(check, /stripFrameAncestors|frame-ancestors <dynamic>/);
  assert.match(check, /Object\.entries\(expected\)/);
  assert.match(check, /vault drift: headers differ/);
});

test('the real-clock limits run nightly, by hand, and on a pull request that changes them; their cases run with read-only contents and no secret, and only the scheduled run on main may write the alert issue', async () => {
  const flow = await read('.github/workflows/real-clock.yml');
  assert.match(
    flow,
    /^name: real clock\n\non:\n {2}schedule:\n {4}- cron: "[^"]+"\n {2}workflow_dispatch:\n {2}pull_request:\n {4}paths:\n {6}- \.github\/workflows\/real-clock\.yml\n {6}- test\/integration\/real-clock\/\*\*\n {6}- src\/seed\/limits\.js\n\npermissions:\n {2}contents: read\n\n/
  );
  assert.doesNotMatch(flow, /pull_request_target|workflow_run/);
  const jobs = flow.split('\njobs:\n')[1];
  assert.deepEqual(jobs.match(/^ {2}[a-z-]+:$/gm), ['  plan:', '  case:', '  alert:']);
  const job = (name) =>
    jobs.match(new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\n)+)`, 'm'))?.[1] ?? '';
  const [plan, run, alert] = ['plan', 'case', 'alert'].map(job);
  assert.match(
    plan,
    /^ {4}if: github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.head\.repo\.full_name == github\.repository\n/
  );
  for (const body of [plan, run]) {
    assert.doesNotMatch(body, /permissions:|secrets\./);
    assert.match(body, /\n {4}timeout-minutes: /);
  }
  assert.match(
    run,
    /^ {4}needs: plan\n {4}name: real clock \/ \$\{\{ matrix\.case \}\}\n {4}runs-on: cloud-run-job\n/
  );
  assert.match(run, /\n {4}timeout-minutes: \$\{\{ matrix\.minutes \}\}\n/);
  assert.match(run, /include: \$\{\{ fromJSON\(needs\.plan\.outputs\.cases\) \}\}/);
  assert.match(run, /node test\/integration\/real-clock\/verdict\.mjs /);
  assert.match(
    alert,
    /^ {4}needs: \[plan, case\]\n {4}if: always\(\) && github\.event_name == 'schedule' && github\.ref == 'refs\/heads\/main'\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 10\n {4}permissions:\n {6}actions: read\n {6}contents: read\n {6}issues: write\n/
  );
  assert.equal(flow.match(/issues: write/g).length, 1);
  assert.equal(flow.match(/secrets\./g).length, 1);
  assert.match(alert, /\n {10}GH_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}\n/);
  assert.match(alert, /\n {8}run: node test\/integration\/real-clock\/alert\.mjs\n/);
  for (const line of flow.split('\n')) {
    assert.doesNotMatch(line, /^\s*#/);
    const used = line.match(/^\s+(?:- )?uses:\s+(\S+)\s*$/);
    if (used) assert.match(used[1], /^[^@]+@[0-9a-f]{40}$/);
    const node = line.match(/^\s+node-version: (.+)$/);
    if (node) assert.equal(node[1], input('node-version'));
    assert.ok(
      !/\$\{\{[^}]*\}\}/.test(line) || !/^\s+run:/.test(line),
      `no expression in a run line: ${line}`
    );
  }
});

test('CI runs on pull requests, merge groups and pushes to main, cancels a superseded run only on a pull request, and keys a pull request run by its number so it never joins main', () => {
  assert.match(
    ci,
    /\non:\n {2}pull_request:\n {4}types: \[opened, synchronize, reopened, ready_for_review\]\n {2}merge_group:\n {2}push:\n {4}branches: \[main\]\n/
  );
  assert.match(
    ci,
    /\nconcurrency:\n {2}group: ci-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}\n/
  );
  assert.doesNotMatch(ci, /workflow_dispatch|schedule:|workflow_run/);
  assert.match(
    ci,
    /\npermissions:\n {2}contents: write\n {2}actions: read\n {2}attestations: write\n {2}issues: write\n {2}pull-requests: write\n {2}statuses: write\n {2}id-token: write\n/
  );
});

test('the pipeline picks its runners, splits a merge group over 40 shards and a pull request over 20, and reviews no Renovate pull request', () => {
  for (const name of ['runs-on', 'review-renovate']) assert.equal(input(name), undefined, name);
  assert.doesNotMatch(ci, /vars\./);
  assert.equal(
    input('shards'),
    `\${{ ${LANE.shards}${subset} && 4 || github.event_name == 'merge_group' && 40 || 20 }}`
  );
  assert.equal(input('timeout-minutes'), '90');
  assert.match(input('review-prompt'), /^\|$/);
});

test('each shard runs three files at a time, and the split plans for the same three', () => {
  assert.equal(input('test-concurrency'), '3');
  for (const script of ['test', 'test:lane', 'test:renovate'])
    assert.match(pkg.scripts[script], /^node --test --test-concurrency=3 /, script);
});

test('the flaky-test hunter reruns up to three failing files per shard, and a flip of a guard or security row always stays red', async () => {
  assert.equal(input('flaky-retry'), '3');
  const strict = block('strict-tests')
    .trim()
    .split('\n')
    .map((line) => line.trim());
  assert.deepEqual(strict.slice(0, 2), ['**/*guard*.test.*', '**/*security*.test.*']);
  for (const refusals of ['capture', 'cdp', 'embedder', 'link', 'vault'])
    assert.ok(strict.includes(`**/${refusals}.test.mjs`), `${refusals}.test.mjs is strict`);
  const files = await readdir(new URL('./', import.meta.url));
  for (const glob of strict.slice(2)) {
    const [, name] = glob.match(/^\*\*\/([\w.-]+\.test\.mjs)$/) ?? [];
    assert.ok(name && files.includes(name), `${glob} names no test file`);
  }
});

test('the review prompt judges a dependency-only pull request on the suite and provenance, denying only a concrete defect', () => {
  const prompt = ci.slice(ci.indexOf('review-prompt: |'));
  assert.match(
    prompt,
    / {8}Dependency-only pull requests \(Renovate's, or a pin bump that changes only package\.json and lockfiles\): bios tests how seven wires a dependency in, not the dependency's own features \(#771\)\./
  );
  assert.match(prompt, /Don't ask for new tests of what the dependency does;/);
  assert.match(
    prompt,
    /Deny one only for a concrete defect: a test that fails, or is flaky, on the head because of the bump; a bios call site the bump breaks \(an API bios uses that was removed or changed\); a provenance or integrity mismatch; or a new install script\./
  );
  assert.match(prompt, /Notes, and anything you can't judge, are comments, never a denial\./);
});

test('the shards split exactly the files npm test runs, on the Node the package asks for, with Chrome for Testing and no browser download from Playwright or Puppeteer', () => {
  assert.deepEqual(pick('test'), [subset, "'npm run test:renovate'", "'npm test'"]);
  const [when, fast, full] = pick('test-glob');
  assert.equal(when, subset);
  assert.equal(full, "'test/integration/*.test.mjs'");
  assert.ok(pkg.scripts.test.endsWith(` ${full}`), pkg.scripts.test);
  assert.equal(pkg.scripts['test:renovate'], pkg.scripts.test.replace(full, fast));
  assert.equal(pkg.scripts['pretest:renovate'], pkg.scripts.pretest);
  assert.doesNotMatch(pkg.scripts.test, /NODE_OPTIONS/);
  const major = Number(pkg.engines.node.replace(/^>=/, ''));
  assert.match(input('node-version'), new RegExp(`^">=${major}\\.\\d+\\.\\d+ <${major + 1}"$`));
  assert.equal(pkg.scripts.pretest, 'slicc-cdp install-browser');
  assert.ok(pkg.devDependencies['@ai-ecoverse/slicc-cdp']);
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies'])
    for (const downloader of ['playwright', 'puppeteer'])
      assert.equal(pkg[field]?.[downloader], undefined, `${downloader} in ${field}`);
  for (const client of ['playwright-core', 'puppeteer-core'])
    assert.match(pkg.devDependencies[client] ?? '0.0.0', /^\d+\.\d+\.\d+$/, client);
});

test('seven is published only after a release, from the production environment, with the deploy token and nothing else', () => {
  assert.equal(input('release-environment'), 'production');
  assert.equal(input('release-secrets'), 'SLICC_BIOS_DEPLOY_TOKEN');
  const after = block('after-release');
  assert.ok(after, 'after-release is a block');
  assert.match(after, /\$RELEASE_VERSION/);
  assert.match(after, /: "\$\{SLICC_BIOS_DEPLOY_TOKEN:\?/);
  assert.match(after, /\n {8}node edge\/publish\.mjs main >> "\$GITHUB_STEP_SUMMARY"\n$/);
  assert.doesNotMatch(ci.replace(secrets, ''), /secrets\.|CLOUDFLARE_API_TOKEN=|wrangler/);
});

test('a pull request publishes its preview through the OIDC route in the pipeline’s deploy job, which gets no secret', () => {
  assert.equal(input('deploy'), 'node edge/publish.mjs preview >> "$GITHUB_STEP_SUMMARY"');
  assert.equal(input('deploy-secrets'), undefined);
});

test('semantic-release publishes to npm from the trusted ci.yml, with provenance', async () => {
  assert.equal(pkg.fledgling.workflow, 'ci.yml');
  assert.equal(pkg.fledgling.repo, 'ai-ecoverse/slicc-bios');
  assert.equal(pkg.publishConfig.provenance, true);
  const release = JSON.parse(await read('.releaserc.json'));
  assert.deepEqual(release.branches, ['main']);
  assert.ok(release.plugins.includes('@semantic-release/npm'));
  assert.doesNotMatch(JSON.stringify(release), /npmPublish/);
});

test('every job runs on Node 26.13 or later, which semantic-release 26 and its plugins require, so a runner’s cached 26.11 never passes for 26', async () => {
  const lock = JSON.parse(await read('package-lock.json'));
  const node = input('node-version').replace(/^"(.*)"$/, '$1');
  assert.equal(node, '>=26.13.0 <27');
  const [, floor] = node.match(/^>=(\d+\.\d+\.\d+) /);
  const parts = (version) => version.split('.').map(Number);
  const compare = (a, b) =>
    [0, 1, 2].map((at) => (parts(a)[at] ?? 0) - (parts(b)[at] ?? 0)).find((step) => step) ?? 0;
  const allows = (range, version) =>
    range.split('||').some((set) =>
      set
        .trim()
        .replace(/([<>=^]+) +/g, '$1')
        .split(/ +/)
        .every((term) => {
          const [, op, bound] = term.match(/^(>=|<|\^)(\d+(?:\.\d+){0,2})$/) ?? [];
          assert.ok(op, `${term} in ${range} is a comparator this test reads`);
          const step = compare(version, bound);
          if (op === '>=') return step >= 0;
          if (op === '<') return step < 0;
          return step >= 0 && parts(version)[0] === parts(bound)[0];
        })
    );
  const tool = lock.packages['node_modules/semantic-release'];
  assert.equal(tool.version, pkg.devDependencies['semantic-release']);
  const release = Object.entries(lock.packages).filter(([path]) =>
    /^node_modules\/(?:semantic-release|@semantic-release\/[\w-]+)$/.test(path)
  );
  const plugins = JSON.parse(await read('.releaserc.json')).plugins.map(
    (plugin) => [plugin].flat()[0]
  );
  for (const name of ['semantic-release', '@semantic-release/core', ...plugins])
    assert.ok(
      release.some(([path]) => path === `node_modules/${name}`),
      `${name} is in the lockfile`
    );
  for (const [path, { engines }] of release)
    assert.ok(allows(engines?.node ?? '>=0', floor), `${path} (${engines?.node}) runs on ${floor}`);
  for (const cached of ['26.11.1', '26.12.9']) {
    assert.ok(!allows(tool.engines.node, cached), `semantic-release refuses ${cached}`);
    assert.ok(!allows(node, cached), `${node} never takes a cached ${cached}`);
  }
  for (const version of ['26.13.0', '26.13.1', '26.20.0'])
    assert.ok(allows(node, version), `${node} takes ${version}`);
  assert.ok(!allows(node, '27.0.0'), `${node} stays on Node 26`);
  assert.ok(
    allows(pkg.engines.node, floor),
    `the package's engines (${pkg.engines.node}) take ${floor}`
  );
});

test('the workflows have no comments but renovate annotations', () => {
  for (const line of ci.split('\n')) if (/^\s*#/.test(line)) assert.match(line, /^\s*# renovate:/);
});

test('the guard-set vectors run as files per path, target group, detach variant and part, so the shards can balance them', async () => {
  const { ALL_TARGETS, GROUPS, groupTargets } = await import('./guard-groups.mjs');
  const groups = [...Object.keys(GROUPS), 'rest'];
  for (const group of groups) assert.ok(groupTargets(group).length, `empty ${group} shard`);
  assert.deepEqual(groups.flatMap(groupTargets).sort(), [...ALL_TARGETS].sort());
  const files = (await readdir(new URL('./', import.meta.url))).filter(
    (name) => name.startsWith('guard-set-') && name !== 'guard-set-parts.test.mjs'
  );
  const parts = new Map();
  for (const name of files) {
    const [, base, index] = name.match(/^(.+?)(?:-(\d+))?\.test\.mjs$/);
    parts.set(base, [...(parts.get(base) ?? []), index ? Number(index) : 0]);
  }
  const want = ['devtools', 'extension', 'link']
    .flatMap((path) =>
      groups.flatMap((group) => [
        `guard-set-${path}-${group}-lagging`,
        `guard-set-${path}-${group}`,
      ])
    )
    .sort();
  assert.deepEqual([...parts.keys()].sort(), want);
  for (const [base, list] of parts) {
    const sorted = list.sort((a, b) => a - b);
    const expected = sorted[0] === 0 ? [0] : sorted.map((_, at) => at + 1);
    assert.deepEqual(sorted, expected, `${base} is one file or parts 1 to n`);
  }
});

test('the pre-commit diff coverage measures every directory of code outside the tests: src and edge', () => {
  assert.deepEqual(pkg.slicc?.unitSources, ['src', 'edge']);
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n');
  const outside = tracked.filter(
    (path) =>
      /\.(?:m|c)?[jt]s$/.test(path) &&
      path.includes('/') &&
      !['test', ...pkg.slicc.unitSources].includes(path.split('/')[0])
  );
  assert.deepEqual(outside, [], 'code in a directory the diff coverage doesn’t measure');
});

test('a Renovate pin bump the fast lane would send to the full suite runs on its pull request only the files that caught a bump before, on 4 shards; one the fast lane takes runs every file on its pull request', async () => {
  const [, fast] = pick('test-glob');
  const [, names] = fast.match(/^'test\/integration\/\{([\w,-]+)\}\.test\.mjs'$/) ?? [];
  assert.ok(names, fast);
  const list = names.split(',');
  assert.deepEqual(list, [...new Set(list)].sort());
  const files = await readdir(new URL('./', import.meta.url));
  for (const name of list) assert.ok(files.includes(`${name}.test.mjs`), `${name}.test.mjs`);
  for (const name of ['pins', 'sweep', 'agent-downgrade', 'update', 'link', 'workflows'])
    assert.ok(list.includes(name), `${name} runs on every Renovate pull request`);
  assert.ok(!list.some((name) => name.startsWith('guard-set-')), 'guard-set runs in full only');
  assert.match(renovate, /^github\.event\.pull_request\.user\.login == 'renovate\[bot\]' && /);
  assert.doesNotMatch(renovate, /merge_group|event_name/);
  for (const name of Object.keys(LANE)) assert.equal(lane(name), LANE[name], name);
});

test("the fast lane reads only the pull request or merge group diff with main's copy of the lane, on a hosted runner with read-only contents and no secret, and only a merge group takes its glob", () => {
  const job = ci.split('\njobs:\n')[1].split('\n  ci:\n')[0];
  assert.match(
    job,
    /^ {2}lane:\n {4}if: github\.event_name == 'merge_group' \|\| github\.event_name == 'pull_request'\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 5\n {4}permissions:\n {6}actions: read\n {6}contents: read\n {6}pull-requests: read\n {4}outputs:\n {6}lane: \$\{\{ steps\.lane\.outputs\.lane \}\}\n {6}glob: \$\{\{ steps\.lane\.outputs\.glob \}\}\n {6}shards: \$\{\{ steps\.lane\.outputs\.shards \}\}\n/
  );
  assert.match(
    job,
    /\n {6}- uses: actions\/checkout@[0-9a-f]{40}\n {8}with:\n {10}fetch-depth: 2\n {10}persist-credentials: false\n\n {6}- run: git checkout --quiet --detach HEAD\^1\n\n {6}- uses: actions\/setup-node@/
  );
  assert.match(job, /\n {6}- run: npm ci --ignore-scripts\n/);
  assert.match(
    job,
    /\n {6}- id: lane\n {8}env:\n {10}HEAD: \$\{\{ github\.sha \}\}\n {10}EVENT: \$\{\{ github\.event_name \}\}\n {10}REF: \$\{\{ github\.event\.merge_group\.head_ref \}\}\n {10}GH_TOKEN: \$\{\{ github\.token \}\}\n {8}run: node test\/integration\/fast-lane\/lane\.mjs \|\| echo lane=full >> "\$GITHUB_OUTPUT"\n/
  );
  for (const [name, prefix] of Object.entries(LANE))
    assert.ok(
      prefix.startsWith("github.event_name == 'merge_group' && needs.lane.outputs.glob"),
      name
    );
  assert.doesNotMatch(job, /secrets\.|write|continue-on-error/);
  assert.equal(
    input('shards').match(/ \|\| (\d+) \}\}$/)?.[1],
    String(FULL_SHARDS),
    'a pull request runs the full suite on the shard count the lane asks of its run'
  );
  const [, few] =
    input('shards').match(
      / && ([0-9]+) \|\| github\.event_name == 'merge_group' && [0-9]+ \|\| [0-9]+ \}\}$/
    ) ?? [];
  assert.ok(Number(few) < FULL_SHARDS, `the Renovate subset runs on fewer shards: ${few}`);
  for (const line of job.split('\n')) {
    const used = line.match(/^\s+(?:- )?uses:\s+(\S+)\s*$/);
    if (used) assert.match(used[1], /^actions\/[\w-]+@[0-9a-f]{40}$/);
    const node = line.match(/^\s+node-version: (.+)$/);
    if (node) assert.equal(node[1], input('node-version'));
    assert.ok(
      !/\$\{\{/.test(line) || !/^\s+(?:- )?run:/.test(line),
      `no expression in a run line: ${line}`
    );
  }
  assert.equal(pkg.scripts['test:lane'], pkg.scripts.test.replace(/ '[^']+'$/, ''));
  assert.equal(pkg.scripts['pretest:lane'], pkg.scripts.pretest);
});
