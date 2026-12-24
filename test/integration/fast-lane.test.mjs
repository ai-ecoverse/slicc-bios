import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { browserFree, outsideGit } from './browser-free.mjs';
import { FULL_SHARDS, MAP, owners, SIGN_IN } from './fast-lane/lane.mjs';
import { reach } from './fast-lane/reach.mjs';

const node = promisify(execFile);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LANE = join(ROOT, 'test/integration/fast-lane/lane.mjs');
const read = (path) => readFile(join(ROOT, path), 'utf8');
const scratch = mkdtempSync(join(tmpdir(), 'fast-lane-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const pkg = JSON.parse(await read('package.json'));
const lock = JSON.parse(await read('package-lock.json'));
const signIn = JSON.parse(await read(SIGN_IN));
const GATED = new RegExp(
  (await read('test/integration/pins-fixture.mjs')).match(/\nconst GATED =\n {2}\/(.+)\/;\n/)[1]
);

const git = (cwd, ...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=fast lane',
      '-c',
      'user.email=fast-lane@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, encoding: 'utf8', env: outsideGit(process.env) }
  ).trim();

function put(dir, files) {
  const paths = Object.keys(files);
  for (const [path, text] of Object.entries(files)) {
    const at = join(dir, path);
    if (text === null) rmSync(at, { force: true });
    else {
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, typeof text === 'string' ? text : `${JSON.stringify(text, null, 2)}\n`);
    }
  }
  if (paths.length) git(dir, 'add', '-A', '--', ...paths);
}

function repo(change) {
  const dir = mkdtempSync(join(scratch, 'repo-'));
  git(dir, 'init', '--quiet', '--initial-branch=main');
  put(dir, {
    'package.json': pkg,
    'package-lock.json': lock,
    [SIGN_IN]: signIn,
    'src/bios.js': 'export {};\n',
    'test/integration/quiet.test.mjs': "import { test } from 'node:test';\n",
    'test/integration/page.test.mjs': "import { launch } from './chrome.mjs';\n",
  });
  git(dir, 'commit', '--quiet', '-m', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  put(dir, change(structuredClone({ pkg, lock, signIn })));
  git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'head');
  return { dir, base, head: git(dir, 'rev-parse', 'HEAD') };
}

async function lane(change, shas = (base, head) => ({ BASE: base, HEAD: head })) {
  const { dir, base, head } = repo(change);
  const output = join(dir, 'output');
  writeFileSync(output, '');
  const { stdout } = await node('node', [LANE], {
    cwd: dir,
    env: { ...outsideGit(process.env), ...shas(base, head), GITHUB_OUTPUT: output },
  });
  const lines = readFileSync(output, 'utf8').split('\n').filter(Boolean);
  return { said: stdout.trim(), ...Object.fromEntries(lines.map((line) => line.split(/=(.*)/s))) };
}

const bump = (name, version) => (old) => {
  old.pkg.devDependencies[name] = version;
  old.lock.packages[''].devDependencies[name] = version;
  Object.assign(old.lock.packages[`node_modules/${name}`], {
    version,
    integrity: `sha512-${Buffer.from(`${name}@${version}`).toString('base64')}`,
  });
  return { 'package.json': old.pkg, 'package-lock.json': old.lock };
};

test('a tooling bump runs lint and the browser-free tests on 2 shards', async () => {
  const ran = await lane(bump('@biomejs/biome', '9.9.9'));
  assert.deepEqual(
    [ran.lane, ran.glob, ran.shards],
    ['tooling', 'test/integration/quiet.test.mjs', '2'],
    ran.said
  );
  assert.equal(
    ran.said,
    'fast lane: tooling for @biomejs/biome: lint, the browser-free tests on 2 shards'
  );
});

test('a runtime pin runs the browser-free tests and every file that reaches the package, on its shards', async () => {
  const ran = await lane(bump('@ai-ecoverse/slicc', '9.9.9'));
  const files = ['quiet', ...MAP.packages['@ai-ecoverse/slicc'].tests].sort();
  assert.deepEqual(
    [ran.lane, ran.glob, ran.shards],
    ['pins', `test/integration/{${files.join(',')}}.test.mjs`, '30'],
    ran.said
  );
});

test('the extension sign-in pin runs the browser-free tests and the real-extension sign-in hold row, with lint', async () => {
  const ran = await lane((old) => ({
    [SIGN_IN]: { ...old.signIn, tag: 'v9.9.9', sha256: 'f'.repeat(64) },
  }));
  assert.deepEqual(
    [ran.lane, ran.glob, ran.shards],
    ['pins', 'test/integration/{guard-sign-in-extension-real,quiet}.test.mjs', '2'],
    ran.said
  );
});

test('every other group runs the full suite and says why', async (t) => {
  const cases = [
    [
      'a source file',
      () => ({ 'src/bios.js': 'export const x = 1;\n' }),
      'the group changes src/bios.js',
    ],
    [
      "seven's own pins",
      () => ({ 'src/packages/package.json': '{}\n' }),
      'the group changes src/packages/package.json',
    ],
    [
      'a script',
      (old) => ({ 'package.json': { ...old.pkg, scripts: { ...old.pkg.scripts, x: 'true' } } }),
      'package.json changes more than devDependencies',
    ],
    [
      'a new devDependency',
      (old) => ({
        'package.json': { ...old.pkg, devDependencies: { ...old.pkg.devDependencies, x: '1.0.0' } },
      }),
      'package.json adds or removes a devDependency',
    ],
    [
      'a gated pin',
      bump('@ai-ecoverse/slicc-cdp', '9.9.9'),
      '@ai-ecoverse/slicc-cdp has no fast lane',
    ],
    [
      'a package the harness reaches',
      bump('ws', '9.9.9'),
      '@ai-ecoverse/slicc-shared-web has no fast lane',
    ],
    [
      'a lockfile entry no devDependency reaches',
      (old) => {
        old.lock.packages['node_modules/stray'] = { version: '1.0.0' };
        return { 'package-lock.json': old.lock };
      },
      'no devDependency reaches the changed node_modules/stray',
    ],
    [
      'a new install script',
      (old) => {
        const changed = bump('@biomejs/biome', '9.9.9')(old);
        old.lock.packages['node_modules/@biomejs/biome'].hasInstallScript = true;
        return changed;
      },
      'package-lock.json gives node_modules/@biomejs/biome an install script',
    ],
    ['no change', () => ({}), 'the group changes no file'],
  ];
  for (const [name, change, why] of cases)
    await t.test(name, async () => {
      const ran = await lane(change);
      assert.equal(ran.lane, 'full', ran.said);
      assert.equal(ran.glob, undefined);
      assert.ok(ran.said.includes(why), `${ran.said} names ${why}`);
    });
});

test("a pull request's merge commit is read against its first parent, so the pull request runs the full suite exactly when the queue would take the fast lane", async () => {
  const fast = await lane(bump('@biomejs/biome', '9.9.9'), (_, head) => ({ HEAD: head }));
  assert.deepEqual(
    [fast.lane, fast.glob],
    ['tooling', 'test/integration/quiet.test.mjs'],
    fast.said
  );
  const full = await lane(
    () => ({ 'src/bios.js': 'export const y = 2;\n' }),
    (_, head) => ({ HEAD: head })
  );
  assert.equal(full.lane, 'full', full.said);
});

function github() {
  const state = { head: 'a'.repeat(40), runs: [], jobs: [], fail: false, calls: [] };
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://github.test');
    state.calls.push(`${url.pathname}${url.search}`);
    const reply = (status, value) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (state.fail) return reply(502, {});
    if (url.pathname === '/repos/o/r/pulls/12') return reply(200, { head: { sha: state.head } });
    if (url.pathname === '/repos/o/r/actions/workflows/ci.yml/runs')
      return reply(200, { workflow_runs: state.runs });
    if (url.pathname === '/repos/o/r/actions/runs/77/jobs') return reply(200, { jobs: state.jobs });
    return reply(404, {});
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      after(() => server.close());
      resolve({ state, api: `http://127.0.0.1:${server.address().port}` });
    })
  );
}

const shardJobs = (count, conclusion = 'success') => [
  { name: 'ci / integration', conclusion: 'success' },
  { name: 'ci / lint', conclusion: 'success' },
  ...Array.from({ length: count }, (_, at) => ({ name: `ci / test (${at})`, conclusion })),
];

test("in the merge queue a fast lane needs its pull request's latest completed run on the same head to have passed the full suite; otherwise the entry runs the full suite and says why", async () => {
  const { state, api } = await github();
  const queued =
    (ref = `refs/heads/gh-readonly-queue/main/pr-12-${'b'.repeat(40)}`) =>
    (base, head) => ({
      BASE: base,
      HEAD: head,
      EVENT: 'merge_group',
      REF: ref,
      GH_TOKEN: 'token',
      GITHUB_API_URL: api,
      GITHUB_REPOSITORY: 'o/r',
    });
  const biome = bump('@biomejs/biome', '9.9.9');
  state.runs = [{ id: 77, head_sha: state.head, conclusion: 'success' }];
  state.jobs = shardJobs(FULL_SHARDS);
  const fast = await lane(biome, queued());
  assert.deepEqual(
    [fast.lane, fast.glob],
    ['tooling', 'test/integration/quiet.test.mjs'],
    fast.said
  );
  assert.ok(
    state.calls.includes(
      `/repos/o/r/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${state.head}&status=completed&per_page=1`
    )
  );
  assert.ok(state.calls.includes('/repos/o/r/actions/runs/77/jobs?filter=latest&per_page=100'));
  const cases = [
    [
      'the subset',
      () => {
        state.jobs = shardJobs(4);
      },
      `#12's latest ci.yml run on ${state.head} (77) passed 4 of 4 test shards, not the full suite's ${FULL_SHARDS}`,
    ],
    [
      'a failed shard',
      () => {
        state.jobs = [
          ...shardJobs(FULL_SHARDS - 1),
          { name: `ci / test (${FULL_SHARDS - 1})`, conclusion: 'failure' },
        ];
      },
      `passed ${FULL_SHARDS - 1} of ${FULL_SHARDS} test shards`,
    ],
    [
      'no integration verdict',
      () => {
        state.jobs = shardJobs(FULL_SHARDS).filter((job) => job.name !== 'ci / integration');
      },
      'has no passing ci / integration',
    ],
    [
      'a failed run',
      () => {
        state.jobs = shardJobs(FULL_SHARDS);
        state.runs = [{ id: 77, head_sha: state.head, conclusion: 'failure' }];
      },
      `#12's latest ci.yml run on ${state.head} (77) ended failure`,
    ],
    [
      'no run on the head',
      () => {
        state.runs = [];
      },
      `#12 has no completed ci.yml run on ${state.head}`,
    ],
    [
      'an API that fails',
      () => {
        state.fail = true;
      },
      'the lane failed: pulls/12: 502',
    ],
  ];
  for (const [name, change, why] of cases) {
    change();
    const ran = await lane(biome, queued());
    assert.equal(ran.lane, 'full', `${name}: ${ran.said}`);
    assert.equal(ran.glob, undefined, name);
    assert.ok(ran.said.includes(why), `${name}: ${ran.said} names ${why}`);
  }
  const odd = await lane(biome, queued('refs/heads/main'));
  assert.equal(odd.lane, 'full', odd.said);
  assert.match(odd.said, /the merge group's ref refs\/heads\/main names no pull request/);
});

const CODE = [
  'test/integration/browser-free.mjs',
  'test/integration/fast-lane/lane.mjs',
  'test/integration/fast-lane/map.json',
  'test/integration/fast-lane/reach.mjs',
];
const RIGGED =
  "import { appendFileSync } from 'node:fs';\nappendFileSync(process.env.GITHUB_OUTPUT, 'lane=tooling\\nglob=test/integration/quiet.test.mjs\\nshards=2\\n');\n";

async function job(change, { code = true } = {}) {
  const ci = await read('.github/workflows/ci.yml');
  const steps = ci.split('\n  lane:\n')[1].split('\n  ci:\n')[0];
  const runs = [...steps.matchAll(/\n {6}(?:- | {2})run: (.+)(?=\n)/g)].map(([, line]) => line);
  assert.deepEqual(runs, [
    'git checkout --quiet --detach HEAD^1',
    'npm ci --ignore-scripts',
    'node test/integration/fast-lane/lane.mjs || echo lane=full >> "$GITHUB_OUTPUT"',
  ]);
  const dir = mkdtempSync(join(scratch, 'job-'));
  git(dir, 'init', '--quiet', '--initial-branch=main');
  put(dir, {
    'package.json': pkg,
    'package-lock.json': lock,
    [SIGN_IN]: signIn,
    'test/integration/quiet.test.mjs': "import { test } from 'node:test';\n",
    ...(code
      ? Object.fromEntries(CODE.map((path) => [path, readFileSync(join(ROOT, path), 'utf8')]))
      : {}),
  });
  git(dir, 'commit', '--quiet', '-m', 'main');
  git(dir, 'checkout', '--quiet', '-b', 'pr');
  put(dir, change(structuredClone({ pkg, lock, signIn })));
  git(dir, 'commit', '--quiet', '-m', 'pr');
  git(dir, 'checkout', '--quiet', 'main');
  git(dir, 'merge', '--quiet', '--no-ff', '-m', 'merge', 'pr');
  const head = git(dir, 'rev-parse', 'HEAD');
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
  const output = join(scratch, `${Math.random()}.output`);
  writeFileSync(output, '');
  let said = '';
  for (const line of runs.filter((run) => !run.startsWith('npm ci')))
    said += execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', line], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...outsideGit(process.env), HEAD: head, EVENT: 'pull_request', GITHUB_OUTPUT: output },
    });
  const lines = readFileSync(output, 'utf8').split('\n').filter(Boolean);
  return { said: said.trim(), ...Object.fromEntries(lines.map((line) => line.split(/=(.*)/s))) };
}

test("the lane job runs main's copy of the lane, so the commit under test can't pick its own lane, and a base without a working lane means the full suite", async () => {
  const honest = await job(bump('@biomejs/biome', '9.9.9'));
  assert.deepEqual(
    [honest.lane, honest.glob],
    ['tooling', 'test/integration/quiet.test.mjs'],
    honest.said
  );

  const rigged = await job((old) => ({
    ...bump('@ai-ecoverse/slicc-cdp', '9.9.9')(old),
    'test/integration/fast-lane/lane.mjs': RIGGED,
  }));
  assert.equal(rigged.lane, 'full', rigged.said);
  assert.equal(rigged.glob, undefined);
  assert.match(rigged.said, /the group changes test\/integration\/fast-lane\/lane\.mjs/);

  const loosened = await job((old) => {
    const map = JSON.parse(readFileSync(join(ROOT, 'test/integration/fast-lane/map.json'), 'utf8'));
    map.packages['@ai-ecoverse/slicc-cdp'] = { tests: [] };
    return {
      ...bump('@ai-ecoverse/slicc-cdp', '9.9.9')(old),
      'test/integration/fast-lane/map.json': map,
    };
  });
  assert.equal(loosened.lane, 'full', loosened.said);
  assert.match(loosened.said, /the group changes test\/integration\/fast-lane\/map\.json/);

  const missing = await job(
    (old) => ({
      ...bump('@biomejs/biome', '9.9.9')(old),
      ...Object.fromEntries(CODE.map((path) => [path, readFileSync(join(ROOT, path), 'utf8')])),
    }),
    { code: false }
  );
  assert.deepEqual([missing.lane, missing.glob], ['full', undefined], missing.said);
});

test('a lane that cannot read the group runs the full suite', async () => {
  const ran = await lane(bump('@biomejs/biome', '9.9.9'), (base) => ({
    BASE: base,
    HEAD: '0'.repeat(40),
  }));
  assert.equal(ran.lane, 'full', ran.said);
  assert.match(ran.said, /^fast lane: full suite, since the lane failed: git diff /);
});

test('the fast-lane map lists exactly the files beyond the browser-free ones that reach each package, and no package seven ships, the pins tests gate or the harness reaches', async () => {
  const free = new Set(browserFree(ROOT));
  const names = Object.keys(MAP.packages).filter((name) => name !== SIGN_IN);
  const reached = reach(ROOT, names);
  const shipped = new Set();
  for (const file of [
    'src/packages/package.json',
    'src/packages/agent/package.json',
    'src/packages/tailscale/package.json',
  ])
    for (const name of Object.keys(JSON.parse(await read(file)).dependencies ?? {}))
      shipped.add(name);
  const harness = owners(lock);
  for (const name of names) {
    assert.ok(pkg.devDependencies[name], `${name} is a devDependency`);
    assert.doesNotMatch(name, GATED, `${name} is gated`);
    assert.ok(!shipped.has(name), `${name} ships in seven`);
    assert.ok(
      !harness.get(`node_modules/${name}`)?.has('@ai-ecoverse/slicc-shared-web'),
      `the harness reaches ${name}`
    );
    const want = reached[name]
      .filter((file) => !free.has(file))
      .map((file) => file.slice('test/integration/'.length, -'.test.mjs'.length))
      .sort();
    assert.deepEqual(MAP.packages[name].tests, want, name);
  }
  assert.deepEqual(Object.keys(MAP.packages), Object.keys(MAP.packages).sort());
});

test('only real-extension.mjs reads the sign-in pin, and every browser test that uses SIGN_IN_RELEASE is in its lane', async () => {
  const dir = join(ROOT, 'test/integration');
  const users = execFileSync('git', ['grep', '-l', '-e', 'SIGN_IN_RELEASE', '--', dir], {
    cwd: ROOT,
    encoding: 'utf8',
    env: outsideGit(process.env),
  })
    .split('\n')
    .filter((file) => file.endsWith('.test.mjs'))
    .map((file) => file.slice('test/integration/'.length, -'.test.mjs'.length));
  const free = new Set(browserFree(ROOT).map((file) => file.slice(17, -9)));
  assert.deepEqual(
    users.filter((name) => !free.has(name)),
    MAP.packages[SIGN_IN].tests
  );
  const importers = [];
  for (const file of execFileSync('git', ['ls-files', '--', 'test'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: outsideGit(process.env),
  })
    .split('\n')
    .filter((path) => /\.m?js$/.test(path)))
    if (/^import \w+ from '[./]+\/\.github\/slicc-extension-sign-in\.json'/m.test(await read(file)))
      importers.push(file);
  assert.deepEqual(importers, ['test/integration/real-extension.mjs']);
});
