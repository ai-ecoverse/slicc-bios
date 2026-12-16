import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const env = process.env;
const here = new URL('.', import.meta.url).pathname;
const allow = JSON.parse(readFileSync(join(here, 'allow.json'), 'utf8'));
const WB = env.WB;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
const fail = (why) => {
  console.log(`::error title=BIOS hook workbench::${why}`);
  if (WB) {
    mkdirSync(WB, { recursive: true });
    appendFileSync(join(WB, 'refusals'), `${why}\n`);
  }
  process.exit(1);
};
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
const blob = (buffer) =>
  createHash('sha1')
    .update(Buffer.concat([Buffer.from(`blob ${buffer.length}\0`), buffer]))
    .digest('hex');

const REF = /^refs\/heads\/ci\/bios-hook\/run\/(thr_[a-z0-9]{6,20})\/([a-z0-9][a-z0-9.-]{0,60})$/;
const SHA = /^[0-9a-f]{40}$/;
const PATH = /^(README\.md|src\/[a-z0-9][a-z0-9/_-]*\.m?js|test\/integration\/[a-z0-9][a-z0-9-]*(\.test)?\.mjs)$/;
const TITLE = /^(test|fix|feat|perf|refactor|chore|ci|docs|build|style|revert)(\([a-z0-9-]+\))?: [\x20-\x7e]{1,100}$/;
const TRAILERISH = /^\s*[A-Za-z][A-Za-z0-9-]*:\s.*<[^<>]*@[^<>]*>\s*$/m;
const PI = 'Pi <pi@earendil.works>';
const human = `${allow.prompter.name} <${allow.prompter.email}>`;
const KEYS = ['body', 'lock', 'owner', 'parent', 'paths', 'pr', 'source', 'title', 'tree'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (paths) => Object.fromEntries(Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

function trailers(commit) {
  return git('log', '-1', '--format=%(trailers:unfold,only)', commit)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function identity(commit) {
  const [author, committer] = git('log', '-1', '--format=%an <%ae>%x00%cn <%ce>', commit).split('\0');
  return { author, committer };
}

function signed(commit, what) {
  const { author, committer } = identity(commit);
  if (author !== PI || committer !== PI) fail(`${what} is not authored and committed by ${PI}`);
  const body = git('log', '-1', '--format=%B', commit);
  if (/SHAME|Grudgingly-Disapproved-By/i.test(body)) fail(`${what} carries a hook-skip mark`);
  const lines = trailers(commit);
  const want = [`Prompted-by: ${human}`, `Signed-off-by: ${PI}`].sort();
  if (!same([...lines].sort(), want))
    fail(`${what} must carry exactly one Signed-off-by: ${PI} and the wrapper's Prompted-by: ${human}, and no other trailer`);
  return { author, committer, trailers: lines };
}

function request() {
  const ref = REF.exec(env.GITHUB_REF ?? '');
  if (!ref) fail('the ref is not ci/bios-hook/run/<thread id>/<slug>');
  const [, owner, slug] = ref;
  const head = git('rev-parse', 'HEAD');
  if (git('ls-tree', '--name-only', 'HEAD').split('\n').sort().join(',') !== '.github,request.json')
    fail('the request commit must hold only .github and request.json');
  const parents = git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1);
  if (parents.length !== 1) fail('the request is not a single-parent commit');
  const [control] = parents;
  if (control !== git('rev-parse', 'refs/hook/control'))
    fail('the request commit does not sit directly on the tip of ci/bios-hook/workbench');
  if (git('ls-tree', '--name-only', control) !== '.github') fail('the parent is not a control commit');
  if (git('diff-tree', '--no-commit-id', '--name-only', '-r', control, 'HEAD') !== 'request.json')
    fail('the request commit changes more than request.json');
  const controlBody = git('log', '-1', '--format=%B', control);
  if (!trailers(control).some((line) => /^(Prompted-by|Co-authored-by|Signed-off-by): /.test(line)) || /SHAME/.test(controlBody))
    fail('the control commit carries no Git wrapper attribution');
  const signature = signed('HEAD', 'the request commit');
  let req;
  try {
    req = JSON.parse(readFileSync('request.json', 'utf8'));
  } catch {
    fail('request.json is not JSON');
  }
  if (!req || typeof req !== 'object' || Array.isArray(req) || !same(Object.keys(req).sort(), KEYS))
    fail(`request.json holds exactly ${KEYS.join(', ')}`);
  if (req.owner !== owner) fail('request.json names another owner than the ref');
  const fixed = allow.requests[owner];
  if (!fixed) fail(`${owner} has no authorized request in this control`);
  for (const key of ['pr', 'parent', 'source', 'lock', 'tree', 'title'])
    if (!same(req[key], fixed[key])) fail(`${key} differs from the authorized request`);
  if (!req.paths || typeof req.paths !== 'object' || !same(sorted(req.paths), sorted(fixed.paths)))
    fail('paths differ from the authorized request');
  for (const key of ['parent', 'source', 'lock', 'tree']) if (!SHA.test(req[key])) fail(`${key} is not a full SHA`);
  for (const [path, id] of Object.entries(req.paths))
    if (!PATH.test(path) || path.includes('..') || path.includes('//') || !SHA.test(id)) fail('a path or blob is malformed');
  if (req.pr !== null && !Number.isInteger(req.pr)) fail('pr is not a number or null');
  if (!TITLE.test(req.title)) fail('the title is not a conventional commit title');
  if (typeof req.body !== 'string' || req.body.length > 4000 || /[^\x20-\x7e\n]/.test(req.body))
    fail('body is not printable ASCII text of at most 4000 characters');
  if (TRAILERISH.test(req.body) || /SHAME|Signed-off-by|Prompted-by|Disapproved/i.test(req.body))
    fail('body carries a trailer or hook-skip mark');
  const message = req.body.trim() ? `${req.title}\n\n${req.body.trim()}\n` : `${req.title}\n`;
  mkdirSync(join(WB, 'params'), { recursive: true });
  const put = (name, value) => writeFileSync(join(WB, 'params', name), `${value}\n`);
  put('owner', owner);
  put('slug', slug);
  put('pr', String(req.pr));
  for (const key of ['parent', 'source', 'lock', 'tree']) put(key, req[key]);
  put('paths', Object.entries(sorted(req.paths)).map(([path, id]) => `${path} ${id}`).join('\n'));
  put('human_name', allow.prompter.name);
  put('human_email', allow.prompter.email);
  put('wrapper_url', allow.wrapper.url);
  put('coverage', fixed.coverage === true ? 'required' : 'none');
  writeFileSync(join(WB, 'message'), message);
  writeFileSync(
    join(WB, 'request.json'),
    `${JSON.stringify({ ref: env.GITHUB_REF, request: head, control, signature, ...req, message: sha256(Buffer.from(message)) }, null, 2)}\n`
  );
  console.log(`request ${head} by ${owner} for ${req.pr ? `#${req.pr}` : 'a new pull request'}: parent ${req.parent}, tree ${req.tree}, control ${control}`);
}

function wrapper() {
  const file = process.argv[3];
  const bytes = readFileSync(file);
  const got = { sha256: sha256(bytes), blob: blob(bytes), size: bytes.length };
  writeFileSync(join(WB, 'wrapper.json'), `${JSON.stringify({ url: allow.wrapper.url, ...got }, null, 2)}\n`);
  if (got.sha256 !== allow.wrapper.sha256 || got.blob !== allow.wrapper.blob) fail('the wrapper does not match its pinned hashes');
  console.log(`wrapper sha256 ${got.sha256} blob ${got.blob}`);
}

const clean = (text) =>
  text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '')
    .replaceAll(env.BENCH ?? '\0', '<bench>')
    .replaceAll(env.RUNNER_TEMP ?? '\0', '<temp>')
    .replace(/[^\x20-\x7e\n\u00b7\u2500-\u257f\u25cb\u2713\u2717\u276f\u{1f94a}]/gu, '')
    .slice(0, 200000);

function hooks(log) {
  const lines = log.split('\n').map((line) => line.trim());
  const passed = (name) =>
    lines.some((line) => line.startsWith(`\u2713 ${name}`) && /^\s*(\u00b7.*)?$/u.test(line.slice(name.length + 2)));
  const failed = lines.filter((line) => line.startsWith('\u2717'));
  const summary = lines.find((line) => /^(\u2713 \d+ passed|\u2717 \d+ failed)/u.test(line)) ?? null;
  return { summary, jobs: Object.fromEntries(allow.hooks.map((name) => [name, passed(name)])), failed };
}

function coverage(log, wanted) {
  const linked = /^\s*browser-free: linked (\d+) changed browser-free test files/m.exec(log);
  const unit = log.split('\n').map((line) => line.trim()).find((line) => line.startsWith('slicc-unit-cover: ')) ?? null;
  return { wanted, linked: linked ? Number(linked[1]) : null, unit };
}

function verify() {
  const p = (name) => readFileSync(join(WB, 'params', name), 'utf8').trim();
  const raw = existsSync(join(WB, 'commit.raw')) ? readFileSync(join(WB, 'commit.raw'), 'utf8') : '';
  const log = clean(raw);
  writeFileSync(join(WB, 'out', 'hook.log'), log);
  const exit = Number(readFileSync(join(WB, 'commit.exit'), 'utf8').trim());
  const seen = hooks(log);
  const result = { exit, hooks: seen };
  const done = () => writeFileSync(join(WB, 'verified.json'), `${JSON.stringify(result, null, 2)}\n`);
  if (exit !== 0) {
    done();
    fail(`git commit exited ${exit}`);
  }
  const head = git('rev-parse', 'HEAD');
  const parents = git('rev-list', '--parents', '-n', '1', head).split(' ').slice(1);
  Object.assign(result, {
    commit: head,
    parents,
    tree: git('rev-parse', `${head}^{tree}`),
    subject: git('log', '-1', '--format=%s', head),
    message: sha256(Buffer.from(git('log', '-1', '--format=%B', head))),
  });
  done();
  if (parents.length !== 1 || parents[0] !== p('parent')) fail('the commit does not sit on the authorized parent');
  if (result.tree !== p('tree')) fail('the commit tree differs from the authorized tree');
  for (const line of p('paths').split('\n')) {
    const [path, id] = line.split(' ');
    if (git('rev-parse', `${head}:${path}`) !== id) fail(`${path} differs from its authorized blob`);
  }
  if (git('diff-tree', '--no-commit-id', '--name-only', '-r', parents[0], head) !== p('paths').split('\n').map((line) => line.split(' ')[0]).join('\n'))
    fail('the commit changes other paths');
  const subject = readFileSync(join(WB, 'message'), 'utf8').split('\n')[0];
  if (result.subject !== subject) fail('the commit title differs from the request');
  Object.assign(result, signed(head, 'the commit'));
  done();
  if (!seen.summary) fail('the hook output has no lefthook summary');
  const missing = Object.entries(seen.jobs).filter(([, ok]) => !ok).map(([name]) => name);
  if (missing.length > 0 || seen.failed.length > 0) fail(`hook jobs did not all pass: ${missing.join(', ') || seen.failed.join(', ')}`);
  result.coverage = coverage(log, p('coverage'));
  done();
  if (result.coverage.wanted === 'required') {
    if (!(result.coverage.linked > 0)) fail('the coverage hook linked no changed browser-free test');
    const unit = result.coverage.unit ?? '';
    if (!/^slicc-unit-cover: PASS .*diff coverage 100%$/.test(unit) || /no code staged/.test(unit))
      fail('the coverage hook did not run the unit tests and reach 100% diff coverage');
  }
  result.ok = true;
  done();
  console.log(`commit ${head} tree ${result.tree} on ${parents[0]}, hooks ${allow.hooks.join(', ')} passed`);
}

function receipt() {
  const read = (name) => {
    try {
      return JSON.parse(readFileSync(join(WB, name), 'utf8'));
    } catch {
      return null;
    }
  };
  const text = (name) => (existsSync(join(WB, name)) ? readFileSync(join(WB, name), 'utf8').trim() : null);
  const body = {
    schema: 1,
    run: {
      id: env.GITHUB_RUN_ID,
      attempt: Number(env.GITHUB_RUN_ATTEMPT),
      url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
      ref: env.GITHUB_REF,
      image: `${env.ImageOS ?? ''} ${env.ImageVersion ?? ''}`.trim(),
    },
    request: read('request.json'),
    wrapper: read('wrapper.json'),
    bench: read('bench.json'),
    commit: read('verified.json'),
    bundle: read('bundle.json'),
    stage: text('stage'),
    refusals: text('refusals'),
  };
  mkdirSync(join(WB, 'out'), { recursive: true });
  writeFileSync(join(WB, 'out', 'receipt.json'), `${JSON.stringify(body, null, 2)}\n`);
  const ok = body.commit?.ok === true && body.bundle?.verified === true;
  appendFileSync(
    env.GITHUB_STEP_SUMMARY,
    [
      `### BIOS hook workbench ${body.request?.owner ?? '?'}${body.request?.pr ? ` #${body.request.pr}` : ''}: ${ok ? 'commit bundled' : 'refused'}`,
      '',
      `request \`${body.request?.request ?? '-'}\` by ${body.request?.owner ?? '-'}, stage ${body.stage ?? '-'}`,
      `commit \`${body.commit?.commit ?? '-'}\` tree \`${body.commit?.tree ?? '-'}\` parent \`${body.commit?.parents?.[0] ?? '-'}\``,
      `bundle sha256 \`${body.bundle?.sha256 ?? '-'}\``,
      body.refusals ? `refused: ${body.refusals.split('\n').join('; ')}` : '',
      '',
    ].join('\n')
  );
}

const commands = { request, wrapper, verify, receipt };
const command = commands[process.argv[2]];
if (!command) fail('usage: hook.mjs request|wrapper|verify|receipt');
command();
