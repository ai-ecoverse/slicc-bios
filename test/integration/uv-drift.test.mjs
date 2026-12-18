import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import { differs, PYTHON, recorded, TITLE } from './uv-drift.mjs';

const node = promisify(execFile);
const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const scratch = mkdtempSync(join(tmpdir(), 'uv-drift-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

test('uv drift compares npm with the catalog on a pull request that changes the catalog, the shipped kernel or the version picker, and every six hours on main, where only the alert job may write its issue', async () => {
  const flow = await read('.github/workflows/uv-drift.yml');
  assert.match(
    flow,
    /^name: uv drift\n\non:\n {2}schedule:\n {4}- cron: "41 \*\/6 \* \* \*"\n {2}workflow_dispatch:\n {2}pull_request:\n {4}paths:\n {6}- \.github\/workflows\/uv-drift\.yml\n {6}- src\/packages\/optional\/\*\*\n {6}- src\/packages\/package-lock\.json\n {6}- src\/seed\/beta\.js\n {6}- src\/seed\/packages\.js\n {6}- test\/integration\/uv-drift\.mjs\n {6}- test\/integration\/fixtures\/uv-drift\.json\n\npermissions:\n {2}contents: read\n\n/
  );
  assert.doesNotMatch(flow, /pull_request_target|workflow_run|merge_group/);
  const jobs = flow.split('\njobs:\n')[1];
  assert.deepEqual(jobs.match(/^ {2}[a-z-]+:$/gm), ['  check:', '  alert:']);
  const job = (name) =>
    jobs.match(new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\n)+)`, 'm'))?.[1] ?? '';
  const [check, alert] = ['check', 'alert'].map(job);
  assert.match(check, /^ {4}if: github\.event_name != 'schedule'\n/);
  assert.doesNotMatch(check, /permissions:|secrets\./);
  assert.match(check, /\n {8}run: node test\/integration\/uv-drift\.mjs\n/);
  assert.match(
    alert,
    /^ {4}if: github\.event_name == 'schedule' && github\.ref == 'refs\/heads\/main'\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 10\n {4}permissions:\n {6}contents: read\n {6}issues: write\n/
  );
  assert.equal(flow.match(/issues: write/g).length, 1);
  assert.equal(flow.match(/secrets\./g).length, 1);
  assert.match(alert, /\n {10}GH_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}\n/);
  assert.match(alert, /\n {8}run: node test\/integration\/uv-drift\.mjs --issue\n/);
  for (const body of [check, alert]) {
    assert.match(body, /\n {4}timeout-minutes: 10\n/);
    assert.match(body, /\n {6}- run: npm ci --ignore-scripts\n/);
    assert.match(body, /\n {10}persist-credentials: false\n/);
  }
  for (const line of flow.split('\n')) {
    assert.doesNotMatch(line, /^\s*#/);
    const used = line.match(/^\s+(?:- )?uses:\s+(\S+)\s*$/);
    if (used) assert.match(used[1], /^[^@]+@[0-9a-f]{40}$/);
    const version = line.match(/^\s+node-version: (.+)$/);
    if (version) assert.equal(version[1], '">=26.13.0 <27"');
    assert.ok(
      !/\$\{\{[^}]*\}\}/.test(line) || !/^\s+run:/.test(line),
      `no expression in a run line: ${line}`
    );
  }
});

function github() {
  const state = { issues: [], calls: [] };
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
    if (url.pathname === '/search/issues') return reply({ items: state.issues });
    if (request.method === 'POST' && url.pathname === '/repos/o/r/issues') {
      const issue = { number: 7, title: sent.title, body: sent.body, state: 'open' };
      state.issues.push(issue);
      return reply(issue);
    }
    if (request.method === 'PATCH') Object.assign(state.issues[0], sent);
    return reply({});
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      after(() => server.close());
      resolve({ state, api: `http://127.0.0.1:${server.address().port}` });
    })
  );
}

async function alert(api, record) {
  const file = join(scratch, `${Math.random()}.json`);
  writeFileSync(file, JSON.stringify(record));
  const ran = node('node', ['test/integration/uv-drift.mjs', '--recorded', file, '--issue'], {
    env: {
      ...process.env,
      GH_TOKEN: 'token',
      GITHUB_API_URL: api,
      GITHUB_SERVER_URL: 'https://github.test',
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_SHA: 'c0ffee',
      GITHUB_RUN_ID: '41',
    },
  });
  return ran.then(
    ({ stdout }) => ({ code: 0, stdout }),
    ({ code, stdout, stderr }) => ({ code, stdout: `${stdout}${stderr}` })
  );
}

const writes = (state) =>
  state.calls.filter(([method]) => method !== 'GET').map(([method, path]) => `${method} ${path}`);

test('a scheduled drift opens one issue that names the cause, leaves it alone while nothing changes, closes it when npm and the catalog agree again, and reopens it on the next drift', async () => {
  const { state, api } = await github();
  const record = await recorded();
  const later = { ...record[PYTHON].at(-1), version: '3.15.3-4' };
  const drifted = { ...record, [PYTHON]: [...record[PYTHON], later] };
  const cause = differs('0.13.14-2', '3.15.3-3', '3.15.3-4');

  assert.equal((await alert(api, record)).code, 0);
  assert.deepEqual(writes(state), [], 'no drift and no issue writes nothing');

  state.calls = [];
  const red = await alert(api, drifted);
  assert.equal(red.code, 1);
  assert.ok(red.stdout.includes(`::error::${cause}`), red.stdout);
  assert.deepEqual(writes(state), ['POST /repos/o/r/issues']);
  const opened = state.calls.at(-1)[2];
  assert.equal(opened.title, TITLE);
  assert.ok(opened.body.startsWith(`- ${cause}\n`), opened.body);
  assert.match(opened.body, /expected until homescoop re-pins wasi-uv/);

  state.calls = [];
  assert.equal((await alert(api, drifted)).code, 1);
  assert.deepEqual(writes(state), [], 'the same drift writes nothing more');

  state.calls = [];
  assert.equal((await alert(api, record)).code, 0);
  assert.deepEqual(writes(state), [
    'POST /repos/o/r/issues/7/comments',
    'PATCH /repos/o/r/issues/7',
  ]);
  assert.match(state.calls.at(-2)[2].body, /^Recovered in scheduled \[run 41\]/);
  assert.equal(state.issues[0].state, 'closed');

  state.calls = [];
  assert.equal((await alert(api, drifted)).code, 1);
  assert.deepEqual(writes(state), [
    'PATCH /repos/o/r/issues/7',
    'POST /repos/o/r/issues/7/comments',
  ]);
  assert.equal(state.issues[0].state, 'open');
  assert.equal(state.issues.length, 1);
});
