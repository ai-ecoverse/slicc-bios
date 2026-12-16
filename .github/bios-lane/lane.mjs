import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const env = process.env;
const here = new URL('.', import.meta.url).pathname;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const fail = (why) => {
  console.log(`::error title=BIOS lane::${why}`);
  process.exit(1);
};
const output = (pairs) =>
  appendFileSync(
    env.GITHUB_OUTPUT,
    Object.entries(pairs)
      .map(([name, value]) => `${name}=${value}\n`)
      .join('')
  );
const clean = (text, most) =>
  String(text ?? '')
    .replace(/[^\x20-\x7e]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, most);
const redact = (text, most) =>
  clean(
    String(text ?? '')
      .replace(/[0-9A-Fa-f]{32,}/g, '[hex]')
      .replace(/[A-Za-z0-9+/_=-]{48,}/g, '[long]'),
    most
  );

const REF = /^refs\/heads\/ci\/bios-lane\/run\/(thr_[a-z0-9]{6,20})\/([a-z0-9][a-z0-9.-]{0,60})$/;
const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^(?!ci\/bios-lane\/)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const FAMILY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MOST = 4;

const TRAILER = /^(Prompted-by|Co-authored-by|Signed-off-by|Grudgingly-Disapproved-By): \S.* <[^<>\s]+>$/m;
const DISAPPROVED = /^Grudgingly-Disapproved-By: \S.* <[^<>\s]+>$/m;
const SHAME = /^\u{1F916} SHAME: This commit was made by \S+ who was too lazy to fix the commit hooks properly\.$/mu;

function attributed(commits, run) {
  for (const commit of commits) {
    const parents = git('rev-list', '--parents', '-n', '1', commit).split(' ').slice(1);
    if (parents.length !== 1) fail(`${commit} is not a single-parent commit`);
    const tree = git('rev-parse', `${commit}^{tree}`);
    if (tree === git('rev-parse', `${parents[0]}^{tree}`)) continue;
    if (run) {
      const changed = git('diff-tree', '--no-commit-id', '--name-only', '-r', parents[0], commit);
      if (changed !== 'lane.json') fail(`${commit} changes more than lane.json`);
    }
    const body = git('log', '-1', '--format=%B', commit);
    if (!TRAILER.test(body)) fail(`${commit} carries no Git wrapper attribution trailer`);
    if (SHAME.test(body) !== DISAPPROVED.test(body))
      fail(`${commit} skipped hooks without both the SHAME line and the disapproval trailer`);
  }
}

function select() {
  const ref = REF.exec(env.GITHUB_REF ?? '');
  if (!ref) fail('the ref is not ci/bios-lane/run/<thread id>/<slug>');
  const names = git('ls-tree', '--name-only', 'HEAD').split('\n').sort().join(',');
  if (names !== '.github,lane.json') fail('the run commit must hold only .github and lane.json');
  const mine = git('rev-parse', 'HEAD:.github');
  const control = git('rev-list', 'refs/lane/harness')
    .split('\n')
    .find((commit) => git('ls-tree', '--name-only', commit) === '.github' && git('rev-parse', `${commit}:.github`) === mine);
  if (!control) fail('.github differs from every commit of ci/bios-lane/harness');
  attributed(git('rev-list', 'HEAD', '--not', 'refs/lane/harness').split('\n').filter(Boolean), true);
  attributed([control], false);
  let lane;
  try {
    lane = JSON.parse(readFileSync('lane.json', 'utf8'));
  } catch {
    fail('lane.json is not JSON');
  }
  if (!lane || typeof lane !== 'object' || Array.isArray(lane)) fail('lane.json is not an object');
  if (Object.keys(lane).sort().join(',') !== 'branch,candidate,family,files')
    fail('lane.json holds exactly candidate, branch, family and files');
  const { candidate, branch, family, files } = lane;
  if (typeof candidate !== 'string' || !SHA.test(candidate)) fail('candidate is not a full lowercase commit SHA');
  if (typeof branch !== 'string' || !BRANCH.test(branch)) fail('branch is not an allowed branch name');
  if (typeof family !== 'string' || !FAMILY.test(family)) fail('family is not a short lowercase name');
  if (!Array.isArray(files) || files.length < 1 || files.length > MOST)
    fail(`files lists 1 to ${MOST} test files`);
  const allow = JSON.parse(readFileSync(join(here, 'allow.json'), 'utf8')).map((source) => new RegExp(source));
  for (const file of files)
    if (typeof file !== 'string' || !allow.some((pattern) => pattern.test(file)))
      fail('a file is outside .github/bios-lane/allow.json');
  if (new Set(files).size !== files.length) fail('files repeats a file');
  output({
    owner: ref[1],
    slug: ref[2],
    control,
    candidate,
    branch,
    family,
    files: JSON.stringify(files),
  });
  console.log(`lane ${ref[1]}/${ref[2]}: ${family} at ${candidate} on ${branch}: ${files.join(' ')} (harness ${control})`);
}

async function reach() {
  const api = `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}`;
  const get = async (path) => {
    const response = await fetch(`${api}/${path}`, {
      headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) fail(`GitHub answered ${response.status} for ${path.split('/')[0]}`);
    return response.json();
  };
  const ref = await get(`git/ref/heads/${env.BRANCH}`);
  const head = ref?.object?.sha;
  if (ref?.ref !== `refs/heads/${env.BRANCH}` || !SHA.test(head ?? '')) fail('the branch does not exist in this repository');
  const compare = await get(`compare/${env.CANDIDATE}...${head}`);
  const status = compare?.status;
  if (!['identical', 'ahead'].includes(status) || compare?.merge_base_commit?.sha !== env.CANDIDATE)
    fail(`the candidate is not on ${env.BRANCH} (${status})`);
  output({ head, status });
  console.log(`candidate ${env.CANDIDATE} is ${status} of ${env.BRANCH} at ${head}`);
}

function strict() {
  const path = '.github/workflows/ci.yml';
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
  const start = lines.findIndex((line) => /^\s+strict-tests:\s*\|\s*$/.test(line));
  const globs = [];
  if (start >= 0) {
    const indent = /^\s*/.exec(lines[start])[0].length;
    for (const line of lines.slice(start + 1)) {
      const match = /^(\s*)(\S.*)$/.exec(line);
      if (!match) continue;
      if (match[1].length <= indent) break;
      globs.push(match[2].trim());
    }
  }
  const source = globs.length > 0 ? path : 'pipeline default';
  if (globs.length === 0) globs.push('**/*guard*.test.*', '**/*security*.test.*');
  if (globs.some((glob) => !/^[A-Za-z0-9*./_{},-]+$/.test(glob))) fail('strict-tests holds an unexpected glob');
  const mark = `STRICT_${randomBytes(12).toString('hex')}`;
  appendFileSync(env.GITHUB_ENV, `STRICT<<${mark}\n${globs.join('\n')}\n${mark}\nSTRICT_SOURCE=${source}\n`);
  console.log(`strict-tests from ${source}: ${globs.length} globs`);
}

function state(paths) {
  if (paths.length === 0) return 'absent';
  if (paths.every((path) => statSync(path).size === 0)) return 'empty';
  return 'present';
}

function tally(tests, files, statusOf) {
  const rows = Object.fromEntries(files.map((file) => [file, { pass: 0, fail: 0, skip: 0, first: null }]));
  const other = { pass: 0, fail: 0, skip: 0 };
  for (const test of tests.values()) {
    const status = statusOf(test);
    const row = rows[test.file] ?? other;
    row[status] += 1;
    if (status === 'fail' && row.first === null) {
      const line = String(test.error ?? '')
        .split('\n')
        .find((text) => text.trim());
      row.first = { name: clean(test.name, 240), assertion: redact(line, 240) };
    }
  }
  return { files: rows, outside: other };
}

function read(load, paths, root) {
  const report = state(paths);
  if (report !== 'present') return { report, tests: new Map() };
  try {
    const tests = load(paths, root);
    return { report: tests.size > 0 ? 'present' : 'malformed', tests };
  } catch {
    return { report: 'malformed', tests: new Map() };
  }
}

const xml = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function junit(tests, statusOf) {
  const cases = [...tests.values()].map((test) => {
    const status = statusOf(test);
    const head = `<testcase file="${xml(clean(test.file, 200))}" name="${xml(clean(test.name, 240))}"`;
    if (status === 'pass') return `  ${head}/>`;
    if (status === 'skip') return `  ${head}><skipped/></testcase>`;
    const line = String(test.error ?? '')
      .split('\n')
      .find((text) => text.trim());
    return `  ${head}><failure message="${xml(redact(line, 240))}"/></testcase>`;
  });
  return `<?xml version="1.0" encoding="utf-8"?>\n<testsuite name="bios-lane" tests="${cases.length}">\n${cases.join('\n')}\n</testsuite>\n`;
}

function version(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8')).version ?? null;
  } catch {
    return null;
  }
}

async function receipt() {
  const root = process.cwd();
  const dir = resolve(env.RECEIPT_DIR);
  mkdirSync(dir, { recursive: true });
  const files = JSON.parse(env.FILES_JSON);
  const flakyPath = resolve('node_modules/@ai-ecoverse/slicc-shared-web/bin/slicc-flaky.mjs');
  let flaky = null;
  try {
    flaky = await import(pathToFileURL(flakyPath).href);
  } catch {}
  const has = (name) => typeof flaky?.[name] === 'function';
  const parser = has('load') && has('firstReports') && has('statusOf');
  const firsts = parser ? flaky.firstReports('junit', '0') : [];
  const retryPath = join('junit', '0.retry.xml');
  const primary = parser ? read(flaky.load, firsts, root) : { report: 'unreadable', tests: new Map() };
  const retry = parser
    ? read(flaky.load, existsSync(retryPath) ? [retryPath] : [], root)
    : { report: 'unreadable', tests: new Map() };
  const ran = (existsSync('junit') ? readdirSync('junit') : [])
    .filter((name) => /^0-\d+\.files$/.test(name))
    .flatMap((name) => readFileSync(join('junit', name), 'utf8').split('\n').filter(Boolean));
  let record = null;
  try {
    record = JSON.parse(readFileSync(join('junit', '0.flaky.json'), 'utf8'));
  } catch {}
  const blobs = Object.fromEntries(
    files.map((file) => {
      try {
        return [file, git('rev-parse', `HEAD:${file}`)];
      } catch {
        return [file, null];
      }
    })
  );
  const lock = existsSync('package-lock.json')
    ? createHash('sha256').update(readFileSync('package-lock.json')).digest('hex')
    : null;
  const body = {
    schema: 1,
    run: {
      id: env.GITHUB_RUN_ID,
      attempt: Number(env.GITHUB_RUN_ATTEMPT),
      url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
      ref: env.GITHUB_REF,
      commit: env.GITHUB_SHA,
      harness: env.CONTROL,
    },
    lane: { owner: env.OWNER, family: env.FAMILY, files },
    candidate: {
      branch: env.BRANCH,
      branchHead: env.BRANCH_HEAD,
      relation: env.RELATION,
      sha: env.CANDIDATE,
      checkedOut: git('rev-parse', 'HEAD'),
      tree: git('rev-parse', 'HEAD^{tree}'),
      clean: git('status', '--porcelain', '--untracked-files=no') === '',
      blobs,
    },
    environment: {
      image: `${env.ImageOS ?? ''} ${env.ImageVersion ?? ''}`.trim(),
      runner: env.RUNNER_NAME ?? '',
      node: process.version,
      chrome: clean(env.CHROME_VERSION, 80),
      sharedWeb: version('node_modules/@ai-ecoverse/slicc-shared-web/package.json'),
      slicccdp: version('node_modules/@ai-ecoverse/slicc-cdp/package.json'),
      packageLock: lock,
      test: env.TEST,
      flakyRetry: Number(env.FLAKY_RETRY),
      knownFlakes: 'none applied',
      strict: env.STRICT_SOURCE,
      timeoutMinutes: Number(env.TIMEOUT_MINUTES),
    },
    ran: { files: ran, exact: ran.length === files.length && files.every((file) => ran.includes(file)) },
    primary: { report: primary.report, ...tally(primary.tests, files, parser ? flaky.statusOf : () => 'skip') },
    retry: {
      report: retry.report,
      rerun: record?.rerun ? { files: record.rerun.files, exit: record.rerun.exit, timedOut: record.rerun.timedOut } : null,
      skipped: record?.skipped ? clean(record.skipped, 200) : null,
      ...tally(retry.tests, files, parser ? flaky.statusOf : () => 'skip'),
    },
    verdict: { exit: Number(env.RUNNER_EXIT), ok: record?.ok ?? null, flakyRecord: record ? 'present' : 'absent' },
  };
  writeFileSync(join(dir, 'receipt.json'), `${JSON.stringify(body, null, 2)}\n`);
  if (parser) {
    writeFileSync(join(dir, 'primary.xml'), junit(primary.tests, flaky.statusOf));
    if (retry.report === 'present') writeFileSync(join(dir, 'retry.xml'), junit(retry.tests, flaky.statusOf));
  }
  const cell = (row) => (row ? `${row.pass}/${row.fail}/${row.skip}` : '-');
  const lines = [
    `### BIOS lane ${env.FAMILY}: ${body.verdict.exit === 0 ? 'pass' : 'fail'}`,
    '',
    `candidate \`${body.candidate.checkedOut}\` tree \`${body.candidate.tree}\` (${env.RELATION} of \`${env.BRANCH}\`), harness \`${env.CONTROL}\`, ${body.environment.image}, node ${body.environment.node}, ${body.environment.chrome}`,
    `primary report ${primary.report}, retry report ${retry.report}, ran exactly the lane files: ${body.ran.exact}`,
    '',
    '| file | primary pass/fail/skip | retry pass/fail/skip | first failure |',
    '| --- | --- | --- | --- |',
    ...files.map((file) => {
      const first = body.primary.files[file].first;
      return `| \`${file}\` | ${cell(body.primary.files[file])} | ${cell(body.retry.files[file])} | ${first ? `${first.name}: ${first.assertion}`.replaceAll('|', '/') : ''} |`;
    }),
    '',
  ];
  appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  console.log(JSON.stringify({ primary: body.primary, retry: body.retry, verdict: body.verdict }));
}

const commands = { select, reach, strict, receipt };
const command = commands[process.argv[2]];
if (!command) fail('usage: lane.mjs select|reach|strict|receipt');
await command();
