import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, exit } from 'node:process';

const TITLE = 'real-clock limits failed';
const { GH_TOKEN, GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, RESULTS } = env;
const api = env.GITHUB_API_URL ?? 'https://api.github.com';
const id = env.GITHUB_RUN_ID;
const attempt = env.GITHUB_RUN_ATTEMPT ?? '1';
const run = `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repo}/actions/runs/${id}/attempts/${attempt}`;
const cases = JSON.parse(readFileSync(new URL('cases.json', import.meta.url), 'utf8'));

async function call(method, path, body) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${GH_TOKEN}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok)
    throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

function reported() {
  const found = new Map();
  let dirs = [];
  try {
    dirs = readdirSync(RESULTS, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {}
  for (const dir of dirs) {
    try {
      const result = JSON.parse(readFileSync(join(RESULTS, dir.name, 'result.json'), 'utf8'));
      if (cases.some((entry) => entry.case === result.case)) found.set(result.case, result);
    } catch {}
  }
  return found;
}

const { jobs } = await call(
  'GET',
  `/repos/${repo}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`
);
const results = reported();
const rows = cases.map((entry) => {
  const job = jobs.find((one) => one.name === `real clock / ${entry.case}`);
  const result = results.get(entry.case);
  const conclusion = job?.conclusion ?? 'absent';
  const passed = result?.outcome === 'passed' && conclusion === 'success';
  const tests = result?.tests ?? [];
  const failing = tests.filter((test) => test.status !== 'passed');
  const why = passed
    ? 'passed'
    : !result
      ? `did not report: job ${conclusion}`
      : result.outcome === 'missing'
        ? `no test ran: job ${conclusion}`
        : failing.length
          ? failing.map((test) => `${test.kind}: ${test.name}`).join('; ')
          : `${tests.length} of ${entry.tests} tests ran: job ${conclusion}`;
  return { ...entry, passed, why, link: job?.html_url ?? run };
});
const green = rows.every((row) => row.passed);

const { items } = await call(
  'GET',
  `/search/issues?q=${encodeURIComponent(`repo:${repo} is:issue in:title "${TITLE}"`)}&sort=created&order=desc`
);
const issue = items.find((item) => item.title === TITLE);
const at = `[run ${id}, attempt ${attempt}](${run}) on main \`${sha}\``;

if (green) {
  console.log(`every real-clock case passed in ${run}`);
  if (issue?.state === 'open') {
    await call('POST', `/repos/${repo}/issues/${issue.number}/comments`, {
      body: `Recovered: every case passed in scheduled ${at}.`,
    });
    await call('PATCH', `/repos/${repo}/issues/${issue.number}`, { state: 'closed' });
    console.log(`closed #${issue.number}`);
  }
  exit(0);
}

const table = [
  '| case | file | result |',
  '| --- | --- | --- |',
  ...rows.map(
    (row) => `| [${row.case}](${row.link}) | \`${row.file}\` | ${row.passed ? 'passed' : row.why} |`
  ),
].join('\n');
const body = `Scheduled ${at} failed.\n\n${table}\n\nThe cases are in \`test/integration/real-clock/cases.json\` and run on the real clock with the stock limits in \`src/seed/limits.js\`.`;
if (!issue) {
  const made = await call('POST', `/repos/${repo}/issues`, { title: TITLE, body });
  console.log(`opened #${made.number}`);
} else {
  if (issue.state !== 'open')
    await call('PATCH', `/repos/${repo}/issues/${issue.number}`, { state: 'open' });
  await call('POST', `/repos/${repo}/issues/${issue.number}/comments`, { body });
  console.log(`updated #${issue.number}`);
}
for (const row of rows.filter((one) => !one.passed))
  console.log(`::error::real clock / ${row.case}: ${row.why}`);
exit(1);
