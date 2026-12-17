import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { env, exit } from 'node:process';
import { fileURLToPath } from 'node:url';
import { browserFree, DIR } from '../browser-free.mjs';

export const MAP = JSON.parse(readFileSync(new URL('map.json', import.meta.url), 'utf8'));
export const SIGN_IN = '.github/slicc-extension-sign-in.json';
export const FULL_SHARDS = 20;
const FILES = new Set(['package.json', 'package-lock.json', SIGN_IN]);
const EDGES = ['dependencies', 'optionalDependencies', 'peerDependencies'];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const without = (object, key) =>
  Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));

function resolved(packages, from, name) {
  for (let base = from; ; ) {
    const path = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    if (packages[path]) return path;
    if (!base) return undefined;
    const at = base.lastIndexOf('/node_modules/');
    base = at < 0 ? '' : base.slice(0, at);
  }
}

export function owners(lock) {
  const packages = lock.packages ?? {};
  const found = new Map();
  const root = packages[''] ?? {};
  const tops = new Set(
    ['devDependencies', ...EDGES].flatMap((field) => Object.keys(root[field] ?? {}))
  );
  for (const top of tops) {
    const start = resolved(packages, '', top);
    const stack = start ? [start] : [];
    const seen = new Set();
    while (stack.length) {
      const path = stack.pop();
      if (seen.has(path)) continue;
      seen.add(path);
      found.set(path, (found.get(path) ?? new Set()).add(top));
      for (const field of EDGES)
        for (const name of Object.keys(packages[path][field] ?? {})) {
          const next = resolved(packages, path, name);
          if (next) stack.push(next);
        }
    }
  }
  return found;
}

function manifest(before, after, why) {
  const [old, now] = [JSON.parse(before), JSON.parse(after)];
  if (!same(without(old, 'devDependencies'), without(now, 'devDependencies'))) {
    why.push('package.json changes more than devDependencies');
    return [];
  }
  const [was, is] = [old.devDependencies ?? {}, now.devDependencies ?? {}];
  if (!same(Object.keys(was).sort(), Object.keys(is).sort())) {
    why.push('package.json adds or removes a devDependency');
    return [];
  }
  return Object.keys(is).filter((name) => was[name] !== is[name]);
}

function lockfile(before, after, why) {
  const [old, now] = [JSON.parse(before), JSON.parse(after)];
  if (!same(without(old, 'packages'), without(now, 'packages'))) {
    why.push('package-lock.json changes more than its packages');
    return [];
  }
  const [was, is] = [old.packages ?? {}, now.packages ?? {}];
  if (!same(without(was[''] ?? {}, 'devDependencies'), without(is[''] ?? {}, 'devDependencies'))) {
    why.push('package-lock.json changes its root entry beyond devDependencies');
    return [];
  }
  const [oldOwners, newOwners] = [owners(old), owners(now)];
  const touched = new Set();
  for (const path of new Set([...Object.keys(was), ...Object.keys(is)])) {
    if (!path || same(was[path], is[path])) continue;
    if (is[path]?.hasInstallScript && !was[path]?.hasInstallScript)
      why.push(`package-lock.json gives ${path} an install script`);
    const by = newOwners.get(path) ?? oldOwners.get(path);
    if (!by) why.push(`no devDependency reaches the changed ${path}`);
    for (const name of by ?? []) touched.add(name);
  }
  return [...touched];
}

export function lane({ changed, before, after, map = MAP }) {
  const why = [];
  const packages = new Set();
  if (changed.length === 0) why.push('the group changes no file');
  for (const file of changed) if (!FILES.has(file)) why.push(`the group changes ${file}`);
  if (why.length === 0) {
    if (changed.includes('package.json'))
      for (const name of manifest(before('package.json'), after('package.json'), why))
        packages.add(name);
    if (changed.includes('package-lock.json'))
      for (const name of lockfile(before('package-lock.json'), after('package-lock.json'), why))
        packages.add(name);
    if (changed.includes(SIGN_IN)) packages.add(SIGN_IN);
  }
  const tests = new Set();
  let shards = map.shards;
  for (const name of [...packages].sort()) {
    const entry = map.packages[name];
    if (!entry) {
      why.push(`${name} has no fast lane`);
      continue;
    }
    for (const test of entry.tests) tests.add(test);
    shards = Math.max(shards, entry.shards ?? 0);
  }
  if (why.length) return { lane: 'full', why, packages: [...packages].sort() };
  return {
    lane: tests.size ? 'pins' : 'tooling',
    why: [],
    packages: [...packages].sort(),
    tests: [...tests].sort(),
    shards,
  };
}

export function glob(root, tests) {
  const names = [
    ...new Set([...browserFree(root), ...tests.map((test) => `${DIR}/${test}.test.mjs`)]),
  ]
    .map((file) => file.slice(DIR.length + 1, -'.test.mjs'.length))
    .sort();
  const odd = names.find((name) => !/^[\w.-]+$/.test(name));
  if (odd !== undefined) throw new Error(`${DIR}/${odd}.test.mjs is not a plain file name`);
  if (names.length === 0) throw new Error('no test file is in the lane');
  return `${DIR}/${names.length === 1 ? names[0] : `{${names.join(',')}}`}.test.mjs`;
}

function git(root, ...args) {
  const run = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.trim()}`);
  return run.stdout;
}

export function between(root, base, head) {
  const changed = git(root, 'diff', '--name-only', '--no-renames', base, head)
    .split('\n')
    .filter(Boolean);
  const at = (sha) => (file) => git(root, 'show', `${sha}:${file}`);
  return lane({ changed, before: at(base), after: at(head) });
}

export async function proven(ref, vars = env) {
  const pr = /^refs\/heads\/gh-readonly-queue\/[^/]+\/pr-(\d+)-[0-9a-f]{40}$/.exec(ref ?? '')?.[1];
  if (!pr) return `the merge group's ref ${ref} names no pull request`;
  const api = vars.GITHUB_API_URL ?? 'https://api.github.com';
  const repo = vars.GITHUB_REPOSITORY;
  const get = async (path) => {
    const response = await fetch(`${api}/repos/${repo}/${path}`, {
      headers: { authorization: `Bearer ${vars.GH_TOKEN}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) throw new Error(`${path.split('?')[0]}: ${response.status}`);
    return response.json();
  };
  const { head } = await get(`pulls/${pr}`);
  const { workflow_runs: runs = [] } = await get(
    `actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head.sha}&status=completed&per_page=1`
  );
  const run = runs[0];
  if (!run || run.head_sha !== head.sha) return `#${pr} has no completed ci.yml run on ${head.sha}`;
  if (run.conclusion !== 'success')
    return `#${pr}'s latest ci.yml run on ${head.sha} (${run.id}) ended ${run.conclusion}`;
  const { jobs = [] } = await get(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
  const passed = (job) => job.conclusion === 'success';
  const shards = jobs.filter((job) => /^ci \/ test \(\d+\)$/.test(job.name));
  if (!jobs.some((job) => job.name === 'ci / integration' && passed(job)))
    return `#${pr}'s latest ci.yml run on ${head.sha} (${run.id}) has no passing ci / integration`;
  if (shards.length < FULL_SHARDS || !shards.every(passed))
    return `#${pr}'s latest ci.yml run on ${head.sha} (${run.id}) passed ${shards.filter(passed).length} of ${shards.length} test shards, not the full suite's ${FULL_SHARDS}`;
  return '';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const { BASE, HEAD, EVENT, REF, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = env;
  let result;
  try {
    if (!/^[0-9a-f]{40}$/.test(HEAD ?? '') || !/^([0-9a-f]{40})?$/.test(BASE ?? ''))
      throw new Error('HEAD is not a commit SHA, or BASE is set and is not one');
    const base = BASE || git(root, 'rev-parse', `${HEAD}^1`).trim();
    if (spawnSync('git', ['cat-file', '-e', `${base}^{commit}`], { cwd: root }).status !== 0)
      git(root, 'fetch', '--no-tags', '--quiet', '--depth=1', 'origin', base);
    result = between(root, base, HEAD);
    if (result.lane !== 'full') result.glob = glob(root, result.tests);
    const unproven = result.lane !== 'full' && EVENT === 'merge_group' && (await proven(REF));
    if (unproven) result = { lane: 'full', why: [unproven], packages: result.packages };
  } catch (error) {
    result = { lane: 'full', why: [`the lane failed: ${error.message}`], packages: [] };
  }
  const lines = [`lane=${result.lane}`];
  if (result.lane !== 'full') lines.push(`glob=${result.glob}`, `shards=${result.shards}`);
  const summary =
    result.lane === 'full'
      ? `fast lane: full suite, since ${result.why.join('; ')}`
      : `fast lane: ${result.lane} for ${result.packages.join(', ')}: lint, the browser-free tests${result.tests.length ? ` and ${result.tests.join(', ')}` : ''} on ${result.shards} shards`;
  console.log(summary);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${summary}\n`);
  exit(0);
}
