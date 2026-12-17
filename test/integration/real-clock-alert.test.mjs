import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';

const node = promisify(execFile);
const DIR = 'test/integration/real-clock';
const cases = JSON.parse(readFileSync(`${DIR}/cases.json`, 'utf8'));
const scratch = mkdtempSync(join(tmpdir(), 'real-clock-'));

const settled = (ran) =>
  ran.then(
    ({ stdout }) => ({ code: 0, stdout }),
    ({ code, stdout, stderr }) => ({ code, stdout: `${stdout}${stderr}` })
  );

function junit(file, tests) {
  const path = join(scratch, `${Math.random()}.xml`);
  const cases = tests.map(([name, inner = '']) =>
    inner
      ? `<testcase name="${name}" time="1" classname="test" file="/runner/${file}">${inner}</testcase>`
      : `<testcase name="${name}" time="1" classname="test" file="/runner/${file}"/>`
  );
  writeFileSync(path, `<?xml version="1.0"?>\n<testsuites>\n${cases.join('\n')}\n</testsuites>\n`);
  return path;
}

async function verdict(name, xml) {
  const out = join(scratch, `${Math.random()}.json`);
  const ran = await settled(node('node', [`${DIR}/verdict.mjs`, xml, name, out]));
  return { code: ran.code, ...JSON.parse(readFileSync(out, 'utf8')) };
}

test('the real-clock job selects exactly these named cases, each with its file, its test count and a time bound', () => {
  assert.deepEqual(
    cases.map(({ case: name, file, tests }) => [name, file, tests]),
    [
      ['capture', `${DIR}/capture-limits.test.mjs`, 2],
      ['pnpm', `${DIR}/pnpm-stall.test.mjs`, 1],
      ['body', `${DIR}/quiet-body.test.mjs`, 1],
      ['installer', `${DIR}/stuck-installer.test.mjs`, 1],
      ['follow-7', `${DIR}/follow-version-7.test.mjs`, 1],
    ]
  );
  for (const entry of cases) {
    assert.ok(entry.minutes > 0 && entry.minutes <= 30, `${entry.case} is bounded`);
    assert.match(readFileSync(entry.file, 'utf8'), /^test\(['`]on the real clock, /m);
  }
});

test('a case passes only when every selected test ran and passed; a missing, skipped, timed-out, cancelled or failed test fails it and says which', async () => {
  const file = 'capture-limits.test.mjs';
  assert.deepEqual(await verdict('capture', junit(file, [['a &amp; &lt;b> one'], ['two']])), {
    code: 0,
    case: 'capture',
    file: `${DIR}/${file}`,
    expected: 2,
    outcome: 'passed',
    tests: [
      { name: 'a & <b> one', status: 'passed', kind: null },
      { name: 'two', status: 'passed', kind: null },
    ],
  });
  const failed = await verdict(
    'capture',
    junit(file, [
      ['one', '<failure type="testTimeoutFailure" message="test timed out after 9ms"/>'],
      ['two', '<failure type="cancelledByParent" message="cancelled"/>'],
      ['three', '<failure type="testCodeFailure" message="Expected values"/>'],
      ['four', '<skipped type="skipped" message="CI only"/>'],
    ])
  );
  assert.equal(failed.code, 1);
  assert.equal(failed.outcome, 'failed');
  assert.deepEqual(
    failed.tests.map(({ name, kind }) => [name, kind]),
    [
      ['one', 'timeout'],
      ['two', 'cancelled'],
      ['three', 'assertion'],
      ['four', 'skipped'],
    ]
  );
  const short = await verdict('capture', junit(file, [['one']]));
  assert.deepEqual([short.code, short.outcome], [1, 'failed']);
  const other = await verdict('capture', junit('quiet-body.test.mjs', [['one'], ['two']]));
  assert.deepEqual([other.code, other.outcome, other.tests], [1, 'missing', []]);
  const none = await verdict('capture', join(scratch, 'absent.xml'));
  assert.deepEqual([none.code, none.outcome], [1, 'missing']);
});

function github() {
  const state = { issues: [], jobs: [], calls: [] };
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const url = new URL(request.url, 'http://github.test');
    const sent = body ? JSON.parse(body) : undefined;
    state.calls.push([request.method, url.pathname, sent]);
    const reply = (value) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (url.pathname.endsWith('/jobs')) return reply({ jobs: state.jobs });
    if (url.pathname === '/search/issues') return reply({ items: state.issues });
    if (request.method === 'POST' && url.pathname === '/repos/o/r/issues') {
      const issue = { number: state.issues.length + 7, title: sent.title, state: 'open' };
      state.issues.push(issue);
      return reply(issue);
    }
    if (request.method === 'PATCH') state.issues[0].state = sent.state;
    return reply({});
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      after(() => server.close());
      resolve({ state, api: `http://127.0.0.1:${server.address().port}` });
    })
  );
}

function reported(outcomes) {
  const dir = mkdtempSync(join(scratch, 'results-'));
  for (const [name, outcome] of Object.entries(outcomes)) {
    mkdirSync(join(dir, `real-clock-${name}`));
    const tests =
      outcome === 'passed'
        ? [{ name: `${name} case`, status: 'passed', kind: null }]
        : [{ name: `${name} case`, status: 'failed', kind: 'timeout' }];
    writeFileSync(
      join(dir, `real-clock-${name}`, 'result.json'),
      JSON.stringify({ case: name, outcome, tests })
    );
  }
  return dir;
}

const jobs = (conclusions = {}) =>
  cases.map(({ case: name }) => ({
    name: `real clock / ${name}`,
    conclusion: conclusions[name] ?? 'success',
    html_url: `https://github.test/o/r/actions/runs/41/job/${name}`,
  }));

async function alert(api, results) {
  return settled(
    node('node', [`${DIR}/alert.mjs`], {
      env: {
        ...process.env,
        GH_TOKEN: 'token',
        GITHUB_API_URL: api,
        GITHUB_SERVER_URL: 'https://github.test',
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_SHA: 'c0ffee',
        GITHUB_RUN_ID: '41',
        GITHUB_RUN_ATTEMPT: '2',
        RESULTS: results,
      },
    })
  );
}

const passing = Object.fromEntries(cases.map((entry) => [entry.case, 'passed']));
const writes = (state) =>
  state.calls.filter(([method]) => method !== 'GET').map(([method, path]) => `${method} ${path}`);

test('a scheduled run opens one real-clock issue with the run, attempt, commit and why each case failed, comments on it for each later failure, closes it on a run where every case passed, and reopens it on the next failure', async () => {
  const { state, api } = await github();
  state.jobs = jobs();
  assert.equal((await alert(api, reported(passing))).code, 0);
  assert.deepEqual(writes(state), [], 'a green run with no issue writes nothing');

  state.calls = [];
  state.jobs = jobs({ body: 'failure', installer: 'cancelled' });
  const red = await alert(api, reported({ capture: 'passed', pnpm: 'passed', body: 'failed' }));
  assert.equal(red.code, 1);
  assert.match(red.stdout, /::error::real clock \/ installer: did not report: job cancelled/);
  assert.deepEqual(writes(state), ['POST /repos/o/r/issues']);
  const opened = state.calls.at(-1)[2];
  assert.equal(opened.title, 'real-clock limits failed');
  assert.match(
    opened.body,
    /^Scheduled \[run 41, attempt 2\]\(https:\/\/github\.test\/o\/r\/actions\/runs\/41\/attempts\/2\) on main `c0ffee` failed\./
  );
  assert.match(opened.body, /\| \[body\]\([^)]+\/job\/body\) \| [^|]+ \| timeout: body case \|/);
  assert.match(
    opened.body,
    /\| \[installer\]\([^)]+\) \| [^|]+ \| did not report: job cancelled \|/
  );
  assert.match(opened.body, /\| \[capture\]\([^)]+\) \| [^|]+ \| passed \|/);

  state.calls = [];
  assert.equal((await alert(api, reported({ capture: 'passed' }))).code, 1);
  assert.deepEqual(writes(state), ['POST /repos/o/r/issues/7/comments']);
  assert.match(
    state.calls.at(-1)[2].body,
    /\| \[pnpm\]\([^)]+\) \| [^|]+ \| did not report: job success \|/
  );

  state.calls = [];
  state.jobs = jobs({ installer: 'failure' });
  assert.equal((await alert(api, reported(passing))).code, 1, 'a failed job is not green');
  assert.equal(state.issues[0].state, 'open');

  state.calls = [];
  state.jobs = jobs();
  assert.equal((await alert(api, reported(passing))).code, 0);
  assert.deepEqual(writes(state), [
    'POST /repos/o/r/issues/7/comments',
    'PATCH /repos/o/r/issues/7',
  ]);
  assert.match(
    state.calls.at(-2)[2].body,
    /^Recovered: every case passed in scheduled \[run 41, attempt 2\]/
  );
  assert.equal(state.issues[0].state, 'closed');

  state.calls = [];
  state.jobs = jobs({ pnpm: 'failure' });
  assert.equal((await alert(api, reported({ ...passing, pnpm: 'failed' }))).code, 1);
  assert.deepEqual(writes(state), [
    'PATCH /repos/o/r/issues/7',
    'POST /repos/o/r/issues/7/comments',
  ]);
  assert.equal(state.issues[0].state, 'open');
  assert.equal(state.issues.length, 1);
});
