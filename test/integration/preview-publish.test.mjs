import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env, execPath } from 'node:process';
import { test } from 'node:test';
import { preview, publishBranch, ROUTE } from '../../edge/publish.mjs';
import {
  branch,
  cli,
  exec,
  failures,
  final,
  pending,
  said,
  tree,
  worker,
} from './preview-publish-fixture.mjs';

function flaky(failure, times, which = () => true) {
  const route = worker();
  const tries = new Map();
  const sleeps = [];
  const fetcher = async (url, init = {}) => {
    const path = String(url).slice(`${ROUTE}/`.length);
    const body = path === 'manifest' && init.body ? ` ${init.body}` : '';
    const call = `${init.method ?? 'GET'} ${path}${body}`;
    const tried = (tries.get(call) ?? 0) + 1;
    tries.set(call, tried);
    if (tried <= times && which(call)) return failure();
    return route.fetcher(url, init);
  };
  const sleep = async (ms) => {
    sleeps.push(ms);
  };
  return { route, tries, sleeps, options: { fetcher, sleep, token: 'route-token-1' } };
}

const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvOmJiL3gifQ.c2lnbmF0dXJl';

async function tokens(t) {
  const server = createServer((request, response) => {
    if (request.url.startsWith('/fail')) response.writeHead(500).end();
    else if (request.url.startsWith('/jwt')) response.writeHead(200).end(jwt);
    else if (request.url.startsWith('/lines')) response.writeHead(200).end('%\r\n::error::x');
    else response.writeHead(200).end(request.headers.authorization.slice('Bearer '.length));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function deploy(t, vars) {
  const dir = await mkdtemp(join(tmpdir(), 'preview-publish-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, 'output');
  await writeFile(output, '');
  const { stdout, stderr, status } = await exec(execPath, [cli, 'preview'], {
    env: { PATH: env.PATH, GITHUB_OUTPUT: output, ...vars },
  }).then(
    (run) => ({ ...run, status: 0 }),
    (error) => ({ stdout: error.stdout, stderr: error.stderr, status: error.code })
  );
  return { status, stdout, stderr, output: await readFile(output, 'utf8') };
}

test('a preview publish cut off at any request leaves a manifest that lists every file the branch holds, so the next publish deletes what it no longer has', async () => {
  for (const n of [1, 2, 3, tree.length, tree.length + 2]) {
    const route = worker();
    route.cutAfter(n);
    await assert.rejects(
      publishBranch('bb/x', { fetcher: route.fetcher, token: 't', parallel: 1 })
    );
    const unlisted = [...route.bucket.objects].filter(
      (file) => !route.bucket.manifest.includes(file)
    );
    assert.deepEqual(unlisted, [], `cut after ${n} requests`);
    route.cutAfter(Number.POSITIVE_INFINITY);
    await publishBranch('bb/x', { fetcher: route.fetcher, token: 't', parallel: 1 });
    assert.deepEqual([...route.bucket.objects].sort(), tree, `after the cut at ${n}`);
    assert.deepEqual(route.bucket.manifest, tree, `after the cut at ${n}`);
  }
});

test('a pull request from a bb/** branch publishes its preview and gets its URL, another branch or a pull request without an OIDC token publishes nothing', async () => {
  const route = worker();
  let requests = 0;
  const fetcher = (...args) => {
    requests += 1;
    return route.fetcher(...args);
  };
  const oidc = { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.actions.example/' };
  for (const vars of [
    { ...oidc, GITHUB_HEAD_REF: 'renovate/x' },
    { ...oidc },
    { GITHUB_HEAD_REF: 'bb/x' },
  ]) {
    const result = await preview(vars, { fetcher, token: 't' });
    assert.equal(result.url, undefined, JSON.stringify(vars));
    assert.match(result.skipped, /gets no preview/);
  }
  assert.equal(requests, 0);
  assert.deepEqual(await preview({ ...oidc, GITHUB_HEAD_REF: 'bb/x' }, { fetcher, token: 't' }), {
    url: 'https://bb-x.sliccy.ai/',
  });
  assert.deepEqual([...route.bucket.objects].sort(), tree);
});

test('a preview the route refuses or can’t reach reports why as a failure and sets no URL', async () => {
  const refused = async () => Response.json({ error: 'not a branch' }, { status: 403 });
  const down = async () => {
    throw new Error('fetch failed');
  };
  const vars = {
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.actions.example/',
    GITHUB_HEAD_REF: 'bb/x',
  };
  assert.deepEqual(await preview(vars, { fetcher: refused, token: 'route-token-1' }), {
    failed: 'preview failed: manifest: 403 not a branch',
  });
  assert.deepEqual(await preview(vars, { fetcher: down, token: 'route-token-1' }), {
    failed: 'preview failed: fetch failed',
  });
});

test('every call to the route that answers 5xx or 429, or meets a network error, is tried again after 1 s and then 3 s, and the preview publishes', async () => {
  for (const [kind, failure] of Object.entries(failures)) {
    for (const times of [1, 2]) {
      const { route, tries, sleeps, options } = flaky(failure, times);
      const seen = `${kind} ${times}`;
      assert.deepEqual(await preview(branch, options), { url: 'https://bb-x.sliccy.ai/' }, seen);
      assert.deepEqual([...route.bucket.objects].sort(), tree, seen);
      assert.deepEqual(route.bucket.manifest, tree, seen);
      assert.equal(tries.size, tree.length + 4, seen);
      assert.deepEqual([...new Set(tries.values())], [times + 1], seen);
      assert.deepEqual(
        sleeps.sort((a, b) => a - b),
        [1_000, 3_000].slice(0, times).flatMap((ms) => Array(tries.size).fill(ms)),
        seen
      );
    }
  }
});

test('a call to the route that still answers 5xx or 429, or meets a network error, on its third attempt fails the preview with why, and the manifest still lists every file uploaded', async () => {
  for (const [kind, failure] of Object.entries(failures)) {
    for (const [call, path] of [
      ['GET manifest', 'manifest'],
      [pending, 'manifest'],
      ['PUT files/seed/present.js', 'files/seed/present.js'],
      ['PUT files/packages/agent/package.json', 'files/packages/agent/package.json'],
      ['DELETE files/old/gone.js', 'files/old/gone.js'],
      [final, 'manifest'],
    ]) {
      const reason = `${path}: ${kind === 'network' ? 'fetch failed' : said[kind]} after 3 attempts`;
      const seen = `${kind} ${call.slice(0, 40)}`;
      const { route, tries, sleeps, options } = flaky(
        failure,
        Number.POSITIVE_INFINITY,
        (each) => each === call
      );
      assert.deepEqual(
        await preview(branch, options),
        { failed: `preview failed: ${reason}` },
        seen
      );
      assert.equal(tries.get(call), 3, seen);
      assert.deepEqual(sleeps, [1_000, 3_000], seen);
      const unlisted = [...route.bucket.objects].filter(
        (file) => !route.bucket.manifest.includes(file)
      );
      assert.deepEqual(unlisted, [], seen);
      await assert.rejects(
        publishBranch(
          'bb/x',
          flaky(failure, Number.POSITIVE_INFINITY, (each) => each === call).options
        ),
        { message: reason },
        seen
      );
    }
  }
});

test('a call to the route that answers 4xx other than 429, or whose fetch fails without a network error, isn’t tried again and fails the preview', async () => {
  for (const status of [400, 401, 403, 404, 408, 409, 413, 422]) {
    for (const [call, path] of [
      ['GET manifest', 'manifest'],
      ['PUT files/seed/present.js', 'files/seed/present.js'],
      ['DELETE files/old/gone.js', 'files/old/gone.js'],
    ]) {
      const { tries, sleeps, options } = flaky(
        () => Response.json({ error: 'not a branch' }, { status }),
        Number.POSITIVE_INFINITY,
        (each) => each === call
      );
      assert.deepEqual(await preview(branch, options), {
        failed: `preview failed: ${path}: ${status} not a branch`,
      });
      assert.equal(tries.get(call), 1, `${status} ${call}`);
      assert.deepEqual(sleeps, [], `${status} ${call}`);
    }
  }
  for (const error of [
    new Error('the job was cancelled'),
    new DOMException('aborted', 'AbortError'),
  ]) {
    const { tries, sleeps, options } = flaky(() => {
      throw error;
    }, Number.POSITIVE_INFINITY);
    assert.deepEqual(await preview(branch, options), {
      failed: `preview failed: ${error.message}`,
    });
    assert.deepEqual([...tries], [['GET manifest', 1]]);
    assert.deepEqual(sleeps, []);
  }
});

test('a pull request that gets no preview says why in the job log as a warning, as well as in the step summary, sets no URL and exits 0', async (t) => {
  for (const [vars, reason] of [
    [{ GITHUB_HEAD_REF: 'renovate/x' }, 'renovate/x gets no preview, only bb/** branches do'],
    [{}, 'this run gets no preview, only bb/** branches do'],
    [{ GITHUB_HEAD_REF: 'bb/x' }, 'bb/x has no OIDC token, so it gets no preview'],
  ]) {
    const run = await deploy(t, vars);
    assert.deepEqual(run, {
      status: 0,
      stdout: `${reason}\n`,
      stderr: `::warning title=preview::${reason}\n`,
      output: '',
    });
  }
});

test('a preview whose OIDC token GitHub doesn’t issue fails: it says why in the job log as an error, as well as in the step summary, sets no URL and exits 1', async (t) => {
  const base = await tokens(t);
  const reason = "preview failed: GitHub's OIDC token: 500";
  const run = await deploy(t, {
    GITHUB_HEAD_REF: 'bb/x',
    ACTIONS_ID_TOKEN_REQUEST_URL: `${base}/fail`,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-secret-1',
  });
  assert.deepEqual(run, {
    status: 1,
    stdout: `${reason}\n`,
    stderr: `::error title=preview::${reason}\n`,
    output: '',
  });
});

test('a failed preview says why in the job log without printing the OIDC request token or an OIDC token', async (t) => {
  const base = await tokens(t);
  for (const path of ['echo', 'jwt']) {
    const run = await deploy(t, {
      GITHUB_HEAD_REF: 'bb/x',
      ACTIONS_ID_TOKEN_REQUEST_URL: `${base}/${path}`,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-secret-1',
    });
    assert.equal(run.status, 1, path);
    assert.match(run.stdout, /^preview failed: .*\*\*\*.*\n$/, path);
    assert.equal(run.stderr, `::error title=preview::${run.stdout}`, path);
    assert.equal(run.output, '', path);
    assert.doesNotMatch(run.stdout + run.stderr, /request-secret|eyJ/, path);
  }
});

test('a reason with line breaks stays one error in the job log, so it starts no workflow command of its own', async (t) => {
  const base = await tokens(t);
  const run = await deploy(t, {
    GITHUB_HEAD_REF: 'bb/x',
    ACTIONS_ID_TOKEN_REQUEST_URL: `${base}/lines`,
  });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^preview failed: .*%\r\n::error::x/);
  assert.match(run.stderr, /^::error title=preview::[^\r\n]*%25%0D%0A::error::x[^\r\n]*\n$/);
  assert.equal(run.output, '');
});

test('a preview the route refuses with the token it was sent reports why without the token', async (t) => {
  const before = {
    url: env.ACTIONS_ID_TOKEN_REQUEST_URL,
    token: env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
  };
  t.after(() => {
    for (const [key, value] of [
      ['ACTIONS_ID_TOKEN_REQUEST_URL', before.url],
      ['ACTIONS_ID_TOKEN_REQUEST_TOKEN', before.token],
    ]) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  });
  env.ACTIONS_ID_TOKEN_REQUEST_URL = 'https://token.actions.example/';
  env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = 'request-secret-1';
  const vars = {
    ACTIONS_ID_TOKEN_REQUEST_URL: env.ACTIONS_ID_TOKEN_REQUEST_URL,
    GITHUB_HEAD_REF: 'bb/x',
  };
  const refuse = async (_url, init) => {
    throw new Error(`refused ${init.headers.authorization}`);
  };
  const issue = async (url, init) =>
    String(url).startsWith(env.ACTIONS_ID_TOKEN_REQUEST_URL)
      ? Response.json({ value: jwt })
      : refuse(url, init);
  for (const [fetcher, token] of [
    [issue, 'route-token-1'],
    [issue, undefined],
    [refuse, undefined],
  ]) {
    assert.deepEqual(await preview(vars, { fetcher, token }), {
      failed: 'preview failed: refused Bearer ***',
    });
  }
});
